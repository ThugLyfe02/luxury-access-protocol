# luxury-access-protocol

Institutional-grade backend for a regulated luxury watch rental marketplace.

**Status: Feature-complete core rental lifecycle with known limitations documented below.** See [RECONSTRUCTION_LEDGER.md](./RECONSTRUCTION_LEDGER.md) for detailed phase history and [docs/SAFETY_SPEC.md](./docs/SAFETY_SPEC.md) for formal safety guarantees.

---

## What this is

A domain-driven TypeScript backend for a marketplace where renters pay to access luxury watches owned by others. The platform facilitates the transaction but **never holds rental principal**. All fund movement goes through Stripe Connect (separate charges and transfers model).

The system includes:
- Full rental lifecycle management with a guarded escrow state machine
- External payment provider integration via an **outbox pattern** for durable side effects
- Webhook ingestion with signature verification, deduplication, and FSM-guarded processing
- Periodic **reconciliation** of internal state against Stripe, with conservative auto-repair and human escalation
- Crash-window transfer truth recovery
- JWT-based authentication and role-based authorization
- HTTP API layer (Express) with rate limiting, idempotency, and structured error handling
- Resilience primitives: circuit breaker, retry with backoff, concurrency limiter, health monitor
- Observability: structured logging, metrics registry, SLO evaluator, distributed tracing context
- Distributed worker coordination via lease-based single-writer guarantees

## What this is not

- Not a wallet, ledger, or custodial system. The platform does not hold, warehouse, or move user funds.
- Not a customer-facing UI.
- Not a full accounting system. Fund movement is tracked through provider state and rental escrow status only.

---

## Architecture

### Layers

```
src/
├── domain/                # Business rules. No external dependencies.
│   ├── entities/          # Stateful objects with constructor validation and guarded transitions.
│   ├── enums/             # String enums. No logic.
│   ├── errors/            # DomainError, ProviderError, ErrorCodes.
│   ├── interfaces/        # Port definitions (repositories, PaymentProvider).
│   ├── invariants/        # Runtime transfer-truth invariant guards.
│   ├── reconciliation/    # Drift detection, snapshot types, repair policy.
│   └── services/          # Stateless domain services (compliance, risk, tier, economics, etc.).
│
├── application/           # Orchestration. Calls domain services and entities. Thin.
│   ├── audit/             # AuditLog, AuditSink interfaces.
│   ├── auth/              # Actor type, AuthorizationGuard.
│   ├── payments/          # PaymentProviderEvent type.
│   └── services/          # Application services (see Entry Points below).
│
├── auth/                  # JWT token service and middleware.
│   ├── JwtTokenService.ts
│   ├── AuthConfig.ts
│   └── middleware/        # requireAuth, requireInternalAccess.
│
├── http/                  # Express HTTP layer.
│   ├── app.ts             # Composition of routes and middleware.
│   ├── routes/            # Route factories (rental, owner, admin, webhook, observability, etc.).
│   ├── middleware/        # errorHandler, requestId, requestLogger, rateLimitMiddleware, requireAdmin.
│   ├── dto/               # Request/response type validation helpers.
│   ├── idempotency/       # In-memory and Postgres idempotency stores.
│   ├── presenters/        # Rental response presenter.
│   └── webhookController.ts  # Stripe signature verification + event dispatch.
│
├── infrastructure/        # Adapter implementations.
│   ├── payments/          # StripePaymentProvider, StripeWebhookHandler, stripeConfig.
│   ├── repositories/      # InMemory* and Postgres* implementations for all domain repositories.
│   ├── outbox/            # OutboxWorker, OutboxDispatcher, ProviderCommandHandlers, FailureClassifier.
│   ├── reconciliation/    # ReconciliationWorker, StripeProviderSnapshotAdapter, StubProviderSnapshotAdapter.
│   ├── resilience/        # CircuitBreaker, RetryPolicy, RateLimiter, HealthMonitor, StructuredLogger, etc.
│   ├── coordination/      # DistributedLeaseManager, WorkerRegistry, WorkerIdentity.
│   ├── db/                # PostgresClient, connection pool, migration runner.
│   ├── persistence/       # PostgresIdempotencyStore, PostgresWebhookEventStore.
│   ├── audit/             # InMemoryAuditSink.
│   └── config/            # assertEnv helper.
│
├── observability/         # Metrics, SLOs, tracing, diagnostics.
│   ├── collectors/        # SystemMetricsCollector, WorkerMetricsCollector, ReconciliationMetricsCollector.
│   ├── diagnostics/       # SystemDiagnosticsService, IncidentSnapshotBuilder.
│   ├── logging/           # ObservabilityLogger.
│   ├── metrics/           # Counter, Gauge, Histogram, MetricsRegistry.
│   ├── slos/              # SLODefinitions, SLOEvaluator.
│   └── tracing/           # Correlation, RequestContext.
│
└── server.ts              # Composition root. Wires all dependencies and starts the server.
```

### Dependency direction

`infrastructure → application → domain`

Domain has zero imports from application or infrastructure. Application imports from domain only. Infrastructure implements domain interfaces.

### Entry points

**Application services:**

**`InitiateRentalService.execute()`** — Creates a rental. Gate sequence:
1. Anti-custody firewall (RegulatoryGuardrails)
2. Geographic containment (CompliancePolicy)
3. KYC verification (RiskPolicy)
4. Core risk policy: self-rental, high-risk, verification, role ceiling (RiskPolicy)
5. Insurance coverage for high-value watches (RiskPolicy)
6. Tier-based value ceiling (TierEngine)
7. Unit economics viability (UnitEconomicsGuard)
8. Risk analysis with signal collection (RiskAnalyzer)
9. Rental entity creation + persistence
10. Outbox event enqueued for checkout session creation
11. Transition to AWAITING_EXTERNAL_PAYMENT

