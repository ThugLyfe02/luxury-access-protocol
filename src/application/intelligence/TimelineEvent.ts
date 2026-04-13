/**
 * Operator Intelligence Layer — Phase O.1 — TimelineEvent types.
 *
 * The timeline is a pure projection over already-persisted records:
 * audit entries, outbox events, and reconciliation findings. Every emitted
 * event carries a `source.{kind,id}` back-reference so that any field is
 * traceable to the record that produced it.
 *
 * O.1 intentionally only emits `certainty: 'OBSERVED'` and
 * `derivation: 'RAW'`. The broader union values are declared now so the
 * public type does not need to widen in O.2 / O.3.
 */

/**
 * Minimum set of categories required for the first mergeable slice.
 * Additional categories (FREEZE, REVIEW, CLAIM, PROVIDER_CALL,
 * RECONCILIATION_SWEEP, DERIVED_OBSERVATION, …) are deferred.
 */
export type TimelineCategory =
  | 'RENTAL_LIFECYCLE'
  | 'OUTBOX_DISPATCH'
  | 'WEBHOOK_INGESTION'
  | 'RECONCILIATION_FINDING'
  | 'AUTO_REPAIR';

/**
 * Certainty of the emitted value.
 * - OBSERVED: directly asserted by a single persisted record.
 * - RECONSTRUCTED: joined from ≥2 records via a guarded invariant (O.2+).
 * - UNCONFIRMED: rule-inferred; always carries evidence lists (O.3+).
 *
 * O.1 only ever emits 'OBSERVED'.
 */
export type Certainty = 'OBSERVED' | 'RECONSTRUCTED' | 'UNCONFIRMED';

/**
 * Derivation provenance.
 * - RAW: copied verbatim from a persisted record.
 * - JOINED: tuple assembled from ≥2 persisted records (O.2+).
 * - INFERRED: rule-based (O.3+).
 *
 * O.1 only ever emits 'RAW'.
 */
export type Derivation = 'RAW' | 'JOINED' | 'INFERRED';

/**
 * Back-reference to the persisted record that produced an event.
 * Callers can use this to click through to the raw record via existing
 * diagnostics endpoints (e.g., /admin/outbox/events/:id).
 */
export interface TimelineSourceRef {
  readonly kind: 'AuditEntry' | 'OutboxEvent' | 'ReconciliationFinding';
  readonly id: string;
}

/**
 * A single point on the rental timeline.
 *
 * Shape is stable across categories. Ordering is deterministic (see
 * RentalTimelineAssembler). All fields are either verbatim from a
 * persisted record or trivially derived from one (category classification,
 * summary string, deterministic id).
 */
export interface TimelineEvent {
  /**
   * Deterministic identifier. Shape:
   *   `${category}:${source.kind}:${source.id}`
   * with an optional `:created` / `:updated` discriminator for
   * OUTBOX_DISPATCH events (where one OutboxEvent record may produce
   * two timeline events at distinct timestamps).
   */
  readonly id: string;
  readonly category: TimelineCategory;
  /** ISO-8601 UTC. Best-known real-world time from the source record. */
  readonly occurredAt: string;
  /** ISO-8601 UTC. When this system durably saw it. In O.1, === occurredAt. */
  readonly recordedAt: string;
  readonly actor: {
    readonly kind: 'user' | 'system';
    readonly ref: string;
  };
  /** Short, stable, no adjectives. */
  readonly summary: string;
  readonly source: TimelineSourceRef;
  readonly stateBefore: string | null;
  readonly stateAfter: string | null;
  readonly externalRef: string | null;
  readonly correlationId: string | null;
  /** Always 'OBSERVED' in O.1. */
  readonly certainty: Certainty;
  /** Always 'RAW' in O.1. */
  readonly derivation: Derivation;
}

/**
 * Compact pointer to the most recent event in a single timeline
 * category. Anchors are a *selection* over the already-sorted `events`
 * array — never inference, never a ranking beyond the deterministic
 * ordering rules defined in RentalTimelineAssembler.compareEvents.
 */
export interface TimelineAnchor {
  readonly id: string;
  readonly category: TimelineCategory;
  readonly timestamp: string;
  readonly summary: string;
}

/**
 * Latest event per category. `null` when the category has no events.
 */
