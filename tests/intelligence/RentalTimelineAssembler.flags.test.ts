/**
 * Phase O.1.5 — RentalTimelineAssembler flags tests.
 *
 * `flags` are structural presence booleans over the exact records
 * already loaded for the response. They assert "this pattern is
 * present" — never a cause claim, never a diagnosis. These tests
 * pin each flag's literal definition, verify false-by-default on
 * empty inputs, and confirm flags never fabricate evidence.
 */
import { describe, it, expect } from 'vitest';
import { RentalTimelineAssembler } from '../../src/application/intelligence/RentalTimelineAssembler';
import { EscrowStatus } from '../../src/domain/enums/EscrowStatus';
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
  makeRentalAt,
} from './support/fakes';

function buildAssembler(opts: {
  rental: ReturnType<typeof makeRental> | ReturnType<typeof makeRentalAt>;
  audit?: ReturnType<typeof makeAuditEntry>[];
  outbox?: ReturnType<typeof makeOutboxEvent>[];
  findings?: ReturnType<typeof makeFinding>[];
}) {
  return new RentalTimelineAssembler(
    new FakeRentalReader(opts.rental),
    new FakeOutboxReader(opts.outbox ?? []),
    new FakeReconciliationReader(opts.findings ?? []),
    new FakeAuditReader(opts.audit ?? []),
    new FakeReviewReader([]),
    new FakeClaimReader([]),
  );
}

describe('RentalTimelineAssembler — flags', () => {
  it('1. every flag is false on empty inputs (no fabrication)', async () => {
    const rental = makeRental({ id: 'r-flags' });
    const assembler = buildAssembler({ rental });
    const r = await assembler.buildForRental('r-flags');
    expect(r!.flags).toEqual({
      hasSucceededOutboxWithoutRelease: false,
      hasDeadLetterEvent: false,
      hasReconciliationFinding: false,
      hasAutoRepair: false,
      hasWebhookRejections: false,
    });
  });

  it('2. hasDeadLetterEvent is true iff any outbox event has status DEAD_LETTER', async () => {
    const rental = makeRental({ id: 'r-flags' });
    const assembler = buildAssembler({
      rental,
      outbox: [
        makeOutboxEvent({
          id: 'o1',
          rentalId: 'r-flags',
          createdAt: '2026-04-13T10:00:00.000Z',
          updatedAt: '2026-04-13T10:05:00.000Z',
          status: 'DEAD_LETTER',
        }),
      ],
    });
    const r = await assembler.buildForRental('r-flags');
    expect(r!.flags.hasDeadLetterEvent).toBe(true);
  });

  it('3. hasReconciliationFinding is true iff any finding exists', async () => {
    const rental = makeRental({ id: 'r-flags' });
    const assembler = buildAssembler({
      rental,
      findings: [
        makeFinding({
          id: 'f1',
          rentalId: 'r-flags',
          createdAt: '2026-04-13T10:00:00.000Z',
        }),
      ],
    });
    const r = await assembler.buildForRental('r-flags');
    expect(r!.flags.hasReconciliationFinding).toBe(true);
  });

  it('4. hasAutoRepair is true iff any audit entry action is reconciliation_transfer_backfill', async () => {
    const rental = makeRental({ id: 'r-flags' });
    const assembler = buildAssembler({
      rental,
      audit: [
        makeAuditEntry({
          id: 'a1',
          rentalId: 'r-flags',
          action: 'reconciliation_transfer_backfill',
          timestamp: '2026-04-13T10:00:00.000Z',
          actor: { kind: 'system', source: 'reconciliation' },
        }),
      ],
    });
    const r = await assembler.buildForRental('r-flags');
    expect(r!.flags.hasAutoRepair).toBe(true);
  });

  it('5. hasWebhookRejections is true only for webhook_* actions with non-success outcome', async () => {
    const rental = makeRental({ id: 'r-flags' });
    const assembler = buildAssembler({
      rental,
      audit: [
        // success-outcome webhook entry — should NOT set the flag
        makeAuditEntry({
          id: 'a-ok',
          rentalId: 'r-flags',
          action: 'webhook_processed:charge.captured',
          timestamp: '2026-04-13T10:00:00.000Z',
          outcome: 'success',
        }),
      ],
    });
    const r1 = await assembler.buildForRental('r-flags');
    expect(r1!.flags.hasWebhookRejections).toBe(false);

    const assembler2 = buildAssembler({
      rental,
      audit: [
        // Rejection path — should set the flag
        makeAuditEntry({
          id: 'a-rej',
          rentalId: 'r-flags',
          action: 'webhook_duplicate_delivery',
          timestamp: '2026-04-13T10:00:00.000Z',
          outcome: 'blocked',
        }),
      ],
    });
    const r2 = await assembler2.buildForRental('r-flags');
    expect(r2!.flags.hasWebhookRejections).toBe(true);
  });

  it('6. hasSucceededOutboxWithoutRelease: true iff a SUCCEEDED transfer outbox exists AND rental is not FUNDS_RELEASED_TO_OWNER', async () => {
    // Case A: SUCCEEDED transfer + captured-but-not-released → flag true
    const rentalA = makeRentalAt({
      id: 'r-flags',
      escrowStatus: EscrowStatus.EXTERNAL_PAYMENT_CAPTURED,
      returnConfirmed: true,
    });
    const assemblerA = buildAssembler({
      rental: rentalA,
      outbox: [
        makeOutboxEvent({
          id: 'o1',
          rentalId: 'r-flags',
          createdAt: '2026-04-13T10:00:00.000Z',
          updatedAt: '2026-04-13T10:05:00.000Z',
          status: 'SUCCEEDED',
          topic: 'payment.transfer_to_owner',
        }),
      ],
    });
    const rA = await assemblerA.buildForRental('r-flags');
    expect(rA!.flags.hasSucceededOutboxWithoutRelease).toBe(true);

    // Case B: SUCCEEDED transfer + rental already FUNDS_RELEASED_TO_OWNER → flag false
    const rentalB = makeRentalAt({
      id: 'r-flags',
      escrowStatus: EscrowStatus.FUNDS_RELEASED_TO_OWNER,
      returnConfirmed: true,
      externalTransferId: 'tr_1',
    });
    const assemblerB = buildAssembler({
      rental: rentalB,
      outbox: [
        makeOutboxEvent({
          id: 'o1',
          rentalId: 'r-flags',
          createdAt: '2026-04-13T10:00:00.000Z',
          updatedAt: '2026-04-13T10:05:00.000Z',
          status: 'SUCCEEDED',
          topic: 'payment.transfer_to_owner',
        }),
      ],
    });
    const rB = await assemblerB.buildForRental('r-flags');
    expect(rB!.flags.hasSucceededOutboxWithoutRelease).toBe(false);

    // Case C: PENDING transfer outbox → flag false
    const rentalC = makeRentalAt({
      id: 'r-flags',
      escrowStatus: EscrowStatus.EXTERNAL_PAYMENT_CAPTURED,
    });
    const assemblerC = buildAssembler({
      rental: rentalC,
      outbox: [
        makeOutboxEvent({
          id: 'o1',
          rentalId: 'r-flags',
          createdAt: '2026-04-13T10:00:00.000Z',
          updatedAt: '2026-04-13T10:00:00.000Z',
          status: 'PENDING',
          topic: 'payment.transfer_to_owner',
        }),
      ],
    });
    const rC = await assemblerC.buildForRental('r-flags');
    expect(rC!.flags.hasSucceededOutboxWithoutRelease).toBe(false);
  });
});
