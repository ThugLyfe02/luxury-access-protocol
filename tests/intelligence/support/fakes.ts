/**
 * Fakes and factory helpers for Operator Intelligence Phase O.1 tests.
 *
 * These fakes satisfy the narrowed reader ports declared in
 * `src/application/intelligence/ports/IntelligenceReaders.ts`. They hold
 * in-memory lists and do not touch persistence, providers, or the audit
 * sink — keeping each test hermetic and deterministic.
 *
 * Factory helpers (`makeRental`, `makeOutboxEvent`, `makeFinding`,
 * `makeAuditEntry`) accept partial overrides and fill in sensible defaults.
 * `makeRental` uses `Rental.create` so the FSM invariants are respected by
 * default; `makeOutboxEvent` and `makeFinding` use `.restore` so tests can
 * place events/findings at arbitrary timestamps and statuses without
 * replaying full lifecycles.
 */
import { AuditEntry } from '../../../src/application/audit/AuditEntry';
import { Actor } from '../../../src/application/auth/Actor';
import { InsuranceClaim } from '../../../src/domain/entities/InsuranceClaim';
import { ManualReviewCase } from '../../../src/domain/entities/ManualReviewCase';
import { OutboxEvent, OutboxEventStatus, OutboxEventTopic } from '../../../src/domain/entities/OutboxEvent';
import { ReconciliationFinding } from '../../../src/domain/entities/ReconciliationFinding';
import { Rental } from '../../../src/domain/entities/Rental';
import { DriftType } from '../../../src/domain/enums/DriftType';
import { InsuranceClaimStatus } from '../../../src/domain/enums/InsuranceClaimStatus';
import { MarketplaceRole } from '../../../src/domain/enums/MarketplaceRole';
import { ReconciliationSeverity } from '../../../src/domain/enums/ReconciliationSeverity';
import { ReconciliationStatus } from '../../../src/domain/enums/ReconciliationStatus';
import { ReviewSeverity } from '../../../src/domain/enums/ReviewSeverity';
import { ReviewStatus } from '../../../src/domain/enums/ReviewStatus';
import {
  AuditReader,
  ClaimReader,
  OutboxReader,
  ReconciliationReader,
  RentalReader,
  ReviewReader,
} from '../../../src/application/intelligence/ports/IntelligenceReaders';

// --- Fake readers ------------------------------------------------------

export class FakeRentalReader implements RentalReader {
  constructor(private readonly rental: Rental | null) {}

  async findById(id: string): Promise<Rental | null> {
    if (!this.rental) return null;
    return this.rental.id === id ? this.rental : null;
  }
}

export class FakeOutboxReader implements OutboxReader {
  constructor(private readonly events: ReadonlyArray<OutboxEvent>) {}

  async findByAggregate(
    aggregateType: 'Rental',
    aggregateId: string,
  ): Promise<OutboxEvent[]> {
    return this.events.filter(
      (e) => e.aggregateType === aggregateType && e.aggregateId === aggregateId,
    );
  }
}

export class FakeReconciliationReader implements ReconciliationReader {
  constructor(private readonly findings: ReadonlyArray<ReconciliationFinding>) {}

  async findByAggregate(
    aggregateType: 'Rental',
    aggregateId: string,
  ): Promise<ReconciliationFinding[]> {
    return this.findings.filter(
      (f) => f.aggregateType === aggregateType && f.aggregateId === aggregateId,
    );
  }
}

export class FakeAuditReader implements AuditReader {
  constructor(private readonly _entries: ReadonlyArray<AuditEntry>) {}

  entries(): ReadonlyArray<AuditEntry> {
    return this._entries;
  }
}

export class FakeReviewReader implements ReviewReader {
  constructor(private readonly cases: ReadonlyArray<ManualReviewCase>) {}

  async findUnresolvedByRentalId(rentalId: string): Promise<ManualReviewCase[]> {
    return this.cases.filter((c) => c.rentalId === rentalId && c.isOpen());
  }
}

export class FakeClaimReader implements ClaimReader {
  constructor(private readonly claims: ReadonlyArray<InsuranceClaim>) {}

