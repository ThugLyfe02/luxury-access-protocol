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
import { OutboxEvent, OutboxEventStatus, OutboxEventTopic } from '../../../src/domain/entities/OutboxEvent';
import { ReconciliationFinding } from '../../../src/domain/entities/ReconciliationFinding';
import { Rental } from '../../../src/domain/entities/Rental';
import { DriftType } from '../../../src/domain/enums/DriftType';
import { MarketplaceRole } from '../../../src/domain/enums/MarketplaceRole';
import { ReconciliationSeverity } from '../../../src/domain/enums/ReconciliationSeverity';
import { ReconciliationStatus } from '../../../src/domain/enums/ReconciliationStatus';
import {
  AuditReader,
  OutboxReader,
  ReconciliationReader,
  RentalReader,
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
