import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { PrismaClient } from '@eirs/db';
import { AppError } from '@eirs/shared';
import { CONFIG, PRISMA, type AppConfig } from '../../config.js';
import { auth, ctx } from '../../common/context.js';
import { setSessionCookie } from '../../common/cookies.js';
import { RequirePlatform, SessionOnly } from '../../common/decorators.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { SessionsService } from '../auth/sessions.service.js';
import {
  AccessBody,
  GrantBody,
  ListQuery,
  OnboardBody,
  PlatformService,
} from './platform.service.js';

const IdParam = z.object({ id: z.uuid() }).strict();

/** Our own staff, Mode B only (the guard answers 404 anywhere else). api-and-screens "Platform". */
@Controller('api/platform')
export class PlatformController {
  constructor(
    @Inject(PlatformService) private readonly platform: PlatformService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  // ── companies ──
  @Get('companies')
  @RequirePlatform('platform.companies')
  companies(@Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.platform.listCompanies(q.q);
  }

  @Post('companies')
  @RequirePlatform('platform.companies', { stepUp: true })
  onboard(@Body(new ZodPipe(OnboardBody)) b: z.infer<typeof OnboardBody>) {
    return this.platform.onboard(b);
  }

  @Post('companies/:id/access')
  @RequirePlatform('platform.companies', { stepUp: true })
  @HttpCode(200)
  setAccess(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(AccessBody)) b: z.infer<typeof AccessBody>,
  ) {
    return this.platform.setAccess(p.id, b);
  }

  // ── status, backups, version ──
  @Get('status')
  @RequirePlatform('platform.status')
  status() {
    return this.platform.status();
  }

  @Get('backups')
  @RequirePlatform('platform.backups')
  backups() {
    return this.platform.backups();
  }

  @Get('version')
  @RequirePlatform('platform.version')
  version() {
    return this.platform.version();
  }

  // ── support grants ──
  @Get('support/companies')
  @RequirePlatform('platform.support_grant.request')
  companyChoices(@Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>) {
    return this.platform.companyChoices(q.q);
  }

  @Get('support/grants')
  @RequirePlatform('platform.support_grant.request')
  grants() {
    return this.platform.listGrants();
  }

  @Post('support/grants')
  @RequirePlatform('platform.support_grant.request')
  request(@Body(new ZodPipe(GrantBody)) b: z.infer<typeof GrantBody>) {
    return this.platform.requestGrant(b);
  }

  @Post('support/grants/:id/approve')
  @RequirePlatform('platform.support_grant.approve', { stepUp: true })
  @HttpCode(200)
  approve(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    return this.platform.approveGrant(p.id);
  }

  @Post('support/grants/:id/revoke')
  @RequirePlatform('platform.support_grant.request')
  @HttpCode(204)
  async revoke(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    await this.platform.revokeGrant(p.id);
  }

  /** Go into the company under an approved grant: the session ID is replaced, the entry is audited. */
  @Post('support/grants/:id/open')
  @RequirePlatform('platform.support_grant.request')
  @HttpCode(200)
  async open(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Res({ passthrough: true }) res: Response,
  ) {
    const g = await this.platform.grantToOpen(p.id);
    const csrfToken = await this.setActiveCompany(res, g.companyId);
    await this.platform.recordEntered(g.id, g.companyId, 'opened');
    return { activeCompanyId: g.companyId, csrfToken };
  }

  /** Back to the console. Always allowed, also after the grant ran out. */
  @Post('support/leave')
  @SessionOnly()
  @HttpCode(200)
  async leave(@Res({ passthrough: true }) res: Response) {
    const a = auth();
    if (!a.platform) throw new AppError('NOT_FOUND');
    const left = a.companyId;
    const grantId = a.supportGrantId;
    const csrfToken = await this.setActiveCompany(res, null);
    if (left && grantId) await this.platform.recordEntered(grantId, left, 'left');
    return { activeCompanyId: null, csrfToken };
  }

  private async setActiveCompany(res: Response, companyId: string | null): Promise<string> {
    const a = auth();
    const old = await this.db.session.findUniqueOrThrow({ where: { idHash: a.sessionHash } });
    const c = ctx();
    const { cookie, row } = await this.sessions.rotate(
      { ...old, idHash: Buffer.from(old.idHash), csrfSecret: Buffer.from(old.csrfSecret) },
      { activeCompanyId: companyId },
      { ip: c.ip, userAgent: c.userAgent },
    );
    setSessionCookie(res, cookie, this.cfg.sessionAbsoluteMs);
    return row.csrfSecret.toString('base64url');
  }
}
