/**
 * Sets up one company on an installation (Step 1, S1.3): the company, its head-office branch, the
 * first client administrator (invited) and the company's audit chain head. Runs as the app user.
 *
 *   pnpm --filter @eirs/api bootstrap --tin 123456789 --name "Sample Trading Inc." \
 *     --rdo 050 --address "1 Sample St." --city "Makati" --province "Metro Manila" --zip 1200 \
 *     --vat --admin-email admin@example.test --admin-name "Ana Admin"
 *
 * Prints a one-time invite link (valid 72 hours) for the administrator. Use made-up data on
 * developer PCs; a real client's data is entered only on that client's own server.
 */
import { parseArgs } from 'node:util';
import { randomToken, sha256 } from '@eirs/crypto';
import { appendAudit, createPrismaClient, ensureChainHead, loadEnv } from '@eirs/db';
import { uuidv7 } from '@eirs/shared';

const { values: a } = parseArgs({
  options: {
    tin: { type: 'string' },
    name: { type: 'string' },
    'trade-name': { type: 'string' },
    rdo: { type: 'string' },
    address: { type: 'string' },
    barangay: { type: 'string' },
    city: { type: 'string' },
    province: { type: 'string' },
    zip: { type: 'string' },
    vat: { type: 'boolean', default: false },
    'admin-email': { type: 'string' },
    'admin-name': { type: 'string' },
  },
  strict: true,
});

function need(key: keyof typeof a, re?: RegExp): string {
  const v = a[key];
  if (typeof v !== 'string' || v.trim() === '') throw new Error(`--${key} is required`);
  if (re && !re.test(v.trim())) throw new Error(`--${key} has the wrong format`);
  return v.trim();
}

loadEnv();
const tin = need('tin').replace(/\D/g, '');
if (!/^\d{9}$/.test(tin)) throw new Error('--tin must be 9 digits (the branch code is separate)');
const input = {
  registeredName: need('name'),
  tradeName: a['trade-name']?.trim() || null,
  rdoCode: need('rdo', /^\d{3,5}$/),
  addressLine: need('address'),
  barangay: a.barangay?.trim() || null,
  city: need('city'),
  province: need('province'),
  zip: need('zip', /^\d{4}$/),
};
const email = need('admin-email', /^[^\s@]+@[^\s@]+\.[^\s@]+$/).toLowerCase();
const adminName = need('admin-name');
const database = process.env.DB_TARGET === 'test' ? process.env.DB_TEST_NAME : process.env.DB_NAME;
const db = createPrismaClient({ role: 'app', database, connectionLimit: 2 });
const INVITE_TTL_MS = 72 * 3600_000;

async function main(): Promise<void> {
  const role = await db.role.findUnique({ where: { code: 'client_admin' } });
  if (!role) throw new Error('Roles are missing: run pnpm db:seed first');
  const companyId = uuidv7();
  await ensureChainHead(db, companyId);
  const token = randomToken(32);

  const userId = await db.$transaction(async (tx) => {
    const exists = await tx.company.findFirst({ where: { tin, sandboxOf: null } });
    if (exists) throw new Error('A company with this TIN is already set up here');
    await tx.company.create({
      data: {
        id: companyId,
        tin,
        headOfficeBranchCode: '00000',
        vatRegistered: a.vat ?? false,
        ...input,
      },
    });
    const branchId = uuidv7();
    await tx.branch.create({
      data: {
        id: branchId,
        companyId,
        branchCode: '00000',
        name: 'Head office',
        addressLine: input.addressLine,
        barangay: input.barangay,
        city: input.city,
        province: input.province,
        zip: input.zip,
        isHeadOffice: true,
      },
    });
    let user = await tx.user.findUnique({ where: { email } });
    user ??= await tx.user.create({
      data: { id: uuidv7(), email, name: adminName, status: 'invited' },
    });
    await tx.userMembership.create({
      data: { id: uuidv7(), userId: user.id, companyId, roleId: role.id },
    });
    if (user.status === 'invited') {
      await tx.userToken.create({
        data: {
          id: uuidv7(),
          userId: user.id,
          purpose: 'invite',
          tokenHash: sha256(token),
          expiresAt: new Date(Date.now() + INVITE_TTL_MS),
        },
      });
    }
    await appendAudit(tx, {
      companyId,
      actorType: 'system',
      actorName: 'bootstrap',
      module: 'company',
      action: 'company.bootstrap',
      entityType: 'company',
      entityId: companyId,
      after: {
        tin,
        ...input,
        vatRegistered: a.vat ?? false,
        headOfficeBranchId: branchId,
        adminUserId: user.id,
      },
    });
    return user.status === 'invited' ? user.id : null;
  });

  console.log(`Company set up: ${companyId}`);
  if (userId) {
    const origin = process.env.APP_ORIGIN ?? `http://localhost:${process.env.WEB_PORT ?? 5173}`;
    console.log(`Invite for ${email} (valid 72 hours, use once):\n${origin}/invite#${token}`);
  } else {
    console.log(
      `${email} already has an account; they can switch to the new company after signing in.`,
    );
  }
}

main()
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
