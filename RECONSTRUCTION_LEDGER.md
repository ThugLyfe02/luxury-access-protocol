# Reconstruction Ledger

Canonical record of what was built, when, and in what state.

This document is the source of truth for reconstruction progress.
If the code and this document disagree, investigate before trusting either.

---

## Phase R1 — Error Primitives

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/domain/errors/DomainError.ts` |
| Created | `src/domain/errors/ErrorCodes.ts` |

**Notes:**
- DomainError extends Error with `code` field and prototype fix.
- ErrorCodes.ts defines 42-code `DomainErrorCode` union type, ReadonlySet backing, and `isDomainErrorCode` type guard.
- Neither `DomainErrorCode` nor `isDomainErrorCode` is imported anywhere. All DomainError instances use raw string literals. This is a known gap.

---

## Phase 1 — Minimum Viable Domain Foundation

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/domain/enums/EscrowStatus.ts` |
| Created | `src/domain/enums/MarketplaceRole.ts` |
| Created | `src/domain/enums/VerificationStatus.ts` |
| Created | `src/domain/entities/User.ts` |
| Created | `src/domain/entities/Watch.ts` |
| Created | `src/domain/entities/Rental.ts` |
| Created | `src/domain/interfaces/PaymentProvider.ts` |
| Created | `src/infrastructure/payments/StripePaymentProvider.ts` |
| Created | `src/application/services/InitiateRentalService.ts` |

**Notes:**
- StripePaymentProvider is a stub. Every method throws `Error('Not implemented')`.
- InitiateRentalService was a thin orchestrator at this point, later modified in subsequent phases.

---

## Phase 2 — Risk/Compliance Enforcement

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/domain/enums/City.ts` |
| Created | `src/domain/services/RegulatoryGuardrails.ts` |
| Created | `src/domain/services/CompliancePolicy.ts` |
| Created | `src/domain/services/RiskPolicy.ts` |
| Created | `src/domain/services/UnitEconomicsGuard.ts` |
| Modified | `src/application/services/InitiateRentalService.ts` |

**Notes:**
- RegulatoryGuardrails scans operation names and context for 13 forbidden custody keywords.
- CompliancePolicy enforces NYC-only geographic containment.
- RiskPolicy enforces self-rental block, high-risk block, verification allowlist, role ceiling.
- UnitEconomicsGuard enforces margin floor with processing fees and loss buffer.

---

## Phase 2.1 — Hardening Pass

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Modified | `src/domain/services/RegulatoryGuardrails.ts` |
| Modified | `src/domain/services/CompliancePolicy.ts` |
| Modified | `src/domain/services/RiskPolicy.ts` |
| Modified | `src/domain/services/UnitEconomicsGuard.ts` |
| Modified | `src/application/services/InitiateRentalService.ts` |

**Notes:**
- Fixed: CompliancePolicy was defined but not called from InitiateRentalService.
- Fixed: Watch verification changed from denylist to explicit allowlist.
- Fixed: RegulatoryGuardrails JSON.stringify wrapped in try/catch.
- Fixed: UnitEconomicsGuard rejects NaN/Infinity/negative input.

---

## Phase: Core Domain Hardening

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/domain/enums/RenterTier.ts` |
| Modified | `src/domain/entities/Rental.ts` |
| Modified | `src/domain/interfaces/PaymentProvider.ts` |
| Modified | `src/infrastructure/payments/StripePaymentProvider.ts` |

**Notes:**
- Added `releaseFunds()` preconditions: returnConfirmed + !disputeOpen.
- Added `confirmReturn()`, `markDisputed()`, `resolveDispute()` to Rental.
- Added `transferToConnectedAccount` to PaymentProvider interface.
- RenterTier enum added (BRONZE through BLACK).

---

