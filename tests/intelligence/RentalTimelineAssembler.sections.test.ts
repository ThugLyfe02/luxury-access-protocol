/**
 * Phase O.1.5 — RentalTimelineAssembler sections tests.
 *
 * Sections are a category *grouping* of the same `events` array — no
 * synthetic events, no filtering beyond category, no reordering
 * within a bucket. These tests pin that invariant: the union of all
 * section buckets equals `events` (as a multiset), within-bucket
 * ordering matches the canonical comparator, and every category key
 * is always present (possibly empty).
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
    rentalId?: string;
    outbox?: ReturnType<typeof makeOutboxEvent>[];
    findings?: ReturnType<typeof makeFinding>[];
    audit?: ReturnType<typeof makeAuditEntry>[];
  },
) {
  const rentalId = opts.rentalId ?? 'r-sec';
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

describe('RentalTimelineAssembler — sections', () => {
  it('1. every category key is present even when empty', async () => {
    const assembler = buildAssembler({});
    const r = await assembler.buildForRental('r-sec');
    expect(r!.sections.lifecycle).toEqual([]);
    expect(r!.sections.webhook).toEqual([]);
    expect(r!.sections.outbox).toEqual([]);
    expect(r!.sections.reconciliation).toEqual([]);
    expect(r!.sections.repair).toEqual([]);
  });

  it('2. union of all buckets equals events (as a multiset)', async () => {
    const rentalId = 'r-sec';
    const assembler = buildAssembler({
      rentalId,
      audit: [
        makeAuditEntry({
          id: 'a1',
          rentalId,
          action: 'rental_initiated',
          timestamp: '2026-04-13T10:00:00.000Z',
        }),
        makeAuditEntry({
          id: 'a2',
          rentalId,
          action: 'webhook_processed:charge.captured',
          timestamp: '2026-04-13T10:01:00.000Z',
        }),
        makeAuditEntry({
          id: 'a3',
          rentalId,
          action: 'reconciliation_transfer_backfill',
          timestamp: '2026-04-13T10:02:00.000Z',
          actor: { kind: 'system', source: 'reconciliation' },
        }),
      ],
      outbox: [
        makeOutboxEvent({
          id: 'o1',
          rentalId,
          createdAt: '2026-04-13T10:03:00.000Z',
          updatedAt: '2026-04-13T10:04:00.000Z',
          status: 'SUCCEEDED',
        }),
      ],
      findings: [
        makeFinding({
          id: 'f1',
          rentalId,
          createdAt: '2026-04-13T10:05:00.000Z',
        }),
      ],
    });
    const r = await assembler.buildForRental(rentalId);
    const {
      lifecycle,
      webhook,
      outbox,
      reconciliation,
      repair,
    } = r!.sections;
    const unioned: TimelineEvent[] = [
      ...lifecycle,
      ...webhook,
      ...outbox,
      ...reconciliation,
      ...repair,
    ];
    // Same identifiers, same count
    const eventIds = [...r!.events].map((e) => e.id).sort();
    const bucketIds = unioned.map((e) => e.id).sort();
    expect(bucketIds).toEqual(eventIds);
  });

  it('3. every event is placed in exactly one section bucket', async () => {
    const rentalId = 'r-sec';
    const assembler = buildAssembler({
      rentalId,
      audit: [
        makeAuditEntry({
          id: 'a1',
          rentalId,
          action: 'rental_initiated',
          timestamp: '2026-04-13T10:00:00.000Z',
        }),
      ],
    });
    const r = await assembler.buildForRental(rentalId);
    const counts = new Map<string, number>();
    for (const e of [
      ...r!.sections.lifecycle,
      ...r!.sections.webhook,
      ...r!.sections.outbox,
      ...r!.sections.reconciliation,
      ...r!.sections.repair,
    ]) {
      counts.set(e.id, (counts.get(e.id) ?? 0) + 1);
    }
    for (const [, c] of counts) expect(c).toBe(1);
  });

  it('4. within-bucket ordering preserves the global event order', async () => {
    const rentalId = 'r-sec';
    const assembler = buildAssembler({
      rentalId,
      audit: [
        makeAuditEntry({
          id: 'a1',
          rentalId,
          action: 'rental_initiated',
          timestamp: '2026-04-13T10:00:00.000Z',
        }),
        makeAuditEntry({
          id: 'a2',
          rentalId,
          action: 'rental_payment_authorized',
          timestamp: '2026-04-13T10:02:00.000Z',
        }),
        makeAuditEntry({
          id: 'a3',
          rentalId,
          action: 'rental_captured',
          timestamp: '2026-04-13T10:04:00.000Z',
        }),
      ],
    });
    const r = await assembler.buildForRental(rentalId);
    const lifecycleIds = r!.sections.lifecycle.map((e) => e.id);
    const globalLifecycleIds = r!.events
      .filter((e) => e.category === 'RENTAL_LIFECYCLE')
      .map((e) => e.id);
    expect(lifecycleIds).toEqual(globalLifecycleIds);
  });

  it('5. each section only contains events of its own category', async () => {
    const rentalId = 'r-sec';
    const assembler = buildAssembler({
      rentalId,
      audit: [
        makeAuditEntry({
          id: 'a1',
          rentalId,
          action: 'rental_initiated',
          timestamp: '2026-04-13T10:00:00.000Z',
        }),
        makeAuditEntry({
          id: 'a2',
          rentalId,
          action: 'webhook_processed:x',
          timestamp: '2026-04-13T10:01:00.000Z',
        }),
      ],
    });
    const r = await assembler.buildForRental(rentalId);
    for (const e of r!.sections.lifecycle) expect(e.category).toBe('RENTAL_LIFECYCLE');
    for (const e of r!.sections.webhook) expect(e.category).toBe('WEBHOOK_INGESTION');
    for (const e of r!.sections.outbox) expect(e.category).toBe('OUTBOX_DISPATCH');
    for (const e of r!.sections.reconciliation)
      expect(e.category).toBe('RECONCILIATION_FINDING');
    for (const e of r!.sections.repair) expect(e.category).toBe('AUTO_REPAIR');
  });
});
