/**
 * Records a remote support session in the client's own audit trail (security-baseline MA-5).
 * Run by the client's administrator, or by us with the client watching, when a session is opened
 * and again when it ends. It records; it does not give access: access is the client's to give, by
 * their own channel, for the time written in the consent.
 *
 *   open:  pnpm --filter @eirs/api support-session --tin 123456789 --who "Name of our engineer" \
 *            --consent "Support consent 2027-01-12" --minutes 120 --reason "Why we need access"
 *   close: pnpm --filter @eirs/api support-session --tin 123456789 --who "Name of our engineer" --end \
 *            --notes "What was done"
 */
import { parseArgs } from 'node:util';
import { appendAudit, createPrismaClient, loadEnv } from '@eirs/db';

const { values: a } = parseArgs({
  options: {
    tin: { type: 'string' },
    who: { type: 'string' },
    consent: { type: 'string' },
    minutes: { type: 'string' },
    reason: { type: 'string' },
    notes: { type: 'string' },
    end: { type: 'boolean', default: false },
  },
  strict: true,
});

function need(key: keyof typeof a): string {
  const v = a[key];
  if (typeof v !== 'string' || v.trim() === '') throw new Error(`--${key} is required`);
  return v.trim().slice(0, 500);
}

loadEnv();
const tin = need('tin').replace(/\D/g, '');
const who = need('who');
const MAX_MINUTES = 480;

async function main(): Promise<void> {
  const database =
    process.env.DB_TARGET === 'test' ? process.env.DB_TEST_NAME : process.env.DB_NAME;
  const db = createPrismaClient({ role: 'app', database, connectionLimit: 2 });
  try {
    const company = await db.company.findFirst({ where: { tin, sandboxOf: null } });
    if (!company) throw new Error('No company with this TIN is set up here');
    if (a.end) {
      const notes = need('notes');
      await db.$transaction((tx) =>
        appendAudit(tx, {
          companyId: company.id,
          actorType: 'system',
          actorName: 'support-session',
          module: 'support',
          action: 'support.session_closed',
          entityType: 'company',
          entityId: company.id,
          after: { who, notes, closedAt: new Date().toISOString() },
        }),
      );
      console.log('Support session closed and recorded.');
      return;
    }
    const minutes = Number(need('minutes'));
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES) {
      throw new Error(`--minutes must be a whole number from 1 to ${MAX_MINUTES} (8 hours)`);
    }
    const until = new Date(Date.now() + minutes * 60_000);
    await db.$transaction((tx) =>
      appendAudit(tx, {
        companyId: company.id,
        actorType: 'system',
        actorName: 'support-session',
        module: 'support',
        action: 'support.session_opened',
        entityType: 'company',
        entityId: company.id,
        after: {
          who,
          consent: need('consent'),
          reason: need('reason'),
          openedAt: new Date().toISOString(),
          until: until.toISOString(),
        },
      }),
    );
    console.log(
      `Support session recorded. Access ends at ${until.toISOString()}; close it with --end.`,
    );
  } finally {
    await db.$disconnect();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
