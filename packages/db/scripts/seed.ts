/**
 * Seeds the fixed data every installation needs: roles, permissions and role_permissions from the
 * matrix in packages/shared (api-and-screens §1). Idempotent. Runs as eirs_migrator, because the
 * app user cannot write these tables. Made-up demo data is a separate script (Step 1).
 */
import { PERMISSIONS, ROLES, uuidv7, type Permission } from '@eirs/shared';
import { createPrismaClient } from '../src/client.js';
import { loadEnv } from '../src/env.js';
import { ensureChainHead } from '../src/audit.js';

loadEnv();
const database = process.env.DB_TARGET === 'test' ? process.env.DB_TEST_NAME : process.env.DB_NAME;
const db = createPrismaClient({ role: 'migrator', database, connectionLimit: 2 });

async function main(): Promise<void> {
  await db.$transaction(async (tx) => {
    // The platform audit chain (staff and system actions) starts at sequence 0.
    await ensureChainHead(tx, null);
    const permIds = new Map<string, string>();
    for (const [code, description] of Object.entries(PERMISSIONS)) {
      const p = await tx.permission.upsert({
        where: { code },
        create: { id: uuidv7(), code, description },
        update: { description },
      });
      permIds.set(code, p.id);
    }
    const stale = await tx.permission.findMany({
      where: { code: { notIn: Object.keys(PERMISSIONS) } },
      select: { id: true, code: true },
    });
    if (stale.length > 0) {
      // Removing a permission is a reviewed migration, not a seed side effect.
      throw new Error(
        `Permissions in the database but not in the matrix: ${stale.map((s) => s.code).join(', ')}`,
      );
    }

    for (const r of ROLES) {
      const role = await tx.role.upsert({
        where: { code: r.code },
        create: { id: uuidv7(), code: r.code, name: r.name, scope: r.scope },
        update: { name: r.name, scope: r.scope },
      });
      const want = new Set(r.permissions.map((p: Permission) => permIds.get(p)!));
      const have = await tx.rolePermission.findMany({ where: { roleId: role.id } });
      const haveIds = new Set(have.map((h) => h.permissionId));
      const add = [...want].filter((id) => !haveIds.has(id));
      const remove = [...haveIds].filter((id) => !want.has(id));
      if (add.length) {
        await tx.rolePermission.createMany({
          data: add.map((permissionId) => ({ roleId: role.id, permissionId })),
        });
      }
      if (remove.length) {
        await tx.rolePermission.deleteMany({
          where: { roleId: role.id, permissionId: { in: remove } },
        });
      }
      console.log(`${r.code}: ${want.size} permissions (+${add.length} −${remove.length})`);
    }
  });
}

main()
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
