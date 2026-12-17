import type { Request, Response } from 'express';
import { sendSuccess } from '../../../shared/http/response.js';
import { validatedBody } from '../../../shared/http/validate.js';
import { auditContextFromRequest } from '../../audit/audit-context.js';
import { requireAuth } from '../../auth/authenticate.middleware.js';
import type { SectionVisibilityService } from '../application/section-visibility.service.js';
import type { SectionVisibilityBody } from './home-section.schemas.js';

export class SectionVisibilityController {
  constructor(private readonly visibility: SectionVisibilityService) {}

  /** Public (any signed-in user) and admin: every switch with its effective value. */
  view = async (_req: Request, res: Response): Promise<void> => {
    sendSuccess(res, await this.visibility.view());
  };

  update = async (req: Request, res: Response): Promise<void> => {
    const body = validatedBody<SectionVisibilityBody>(req);
    const actor = { actorUserId: requireAuth(req).userId, context: auditContextFromRequest(req) };
    sendSuccess(res, await this.visibility.update(actor, body));
  };
}
