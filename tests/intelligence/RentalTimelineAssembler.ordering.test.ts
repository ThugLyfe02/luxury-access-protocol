/**
 * Phase O.1 — RentalTimelineAssembler ordering tests.
 *
 * Deterministic ordering is the single biggest review risk for O.1. These
 * tests pin the six-level comparator documented in compareEvents() and
 * prove that byte-identical outputs come from identical inputs.
 */
import { describe, it, expect } from 'vitest';
import { RentalTimelineAssembler } from '../../src/application/intelligence/RentalTimelineAssembler';
import { TimelineEvent } from '../../src/application/intelligence/TimelineEvent';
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
    rental?: Parameters<typeof makeRental>[0];
    outbox?: ReturnType<typeof makeOutboxEvent>[];
    findings?: ReturnType<typeof makeFinding>[];
    audit?: ReturnType<typeof makeAuditEntry>[];
  },
) {
  const rental = makeRental(opts.rental ?? {});
  const rentalReader = new FakeRentalReader(rental);
  const outboxReader = new FakeOutboxReader(opts.outbox ?? []);
  const reconciliationReader = new FakeReconciliationReader(opts.findings ?? []);
  const auditReader = new FakeAuditReader(opts.audit ?? []);
  const reviewReader = new FakeReviewReader([]);
  const claimReader = new FakeClaimReader([]);
  return new RentalTimelineAssembler(
    rentalReader,
    outboxReader,
    reconciliationReader,
    auditReader,
    reviewReader,
    claimReader,
  );
}

