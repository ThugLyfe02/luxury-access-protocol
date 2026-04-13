/**
 * Phase O.1 — RentalTimelineAssembler category classification tests.
 *
 * Pins the behavior of `classifyAuditEntry` and the projection shape for
 * each source kind. These cases also exercise the "drop non-rental audit"
 * rule and the correlation-id scoping rule from IncidentSnapshotBuilder.
 */
import { describe, it, expect } from 'vitest';
import { RentalTimelineAssembler } from '../../src/application/intelligence/RentalTimelineAssembler';
import {
  FakeAuditReader,
  FakeClaimReader,
  FakeOutboxReader,
  FakeReconciliationReader,
  FakeRentalReader,
  FakeReviewReader,
  makeAuditEntry,
  makeFinding,
  makeOutboxEvent,
  makeRental,
} from './support/fakes';

function buildAssembler(
  opts: {
    rentalId?: string;
    outbox?: ReturnType<typeof makeOutboxEvent>[];
    findings?: ReturnType<typeof makeFinding>[];
    audit?: ReturnType<typeof makeAuditEntry>[];
  },
) {
  const rentalId = opts.rentalId ?? 'r-cat';
  const rental = makeRental({ id: rentalId });
  return new RentalTimelineAssembler(
    new FakeRentalReader(rental),
    new FakeOutboxReader(opts.outbox ?? []),
    new FakeReconciliationReader(opts.findings ?? []),
    new FakeAuditReader(opts.audit ?? []),
    new FakeReviewReader([]),
    new FakeClaimReader([]),
  );
}

