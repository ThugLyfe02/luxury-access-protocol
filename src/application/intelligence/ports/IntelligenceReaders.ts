/**
 * Narrowed read-only ports for the operator intelligence layer (Phase O.1).
 *
 * These interfaces expose ONLY the read methods the intelligence layer
 * needs. They are deliberately narrower than the full repository / log
 * interfaces, so that mutation methods are not in scope for anything
 * constructed under `src/application/intelligence/`.
 *
 * Mutation is therefore a compile error, not a convention. Production
 * repository implementations (e.g., InMemoryRentalRepository,
 * PostgresOutboxRepository, AuditLog) already satisfy these types
 * structurally — no new implementations are required.
 */
import { Rental } from '../../../domain/entities/Rental';
import { OutboxEvent } from '../../../domain/entities/OutboxEvent';
import { ReconciliationFinding } from '../../../domain/entities/ReconciliationFinding';
import { AuditEntry } from '../../audit/AuditEntry';

export interface RentalReader {
  findById(id: string): Promise<Rental | null>;
}

export interface OutboxReader {
  findByAggregate(aggregateType: 'Rental', aggregateId: string): Promise<OutboxEvent[]>;
}

export interface ReconciliationReader {
  findByAggregate(aggregateType: 'Rental', aggregateId: string): Promise<ReconciliationFinding[]>;
}

export interface AuditReader {
  /**
   * Read-only snapshot of currently-known audit entries.
   * Matches the existing `AuditLog.entries()` contract.
   */
  entries(): ReadonlyArray<AuditEntry>;
}
