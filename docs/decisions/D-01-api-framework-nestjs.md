# D-01. API framework: NestJS

**Status:** Proposed: awaiting approval by the dev lead and the Technical Officer (execution-plan 1.2).

## Context

Every route needs the same login, permission, company and validation checks (system-design §3.1). Doing this by hand per route is how checks get missed.

## Decision

Use NestJS 12 with the Express adapter. Guards (session, API key, permission, company), pipes (zod) and a global error filter enforce the request pipeline in one place. Routes are denied unless they declare a permission (SEC-AZ-1).

## Consequences

A test lists every route and fails if one has no permission declaration and is not on the public list. NestJS decorators need `emitDecoratorMetadata`, so `apps/api` builds with tsc, not a strip-types runner.
