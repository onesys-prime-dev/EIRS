import { Body, Controller, HttpCode, Inject, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { CONFIG, type AppConfig } from '../../config.js';
import { auth, ctx } from '../../common/context.js';
import { clearSessionCookie, setSessionCookie } from '../../common/cookies.js';
import { PartialSession, Public, SessionOnly } from '../../common/decorators.js';
import { RateLimiter } from '../../common/rate-limit.js';
import { ZodPipe } from '../../common/zod.pipe.js';
import { AuthService } from './auth.service.js';
import { AssertionBody, PasskeysService } from './passkeys.service.js';

const Email = z.string().trim().toLowerCase().email().max(254);
const Password = z.string().min(1).max(1024);
const Code = z.string().regex(/^\d{6}$/);

const LoginBody = z.object({ email: Email, password: Password }).strict();
const MfaBody = z
  .object({ code: Code.optional(), recoveryCode: z.string().min(8).max(40).optional() })
  .strict()
  .refine((b) => Boolean(b.code) !== Boolean(b.recoveryCode), {
    message: 'Give a code or a recovery code',
  });
const ConfirmBody = z.object({ code: Code }).strict();
const StepUpBody = z.object({ password: Password, code: Code }).strict();
const StepUpPasskeyBody = z.object({ password: Password, response: AssertionBody }).strict();
const PasskeyBody = z.object({ response: AssertionBody }).strict();
const ForgotBody = z.object({ email: Email }).strict();
const ResetBody = z.object({ token: z.string().min(20).max(100), password: Password }).strict();
const InviteBody = z
  .object({
    token: z.string().min(20).max(100),
    password: Password,
    name: z.string().trim().min(1).max(255).optional(),
  })
  .strict();

@Controller('api/auth')
export class AuthController {
  private readonly loginPerIp: RateLimiter;
  private readonly mfaPerUser: RateLimiter;
  private readonly publicPerIp = new RateLimiter(10, 60_000);

  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(CONFIG) private readonly cfg: AppConfig,
    @Inject(PasskeysService) private readonly passkeys: PasskeysService,
  ) {
    this.loginPerIp = new RateLimiter(cfg.loginPerIpPerMinute, 60_000);
    this.mfaPerUser = new RateLimiter(cfg.mfaPerUserPer5Min, 5 * 60_000);
  }

  @Post('login')
  @Public()
  @HttpCode(200)
  async login(
    @Body(new ZodPipe(LoginBody)) b: z.infer<typeof LoginBody>,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.loginPerIp.hit(`login:${ctx().ip ?? '?'}`);
    const s = await this.auth.login(b.email, b.password);
    setSessionCookie(res, s.cookie, this.cfg.sessionAbsoluteMs);
    return {
      mfaRequired: true,
      mfaEnrolRequired: s.mfaEnrolRequired,
      passkey: s.passkey,
      csrfToken: s.csrfToken,
    };
  }

  @Post('mfa/enrol')
  @PartialSession()
  @HttpCode(200)
  async enrol() {
    this.mfaPerUser.hit(`enrol:${auth().user.id}`);
    return this.auth.enrol();
  }

  @Post('mfa/confirm')
  @PartialSession()
  @HttpCode(200)
  async confirm(
    @Body(new ZodPipe(ConfirmBody)) b: z.infer<typeof ConfirmBody>,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.mfaPerUser.hit(`mfa:${auth().user.id}`);
    const s = await this.auth.confirmEnrol(b.code);
    setSessionCookie(res, s.cookie, this.cfg.sessionAbsoluteMs);
    return { csrfToken: s.csrfToken, recoveryCodes: s.recoveryCodes };
  }

  @Post('mfa')
  @PartialSession()
  @HttpCode(200)
  async mfa(
    @Body(new ZodPipe(MfaBody)) b: z.infer<typeof MfaBody>,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.mfaPerUser.hit(`mfa:${auth().user.id}`);
    const s = await this.auth.verifyMfa(b);
    setSessionCookie(res, s.cookie, this.cfg.sessionAbsoluteMs);
    return { csrfToken: s.csrfToken };
  }

  @Post('passkey/options')
  @PartialSession()
  @HttpCode(200)
  async passkeyOptions() {
    this.mfaPerUser.hit(`pkopt:${auth().user.id}`);
    return this.passkeys.assertionOptions('login');
  }

  @Post('passkey')
  @PartialSession()
  @HttpCode(200)
  async passkey(
    @Body(new ZodPipe(PasskeyBody)) b: z.infer<typeof PasskeyBody>,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.mfaPerUser.hit(`mfa:${auth().user.id}`);
    const s = await this.auth.verifyPasskey(b.response);
    setSessionCookie(res, s.cookie, this.cfg.sessionAbsoluteMs);
    return { csrfToken: s.csrfToken };
  }

  @Post('step-up/passkey/options')
  @SessionOnly()
  @HttpCode(200)
  async stepUpPasskeyOptions() {
    this.mfaPerUser.hit(`pkopt:${auth().user.id}`);
    return this.passkeys.assertionOptions('step_up');
  }

  @Post('step-up/passkey')
  @SessionOnly()
  @HttpCode(204)
  async stepUpPasskey(@Body(new ZodPipe(StepUpPasskeyBody)) b: z.infer<typeof StepUpPasskeyBody>) {
    this.mfaPerUser.hit(`stepup:${auth().user.id}`);
    await this.auth.stepUpWithPasskey(b.password, b.response);
  }

  @Post('step-up')
  @SessionOnly()
  @HttpCode(204)
  async stepUp(@Body(new ZodPipe(StepUpBody)) b: z.infer<typeof StepUpBody>) {
    this.mfaPerUser.hit(`stepup:${auth().user.id}`);
    await this.auth.stepUp(b.password, b.code);
  }

  @Post('logout')
  @PartialSession()
  @HttpCode(204)
  async logout(@Res({ passthrough: true }) res: Response) {
    await this.auth.logout();
    clearSessionCookie(res);
  }

  @Post('password/forgot')
  @Public()
  @HttpCode(202)
  async forgot(@Body(new ZodPipe(ForgotBody)) b: z.infer<typeof ForgotBody>) {
    this.publicPerIp.hit(`forgot:${ctx().ip ?? '?'}`);
    await this.auth.forgotPassword(b.email);
    return { message: 'If the email belongs to an active account, a reset link was sent.' };
  }

  @Post('password/reset')
  @Public()
  @HttpCode(204)
  async reset(@Body(new ZodPipe(ResetBody)) b: z.infer<typeof ResetBody>) {
    this.publicPerIp.hit(`reset:${ctx().ip ?? '?'}`);
    await this.auth.resetPassword(b.token, b.password);
  }

  @Post('invite/accept')
  @Public()
  @HttpCode(204)
  async acceptInvite(@Body(new ZodPipe(InviteBody)) b: z.infer<typeof InviteBody>) {
    this.publicPerIp.hit(`invite:${ctx().ip ?? '?'}`);
    await this.auth.acceptInvite(b.token, b.password, b.name);
  }
}
