# Approved packages

Every package added to the project is listed here with its purpose and who approved it (Annex A item 15.3). Versions are pinned exactly in each `package.json`; `pnpm-lock.yaml` has the full tree. "Proposed" means the package is in use on a branch and waits for the dev lead's sign-off in the pull request that adds it.

## Runtime

| Package | Version | Used in | Purpose | Approved by |
|---|---|---|---|---|
| `decimal.js` | 10.6.0 | shared | Exact decimal arithmetic for money (system-design §3.3) | Proposed (Step 0) |
| `zod` | 4.6.7 | shared | Input validation schemas | Proposed (Step 0) |
| `@prisma/client` | 7.10.1 | db | Database client | Proposed (Step 0) |
| `@prisma/adapter-mariadb` | 7.10.1 | db | Prisma 7 driver adapter for MySQL (Prisma 7 has no mysql2 adapter) | Proposed (Step 0) |
| `mariadb` | 3.5.4 | db | MySQL driver used by the adapter and the admin scripts; 3.5.4 fixes the 2026 high-severity advisories | Proposed (Step 0) |

## Development and build

| Package | Version | Used in | Purpose | Approved by |
|---|---|---|---|---|
| `typescript` | 6.0.3 | all | Type checking and build. TypeScript 7 is out, but `typescript-eslint` supports only < 6.1 | Proposed (Step 0) |
| `@types/node` | 26.6.11 | all | Node.js types | Proposed (Step 0) |
| `prisma` | 7.10.1 | db | Migrations and client generation (see exception E-1) | Proposed (Step 0) |
| `eslint`, `@eslint/js` | 10.16.0, 10.0.1 | root | Lint | Proposed (Step 0) |
| `typescript-eslint` | 8.75.0 | root | TypeScript lint rules | Proposed (Step 0) |
| `eslint-plugin-security` | 4.2.1 | root | Security lint rules | Proposed (Step 0) |
| `globals` | 17.15.0 | root | Lint globals | Proposed (Step 0) |
| `prettier` | 3.10.2 | root | Formatting | Proposed (Step 0) |
| `vitest` | 5.1.2 | root | Unit and database tests | Proposed (Step 0) |
| `fast-check` | 4.11.0 | root | Property-based tests (money, tax) | Proposed (Step 0) |
| `tsx` | 4.23.15 | root | Runs TypeScript scripts (seed, admin) | Proposed (Step 0) |

Install scripts allowed (`allowBuilds` in `pnpm-workspace.yaml`): `prisma`, `@prisma/engines`, `esbuild`, `@swc/core`. Any other package with an install script fails the install (`strictDepBuilds`).

## Exceptions

| # | What | Why | Remove when |
|---|---|---|---|
| E-1 | `trustPolicyExclude: prisma@7.10.1` | The `prisma` CLI 7.10.x was published by Prisma's own bot account without provenance, while 7.9.x had it, so pnpm's `no-downgrade` trust policy refuses it. Every runtime Prisma package of 7.10.1 (client, adapter, engines, config) has provenance. Going back to 7.9.1 would bring `mariadb` 3.4.5, which has high-severity advisories. The CLI runs only on developer PCs, in CI and at deploy, never in the running app | A Prisma 7 CLI release with provenance is available |
| E-2 | `overrides: effect@<3.22.1 → 3.22.6` | `@prisma/config` 7.10.1 pins `effect` 3.20.0, affected by GHSA-7589-6fvf-x4pw (ReDoS). 3.22.6 is the same major version. Only the config loader uses it, on our own config file | `@prisma/config` depends on a fixed `effect` |
