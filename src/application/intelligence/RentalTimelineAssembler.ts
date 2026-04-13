/**
 * Operator Intelligence Layer — Phase O.1 / O.1.5.
 *
 * RentalTimelineAssembler composes a deterministic, read-only timeline
 * for a single rental from existing persisted sources:
 *   - Rental (current snapshot only)
 *   - AuditEntry (rental-scoped entries from AuditLog.entries())
 *   - OutboxEvent (via OutboxRepository.findByAggregate)
 *   - ReconciliationFinding (via ReconciliationRepository.findByAggregate)
 *   - ManualReviewCase (unresolved, via ReviewRepository) — O.1.5
 *   - InsuranceClaim (open, via ClaimRepository) — O.1.5
 *
 * Strictly read-only:
 *   - Constructor accepts only narrowed *Reader ports (no .save / .create
 *     on mutable entities is in the type signature).
 *   - No persistence; the response is freshly assembled per request.
 *   - Every emitted event is 'OBSERVED' + 'RAW'; no inference is performed.
 *
 * Determinism contract:
 *   - Same inputs produce byte-identical output across invocations
 *     (modulo `generatedAt`).
 *   - Ordering comparator documented in `compareEvents` below.
 *
 * O.1.5 usability layer (non-inferential):
 *   - anchors: latest-per-category *selections* over the sorted `events`.
 *   - sections: category *groupings* over the same `events` array.
 *   - currentStateSummary: persisted Rental state + the *same* block-reason
 *     rule set used by AdminRentalInspectionService (shared helper).
 *   - flags: structural presence booleans over raw persisted records.
 *
 * This file must not import any concrete repository, provider, or audit
 * sink — only the narrowed ports and domain types.
 */
import { AuditEntry } from '../audit/AuditEntry';
import { OutboxEvent } from '../../domain/entities/OutboxEvent';
import { ReconciliationFinding } from '../../domain/entities/ReconciliationFinding';
import { Rental } from '../../domain/entities/Rental';
import { EscrowStatus } from '../../domain/enums/EscrowStatus';
import { computeReleaseBlockReasons } from '../services/computeReleaseBlockReasons';
import {
  AuditReader,
  ClaimReader,
  OutboxReader,
  ReconciliationReader,
  RentalReader,
  ReviewReader,
} from './ports/IntelligenceReaders';
import {
  Certainty,
  CurrentStateSummary,
  Derivation,
  RentalTimelineResponse,
  TimelineAnchor,
  TimelineAnchors,
  TimelineCategory,
  TimelineEvent,
  TimelineFlags,
  TimelineSections,
} from './TimelineEvent';

const CERTAINTY_OBSERVED: Certainty = 'OBSERVED';
const DERIVATION_RAW: Derivation = 'RAW';

/**
 * Fixed rank for ordering ties between categories at the same timestamp.
 * The order is: rental-level changes first, then externally-triggered
 * webhook ingestion, then background outbox dispatch, then reconciliation
 * findings, then any auto-repair effect. This matches the causal flow the
 * operator expects to read top-to-bottom.
 */
const CATEGORY_RANK: Readonly<Record<TimelineCategory, number>> = {
  RENTAL_LIFECYCLE: 0,
  WEBHOOK_INGESTION: 1,
  OUTBOX_DISPATCH: 2,
  RECONCILIATION_FINDING: 3,
  AUTO_REPAIR: 4,
};

/**
 * Action prefix that identifies a webhook-ingestion audit entry.
 * Covers: webhook_processed:*, webhook_duplicate_delivery,
 * webhook_sequence_rejected, webhook_event_id_dedup,
 * webhook_rental_not_found, webhook_save_version_conflict,
 * webhook_dispatch_rejected:*.
 */
const WEBHOOK_ACTION_PREFIX = 'webhook_';

/**
 * Action identifier for the reconciliation-engine auto-repair entry
 * written by ReconciliationEngine.attemptTransferBackfill.
 */
const AUTO_REPAIR_ACTION = 'reconciliation_transfer_backfill';

export class RentalTimelineAssembler {
  constructor(
    private readonly rentalReader: RentalReader,
    private readonly outboxReader: OutboxReader,
    private readonly reconciliationReader: ReconciliationReader,
    private readonly auditReader: AuditReader,
    private readonly reviewReader: ReviewReader,
    private readonly claimReader: ClaimReader,
  ) {}

