import { Router, Request, Response, NextFunction } from 'express';
import { RentalTimelineResponse } from '../../application/intelligence/TimelineEvent';
import { successResponse, errorResponse } from '../dto/response';

/**
 * Minimal capability surface the route depends on. Declared inline so the
 * route does not import the concrete assembler class — keeps the HTTP
 * layer substitutable under tests and prevents any accidental coupling
 * to mutation-capable constructs.
 */
export interface RentalTimelineReader {
  buildForRental(rentalId: string): Promise<RentalTimelineResponse | null>;
}

export interface OperatorIntelligenceRouteDeps {
  readonly rentalTimelineAssembler: RentalTimelineReader;
}

/**
 * Read-only admin routes for the operator intelligence layer (Phase O.1).
 *
 * Scope: rental-centric timeline only. No mutation. No live provider fetch.
 * Mounted under the existing /admin chain in app.ts, so requireAuth +
 * requireAdmin are inherited unchanged.
 */
export function createOperatorIntelligenceRoutes(
  deps: OperatorIntelligenceRouteDeps,
): Router {
  const router = Router();

  /**
   * GET /admin/intelligence/rentals/:rentalId/timeline
   * Returns a deterministic causal timeline for a single rental.
   */
  router.get(
    '/admin/intelligence/rentals/:rentalId/timeline',
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const rentalId = req.params.rentalId as string;
        const timeline = await deps.rentalTimelineAssembler.buildForRental(rentalId);
        if (!timeline) {
          res
            .status(404)
            .json(errorResponse('NOT_FOUND', 'Rental not found', req.requestId));
          return;
        }
        res.status(200).json(successResponse(timeline, req.requestId));
      } catch (error) {
        next(error);
      }
    },
  );

  return router;
}
