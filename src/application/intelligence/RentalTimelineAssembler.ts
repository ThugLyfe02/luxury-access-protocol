/**
 * Operator Intelligence Layer — Phase O.1.
 *
 * RentalTimelineAssembler composes a deterministic, read-only timeline
 * for a single rental from four existing sources:
 *   - Rental (current snapshot only)
 *   - AuditEntry (rental-scoped entries from AuditLog.entries())
 *   - OutboxEvent (via OutboxRepository.findByAggregate)
 *   - ReconciliationFinding (via ReconciliationRepository.findByAggregate)
 *
 * Strictly read-only:
 *   - Constructor accepts only narrowed *Reader ports (no .save / .create
 *     on mutable entities is in the type signature).
 *   - No persistence; the response is freshly assembled per request.
 *   - Every emitted event is 'OBSERVED' + 'RAW'; no inference is performed.
 *
 * Determinism contract:
 *   - Same inputs produce byte-identical output across invocations.
 *   - Ordering comparator documented in `compareEvents` below.
 *
 * This file must not import any concrete repository, provider, or audit
 * sink — only the narrowed ports and domain types.
 */
import { AuditEntry } from '../audit/AuditEntry';
import { OutboxEvent } from '../../domain/entities/OutboxEvent';
import { ReconciliationFinding } from '../../domain/entities/ReconciliationFinding';
import { Rental } from '../../domain/entities/Rental';
import {
  AuditReader,
  OutboxReader,
  ReconciliationReader,
  RentalReader,
} from './ports/IntelligenceReaders';
import {
  Certainty,
  Derivation,
  RentalTimelineResponse,
  TimelineCategory,
  TimelineEvent,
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
  ) {}

  /**
   * Build the timeline response for a single rental.
   * Returns `null` when the rental does not exist (route maps this to 404).
   */
  async buildForRental(rentalId: string): Promise<RentalTimelineResponse | null> {
    const rental = await this.rentalReader.findById(rentalId);
    if (!rental) return null;

    const [outboxEvents, findings] = await Promise.all([
      this.outboxReader.findByAggregate('Rental', rentalId),
      this.reconciliationReader.findByAggregate('Rental', rentalId),
    ]);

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

    return {
      rentalId,
      generatedAt: new Date().toISOString(),
      snapshot: snapshotFromRental(rental),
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