  /**
   * Build the timeline response for a single rental.
   * Returns `null` when the rental does not exist (route maps this to 404).
   */
  async buildForRental(rentalId: string): Promise<RentalTimelineResponse | null> {
    const rental = await this.rentalReader.findById(rentalId);
    if (!rental) return null;

    const [
      outboxEvents,
      findings,
      unresolvedReviewCases,
      rentalClaims,
      openClaimsOnWatch,
    ] = await Promise.all([
      this.outboxReader.findByAggregate('Rental', rentalId),
      this.reconciliationReader.findByAggregate('Rental', rentalId),
      this.reviewReader.findUnresolvedByRentalId(rentalId),
      this.claimReader.findByRentalId(rentalId),
      this.claimReader.findOpenByWatchId(rental.watchId),
    ]);
    const openClaimsOnRental = rentalClaims.filter((c) => c.isOpen());

    const allAudit = this.auditReader.entries();
    const rentalAudit = allAudit.filter(
      (e) => e.entityId === rentalId || e.correlationId === rentalId,
    );

    const events: TimelineEvent[] = [];
    for (const entry of rentalAudit) {
      const e = this.projectAuditEntry(entry);
      if (e) events.push(e);
    }
    for (const outboxEvent of outboxEvents) {
      events.push(...this.projectOutboxEvent(outboxEvent));
    }
    for (const finding of findings) {
      events.push(this.projectFinding(finding));
    }

    events.sort(compareEvents);

    const sections = groupIntoSections(events);
    const anchors = selectAnchors(events);
    const currentStateSummary = buildCurrentStateSummary({
      rental,
      unresolvedReviewCases,
      openClaimsOnRental,
      openClaimsOnWatch,
    });
    const flags = computeFlags({
      rental,
      outboxEvents,
      findings,
      rentalAudit,
    });

    return {
      rentalId,
      generatedAt: new Date().toISOString(),
      snapshot: snapshotFromRental(rental),
      currentStateSummary,
      anchors,
      sections,
      flags,
      events,
      evidenceIndex: {
        auditEntries: rentalAudit.length,
        outboxEvents: outboxEvents.length,
        findings: findings.length,
      },
    };
  }

  /**
   * Map an AuditEntry into a TimelineEvent.
   * Entries that are not rental-lifecycle / webhook / auto-repair are
   * intentionally dropped in O.1 (e.g., entries from other entity types
   * that only share a correlationId but are not yet in scope).
   */
  private projectAuditEntry(entry: AuditEntry): TimelineEvent | null {
    const category = classifyAuditEntry(entry);
    if (!category) return null;

    const ts = entry.timestamp.toISOString();
    return {
      id: `${category}:AuditEntry:${entry.id}`,
      category,
      occurredAt: ts,
      recordedAt: ts,
      actor: projectActor(entry),
      summary: entry.action,
      source: { kind: 'AuditEntry', id: entry.id },
      stateBefore: entry.beforeState,
      stateAfter: entry.afterState,
      externalRef: entry.externalRef,
      correlationId: entry.correlationId,
      certainty: CERTAINTY_OBSERVED,
      derivation: DERIVATION_RAW,
    };
  }

  /**
   * Map an OutboxEvent into up to two TimelineEvents:
   *   - one `:created` event at createdAt (stateAfter = 'PENDING')
   *   - optionally one `:updated` event at updatedAt when updatedAt !== createdAt
   *     (stateAfter = current status; intermediate transitions are not
   *     persisted, so stateBefore is null — O.1 does not fabricate).
   */
  private projectOutboxEvent(event: OutboxEvent): TimelineEvent[] {
    const out: TimelineEvent[] = [];

    const createdAtIso = event.createdAt.toISOString();
    const externalTransferId = extractOutboxTransferId(event);

    out.push({
      id: `OUTBOX_DISPATCH:OutboxEvent:${event.id}:created`,
      category: 'OUTBOX_DISPATCH',
      occurredAt: createdAtIso,
      recordedAt: createdAtIso,
      actor: { kind: 'system', ref: 'system:outbox' },
      summary: `outbox:${event.topic}:created`,
      source: { kind: 'OutboxEvent', id: event.id },
      stateBefore: null,
      stateAfter: 'PENDING',
      externalRef: externalTransferId,
      correlationId: null,
      certainty: CERTAINTY_OBSERVED,
      derivation: DERIVATION_RAW,
    });

    if (event.updatedAt.getTime() !== event.createdAt.getTime()) {
      const updatedAtIso = event.updatedAt.toISOString();
      out.push({
        id: `OUTBOX_DISPATCH:OutboxEvent:${event.id}:updated`,
        category: 'OUTBOX_DISPATCH',
        occurredAt: updatedAtIso,
        recordedAt: updatedAtIso,
        actor: { kind: 'system', ref: 'system:outbox' },
        summary: `outbox:${event.topic}:${event.status}`,
        source: { kind: 'OutboxEvent', id: event.id },
        stateBefore: null,
        stateAfter: event.status,
        externalRef: externalTransferId,
        correlationId: null,
        certainty: CERTAINTY_OBSERVED,
        derivation: DERIVATION_RAW,
      });
    }

    return out;
  }

