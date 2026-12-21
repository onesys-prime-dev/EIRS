import { createPrismaClient, databaseName } from '@eirs/db';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { logger } from './common/logger.js';
import { createMailer } from './common/mailer.js';
import { notifyExpiringKeys } from './modules/integration/key-expiry.js';

const config = loadConfig();
const prisma = createPrismaClient({ role: 'app' });
const mailer = createMailer(config);
const app = await createApp({ config, prisma, mailer });
// Nginx is the only way in (system-design §1): loopback, or the private network of the containers.
await app.listen(config.port, config.host);
logger.info(
  {
    port: config.port,
    mode: config.mode,
    version: config.softwareVersion,
    database: databaseName(),
  },
  'EIRS API started',
);

// Once at start and every six hours: warn about API keys that are about to expire.
const warnExpiringKeys = () => {
  notifyExpiringKeys(prisma, mailer, config.appOrigin).catch((err: unknown) =>
    logger.error({ event: 'key_expiry_check_failed', err: String(err) }, 'keys'),
  );
};
warnExpiringKeys();
setInterval(warnExpiringKeys, 6 * 3600_000).unref();
