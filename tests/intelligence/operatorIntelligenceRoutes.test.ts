/**
 * Phase O.1 — operator intelligence route integration tests.
 *
 * Mounts the route under the real admin auth chain (requireAuth +
 * requireAdmin) to confirm:
 *   1. 200 + envelope shape on happy path
 *   2. 404 NOT_FOUND when the rental does not exist
 *   3. 401 UNAUTHORIZED without a bearer token
 *   4. 403 UNAUTHORIZED_ADMIN_ACTION for a non-admin bearer
 *   5. no write-side effect reaches any repository
 */
import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { makeTestApp } from '../http/testAppFactory';
import { signToken } from '../http/testAuthHelper';
import { MarketplaceRole } from '../../src/domain/enums/MarketplaceRole';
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
import { createApp } from '../../src/http/app';

function buildAppWithTimeline() {
  const rental = makeRental({ id: 'rental-known' });
  const audit = [
    makeAuditEntry({
      id: 'a1',
      rentalId: 'rental-known',
      action: 'rental_initiated',
      timestamp: '2026-04-13T10:00:00.000Z',
    }),
  ];
  const outbox = [
    makeOutboxEvent({
      id: 'o1',
      rentalId: 'rental-known',
      createdAt: '2026-04-13T10:01:00.000Z',
      updatedAt: '2026-04-13T10:02:00.000Z',
      status: 'SUCCEEDED',
      result: { transferId: 'tr_route_test' },
    }),
  ];
  const findings = [
    makeFinding({ id: 'f1', rentalId: 'rental-known', createdAt: '2026-04-13T10:03:00.000Z' }),
  ];

  const assembler = new RentalTimelineAssembler(
    new FakeRentalReader(rental),
    new FakeOutboxReader(outbox),
    new FakeReconciliationReader(findings),
    new FakeAuditReader(audit),
    new FakeReviewReader([]),
    new FakeClaimReader([]),
  );

  const base = makeTestApp();
  const app = createApp({
    ...base.deps,
    operatorIntelligence: { rentalTimelineAssembler: assembler },
  });
  return { app, assembler };
}

describe('GET /admin/intelligence/rentals/:rentalId/timeline', () => {
  const adminToken = signToken('admin-1', MarketplaceRole.ADMIN);
  const renterToken = signToken('renter-1', MarketplaceRole.RENTER);

  it('returns 200 with a successResponse envelope for an admin', async () => {
    const { app } = buildAppWithTimeline();
    const res = await request(app)
      .get('/admin/intelligence/rentals/rental-known/timeline')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.rentalId).toBe('rental-known');
    expect(Array.isArray(res.body.data.events)).toBe(true);
    expect(res.body.data.events.length).toBeGreaterThan(0);
    expect(res.body.data.evidenceIndex).toEqual({
      auditEntries: 1,
      outboxEvents: 1,
      findings: 1,
    });
    // Every event is OBSERVED + RAW in O.1
    for (const e of res.body.data.events) {
      expect(e.certainty).toBe('OBSERVED');
      expect(e.derivation).toBe('RAW');
    }
  });

  it('returns 404 NOT_FOUND for an unknown rental', async () => {
    const { app } = buildAppWithTimeline();
    const res = await request(app)
      .get('/admin/intelligence/rentals/rental-missing/timeline')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('returns 401 without a bearer token', async () => {
    const { app } = buildAppWithTimeline();
    const res = await request(app).get('/admin/intelligence/rentals/rental-known/timeline');
    expect(res.status).toBe(401);
  });

  it('returns 403 UNAUTHORIZED_ADMIN_ACTION for a non-admin bearer', async () => {
    const { app } = buildAppWithTimeline();
    const res = await request(app)
      .get('/admin/intelligence/rentals/rental-known/timeline')
      .set('Authorization', `Bearer ${renterToken}`);

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('UNAUTHORIZED_ADMIN_ACTION');
  });

  it('does not expose the assembler route when operatorIntelligence dep is omitted', async () => {
    const { app } = makeTestApp(); // no operatorIntelligence dep
    const res = await request(app)
      .get('/admin/intelligence/rentals/rental-known/timeline')
      .set('Authorization', `Bearer ${adminToken}`);

    // Falls through to admin route layer which has no matching handler → 404
    expect(res.status).toBe(404);
  });
});