export interface TimelineAnchors {
  readonly lastLifecycleEvent: TimelineAnchor | null;
  readonly lastOutboxEvent: TimelineAnchor | null;
  readonly lastWebhookEvent: TimelineAnchor | null;
  readonly lastReconciliationFinding: TimelineAnchor | null;
  readonly lastAutoRepairEvent: TimelineAnchor | null;
}

/**
 * Event buckets grouped by category. This is a *grouping* over the
 * same `events` array — no synthetic events, no filtering beyond
 * category, no reordering within a bucket.
 */
export interface TimelineSections {
  readonly lifecycle: ReadonlyArray<TimelineEvent>;
  readonly webhook: ReadonlyArray<TimelineEvent>;
  readonly outbox: ReadonlyArray<TimelineEvent>;
  readonly reconciliation: ReadonlyArray<TimelineEvent>;
  readonly repair: ReadonlyArray<TimelineEvent>;
}

/**
 * Persisted-state presentation of the rental's current posture.
 *
 * - `currentState` is a direct read of `rental.escrowStatus`. It
 *   matches `snapshot.escrowStatus` byte-for-byte by construction.
 * - `releaseBlocked` / `releaseBlockReasons` are computed by the
 *   shared helper `computeReleaseBlockReasons`, which is also used by
 *   AdminRentalInspectionService. Not inference: the exact rule set
 *   the system uses for actual release gating.
 */
export interface CurrentStateSummary {
  readonly currentState: string;
  readonly releaseBlocked: boolean;
  readonly releaseBlockReasons: ReadonlyArray<string>;
}

/**
 * Structural evidence presence flags. Every flag is a boolean
 * detector over raw persisted records — no cause claim, no diagnosis.
 * See RentalTimelineAssembler for exact per-flag definitions.
 */
export interface TimelineFlags {
  /**
   * A `payment.transfer_to_owner` outbox event is SUCCEEDED while the
   * rental is not in FUNDS_RELEASED_TO_OWNER. Detectable pattern only;
   * this does not claim a cause or a repair path.
   */
  readonly hasSucceededOutboxWithoutRelease: boolean;
  /** At least one OutboxEvent is persisted with status DEAD_LETTER. */
  readonly hasDeadLetterEvent: boolean;
  /** At least one ReconciliationFinding exists for this rental. */
  readonly hasReconciliationFinding: boolean;
  /** At least one audit entry with action `reconciliation_transfer_backfill`. */
  readonly hasAutoRepair: boolean;
  /**
   * At least one audit entry whose action starts with `webhook_` and
   * whose outcome is not `'success'`. The sole success-outcome webhook
   * action is `webhook_processed:*`; all rejection paths use
   * `outcome: 'blocked' | 'error'`.
   */
  readonly hasWebhookRejections: boolean;
}

/**
 * Response DTO for GET /admin/intelligence/rentals/:rentalId/timeline.
 *
 * `snapshot` is the current rental state at generation time — the same
 * raw fields already surfaced by AdminRentalInspectionService, but not
 * derived: each value is a direct read from the Rental entity.
 *
 * `currentStateSummary`, `anchors`, `sections`, and `flags` are the
 * O.1.5 usability layer: selections, groupings, and structural
 * booleans over the same records already consulted. They do not
 * introduce a second source of truth.
 *
 * `events` remains the canonical flat sequence — preserved unchanged
 * across O.1 → O.1.5.
 *
 * `evidenceIndex` provides a tamper-evident count of the source
 * records consulted, so operators can detect silent truncation.
 */
export interface RentalTimelineResponse {
  readonly rentalId: string;
  readonly generatedAt: string;
  readonly snapshot: {
    readonly escrowStatus: string;
    readonly returnConfirmed: boolean;
    readonly disputeOpen: boolean;
    readonly externalPaymentIntentId: string | null;
    readonly externalTransferId: string | null;
    readonly version: number;
  };
  readonly currentStateSummary: CurrentStateSummary;
  readonly anchors: TimelineAnchors;
  readonly sections: TimelineSections;
  readonly flags: TimelineFlags;
  readonly events: ReadonlyArray<TimelineEvent>;
  readonly evidenceIndex: {
    readonly auditEntries: number;
    readonly outboxEvents: number;
    readonly findings: number;
  };
}
