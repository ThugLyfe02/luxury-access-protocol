/**
 * Phase O.1.5 — RentalTimelineAssembler anchors tests.
 *
 * Anchors are a *selection* over the sorted `events` array — the last
 * (most-recent-by-comparator) event per category. They are not a
 * ranking, not a diagnosis, not an inference. These tests pin that
 * invariant: every non-null anchor must reference an event that
 * literally appears in `events`, and its category / ordering must
 * match the canonical comparator.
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
  const rentalId = opts.rentalId ?? 'r-anchor';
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

describe('RentalTimelineAssembler — anchors', () => {
  it('1. all anchors are null for an empty timeline', async () => {
    const assembler = buildAssembler({});
    const r = await assembler.buildForRental('r-anchor');
    expect(r!.anchors).toEqual({
      lastLifecycleEvent: null,
      lastWebhookEvent: null,
      lastOutboxEvent: null,
      lastReconciliationFinding: null,
      lastAutoRepairEvent: null,
    });
  });

  it('2. picks the most-recent event per category independently', async () => {
    const rentalId = 'r-anchor';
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
          action: 'rental_captured',
          timestamp: '2026-04-13T12:00:00.000Z',
        }),
        makeAuditEntry({
          id: 'a3',
          rentalId,
          action: 'webhook_processed:charge.captured',
          timestamp: '2026-04-13T11:00:00.000Z',
        }),
        makeAuditEntry({
          id: 'a4',
          rentalId,
          action: 'reconciliation_transfer_backfill',
          timestamp: '2026-04-13T13:00:00.000Z',
          actor: { kind: 'system', source: 'reconciliation' },
        }),
      ],
    });
    const r = await assembler.buildForRental(rentalId);
    const anchors = r!.anchors;

    expect(anchors.lastLifecycleEvent).not.toBeNull();
    expect(anchors.lastLifecycleEvent!.id).toBe('RENTAL_LIFECYCLE:AuditEntry:a2');
    expect(anchors.lastLifecycleEvent!.timestamp).toBe('2026-04-13T12:00:00.000Z');

    expect(anchors.lastWebhookEvent).not.toBeNull();
    expect(anchors.lastWebhookEvent!.id).toBe('WEBHOOK_INGESTION:AuditEntry:a3');

    expect(anchors.lastAutoRepairEvent).not.toBeNull();
    expect(anchors.lastAutoRepairEvent!.id).toBe('AUTO_REPAIR:AuditEntry:a4');

    // Categories with no events stay null
    expect(anchors.lastOutboxEvent).toBeNull();
    expect(anchors.lastReconciliationFinding).toBeNull();
  });

  it('3. each non-null anchor references an event that appears in `events`', async () => {
    const rentalId = 'r-anchor';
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
      outbox: [
        makeOutboxEvent({
          id: 'o1',
          rentalId,
          createdAt: '2026-04-13T10:01:00.000Z',
          updatedAt: '2026-04-13T10:02:00.000Z',
          status: 'SUCCEEDED',
        }),
      ],
      findings: [
        makeFinding({
          id: 'f1',
          rentalId,
          createdAt: '2026-04-13T10:03:00.000Z',
        }),
      ],
    });
    const r = await assembler.buildForRental(rentalId);
    const idsInEvents = new Set(r!.events.map((e) => e.id));
    for (const anchor of [
      r!.anchors.lastLifecycleEvent,
      r!.anchors.lastWebhookEvent,
      r!.anchors.lastOutboxEvent,
      r!.anchors.lastReconciliationFinding,
      r!.anchors.lastAutoRepairEvent,
    ]) {
      if (anchor) expect(idsInEvents.has(anchor.id)).toBe(true);
    }
  });

  it('4. lastOutboxEvent prefers the latest :updated event over its :created twin', async () => {
    const rentalId = 'r-anchor';
    const assembler = buildAssembler({
      rentalId,
      outbox: [
        makeOutboxEvent({
          id: 'o1',
          rentalId,
          createdAt: '2026-04-13T10:00:00.000Z',
          updatedAt: '2026-04-13T10:05:00.000Z',
          status: 'SUCCEEDED',
        }),
      ],
    });
    const r = await assembler.buildForRental(rentalId);
    expect(r!.anchors.lastOutboxEvent).not.toBeNull();
    expect(r!.anchors.lastOutboxEvent!.id).toBe(
      'OUTBOX_DISPATCH:OutboxEvent:o1:updated',
    );
    expect(r!.anchors.lastOutboxEvent!.timestamp).toBe('2026-04-13T10:05:00.000Z');
  });

  it('5. anchors are stable and deterministic across repeated invocations', async () => {
    const rentalId = 'r-anchor';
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
    const r1 = await assembler.buildForRental(rentalId);
    const r2 = await assembler.buildForRental(rentalId);
    expect(r1!.anchors).toEqual(r2!.anchors);
  });
});
