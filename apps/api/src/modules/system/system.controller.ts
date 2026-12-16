import { Controller, Get, Inject } from '@nestjs/common';
import type { PrismaClient } from '@eirs/db';
import { CONFIG, PRISMA, type AppConfig } from '../../config.js';
import { Public } from '../../common/decorators.js';

/** Name, version and release shown on the login screen and About panel (S1.8, module 16). */
@Controller('api')
export class SystemController {
  constructor(
    @Inject(PRISMA) private readonly db: PrismaClient,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  @Get('health')
  @Public()
  async health() {
    await this.db.$queryRaw`SELECT 1`;
    return { status: 'ok' };
  }

  /** The release process writes software.* settings; developer PCs fall back to package.json. */
  @Get('version')
  @Public()
  async version() {
    const rows = await this.db.systemSetting.findMany({
      where: { key: { startsWith: 'software.' } },
    });
    const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    return {
      name: s['software.name'] ?? this.cfg.softwareName,
      version: s['software.version'] ?? this.cfg.softwareVersion,
      release: s['software.release'] ?? this.cfg.release,
      mode: this.cfg.mode,
    };
  }
}