  /**
   * Map a ReconciliationFinding into a single TimelineEvent.
   * Only the creation event is emitted in O.1. Status transitions after
   * creation (acknowledged/repaired/suppressed/escalated) are surfaced as
   * the current value on `stateAfter`; per-transition events are deferred.
   */
  private projectFinding(finding: ReconciliationFinding): TimelineEvent {
    const ts = finding.createdAt.toISOString();
    const externalRef =
      finding.providerObjectIds.length > 0 ? finding.providerObjectIds[0] : null;
    return {
      id: `RECONCILIATION_FINDING:ReconciliationFinding:${finding.id}`,
      category: 'RECONCILIATION_FINDING',
      occurredAt: ts,
      recordedAt: ts,
      actor: { kind: 'system', ref: 'system:reconciliation' },
      summary: `finding:${finding.driftType}:${finding.severity}:${finding.status}`,
      source: { kind: 'ReconciliationFinding', id: finding.id },
      stateBefore: null,
      stateAfter: finding.status,
      externalRef,
      correlationId: finding.runId,
      certainty: CERTAINTY_OBSERVED,
      derivation: DERIVATION_RAW,
    };
  }
}

/**
 * Deterministic event comparator.
 *
 * Order (each successive rule is only consulted on a tie):
 *   1. occurredAt ascending (ISO-8601 UTC is lexicographic-correct)
 *   2. recordedAt ascending
 *   3. CATEGORY_RANK ascending
 *   4. source.kind lexicographic
 *   5. source.id lexicographic
 *   6. id lexicographic (terminal tie-break; guarantees total order)
 *
 * The ECMA-262 spec guarantees Array.prototype.sort is stable, so any
 * additional ties are preserved in input order — and we rely on that
 * stability for determinism across runs.
 */
export function compareEvents(a: TimelineEvent, b: TimelineEvent): number {
  if (a.occurredAt !== b.occurredAt) return a.occurredAt < b.occurredAt ? -1 : 1;
  if (a.recordedAt !== b.recordedAt) return a.recordedAt < b.recordedAt ? -1 : 1;
  const rankDelta = CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category];
  if (rankDelta !== 0) return rankDelta;
  if (a.source.kind !== b.source.kind) return a.source.kind < b.source.kind ? -1 : 1;
  if (a.source.id !== b.source.id) return a.source.id < b.source.id ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

function classifyAuditEntry(entry: AuditEntry): TimelineCategory | null {
  if (entry.action === AUTO_REPAIR_ACTION) return 'AUTO_REPAIR';
  if (entry.action.startsWith(WEBHOOK_ACTION_PREFIX)) return 'WEBHOOK_INGESTION';
  if (entry.entityType === 'Rental') return 'RENTAL_LIFECYCLE';
  return null;
}

function projectActor(entry: AuditEntry): { kind: 'user' | 'system'; ref: string } {
  if (entry.actor.kind === 'system') {
    return { kind: 'system', ref: `system:${entry.actor.source}` };
  }
  return { kind: 'user', ref: entry.actor.userId };
}

/**
 * Pull a transferId off an outbox event's result, when present, for the
 * externalRef field. Only strings are accepted; no validation of Stripe
 * format is performed here (that is a reconciliation concern guarded by
 * isValidTransferId — O.1 just surfaces what the record holds).
 */
function extractOutboxTransferId(event: OutboxEvent): string | null {
  const result = event.result;
  if (!result) return null;
  const candidate = (result as Record<string, unknown>).transferId;
  return typeof candidate === 'string' && candidate.length > 0 ? candidate : null;
}

function snapshotFromRental(rental: Rental) {
  return {
    escrowStatus: rental.escrowStatus,
    returnConfirmed: rental.returnConfirmed,
    disputeOpen: rental.disputeOpen,
    externalPaymentIntentId: rental.externalPaymentIntentId,
    externalTransferId: rental.externalTransferId,
    version: rental.version,
  };
}

/**
 * Group the already-sorted `events` array by category.
 *
 * This is a pure grouping: the same TimelineEvent objects that appear
 * in `events` appear in exactly one section bucket, in the same
 * relative order. No synthetic events, no filtering beyond category,
 * no reordering within a bucket. A category whose bucket is empty is
 * still present (as an empty readonly array) so the response shape is
 * stable across rentals.
 */
