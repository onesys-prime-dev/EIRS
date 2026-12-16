import { createPrismaClient } from '@eirs/db';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { logger } from './common/logger.js';
import { createMailer } from './common/mailer.js';

const config = loadConfig();
const prisma = createPrismaClient({ role: 'app' });
const app = await createApp({ config, prisma, mailer: createMailer(config) });
// Loopback only: Nginx is the only way in (system-design §1).
await app.listen(config.port, '127.0.0.1');
logger.info(
  { port: config.port, mode: config.mode, version: config.softwareVersion },
  'EIRS API started',
);