  async findByRentalId(rentalId: string): Promise<InsuranceClaim[]> {
    return this.claims.filter((c) => c.rentalId === rentalId);
  }

  async findOpenByWatchId(watchId: string): Promise<InsuranceClaim[]> {
    return this.claims.filter((c) => c.watchId === watchId && c.isOpen());
  }
}

// --- Factory helpers ---------------------------------------------------

export function makeRental(
  overrides: Partial<{
    id: string;
    renterId: string;
    watchId: string;
    rentalPrice: number;
    createdAt: Date;
  }> = {},
): Rental {
  return Rental.create({
    id: overrides.id ?? 'rental-1',
    renterId: overrides.renterId ?? 'renter-1',
    watchId: overrides.watchId ?? 'watch-1',
    rentalPrice: overrides.rentalPrice ?? 1000,
    createdAt: overrides.createdAt ?? new Date('2026-04-13T09:00:00.000Z'),
  });
}

/**
 * Restore a Rental at an arbitrary state for tests that need to exercise
 * specific posture combinations (e.g., captured + return not confirmed).
 * Uses Rental.restore so FSM transitions are skipped; invariants that
 * restore enforces still apply.
 */
export function makeRentalAt(overrides: {
  id?: string;
  renterId?: string;
  watchId?: string;
  rentalPrice?: number;
  escrowStatus: string;
  externalPaymentIntentId?: string | null;
  externalTransferId?: string | null;
  returnConfirmed?: boolean;
  disputeOpen?: boolean;
  createdAt?: Date;
  version?: number;
}): Rental {
  const escrowStatus = overrides.escrowStatus;
  const defaultPI =
    escrowStatus === 'NOT_STARTED' ? null : 'pi_default';
  return Rental.restore({
    id: overrides.id ?? 'rental-1',
    renterId: overrides.renterId ?? 'renter-1',
    watchId: overrides.watchId ?? 'watch-1',
    rentalPrice: overrides.rentalPrice ?? 1000,
    escrowStatus,
    externalPaymentIntentId:
      overrides.externalPaymentIntentId !== undefined
        ? overrides.externalPaymentIntentId
        : defaultPI,
    externalTransferId: overrides.externalTransferId ?? null,
    returnConfirmed: overrides.returnConfirmed ?? false,
    disputeOpen: overrides.disputeOpen ?? false,
    createdAt: overrides.createdAt ?? new Date('2026-04-13T09:00:00.000Z'),
    version: overrides.version ?? 0,
  });
}

export function makeOutboxEvent(
  overrides: {
    id: string;
    rentalId: string;
    createdAt: string;
    updatedAt: string;
    status?: OutboxEventStatus;
    topic?: OutboxEventTopic;
    result?: Record<string, unknown> | null;
    payload?: Record<string, unknown>;
    dedupKey?: string;
  },
): OutboxEvent {
  return OutboxEvent.restore({
    id: overrides.id,
    topic: overrides.topic ?? 'payment.transfer_to_owner',
    aggregateType: 'Rental',
    aggregateId: overrides.rentalId,
    payload: overrides.payload ?? { rentalId: overrides.rentalId },
    dedupKey: overrides.dedupKey ?? `dedup:${overrides.id}`,
    status: overrides.status ?? 'PENDING',
    attemptCount: 0,
    maxAttempts: 5,
    availableAt: new Date(overrides.createdAt),
    lockedAt: null,
    lockedBy: null,
    lastError: null,
    createdAt: new Date(overrides.createdAt),
    updatedAt: new Date(overrides.updatedAt),
    result: overrides.result ?? null,
  });
}

