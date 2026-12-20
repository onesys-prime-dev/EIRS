/**
 * Where BIR sends results: PUT {our address}/api/{version}/receive_invoice_result (API Guide v2.3
 * §7.4, the path is confirmed). Public in the sense that no one is signed in: BIR's signature is
 * checked in the service, and the whole endpoint answers 404 unless BIR_CALLBACK=on.
 */
import { Body, Controller, HttpCode, Inject, Put, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from '../../common/decorators.js';
import { BirCallbackService } from './bir-callback.service.js';

@Controller('api')
export class BirCallbackController {
  constructor(@Inject(BirCallbackService) private readonly callback: BirCallbackService) {}

  @Put('v1/receive_invoice_result')
  @Public()
  @HttpCode(200)
  versioned(@Req() req: Request, @Body() body: unknown) {
    return this.handle(req, body);
  }

  @Put('receive_invoice_result')
  @Public()
  @HttpCode(200)
  unversioned(@Req() req: Request, @Body() body: unknown) {
    return this.handle(req, body);
  }

  private handle(req: Request, body: unknown) {
    return this.callback.receive({
      ip: req.ip,
      // The signature covers the path as BIR wrote it, without any query.
      path: new URL(req.originalUrl, 'http://placeholder').pathname,
      headers: req.headers,
      body,
    });
  }
}