## Phase: Operational Risk Backbone

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/domain/enums/KycStatus.ts` |
| Created | `src/domain/enums/CustodyEventType.ts` |
| Created | `src/domain/enums/InsurancePolicyStatus.ts` |
| Created | `src/domain/enums/ReviewSeverity.ts` |
| Created | `src/domain/entities/KycProfile.ts` |
| Created | `src/domain/entities/CustodyEvent.ts` |
| Created | `src/domain/entities/ChainOfCustody.ts` |
| Created | `src/domain/entities/ConditionReport.ts` |
| Created | `src/domain/entities/InsurancePolicy.ts` |
| Created | `src/domain/entities/ManualReviewCase.ts` |
| Created | `src/domain/interfaces/KycRepository.ts` |
| Created | `src/domain/interfaces/InsuranceRepository.ts` |
| Created | `src/domain/interfaces/ReviewRepository.ts` |
| Created | `src/domain/services/RiskAnalyzer.ts` |
| Created | `src/domain/services/TierEngine.ts` |
| Modified | `src/domain/services/RiskPolicy.ts` |

**Notes:**
- KycProfile has FSM with PEP/sanctions flags.
- ChainOfCustody is append-only chronological log.
- ConditionReport has self-approval guard for high-value watches.
- InsurancePolicy has coverage/deductible/premium with active check.
- ManualReviewCase has severity-based blocking.
- RiskAnalyzer produces 7 signals, creates review cases.
- TierEngine computes tier from thresholds and enforces value ceilings.
- RiskPolicy gained `ensureKycVerified` and `ensureInsuranceActive` methods.

---

## Phase: Application Orchestration Wiring

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/application/services/MarketplacePaymentService.ts` |
| Modified | `src/application/services/InitiateRentalService.ts` |

**Notes:**
- MarketplacePaymentService handles external payment events: authorized, captured, refunded, dispute open/resolve, return confirmation, release to owner.
- releaseToOwner has 6 hard gates: captured state, return confirmed, no dispute, no blocking reviews, valid connected account, positive amount.
- InitiateRentalService updated with full gate sequence: regulatory → compliance → KYC → risk policy → insurance → tier → economics → risk analysis.
- Critical risk signals block rental creation.

---

## Phase: Adversarial Audit (initial)

**Status:** Complete (read-only)

No files modified. Findings documented below and in subsequent phases.

---

## Phase: Persistence Layer

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/domain/interfaces/RentalRepository.ts` |
| Created | `src/domain/interfaces/UserRepository.ts` |
| Created | `src/domain/interfaces/WatchRepository.ts` |
| Created | `src/domain/interfaces/ManualReviewRepository.ts` |
| Created | `src/domain/interfaces/OutboxRepository.ts` |
| Created | `src/domain/interfaces/ReconciliationRepository.ts` |
| Created | `src/domain/interfaces/AuditLogRepository.ts` |
| Created | `src/domain/interfaces/FreezeRepository.ts` |
| Created | `src/domain/interfaces/ClaimRepository.ts` |
| Created | `src/infrastructure/repositories/InMemory*.ts` (all repositories) |
| Created | `src/infrastructure/repositories/Postgres*.ts` (all repositories) |
| Created | `src/infrastructure/db/PostgresClient.ts` |
| Created | `src/infrastructure/db/connection.ts` |
| Created | `src/infrastructure/db/migrate.ts` |
| Created | `src/infrastructure/db/transaction.ts` |
| Created | `src/infrastructure/persistence/PostgresIdempotencyStore.ts` |
| Created | `src/infrastructure/persistence/PostgresWebhookEventStore.ts` |

**Notes:**
- All repositories have both InMemory and Postgres implementations.
- Postgres implementations use version-based optimistic concurrency (OCC) on `save()`.
- At-most-one-active-rental-per-watch enforced by partial unique index and application guard.
- Migrations are run idempotently at startup via `runMigration()`.
- Backend selected at startup: `DATABASE_URL` present → Postgres; absent → InMemory.

---

## Phase: Outbox Pattern

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/domain/entities/OutboxEvent.ts` |
| Created | `src/domain/services/OutboxEventFactory.ts` |
| Created | `src/infrastructure/outbox/OutboxWorker.ts` |
| Created | `src/infrastructure/outbox/OutboxDispatcher.ts` |
| Created | `src/infrastructure/outbox/ProviderCommandHandlers.ts` |
| Created | `src/infrastructure/outbox/FailureClassifier.ts` |
| Created | `src/application/services/OutboxDiagnosticsService.ts` |
| Created | `src/application/services/OutboxTransferDiagnosticsService.ts` |
| Modified | `src/application/services/InitiateRentalService.ts` |
| Modified | `src/application/services/MarketplacePaymentService.ts` |