**`MarketplacePaymentService`** — Handles post-initiation lifecycle:
- `handlePaymentAuthorized(rental)` — External authorization event
- `handlePaymentCaptured(rental)` — External capture event
- `handlePaymentRefunded(rental)` — External refund event
- `handleDisputeOpened(rental)` — Dispute freeze
- `handleDisputeResolved(rental)` — Dispute resolution, restores to CAPTURED
- `confirmReturn(rental)` — Physical return confirmation
- `releaseToOwner(params)` — Enqueues transfer to owner's connected account (6 hard gates)

**`ReconciliationEngine`** — Periodic full sweep:
- Compares internal state against Stripe snapshot
- Detects 12 drift types; auto-repairs 2; freezes or opens review for the rest
- Recovers crash-window transfer truth from outbox evidence

**HTTP routes (all require JWT auth except health and webhooks):**

| Method | Route | Description |
|---|---|---|
| POST | `/rentals` | Initiate rental |
| GET | `/rentals/:id` | Get rental status |
| POST | `/rentals/:id/confirm-return` | Confirm physical return |
| POST | `/rentals/:id/release` | Release funds to owner |
| POST | `/owners/connected-account` | Create Stripe connected account |
| POST | `/owners/onboarding-link` | Create onboarding link |
| POST | `/webhooks/stripe` | Stripe webhook ingestion |
| GET | `/health` | Liveness check |
| GET | `/ready` | Readiness check |
| GET | `/admin/...` | Admin inspection, repair, reconciliation, outbox, transfer diagnostics |

### Rental state machine

```
NOT_STARTED
  → AWAITING_EXTERNAL_PAYMENT
    → EXTERNAL_PAYMENT_AUTHORIZED
      → EXTERNAL_PAYMENT_CAPTURED
        → FUNDS_RELEASED_TO_OWNER (terminal)
        → DISPUTED
        → REFUNDED (terminal)
      → REFUNDED (terminal)
      → DISPUTED
    → REFUNDED (terminal)

DISPUTED
  → EXTERNAL_PAYMENT_CAPTURED (dispute resolution recovery)
  → REFUNDED (terminal)
```

### Release gates

Fund release requires ALL of:
1. escrowStatus === EXTERNAL_PAYMENT_CAPTURED
2. returnConfirmed === true
3. disputeOpen === false
4. No blocking manual review cases (HIGH/CRITICAL unresolved)
5. Valid owner connected account ID
6. Positive finite share amount

Gates are enforced at both the entity level (`Rental.releaseFunds()`) and the service level (`releaseToOwner()`).

---

## Non-custody constraint

The platform must never hold rental principal. This is enforced by:
- **RegulatoryGuardrails**: Scans operation names and context for 13 forbidden custody keywords at runtime.
- **PaymentProvider interface**: Models Stripe Connect operations only (createCheckoutSession, authorizePayment, capturePayment, refundPayment, transferToConnectedAccount). No internal fund movement methods exist.

---

## Persistence

Two persistence backends are available, selected at startup via `DATABASE_URL`:

| Backend | When used | Notes |
|---|---|---|
| **InMemory** | `DATABASE_URL` not set | Suitable for tests and local dev. All state lost on restart. |
| **Postgres** | `DATABASE_URL` set | Full durability. Requires schema migration (`runMigration()`). |

All domain repositories have both InMemory and Postgres implementations. Migrations are run automatically at server startup.

---

## Auth

JWT-based authentication using HS256. Tokens carry `sub` (userId), `role` (MarketplaceRole), and optional `email` and `jti` claims. Issuer, audience, and expiry are all verified.

Route security classification:
1. **PUBLIC**: `GET /health`, `GET /ready` — no auth
2. **WEBHOOK-SIGNED**: `POST /webhooks/stripe` — Stripe HMAC signature, no bearer auth
3. **AUTHENTICATED**: rental and owner routes — bearer JWT required
4. **ADMIN**: `/admin/*` routes — bearer JWT + ADMIN role required

---

## Known limitations

| # | Limitation | Impact |
|---|---|---|
| 1 | ChainOfCustody / ConditionReport not wired into release gates | Physical custody chain not enforced at payout |
| 2 | KYC / insurance not rechecked at release | Checked at initiation only; expiry mid-rental is undetected |
| 3 | TierEngine.computeTier() not called | Tier is caller-provided; server trusts the request body |
| 4 | No internal accounting ledger | Fund movement tracked only through provider state + rental escrow; ledger error codes exist in ErrorCodes.ts but no ledger entity is implemented |
| 5 | Reconciliation sweep is periodic (5 min), not real-time | Up to 5-minute window for crash-window truth convergence |

For the full safety analysis, known assumptions, and change-risk warnings see [docs/SAFETY_SPEC.md](./docs/SAFETY_SPEC.md).

---

## Build

```sh
npm install
npm run typecheck
npm test
```

To run the server locally (in-memory mode, no database required):

```sh
JWT_SECRET=dev-secret JWT_ISSUER=dev JWT_AUDIENCE=dev STRIPE_SECRET_KEY=sk_test_... STRIPE_WEBHOOK_SECRET=whsec_... npx tsx src/server.ts
```

Requires Node.js 18+ and TypeScript 5.4+.

---

## Reconstruction progress

See [RECONSTRUCTION_LEDGER.md](./RECONSTRUCTION_LEDGER.md) for:
- Phase-by-phase build history
- Files created/modified per phase
- Resolved and remaining structural gaps
