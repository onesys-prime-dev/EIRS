# Field-encryption key rotation

Version 1, 16 December 2026. Covers SEC-KM-2 for the keys that encrypt TINs, discount ID details, two-step secrets and webhook secrets (SEC-CR-2). Run the drill once a year, and at once after a suspected leak.

## How the keys work

`FIELD_ENCRYPTION_KEYS` holds numbered keys, `1:<base64>,2:<base64>`, and `FIELD_ENCRYPTION_ACTIVE` the number used for new values. Every stored value carries the number of the key that encrypted it. A value can be read as long as its key is in the list.

**An old key cannot be thrown away.** Buyer TINs and discount details on issued invoices are locked by the database, like the rest of the document. They stay under the key they were written with for as long as the records are kept.

## Steps

1. Make a new 32-byte key on the server: `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`. Never make or keep a production key on a developer PC.
2. Add it to `FIELD_ENCRYPTION_KEYS` under the next number. Do **not** remove the old one. Store the new list in the secrets store and in the offline key backup.
3. Set `FIELD_ENCRYPTION_ACTIVE` to the new number and restart the API and the worker.
4. Run the job: `pnpm --filter @eirs/worker job field-key-rotate`. It re-encrypts customers, drafts, two-step secrets and webhook secrets. It can be run again safely.
5. Read its result (also in the platform audit trail as `field_key.rotate`): `lockedByVersion` counts the values on issued documents that stay on each old key.
6. Check that a sign-in with two-step, a customer record and an old invoice still open.

## After a suspected leak

The steps above protect everything written from now on and everything the job can rewrite. The locked values are still readable with the leaked key by someone who also has a copy of the database. Treat that as a possible personal-data breach (notify within 72 hours where the law requires it), and change the database passwords. Rewriting locked values needs the database migrator account with the immutability triggers lifted; that is a planned, two-person operation, not part of this job.

## Not built

- The baseline (KM-2) also describes a master key that encrypts the data keys. The keys are given to the software directly from the secrets store; there is no master-key layer yet.
