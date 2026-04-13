/**
 * Pure helper: compute the list of human-readable reasons a rental's
 * fund release is currently blocked.
 *
 * Extracted from AdminRentalInspectionService.inspectRental so that the
 * exact same rule set can be reused by the read-only operator
 * intelligence layer without re-deriving it. The logic here is a
 * verbatim copy of the previous in-service computation; no rule
 * change. Both callers load the inputs their own way, but the rule
 * evaluation is a single pure function.
 *
 * This function is intentionally side-effect free, synchronous, and
 * accepts fully-loaded inputs. It does not query repositories.
 */
import { InsuranceClaim } from '../../domain/entities/InsuranceClaim';
import { ManualReviewCase } from '../../domain/entities/ManualReviewCase';
import { Rental } from '../../domain/entities/Rental';
import { EscrowStatus } from '../../domain/enums/EscrowStatus';
import { ReviewFreezePolicy } from '../../domain/services/ReviewFreezePolicy';

export interface ReleaseBlockInputs {
  readonly rental: Rental;
  readonly unresolvedReviewCases: ReadonlyArray<ManualReviewCase>;
  readonly openClaimsOnRental: ReadonlyArray<InsuranceClaim>;
  readonly openClaimsOnWatch: ReadonlyArray<InsuranceClaim>;
}

export function computeReleaseBlockReasons(inputs: ReleaseBlockInputs): string[] {
  const { rental, unresolvedReviewCases, openClaimsOnRental, openClaimsOnWatch } = inputs;
  const reasons: string[] = [];

  if (rental.isTerminal()) {
    reasons.push(`Rental is in terminal state: ${rental.escrowStatus}`);
  }

  if (
    rental.escrowStatus !== EscrowStatus.EXTERNAL_PAYMENT_CAPTURED &&
    !rental.isTerminal()
  ) {
    reasons.push(`Payment not captured (current: ${rental.escrowStatus})`);
  }

  if (!rental.returnConfirmed) {
    reasons.push('Return not confirmed by watch owner');
  }

  if (rental.disputeOpen) {
    reasons.push('Dispute is open');
  }

  const freezeCheck = ReviewFreezePolicy.checkRentalFreeze(
    rental.id,
    [...unresolvedReviewCases],
  );
  if (freezeCheck.frozen) {
    for (const reason of freezeCheck.reasons) {
      reasons.push(`Review freeze: ${reason}`);
    }
  }

  if (openClaimsOnRental.length > 0) {
    reasons.push(
      `${openClaimsOnRental.length} open insurance claim(s) on this rental`,
    );
  }

  if (openClaimsOnWatch.length > 0) {
    const watchOnlyClaims = openClaimsOnWatch.filter(
      (c) => c.rentalId !== rental.id,
    );
    if (watchOnlyClaims.length > 0) {
      reasons.push(
        `${watchOnlyClaims.length} open insurance claim(s) on this watch from other rentals`,
      );
    }
  }

  return reasons;
}
