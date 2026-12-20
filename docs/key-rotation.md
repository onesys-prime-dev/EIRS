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

## Master key (optional, SEC-KM-2)

With a master key the data keys in the settings are **wrapped**: `FIELD_ENCRYPTION_KEYS=1:w1.<text>,2:w1.<text>`. They are useless without the master key, which is a separate 32-byte file (`FIELD_MASTER_KEY_FILE`, base64) kept off the settings file, off the settings backup and in its own offline copy. Someone who gets only the settings (a copied `.env`, a settings backup) cannot read personal data or BIR keys. Someone who gets both can.

When a master key is set, a plain key in the list is refused at start-up, and a wrapped key without a master key is refused too. A wrapped key is bound to its version number, so a key cannot be moved to another number.

**Turn it on** (on the server, not on a developer PC):

1. Run `pnpm --filter @eirs/api field-keys make-master` (in a Mode A install: `./ctl.sh run --rm tools pnpm --filter @eirs/api field-keys make-master`). Save the output to `secrets/field-master.key` (mode 0400) and to the offline key backup, apart from the settings backup.
2. With `FIELD_MASTER_KEY_FILE` pointing at that file and the current plain list in `FIELD_ENCRYPTION_KEYS`, run `field-keys wrap`. It prints the same list with every key wrapped.
3. Put the printed list into the settings in place of the plain one, mount the master file into the API and the worker (see the commented lines in `docker-compose.yml`), set `FIELD_MASTER_KEY_FILE`, restart. `field-keys check` opens the ring the way the server does.

Rotating a key then means: make a new 32-byte key, wrap it with `field-keys wrap` (it wraps a list, so put the new key in as a plain entry first), add it under the next number, and carry on from step 3 of the steps above. Changing the master key itself means wrapping every key again under the new one, with both files at hand; the stored values are not touched.

## Yearly reminder

The worker job `key-age` (daily) notes the day it first saw the active key version and raises one SEV-3 alert (`key_age`) a year later. It clears when a newer version is active. AES-GCM with random nonces is safe for far more than 2³² values per key; at this system's volumes a yearly rotation is nowhere near that limit.

## What a rotation cannot move

BIR keys (`bir_credentials`) and held changes (`pending_changes`) are locked by the database like issued documents. The rotation job counts them in `lockedByVersion`. BIR login keys (`bir_sessions`) last hours and are replaced at the next login; those not yet ended are counted too, so a retired key can be dropped once the count for it is zero. To move BIR keys to the new key, save them again on the BIR settings screen (a new version is written; the old one is revoked and stays readable with its old key).

## Not built

- The installer does not make a master key for you. It is opt-in, with the steps above. Re-wrapping under a new master key is by hand.