export function makeFinding(
  overrides: {
    id: string;
    rentalId: string;
    createdAt: string;
    driftType?: DriftType;
    severity?: ReconciliationSeverity;
    status?: ReconciliationStatus;
    runId?: string;
    providerObjectIds?: string[];
  },
): ReconciliationFinding {
  return ReconciliationFinding.restore({
    id: overrides.id,
    runId: overrides.runId ?? `run-${overrides.id}`,
    aggregateType: 'Rental',
    aggregateId: overrides.rentalId,
    providerObjectIds: overrides.providerObjectIds ?? [],
    internalSnapshot: {},
    providerSnapshot: {},
    driftType: overrides.driftType ?? DriftType.PROVIDER_CAPTURED_BUT_INTERNAL_NOT_CAPTURED,
    severity: overrides.severity ?? ReconciliationSeverity.HIGH,
    recommendedAction: 'SYNC_INTERNAL',
    status: overrides.status ?? ReconciliationStatus.OPEN,
    createdAt: new Date(overrides.createdAt),
    resolvedAt: null,
    resolvedBy: null,
    repairAction: null,
    metadata: {},
  });
}

export function makeReviewCase(
  overrides: {
    id: string;
    rentalId: string;
    createdAt: string;
    severity?: ReviewSeverity;
    status?: ReviewStatus;
    reason?: string;
  },
): ManualReviewCase {
  const severity = overrides.severity ?? ReviewSeverity.HIGH;
  const createdAt = new Date(overrides.createdAt);
  // Match SLA_DEADLINES_MS in ManualReviewCase for HIGH (8h).
  const slaOffsetMs: Record<ReviewSeverity, number> = {
    [ReviewSeverity.CRITICAL]: 2 * 60 * 60 * 1000,
    [ReviewSeverity.HIGH]: 8 * 60 * 60 * 1000,
    [ReviewSeverity.MEDIUM]: 24 * 60 * 60 * 1000,
    [ReviewSeverity.LOW]: 72 * 60 * 60 * 1000,
  };
  return ManualReviewCase.restore({
    id: overrides.id,
    rentalId: overrides.rentalId,
    severity,
    reason: overrides.reason ?? 'test-review',
    createdAt,
    status: overrides.status ?? ReviewStatus.OPEN,
    assignedTo: null,
    resolvedBy: null,
    resolvedAt: null,
    resolution: null,
    version: 0,
    freezeTargets: [{ entityType: 'Rental', entityId: overrides.rentalId }],
    slaDeadline: new Date(createdAt.getTime() + slaOffsetMs[severity]),
  });
}

export function makeInsuranceClaim(
  overrides: {
    id: string;
    rentalId: string;
    watchId: string;
    filedAt: string;
    status?: InsuranceClaimStatus;
    policyId?: string;
    claimAmount?: number;
    reason?: string;
  },
): InsuranceClaim {
  return InsuranceClaim.restore({
    id: overrides.id,
    policyId: overrides.policyId ?? 'policy-1',
    rentalId: overrides.rentalId,
    watchId: overrides.watchId,
    claimAmount: overrides.claimAmount ?? 100,
    reason: overrides.reason ?? 'test-claim',
    filedAt: new Date(overrides.filedAt),
    status: overrides.status ?? InsuranceClaimStatus.FILED,
    reviewedBy: null,
    reviewedAt: null,
    paidOutAt: null,
    payoutAmount: null,
    denialReason: null,
    version: 0,
  });
}

const DEFAULT_ADMIN_ACTOR: Actor = {
  kind: 'user',
  userId: 'admin-1',
  role: MarketplaceRole.ADMIN,
};

export function makeAuditEntry(
  overrides: {
    id: string;
    rentalId: string;
    action: string;
    timestamp: string;
    actor?: Actor;
    entityType?: string;
    outcome?: 'success' | 'blocked' | 'error';
    beforeState?: string | null;
    afterState?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    correlationId?: string | null;
    externalRef?: string | null;
  },
): AuditEntry {
  return {
    id: overrides.id,
    timestamp: new Date(overrides.timestamp),
    actor: overrides.actor ?? DEFAULT_ADMIN_ACTOR,
    entityType: overrides.entityType ?? 'Rental',
    entityId: overrides.rentalId,
    action: overrides.action,
    outcome: overrides.outcome ?? 'success',
    beforeState: overrides.beforeState ?? null,
    afterState: overrides.afterState ?? null,
    errorCode: overrides.errorCode ?? null,
    errorMessage: overrides.errorMessage ?? null,
    correlationId: overrides.correlationId ?? null,
    externalRef: overrides.externalRef ?? null,
  };
}
