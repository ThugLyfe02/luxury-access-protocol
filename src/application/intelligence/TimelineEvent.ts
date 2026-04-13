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
 * Response DTO for GET /admin/intelligence/rentals/:rentalId/timeline.
 *
 * `snapshot` is the current rental state at generation time — the same
 * raw fields already surfaced by AdminRentalInspectionService, but not
 * derived: each value is a direct read from the Rental entity.
 *
 * `evidenceIndex` provides a tamper-evident count of the source records
 * consulted, so operators can detect silent truncation.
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
  readonly events: ReadonlyArray<TimelineEvent>;
  readonly evidenceIndex: {
    readonly auditEntries: number;
    readonly outboxEvents: number;
    readonly findings: number;
  };
}