**Notes:**
- All provider calls (checkout, capture, refund, transfer, account creation) go through the outbox.
- Outbox events carry deterministic dedup keys to prevent duplicate provider calls.
- SUCCEEDED outbox events cannot be deleted (TransferInvariantViolation guard).
- OutboxWorker polls for PENDING events, dispatches to topic handlers, marks succeeded/failed.
- Dead-letter escalation for exhausted retry events.
- FailureClassifier categorizes failures as RETRYABLE, FATAL, or AMBIGUOUS.
- OutboxTransferDiagnosticsService provides stuck-transfer detection and recovery classification.

---

## Phase: Reconciliation Engine

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/domain/enums/DriftType.ts` |
| Created | `src/domain/enums/ReconciliationSeverity.ts` |
| Created | `src/domain/enums/ReconciliationStatus.ts` |
| Created | `src/domain/entities/ReconciliationFinding.ts` |
| Created | `src/domain/entities/ReconciliationRun.ts` |
| Created | `src/domain/entities/AuditLogEntry.ts` |
| Created | `src/domain/entities/SystemFreeze.ts` |
| Created | `src/domain/services/DriftTaxonomy.ts` |
| Created | `src/domain/services/FreezePolicy.ts` |
| Created | `src/domain/services/ReviewFreezePolicy.ts` |
| Created | `src/domain/services/ManualReviewPolicy.ts` |
| Created | `src/domain/reconciliation/DriftDetector.ts` |
| Created | `src/domain/reconciliation/InternalSnapshot.ts` |
| Created | `src/domain/reconciliation/ProviderSnapshot.ts` |
| Created | `src/domain/reconciliation/RepairPolicy.ts` |
| Created | `src/domain/invariants/TransferTruthInvariants.ts` |
| Created | `src/application/services/ReconciliationEngine.ts` |
| Created | `src/application/services/RepairExecutor.ts` |
| Created | `src/infrastructure/reconciliation/ReconciliationWorker.ts` |
| Created | `src/infrastructure/reconciliation/StripeProviderSnapshotAdapter.ts` |
| Created | `src/infrastructure/reconciliation/StubProviderSnapshotAdapter.ts` |

**Notes:**
- ReconciliationEngine performs full sweep: compares all rentals against Stripe snapshot.
- Classifies 12 drift types; auto-repairs 2 (monotonic forward-only); freezes or opens review for the rest.
- Crash-window transfer truth recovery: if `externalTransferId` is null, recovers from SUCCEEDED outbox event.
- `TransferTruthInvariants` enforces: no synthetic IDs, no silent precedence conflict, event collection completeness.
- ReconciliationWorker runs every 5 minutes; protected by distributed lease (one worker per cluster).

---

## Phase: HTTP Layer

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/http/app.ts` |
| Created | `src/http/rentalController.ts` |
| Created | `src/http/webhookController.ts` |
| Created | `src/http/routes/rentalRoutes.ts` |
| Created | `src/http/routes/ownerRoutes.ts` |
| Created | `src/http/routes/adminRoutes.ts` |
| Created | `src/http/routes/outboxAdminRoutes.ts` |
| Created | `src/http/routes/reconciliationAdminRoutes.ts` |
| Created | `src/http/routes/resilienceAdminRoutes.ts` |
| Created | `src/http/routes/observabilityRoutes.ts` |
| Created | `src/http/routes/transferDiagnosticsRoutes.ts` |
| Created | `src/http/routes/webhookRoutes.ts` |
| Created | `src/http/routes/healthRoutes.ts` |
| Created | `src/http/middleware/errorHandler.ts` |
| Created | `src/http/middleware/requestId.ts` |
| Created | `src/http/middleware/requestLogger.ts` |
| Created | `src/http/middleware/rateLimitMiddleware.ts` |
| Created | `src/http/middleware/requireAdmin.ts` |
| Created | `src/http/dto/response.ts` |
| Created | `src/http/dto/validate.ts` |
| Created | `src/http/errorMapper.ts` |
| Created | `src/http/errors/mapDomainErrorToHttp.ts` |
| Created | `src/http/idempotency/IdempotencyStore.ts` |
| Created | `src/http/presenters/presentRental.ts` |
| Created | `src/http/validation.ts` |