function groupIntoSections(events: ReadonlyArray<TimelineEvent>): TimelineSections {
  const lifecycle: TimelineEvent[] = [];
  const webhook: TimelineEvent[] = [];
  const outbox: TimelineEvent[] = [];
  const reconciliation: TimelineEvent[] = [];
  const repair: TimelineEvent[] = [];
  for (const e of events) {
    switch (e.category) {
      case 'RENTAL_LIFECYCLE':
        lifecycle.push(e);
        break;
      case 'WEBHOOK_INGESTION':
        webhook.push(e);
        break;
      case 'OUTBOX_DISPATCH':
        outbox.push(e);
        break;
      case 'RECONCILIATION_FINDING':
        reconciliation.push(e);
        break;
      case 'AUTO_REPAIR':
        repair.push(e);
        break;
    }
  }
  return { lifecycle, webhook, outbox, reconciliation, repair };
}

/**
 * Select the last event per category from the already-sorted `events`
 * array. "Last" means: highest index in the sorted array, which by
 * the comparator is the most recent occurredAt (ties broken by the
 * same deterministic rules used elsewhere). No independent ranking
 * beyond `compareEvents`; this is strictly a selection.
 */
function selectAnchors(events: ReadonlyArray<TimelineEvent>): TimelineAnchors {
  const pick = (category: TimelineCategory): TimelineAnchor | null => {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      if (e.category === category) {
        return {
          id: e.id,
          category: e.category,
          timestamp: e.occurredAt,
          summary: e.summary,
        };
      }
    }
    return null;
  };
  return {
    lastLifecycleEvent: pick('RENTAL_LIFECYCLE'),
    lastWebhookEvent: pick('WEBHOOK_INGESTION'),
    lastOutboxEvent: pick('OUTBOX_DISPATCH'),
    lastReconciliationFinding: pick('RECONCILIATION_FINDING'),
    lastAutoRepairEvent: pick('AUTO_REPAIR'),
  };
}

/**
 * Build the persisted-state summary from raw Rental fields and the
 * shared release-block rule set. `currentState` is a direct read of
 * `rental.escrowStatus`; the rule evaluation is delegated to
 * `computeReleaseBlockReasons` — the same helper used by
 * AdminRentalInspectionService, so the two call sites cannot drift.
 */
function buildCurrentStateSummary(inputs: {
  rental: Parameters<typeof computeReleaseBlockReasons>[0]['rental'];
  unresolvedReviewCases: Parameters<typeof computeReleaseBlockReasons>[0]['unresolvedReviewCases'];
  openClaimsOnRental: Parameters<typeof computeReleaseBlockReasons>[0]['openClaimsOnRental'];
  openClaimsOnWatch: Parameters<typeof computeReleaseBlockReasons>[0]['openClaimsOnWatch'];
}): CurrentStateSummary {
  const reasons = computeReleaseBlockReasons(inputs);
  return {
    currentState: inputs.rental.escrowStatus,
    releaseBlocked: reasons.length > 0,
    releaseBlockReasons: reasons,
  };
}

/**
 * Compute structural presence booleans over the raw persisted records.
 *
 * Every flag is a literal `.some()` / comparison on inputs already
 * loaded for the response — no additional queries, no cross-inference,
 * no cause claim. A flag being `true` says "this pattern exists in the
 * record set"; it does not say "this is why the rental is stuck."
 */
function computeFlags(inputs: {
  rental: Rental;
  outboxEvents: ReadonlyArray<OutboxEvent>;
  findings: ReadonlyArray<ReconciliationFinding>;
  rentalAudit: ReadonlyArray<AuditEntry>;
}): TimelineFlags {
  const { rental, outboxEvents, findings, rentalAudit } = inputs;

  const hasDeadLetterEvent = outboxEvents.some((e) => e.status === 'DEAD_LETTER');
  const hasReconciliationFinding = findings.length > 0;
  const hasAutoRepair = rentalAudit.some((e) => e.action === AUTO_REPAIR_ACTION);
  const hasWebhookRejections = rentalAudit.some(
    (e) => e.action.startsWith(WEBHOOK_ACTION_PREFIX) && e.outcome !== 'success',
  );
  const hasSucceededOutboxWithoutRelease = outboxEvents.some(
    (e) =>
      e.topic === 'payment.transfer_to_owner' &&
      e.status === 'SUCCEEDED' &&
      rental.escrowStatus !== EscrowStatus.FUNDS_RELEASED_TO_OWNER,
  );

  return {
    hasSucceededOutboxWithoutRelease,
    hasDeadLetterEvent,
    hasReconciliationFinding,
    hasAutoRepair,
    hasWebhookRejections,
  };
}
