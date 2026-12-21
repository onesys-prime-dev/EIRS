# EIRS – Electronic Invoicing and Reporting System

Local development on Windows with Laragon. Made-up data only: production data is never copied to a developer PC.

## Layout

| Folder | What is in it |
|---|---|
| apps/web | React + TypeScript screens (Vite, Tailwind) |
| apps/api | Node.js + TypeScript REST API |
| apps/worker | Background worker: BIR sending, retries, backups |
| apps/fake-bir | Fake BIR EIS server for local tests (port 4000) |
| packages/shared | Money type, permission matrix, error codes, input-check rules shared by screens and API |
| packages/db | Database schema, migrations, grants, triggers, seed |
| packages/crypto | Field encryption, blind index, API key hashing |
| packages/tax-engine | VAT and discount calculations (pure functions) |
| packages/documents | Invoice, memo and report layouts |
| packages/bir-adapter | Everything specific to BIR's format and connection |
| deploy | Server set-up, PM2 config, Docker files for Mode A |
| docs | Specifications, approved packages, runbooks |

## Set up a developer PC

1. Install Laragon. Stop XAMPP or any other Apache/MySQL first (ports 80, 443, 3306).
2. Start Laragon: Apache, MySQL 8.4, Mailpit.
3. Install Node.js 26 LTS and pnpm (version is pinned in `package.json`). Use the VS Code terminal: Laragon's own terminal puts its Node 22 first. If the PC keeps another Node version as its default, unzip the Node 26 Windows zip into `C:\laragon\bin\nodejs\` and put that folder first on `PATH` in the terminal you build from.
4. Run once: `git config --global core.longpaths true`, then clone the repo into `C:\laragon\www\eirs`.
5. Copy `.env.example` to `.env` and fill it in. Make the development keys:

   ```sh
   mkdir keys
   openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out keys/dev-jws-private.pem
   openssl pkey -in keys/dev-jws-private.pem -pubout -out keys/dev-jws-public.pem
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # run once for each of FIELD_ENCRYPTION_KEY, BLIND_INDEX_KEY, API_KEY_PEPPER
   node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"      # run once for each of DB_PASSWORD, DB_MIGRATOR_PASSWORD
   ```

6. Run `pnpm install`.
7. Set up the database. The admin user (Laragon's `root`) creates the schemas and two users; the app never uses root:

   ```sh
   pnpm db:admin setup    # schemas eirs_dev, eirs_test, eirs_shadow; users eirs_migrator and eirs_app
   pnpm db:migrate        # runs migrations as eirs_migrator, on eirs_dev and eirs_test
   pnpm db:admin grants   # gives eirs_app only the rights in packages/db/sql/grants.sql
   pnpm db:seed           # roles, permissions and the platform audit chain, on eirs_dev and eirs_test
   ```

   | User | Used by | Rights |
   |---|---|---|
   | `eirs_migrator` | Migrations and the seed only | Owns the schemas; cannot grant |
   | `eirs_app` | The API and the worker | Data only: insert-only on issued records and the audit trail, column-level updates elsewhere (data-model §11) |

   `setup` also turns on `log_bin_trust_function_creators` (needed for the migrator to create triggers without SUPER; safe with row-based binary logs). Run `pnpm db:admin grants` again after any migration that adds tables.
8. Check everything: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm test:db`.
9. Make a made-up company to sign in with. This prints a one-time invite link for its first client admin (open it, set a password, then set up two-step verification):

   ```sh
   pnpm --filter @eirs/api bootstrap --tin 123456789 --name "Sample Trading Inc." --rdo 050 \
     --address "1 Sample St." --city Makati --province "Metro Manila" --zip 1200 --vat \
     --admin-email admin@example.test --admin-name "Ana Admin"
   ```

   Use made-up data only on a developer PC. The script prints the link and sends no email.

10. Make the development audit anchor key (Ed25519, written to `keys/`, which git ignores) and try the worker jobs:

    ```sh
    pnpm --filter @eirs/worker keygen
    pnpm --filter @eirs/worker job audit-anchor   # signs each chain head into var/anchors/
    pnpm --filter @eirs/worker job audit-verify   # recomputes every chain; exit code 1 on a problem
    ```

    `pnpm --filter @eirs/worker dev` runs them on their schedule (00:30 and 01:30 Philippine time, clean-up hourly). Any scheduled job can be run at once by name; run `job` with no name for the list.
11. Run `pnpm dev`: it starts the API (port 3000), the worker and the screens (port `WEB_PORT` from `.env`, 5173 unless you change it; change it if another program uses 5173). Open that address, for example http://localhost:5173, open the invite link from step 9, set a password, then sign in and set up the authenticator. If another project's dev server already uses port 5173, stop it first: the screens must run on http://localhost:5173, the origin the API accepts.

### Testing by hand

- Use the normal database (`DB_NAME`). `pnpm test:db` works in `DB_TEST_NAME` and changes what is there, so keep nothing of your own in it.
- Before the first invoice, set the company's EIS certificate number (Settings → Company) to `BIR_ACCREDITATION_ID` from `.env`: the fake BIR accepts no other.
- Invite and reset links come by email: read them in Mailpit, http://localhost:8025. On the authenticator set-up screen, "Cannot scan?" shows the key to type in.
- Open the screens as `localhost`, never `127.0.0.1`: the API checks where a request comes from.

## Local addresses

| What | Address |
|---|---|
| Screens | http://localhost:5173, or whatever `WEB_PORT` says in `.env` (sends /api to the API) |
| API | http://localhost:3000 |
| Fake BIR | http://localhost:4000 |
| Mailpit inbox | http://localhost:8025 |
| MySQL | 127.0.0.1:3306 |

## Rules

- The repo lives in `C:\laragon\www\eirs`. Laragon publishes every folder in `www` as a website, so the `.htaccess` file blocks all web access to this folder. Never delete it; check that http://eirs.test/.env shows 403 Forbidden.
- Never commit `.env` or `keys/`. Real BIR and client keys never go on a developer PC.
- `.env` on a developer PC always points BIR_BASE_URL at the fake BIR server.

## Checks

| Command | What it runs | In CI |
|---|---|---|
| `pnpm lint` | ESLint with security rules and bans | ✓ |
| `pnpm format:check` | Prettier | ✓ |
| `pnpm typecheck` | TypeScript, strict | ✓ |
| `pnpm test` | Unit tests (no database) | ✓ |
| `pnpm test:db` | Database tests: grants and triggers refuse forbidden statements; the API end to end (sign-in, company separation, roles, step-up, audit chain) | ✓ (MySQL 8.4 service) |
| `pnpm audit --audit-level high` | Known vulnerabilities | ✓ |
| — | CodeQL, gitleaks, OSV-Scanner | ✓ (`security.yml`, also weekly) |

After moving the folder, delete `node_modules` and run `pnpm install` again.
