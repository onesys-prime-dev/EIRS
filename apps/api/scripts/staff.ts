/**
 * Creates an account for one of our own staff (Mode B, the platform console). Staff have no
 * company: they get a platform role (esp_admin or esp_support), an invite link to set a password
 * and two-step verification, and the platform audit chain records it. Runs as the app user.
 *
 *   pnpm --filter @eirs/api staff --email ana.staff@example.test --name "Ana Staff" --role esp_admin
 *
 * Prints a one-time invite link (valid 72 hours). Use made-up addresses on developer PCs.
 */
import { parseArgs } from 'node:util';
import { randomToken, sha256 } from '@eirs/crypto';
import { appendAudit, createPrismaClient, loadEnv } from '@eirs/db';
import { uuidv7 } from '@eirs/shared';

const { values: a } = parseArgs({
  options: { email: { type: 'string' }, name: { type: 'string' }, role: { type: 'string' } },
  strict: true,
});

loadEnv();
const email = (a.email ?? '').trim().toLowerCase();
const name = (a.name ?? '').trim();
const roleCode = a.role ?? '';
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('--email is required');
if (!name) throw new Error('--name is required');
if (!['esp_admin', 'esp_support'].includes(roleCode)) {
  throw new Error('--role must be esp_admin or esp_support');
}
const database = process.env.DB_TARGET === 'test' ? process.env.DB_TEST_NAME : process.env.DB_NAME;
const db = createPrismaClient({ role: 'app', database, connectionLimit: 2 });
const INVITE_TTL_MS = 72 * 3600_000;

async function main(): Promise<void> {
  const role = await db.role.findUnique({ where: { code: roleCode } });
  if (!role || role.scope !== 'platform')
    throw new Error('Roles are missing: run pnpm db:seed first');
  const token = randomToken(32);
  await db.$transaction(async (tx) => {
    const exists = await tx.user.findUnique({ where: { email } });
    if (exists) throw new Error('This email already has an account here.');
    const id = uuidv7();
    await tx.user.create({
      data: {
        id,
        email,
        name,
        status: 'invited',
        isPlatformStaff: true,
        platformRoleId: role.id,
      },
    });
    await tx.userToken.create({
      data: {
        id: uuidv7(),
        userId: id,
        purpose: 'invite',
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      },
    });
    await appendAudit(tx, {
      companyId: null,
      actorType: 'system',
      actorName: 'staff script',
      module: 'platform',
      action: 'platform.staff_created',
      entityType: 'user',
      entityId: id,
      after: { email, role: roleCode },
    });
  });
  const origin = process.env.APP_ORIGIN ?? `http://localhost:${process.env.WEB_PORT ?? 5173}`;
  console.log(`Staff account created (${roleCode}).`);
  console.log(`Invite for ${email} (valid 72 hours, use once):\n${origin}/invite#${token}`);
}

main()
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
