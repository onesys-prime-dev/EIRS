## What and why

## Checks

- [ ] Tests added or updated; `pnpm test` and `pnpm lint` pass
- [ ] New packages listed in `docs/dependencies.md`
- [ ] New sensitive fields are encrypted (SEC-CR-2) and masked in the audit trail
- [ ] New tables have grants in `packages/db/sql/grants.sql` and, if issued records, triggers
- [ ] No secrets, real client data or BIR credentials in the change
- [ ] Docs updated if behaviour or a value in the specifications changed