describe('RentalTimelineAssembler — ordering', () => {
  it('1. strictly ascending timestamps across all categories emit in timestamp order', async () => {
    const rentalId = 'r-ord-1';
    const t0 = '2026-04-13T10:00:00.000Z';
    const t1 = '2026-04-13T10:01:00.000Z';
    const t2 = '2026-04-13T10:02:00.000Z';
    const t3 = '2026-04-13T10:03:00.000Z';
    const t4 = '2026-04-13T10:04:00.000Z';

    const assembler = buildAssembler({
      rental: { id: rentalId },
      audit: [
        makeAuditEntry({
          id: 'a1',
          rentalId,
          action: 'rental_initiated',
          timestamp: t0,
        }),
        makeAuditEntry({
          id: 'a2',
          rentalId,
          action: 'webhook_processed:charge.captured',
          timestamp: t2,
          actor: { kind: 'system', source: 'stripe_webhook' },
        }),
        makeAuditEntry({
          id: 'a3',
          rentalId,
          action: 'reconciliation_transfer_backfill',
          timestamp: t4,
          actor: { kind: 'system', source: 'reconciliation' },
        }),
      ],
      outbox: [
        makeOutboxEvent({
          id: 'o1',
          rentalId,
          createdAt: t1,
          updatedAt: t1,
        }),
      ],
      findings: [
        makeFinding({ id: 'f1', rentalId, createdAt: t3 }),
      ],
    });

    const result = await assembler.buildForRental(rentalId);
    expect(result).not.toBeNull();
    expect(result!.events.map((e) => e.occurredAt)).toEqual([t0, t1, t2, t3, t4]);
  });

  it('2. identical occurredAt but different categories tie-break by category rank', async () => {
    const rentalId = 'r-ord-2';
    const t = '2026-04-13T11:00:00.000Z';

    const assembler = buildAssembler({
      rental: { id: rentalId },
      audit: [
        makeAuditEntry({
          id: 'a-rental',
          rentalId,
          action: 'rental_initiated',
          timestamp: t,
        }),
        makeAuditEntry({
          id: 'a-webhook',
          rentalId,
          action: 'webhook_processed:charge.captured',
          timestamp: t,
          actor: { kind: 'system', source: 'stripe_webhook' },
        }),
        makeAuditEntry({
          id: 'a-repair',
          rentalId,
          action: 'reconciliation_transfer_backfill',
          timestamp: t,
          actor: { kind: 'system', source: 'reconciliation' },
        }),
      ],
      outbox: [
        makeOutboxEvent({
          id: 'o-outbox',
          rentalId,
          createdAt: t,
          updatedAt: t,
        }),
      ],
      findings: [
        makeFinding({ id: 'f-finding', rentalId, createdAt: t }),
      ],
    });

    const result = await assembler.buildForRental(rentalId);
    expect(result!.events.map((e) => e.category)).toEqual([
      'RENTAL_LIFECYCLE',
      'WEBHOOK_INGESTION',
      'OUTBOX_DISPATCH',
      'RECONCILIATION_FINDING',
      'AUTO_REPAIR',
    ]);
  });

  it('3. same category + same occurredAt tie-break by source.id lexicographic', async () => {
    const rentalId = 'r-ord-3';
    const t = '2026-04-13T12:00:00.000Z';

    const assembler = buildAssembler({
      rental: { id: rentalId },
      audit: [
        makeAuditEntry({ id: 'c-audit', rentalId, action: 'rental_initiated', timestamp: t }),
        makeAuditEntry({ id: 'a-audit', rentalId, action: 'rental_initiated', timestamp: t }),
        makeAuditEntry({ id: 'b-audit', rentalId, action: 'rental_initiated', timestamp: t }),
      ],
    });

    const result = await assembler.buildForRental(rentalId);
    expect(result!.events.map((e) => e.source.id)).toEqual(['a-audit', 'b-audit', 'c-audit']);
  });

  it('4. outbox createdAt === updatedAt emits only the :created event', async () => {
    const rentalId = 'r-ord-4';
    const t = '2026-04-13T13:00:00.000Z';

    const assembler = buildAssembler({
      rental: { id: rentalId },
      outbox: [makeOutboxEvent({ id: 'o-same', rentalId, createdAt: t, updatedAt: t })],
    });

    const result = await assembler.buildForRental(rentalId);
    expect(result!.events).toHaveLength(1);
    expect(result!.events[0].id).toBe('OUTBOX_DISPATCH:OutboxEvent:o-same:created');
    expect(result!.events[0].stateAfter).toBe('PENDING');
  });

  it('5. outbox created/updated and audit entries interleave in stable order', async () => {
    const rentalId = 'r-ord-5';
    const t0 = '2026-04-13T14:00:00.000Z';
    const t1 = '2026-04-13T14:01:00.000Z';
    const t2 = '2026-04-13T14:02:00.000Z';
    const t3 = '2026-04-13T14:03:00.000Z';

    const assembler = buildAssembler({
      rental: { id: rentalId },
      audit: [
        makeAuditEntry({ id: 'a-mid', rentalId, action: 'rental_initiated', timestamp: t1 }),
        makeAuditEntry({
          id: 'a-last',
          rentalId,
          action: 'webhook_processed:charge.captured',
          timestamp: t3,
          actor: { kind: 'system', source: 'stripe_webhook' },
        }),
      ],
      outbox: [
        makeOutboxEvent({
          id: 'o-span',
          rentalId,
          createdAt: t0,
          updatedAt: t2,
          status: 'SUCCEEDED',
          result: { transferId: 'tr_ord_5' },
        }),
      ],
    });

    const result = await assembler.buildForRental(rentalId);
    const expectedOrder = [
      'OUTBOX_DISPATCH:OutboxEvent:o-span:created',
      'RENTAL_LIFECYCLE:AuditEntry:a-mid',
      'OUTBOX_DISPATCH:OutboxEvent:o-span:updated',
      'WEBHOOK_INGESTION:AuditEntry:a-last',
    ];
    expect(result!.events.map((e) => e.id)).toEqual(expectedOrder);
  });

  it('6. repeated assembly yields byte-identical events (deterministic)', async () => {
    const rentalId = 'r-ord-6';
    const t0 = '2026-04-13T15:00:00.000Z';
    const t1 = '2026-04-13T15:01:00.000Z';

    const assembler = buildAssembler({
      rental: { id: rentalId },
      audit: [
        makeAuditEntry({ id: 'x1', rentalId, action: 'rental_initiated', timestamp: t0 }),
        makeAuditEntry({
          id: 'x2',
          rentalId,
          action: 'webhook_processed:charge.captured',
          timestamp: t1,
          actor: { kind: 'system', source: 'stripe_webhook' },
        }),
      ],
      outbox: [makeOutboxEvent({ id: 'x-o', rentalId, createdAt: t0, updatedAt: t1, status: 'SUCCEEDED' })],
      findings: [makeFinding({ id: 'x-f', rentalId, createdAt: t1 })],
    });

    const first = await assembler.buildForRental(rentalId);
    const second = await assembler.buildForRental(rentalId);

    const strip = (r: typeof first) =>
      JSON.stringify({ ...r!, generatedAt: 'FROZEN' } as unknown as TimelineEvent);
    expect(strip(first)).toBe(strip(second));
  });
});