describe('RentalTimelineAssembler — category classification', () => {
  it('1. action "reconciliation_transfer_backfill" is classified as AUTO_REPAIR', async () => {
    const assembler = buildAssembler({
      audit: [
        makeAuditEntry({
          id: 'a1',
          rentalId: 'r-cat',
          action: 'reconciliation_transfer_backfill',
          timestamp: '2026-04-13T10:00:00.000Z',
          actor: { kind: 'system', source: 'reconciliation' },
        }),
      ],
    });
    const r = await assembler.buildForRental('r-cat');
    expect(r!.events).toHaveLength(1);
    expect(r!.events[0].category).toBe('AUTO_REPAIR');
    expect(r!.events[0].source.kind).toBe('AuditEntry');
    expect(r!.events[0].actor).toEqual({ kind: 'system', ref: 'system:reconciliation' });
  });

  it('2. action starting with "webhook_" is classified as WEBHOOK_INGESTION', async () => {
    const assembler = buildAssembler({
      audit: [
        makeAuditEntry({
          id: 'a1',
          rentalId: 'r-cat',
          action: 'webhook_processed:charge.captured',
          timestamp: '2026-04-13T10:00:00.000Z',
          actor: { kind: 'system', source: 'stripe_webhook' },
        }),
        makeAuditEntry({
          id: 'a2',
          rentalId: 'r-cat',
          action: 'webhook_duplicate_delivery',
          timestamp: '2026-04-13T10:01:00.000Z',
          actor: { kind: 'system', source: 'stripe_webhook' },
        }),
      ],
    });
    const r = await assembler.buildForRental('r-cat');
    expect(r!.events.map((e) => e.category)).toEqual(['WEBHOOK_INGESTION', 'WEBHOOK_INGESTION']);
  });

  it('3. other Rental-entity audit entries classify as RENTAL_LIFECYCLE', async () => {
    const assembler = buildAssembler({
      audit: [
        makeAuditEntry({
          id: 'a1',
          rentalId: 'r-cat',
          action: 'rental_initiated',
          timestamp: '2026-04-13T10:00:00.000Z',
        }),
        makeAuditEntry({
          id: 'a2',
          rentalId: 'r-cat',
          action: 'return_confirmed',
          timestamp: '2026-04-13T10:01:00.000Z',
        }),
      ],
    });
    const r = await assembler.buildForRental('r-cat');
    expect(r!.events.map((e) => e.category)).toEqual(['RENTAL_LIFECYCLE', 'RENTAL_LIFECYCLE']);
  });

  it('4. non-Rental non-webhook non-backfill audit entries are dropped', async () => {
    const assembler = buildAssembler({
      audit: [
        makeAuditEntry({
          id: 'a-user',
          rentalId: 'r-cat',
          action: 'user_logged_in',
          timestamp: '2026-04-13T10:00:00.000Z',
          entityType: 'User',
        }),
        makeAuditEntry({
          id: 'a-kept',
          rentalId: 'r-cat',
          action: 'rental_initiated',
          timestamp: '2026-04-13T10:01:00.000Z',
        }),
      ],
    });
    const r = await assembler.buildForRental('r-cat');
    expect(r!.events.map((e) => e.id)).toEqual(['RENTAL_LIFECYCLE:AuditEntry:a-kept']);
    // evidenceIndex reports the raw pre-projection count (2 entries matched by scope).
    expect(r!.evidenceIndex.auditEntries).toBe(2);
  });

  it('5. OutboxEvent with result.transferId surfaces externalRef', async () => {
    const assembler = buildAssembler({
      outbox: [
        makeOutboxEvent({
          id: 'o1',
          rentalId: 'r-cat',
          createdAt: '2026-04-13T10:00:00.000Z',
          updatedAt: '2026-04-13T10:01:00.000Z',
          status: 'SUCCEEDED',
          result: { transferId: 'tr_backfill_1' },
        }),
      ],
    });
    const r = await assembler.buildForRental('r-cat');
    expect(r!.events).toHaveLength(2);
    expect(r!.events[0].externalRef).toBe('tr_backfill_1');
    expect(r!.events[1].externalRef).toBe('tr_backfill_1');
    expect(r!.events[1].stateAfter).toBe('SUCCEEDED');
  });

  it('6. ReconciliationFinding projects with runId as correlationId', async () => {
    const assembler = buildAssembler({
      findings: [
        makeFinding({
          id: 'f1',
          rentalId: 'r-cat',
          createdAt: '2026-04-13T10:00:00.000Z',
          runId: 'run-42',
          providerObjectIds: ['pi_ext_1', 'pi_ext_2'],
        }),
      ],
    });
    const r = await assembler.buildForRental('r-cat');
    expect(r!.events).toHaveLength(1);
    const e = r!.events[0];
    expect(e.category).toBe('RECONCILIATION_FINDING');
    expect(e.correlationId).toBe('run-42');
    expect(e.externalRef).toBe('pi_ext_1');
    expect(e.source).toEqual({ kind: 'ReconciliationFinding', id: 'f1' });
  });

  it('7. every emitted event is OBSERVED + RAW', async () => {
    const assembler = buildAssembler({
      audit: [
        makeAuditEntry({
          id: 'a1',
          rentalId: 'r-cat',
          action: 'rental_initiated',
          timestamp: '2026-04-13T10:00:00.000Z',
        }),
      ],
      outbox: [
        makeOutboxEvent({
          id: 'o1',
          rentalId: 'r-cat',
          createdAt: '2026-04-13T10:01:00.000Z',
          updatedAt: '2026-04-13T10:02:00.000Z',
          status: 'SUCCEEDED',
        }),
      ],
      findings: [
        makeFinding({ id: 'f1', rentalId: 'r-cat', createdAt: '2026-04-13T10:03:00.000Z' }),
      ],
    });
    const r = await assembler.buildForRental('r-cat');
    for (const e of r!.events) {
      expect(e.certainty).toBe('OBSERVED');
      expect(e.derivation).toBe('RAW');
    }
  });

  it('8. cross-rental audit entries are not leaked via entityId/correlationId', async () => {
    const assembler = buildAssembler({
      rentalId: 'r-cat',
      audit: [
        makeAuditEntry({
          id: 'a-other',
          rentalId: 'r-other',
          action: 'rental_initiated',
          timestamp: '2026-04-13T10:00:00.000Z',
        }),
        makeAuditEntry({
          id: 'a-mine',
          rentalId: 'r-cat',
          action: 'rental_initiated',
          timestamp: '2026-04-13T10:01:00.000Z',
        }),
      ],
    });
    const r = await assembler.buildForRental('r-cat');
    expect(r!.events.map((e) => e.id)).toEqual(['RENTAL_LIFECYCLE:AuditEntry:a-mine']);
  });

  it('9. audit entries attached by correlationId (not entityId) are included', async () => {
    const assembler = buildAssembler({
      rentalId: 'r-cat',
      audit: [
        makeAuditEntry({
          id: 'a-correlated',
          rentalId: 'some-other-entity',
          action: 'rental_initiated',
          timestamp: '2026-04-13T10:00:00.000Z',
          correlationId: 'r-cat',
        }),
      ],
    });
    const r = await assembler.buildForRental('r-cat');
    expect(r!.events).toHaveLength(1);
    expect(r!.events[0].id).toBe('RENTAL_LIFECYCLE:AuditEntry:a-correlated');
  });

  it('10. buildForRental returns null for an unknown rental', async () => {
    const assembler = buildAssembler({ rentalId: 'exists' });
    const r = await assembler.buildForRental('does-not-exist');
    expect(r).toBeNull();
  });
});
