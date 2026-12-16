# D-02. Database access: Prisma 7 on MySQL 8.4

**Status:** Proposed: awaiting approval by the dev lead and the Technical Officer (execution-plan 1.2).

## Context

We need migrations, typed parameterized queries, row locks for number series, and a company filter that cannot be forgotten.

## Decision

Prisma 7 with `@prisma/adapter-mariadb` (Prisma 7 has no mysql2 adapter) and `mariadb` 3.5.4, all pinned exactly. `SELECT … FOR UPDATE` through `$queryRaw` tagged templates. A Prisma client extension adds `company_id` to every query on business tables. Things Prisma cannot express (generated columns, triggers, grants) are raw SQL in migrations and `packages/db/sql/grants.sql`.

## Consequences

Lint bans `$queryRawUnsafe` and `$executeRawUnsafe`. The `prisma` CLI 7.10.1 has no npm provenance and is allowed by one recorded exception (dependencies.md E-1). The interactive transaction timeout is set explicitly (10 s) instead of Prisma's 5 s default.
