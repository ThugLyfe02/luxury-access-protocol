/**
 * Phase O.1.5 — RentalTimelineAssembler currentStateSummary tests.
 *
 * `currentStateSummary` is the persisted-state presentation of the
 * rental's posture: a direct read of `rental.escrowStatus` plus the
 * shared `computeReleaseBlockReasons` rule set (same helper used by
 * AdminRentalInspectionService). These tests pin that the two call
 * sites cannot drift: identical inputs must produce identical
 * `releaseBlockReasons` strings and identical `releaseBlocked` bool.
 */
import { describe, it, expect } from 'vitest';
import { RentalTimelineAssembler } from '../../src/application/intelligence/RentalTimelineAssembler';
import { computeReleaseBlockReasons } from '../../src/application/services/computeReleaseBlockReasons';
import { EscrowStatus } from '../../src/domain/enums/EscrowStatus';
import { InsuranceClaimStatus } from '../../src/domain/enums/InsuranceClaimStatus';
import { ReviewSeverity } from '../../src/domain/enums/ReviewSeverity';
import { ReviewStatus } from '../../src/domain/enums/ReviewStatus';
import {
  FakeAuditReader,
  FakeClaimReader,
  FakeOutboxReader,
  FakeReconciliationReader,
  FakeRentalReader,
  FakeReviewReader,
  makeInsuranceClaim,
  makeRentalAt,
  makeReviewCase,
} from './support/fakes';

function buildAssemblerForSummary(opts: {
  rental: ReturnType<typeof makeRentalAt>;
  reviewCases?: ReturnType<typeof makeReviewCase>[];
  claims?: ReturnType<typeof makeInsuranceClaim>[];
}) {
  return new RentalTimelineAssembler(
    new FakeRentalReader(opts.rental),
    new FakeOutboxReader([]),
    new FakeReconciliationReader([]),
    new FakeAuditReader([]),
    new FakeReviewReader(opts.reviewCases ?? []),
    new FakeClaimReader(opts.claims ?? []),
  );
}

describe('RentalTimelineAssembler — currentStateSummary', () => {
  it('1. currentState is a direct read of rental.escrowStatus (matches snapshot)', async () => {
    const rental = makeRentalAt({
      id: 'r-sum',
      escrowStatus: EscrowStatus.EXTERNAL_PAYMENT_CAPTURED,
    });
    const assembler = buildAssemblerForSummary({ rental });
    const r = await assembler.buildForRental('r-sum');
    expect(r!.currentStateSummary.currentState).toBe(
      EscrowStatus.EXTERNAL_PAYMENT_CAPTURED,
    );
    expect(r!.currentStateSummary.currentState).toBe(r!.snapshot.escrowStatus);
  });

  it('2. releaseBlocked is false when all release gates are satisfied', async () => {
    // Captured, returned, no dispute, no review cases, no claims → release allowed
    const rental = makeRentalAt({
      id: 'r-sum',
      escrowStatus: EscrowStatus.EXTERNAL_PAYMENT_CAPTURED,
      returnConfirmed: true,
    });
    const assembler = buildAssemblerForSummary({ rental });
    const r = await assembler.buildForRental('r-sum');
    expect(r!.currentStateSummary.releaseBlocked).toBe(false);
    expect(r!.currentStateSummary.releaseBlockReasons).toEqual([]);
  });

  it('3. releaseBlockReasons byte-matches computeReleaseBlockReasons output', async () => {
    const rental = makeRentalAt({
      id: 'r-sum',
      escrowStatus: EscrowStatus.EXTERNAL_PAYMENT_CAPTURED,
      returnConfirmed: false,
    });
    const claim = makeInsuranceClaim({
      id: 'c1',
      rentalId: 'r-sum',
      watchId: rental.watchId,
      filedAt: '2026-04-13T09:00:00.000Z',
      status: InsuranceClaimStatus.FILED,
    });
    const review = makeReviewCase({
      id: 'rc1',
      rentalId: 'r-sum',
      createdAt: '2026-04-13T09:00:00.000Z',
      severity: ReviewSeverity.HIGH,
      status: ReviewStatus.OPEN,
    });
    const assembler = buildAssemblerForSummary({
      rental,
      reviewCases: [review],
      claims: [claim],
    });
    const r = await assembler.buildForRental('r-sum');

    // The assembler must use the exact same helper the admin
    // inspection service uses, so the reasons strings must match verbatim.
    const expected = computeReleaseBlockReasons({
      rental,
      unresolvedReviewCases: [review],
      openClaimsOnRental: [claim],
      openClaimsOnWatch: [claim],
    });
    expect(r!.currentStateSummary.releaseBlockReasons).toEqual(expected);
    expect(r!.currentStateSummary.releaseBlocked).toBe(expected.length > 0);
  });

  it('4. terminal status produces a "terminal state" block reason', async () => {
    const rental = makeRentalAt({
      id: 'r-sum',
      escrowStatus: EscrowStatus.FUNDS_RELEASED_TO_OWNER,
      returnConfirmed: true,
    });
    const assembler = buildAssemblerForSummary({ rental });
    const r = await assembler.buildForRental('r-sum');
    expect(r!.currentStateSummary.releaseBlocked).toBe(true);
    expect(
      r!.currentStateSummary.releaseBlockReasons.some((reason) =>
        reason.startsWith('Rental is in terminal state'),
      ),
    ).toBe(true);
  });

  it('5. filters only open claims-on-watch-from-other-rentals as a distinct reason', async () => {
    const rental = makeRentalAt({
      id: 'r-sum',
      escrowStatus: EscrowStatus.EXTERNAL_PAYMENT_CAPTURED,
      returnConfirmed: true,
    });
    // Claim belongs to the same watch but a different rental (other rental's open claim)
    const watchOnlyClaim = makeInsuranceClaim({
      id: 'c-other',
      rentalId: 'rental-other',
      watchId: rental.watchId,
      filedAt: '2026-04-13T09:00:00.000Z',
      status: InsuranceClaimStatus.FILED,
    });
    const assembler = buildAssemblerForSummary({
      rental,
      claims: [watchOnlyClaim],
    });
    const r = await assembler.buildForRental('r-sum');
    expect(
      r!.currentStateSummary.releaseBlockReasons.some((reason) =>
        reason.includes('open insurance claim(s) on this watch from other rentals'),
      ),
    ).toBe(true);
  });
});