**Notes:**
- Express-based HTTP server with dependency-injected route factories.
- Stripe webhook ingestion: raw body parsing before JSON middleware, HMAC signature verification.
- Webhook event deduplication via `ProcessedWebhookEventStore`.
- Idempotency support on rental creation (client-supplied idempotency key).
- Central error handler maps DomainError codes to HTTP status codes.
- Request ID assigned to every request and propagated through logs.

---

## Phase: Auth

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/auth/JwtTokenService.ts` |
| Created | `src/auth/AuthConfig.ts` |
| Created | `src/auth/types/AuthenticatedActor.ts` |
| Created | `src/auth/middleware/requireAuth.ts` |
| Created | `src/auth/middleware/requireInternalAccess.ts` |
| Created | `src/application/auth/Actor.ts` |
| Created | `src/application/auth/AuthorizationGuard.ts` |

**Notes:**
- JWT HS256, fixed algorithm — never inferred from token header.
- Issuer, audience, expiry, sub, and role claims all validated on verify.
- `verify()` returns null on any failure — never throws.
- Role-based authorization: ADMIN role required for `/admin/*` routes.
- `AuthorizationGuard` provides assertion helpers for application-layer authz checks.

---

## Phase: Resilience Infrastructure

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/infrastructure/resilience/CircuitBreaker.ts` |
| Created | `src/infrastructure/resilience/RetryPolicy.ts` |
| Created | `src/infrastructure/resilience/RateLimiter.ts` |
| Created | `src/infrastructure/resilience/ConcurrencyLimiter.ts` |
| Created | `src/infrastructure/resilience/Timeout.ts` |
| Created | `src/infrastructure/resilience/HealthMonitor.ts` |
| Created | `src/infrastructure/resilience/StructuredLogger.ts` |
| Created | `src/infrastructure/resilience/FailureClassification.ts` |
| Created | `src/infrastructure/resilience/ResilienceConfig.ts` |
| Created | `src/infrastructure/coordination/DistributedLeaseManager.ts` |
| Created | `src/infrastructure/coordination/WorkerRegistry.ts` |
| Created | `src/infrastructure/coordination/WorkerIdentity.ts` |
| Created | `src/infrastructure/coordination/PostgresRateLimiterAdapter.ts` |

**Notes:**
- CircuitBreaker: CLOSED → OPEN → HALF_OPEN states with configurable thresholds.
- RetryPolicy: exponential backoff with jitter, configurable max attempts.
- RateLimiter: in-memory and Postgres-backed sliding-window adapters.
- HealthMonitor: HEALTHY / DEGRADED / NOT_READY states based on configurable signal thresholds (stuck transfers, outbox backlog, critical findings).
- DistributedLeaseManager: cluster-wide exclusive lease for reconciliation worker (prevents concurrent sweeps).
- WorkerRegistry: tracks worker health, last heartbeat, and in-progress count.
- StructuredLogger: JSON log sink with request correlation.

---

## Phase: Observability

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/observability/metrics/Counter.ts` |
| Created | `src/observability/metrics/Gauge.ts` |
| Created | `src/observability/metrics/Histogram.ts` |
| Created | `src/observability/metrics/MetricTypes.ts` |
| Created | `src/observability/metrics/MetricsRegistry.ts` |
| Created | `src/observability/collectors/SystemMetricsCollector.ts` |
| Created | `src/observability/collectors/WorkerMetricsCollector.ts` |
| Created | `src/observability/collectors/ReconciliationMetricsCollector.ts` |
| Created | `src/observability/slos/SLODefinitions.ts` |
| Created | `src/observability/slos/SLOEvaluator.ts` |
| Created | `src/observability/diagnostics/SystemDiagnosticsService.ts` |
| Created | `src/observability/diagnostics/IncidentSnapshotBuilder.ts` |
| Created | `src/observability/tracing/Correlation.ts` |
| Created | `src/observability/tracing/RequestContext.ts` |
| Created | `src/observability/logging/ObservabilityLogger.ts` |

**Notes:**
- MetricsRegistry: in-process registry for counters, gauges, and histograms.
- SLOEvaluator: evaluates configured SLOs against current metric values.
- SystemDiagnosticsService: read-only diagnostics view (structurally enforced, no mutation).
- IncidentSnapshotBuilder: assembles audit trail + outbox events + findings for a rental for incident forensics.
- Distributed tracing: correlation ID propagated through RequestContext.
- Collectors: system, worker, and reconciliation metric collection.

---

## Phase: Admin Services

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/application/services/AdminControlService.ts` |
| Created | `src/application/services/AdminClaimService.ts` |
| Created | `src/application/services/AdminAuditQueryService.ts` |
| Created | `src/application/services/AdminExposureQueryService.ts` |
| Created | `src/application/services/AdminRentalInspectionService.ts` |
| Created | `src/application/services/ExposureSnapshotService.ts` |
| Created | `src/application/services/ManualReviewEngine.ts` |
| Created | `src/domain/services/PlatformExposureEngine.ts` |
| Created | `src/domain/services/InsuranceGatePolicy.ts` |
| Created | `src/domain/entities/InsuranceClaim.ts` |
| Created | `src/domain/enums/InsuranceClaimStatus.ts` |
| Created | `src/application/audit/AuditLog.ts` |
| Created | `src/application/audit/AuditEntry.ts` |
| Created | `src/application/audit/AuditSink.ts` |
| Created | `src/application/payments/PaymentProviderEvent.ts` |
| Created | `src/infrastructure/audit/InMemoryAuditSink.ts` |

**Notes:**
- AdminControlService: system freeze/unfreeze, manual rental state overrides.
- ManualReviewEngine: load, acknowledge, and resolve manual review cases.
- PlatformExposureEngine: tracks aggregate watch value at risk across open rentals.
- AuditLog: structured audit trail for all state-changing operations.
- InsuranceClaim entity and lifecycle added alongside InsurancePolicy.

---

## Phase: Composition Root and Server

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/server.ts` |
| Created | `src/infrastructure/config/assertEnv.ts` |
| Created | `src/infrastructure/payments/stripeConfig.ts` |
| Created | `src/auth/AuthConfig.ts` (load helper) |

**Notes:**
- `server.ts` is the full composition root: all dependencies wired via explicit constructor injection.
- No service locator, no DI container.
- Selects InMemory or Postgres backends based on `DATABASE_URL` environment variable.
- Runs schema migrations at startup if using Postgres.
- Starts OutboxWorker and ReconciliationWorker as background loops.
- Handles graceful shutdown (SIGTERM/SIGINT): stops workers, closes DB pool.

---

## Phase: Demo and Seed

**Status:** Complete
**Compile:** Pass

| Action | File |
|---|---|
| Created | `src/demo/scenarios.ts` |
| Created | `src/demo/seedFactory.ts` |

**Notes:**
- `npm run demo` runs a scripted walkthrough of the full rental lifecycle in-process.
- SeedFactory provides entity builders for test and demo use.

---

## Phase: Adversarial Audit N.3–N.9

**Status:** Complete
**Compile:** Pass

Test files added under `tests/adversarial/`:

| Test File | Coverage |
|---|---|
| `outboxRecoveryCorrectness.test.ts` | 23 tests — outbox edge cases, failure modes, retry behavior |
| `transferBackfillCompletion.test.ts` | 13 tests — crash-window transfer truth recovery |
| `retentionAndDiscoverability.test.ts` | 7 tests — SUCCEEDED event retention guarantees |
| `transferDiagnosticsObservability.test.ts` | 14 tests — stuck transfer detection and classification |
| `invariantEnforcement.test.ts` | 21 tests — transfer truth invariants, change-resistance guards |
| `crashWindowTransferTruth.test.ts` | Crash-window convergence scenarios |
| `ambiguityConvergence.test.ts` | Ambiguous outcome handling |
| `outboxTransferTruth.test.ts` | Outbox-to-transfer-truth end-to-end |
| `paymentFailedTruth.test.ts` | Payment failure and refund state convergence |
| `releasePayoutAdversarial.test.ts` | Release gate bypass attempts |
| `rentalInitiationAdversarial.test.ts` | Initiation gate bypass attempts |
| `repositoryContractConsistency.test.ts` | Repository contract consistency |
| `restartVolatility.test.ts` | State survival across simulated restarts |
| `transferTruth.test.ts` | Transfer ID truth precedence |
| `webhookAdversarial.test.ts` | Duplicate and out-of-order webhook handling |
| `authAdversarial.test.ts` | Auth bypass and token forgery attempts |
| `incidentReconstruction.test.ts` | Incident snapshot completeness |

**Notes:**
- 78+ adversarial tests across crash-window recovery, retention, invariants, observability, and auth.
- Full safety spec documented in `docs/SAFETY_SPEC.md`.

---

## Resolved Structural Gaps

The following gaps identified in the initial adversarial audit have been resolved:

| # | Gap | Resolution |
|---|---|---|
| 2 | Dispute resolution dead-end | `resolveDispute()` now transitions `DISPUTED → EXTERNAL_PAYMENT_CAPTURED`. |
| 3 | No persistence | Full InMemory and Postgres repository implementations. |
| 4 | releaseToOwner review gate is caller-controlled | Gate now loads from `ManualReviewRepository`; caller cannot bypass by passing empty array. |
| 5 | Review cases never persisted | `InitiateRentalService` saves review cases via `ManualReviewRepository`. |
| 12 | StripePaymentProvider is a runtime stub | Full Stripe SDK integration with idempotency keys and error classification. |
| 13 | No auth/authz on any entry point | JWT auth on all rental/owner routes; ADMIN role required for admin routes. |
| 20 | No idempotency on payment event handlers | Webhook event dedup via `ProcessedWebhookEventStore` (Stripe event ID). |

---

## Remaining Structural Gaps

| # | Gap | Severity | Impact |
|---|---|---|---|
| 1 | **Rental constructor accepts arbitrary escrowStatus** | Critical | Can construct Rental in CAPTURED/RELEASED state, bypassing entire lifecycle. Mitigated in practice by server composition root which never constructs rentals directly. |
| 6 | **TierEngine.computeTier never called** | High | Tier passed as raw input in request body. Caller can claim any tier. |
| 7 | **ChainOfCustody / ConditionReport not wired** | High | Physical custody chain not enforced at release. |
| 8 | **KYC / insurance not rechecked at release** | High | Checked at initiation only. Expiry mid-rental is undetected. |
| 9 | **Some error codes never thrown** | High | Phantom contracts in ErrorCodes.ts. |
| 16 | **`escrowStatus` field naming contains "escrow"** | Medium | Would trigger own regulatory scan if passed as context value. |
| 17 | **Ledger error codes imply future custody risk** | Medium | 3 ledger codes exist with no consumer. |
| 18 | **Platform exposure caps absent** | Medium | PlatformExposureEngine computes exposure but does not enforce a cap. |
| 19 | **Inventory minimum absent** | Medium | Error code exists, zero enforcement. |

---

## Known Risk Surfaces

| Surface | Risk | Mitigation status |
|---|---|---|
| Direct Rental construction with arbitrary state | State injection | **Partially mitigated** — not possible through HTTP layer; constructing directly bypasses lifecycle |
| Caller-provided tier | Privilege escalation | **Unmitigated** |
| Unbounded outbox event retention | Operational growth | **Safe currently** — SUCCEEDED events needed for crash-window recovery; any future cleanup must prove completion first |
| Ledger error codes | Regulatory signal | **Unmitigated — needs architectural decision** |
