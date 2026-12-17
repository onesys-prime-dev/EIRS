import { Body, Controller, Get, HttpCode, Inject, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../../common/decorators.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { IdParam } from '../invoices/invoice.schema.js';
import { ApprovalsService } from './approvals.service.js';

const SettingBody = z.object({ required: z.boolean() }).strict();
const RejectBody = z.object({ note: z.string().trim().max(500).optional() }).strict();

/** Who may look: those who can ask for or approve one of the held actions. */
@Controller('api/approvals')
export class ApprovalsController {
  constructor(@Inject(ApprovalsService) private readonly approvals: ApprovalsService) {}

  @Get()
  @RequirePermission('invoice.view')
  list() {
    return this.approvals.list();
  }

  /** Turning it on is immediate; turning it off is itself held. Needs a fresh step-up. */
  @Post('setting')
  @RequirePermission('bir.manage')
  @HttpCode(200)
  setting(@Body(new ZodPipe(SettingBody)) b: z.infer<typeof SettingBody>) {
    return this.approvals.setRequired(b.required);
  }

  /** Approving needs a fresh password and code; which permission depends on what is held. */
  @Post(':id/approve')
  @RequirePermission('invoice.view', { stepUp: true })
  @HttpCode(200)
  approve(@Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>) {
    return this.approvals.approve(p.id);
  }

  @Post(':id/reject')
  @RequirePermission('invoice.view')
  @HttpCode(204)
  async reject(
    @Param(new ZodPipe(IdParam)) p: z.infer<typeof IdParam>,
    @Body(new ZodPipe(RejectBody)) b: z.infer<typeof RejectBody>,
  ) {
    await this.approvals.reject(p.id, b.note);
  }
}
