/**
 * Our licence server and the commands to manage licences. The private key never leaves our side.
 *
 *   keygen <dir>                                   make the signing key pair
 *   issue <customer> <plan> <maxBranches> <until>  add a licence and print its file
 *   renew <licenseId> <until> | cancel <licenseId> | release <licenseId> | list
 *   serve
 *
 * Settings: LICENSE_PRIVATE_KEY_FILE, LICENSE_DATA_FILE (default ./licenses.json), PORT (3100).
 */
import { createPrivateKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LicenseBook, signRecord, type LicenseRecord } from './licenses.js';
import { createLicenseServer } from './server.js';

const book = new LicenseBook(process.env.LICENSE_DATA_FILE ?? 'licenses.json');

async function privateKey() {
  const path = process.env.LICENSE_PRIVATE_KEY_FILE;
  if (!path) throw new Error('Set LICENSE_PRIVATE_KEY_FILE');
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- the operator's key file
  return createPrivateKey(await readFile(path));
}

function until(value: string | undefined): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) throw new Error('Give the end date as YYYY-MM-DD');
  // The whole of that day in Philippine time.
  return new Date(`${value!}T23:59:59+08:00`).toISOString();
}

function update(id: string | undefined, edit: (r: LicenseRecord) => void) {
  return book.change((all) => {
    const r = all.find((x) => x.licenseId === id);
    if (!r) throw new Error(`No licence ${id ?? ''}`);
    edit(r);
    return r;
  });
}

async function run([command, ...args]: string[]): Promise<void> {
  switch (command) {
    case 'keygen': {
      const dir = args[0] ?? '.';
      const pair = generateKeyPairSync('ed25519', {
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });
      // 'wx': an existing key is never written over.
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      await writeFile(join(dir, 'license-private.pem'), pair.privateKey, {
        mode: 0o600,
        flag: 'wx',
      });
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      await writeFile(join(dir, 'license-public.pem'), pair.publicKey, { flag: 'wx' });
      console.log('Written. Keep license-private.pem off every client and developer machine.');
      return;
    }
    case 'issue': {
      const [customer, plan, max, end] = args;
      const maxBranches = Number(max);
      if (!customer || !plan || !Number.isInteger(maxBranches) || maxBranches < 1) {
        throw new Error('Usage: issue <customer> <plan> <maxBranches> <YYYY-MM-DD>');
      }
      const record: LicenseRecord = {
        licenseId: `LIC-${randomBytes(9).toString('base64url')}`,
        customer,
        plan,
        maxBranches,
        issuedAt: new Date().toISOString(),
        paidUntil: until(end),
        cancelled: false,
        installationId: null,
        lastSeenAt: null,
        lastVersion: null,
      };
      const key = await privateKey();
      await book.change((all) => all.push(record));
      console.log(signRecord(key, record));
      return;
    }
    case 'renew': {
      const paidUntil = until(args[1]);
      const r = await update(args[0], (x) => {
        x.paidUntil = paidUntil;
        x.cancelled = false;
      });
      console.log(signRecord(await privateKey(), r));
      return;
    }
    case 'cancel':
      await update(args[0], (x) => (x.cancelled = true));
      return;
    case 'release':
      // The client moved to another server.
      await update(args[0], (x) => (x.installationId = null));
      return;
    case 'list':
      console.table(
        (await book.all()).map((r) => ({
          id: r.licenseId,
          customer: r.customer,
          plan: r.plan,
          paidUntil: r.paidUntil.slice(0, 10),
          cancelled: r.cancelled,
          lastSeen: r.lastSeenAt?.slice(0, 10) ?? 'never',
        })),
      );
      return;
    case 'serve': {
      const port = Number(process.env.PORT ?? 3100);
      // Behind a TLS proxy on the same machine.
      createLicenseServer(book, await privateKey()).listen(port, '127.0.0.1', () =>
        console.log(`Licence server on 127.0.0.1:${port}`),
      );
      return;
    }
    default:
      throw new Error('Commands: keygen, issue, renew, cancel, release, list, serve');
  }
}

run(process.argv.slice(2)).catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
