# Approved packages

Every package added to the project is listed here with its purpose and who approved it (Annex A item 15.3). Versions are pinned exactly in each `package.json`; `pnpm-lock.yaml` has the full tree. "Proposed" means the package is in use on a branch and waits for the dev lead's sign-off in the pull request that adds it.

## Runtime

| Package | Version | Used in | Purpose | Approved by |
|---|---|---|---|---|
| `decimal.js` | 10.6.0 | shared | Exact decimal arithmetic for money (system-design §3.3) | Proposed (Step 0) |
| `zod` | 4.6.7 | shared, api, web | Input validation schemas | Proposed (Step 0) |
| `@prisma/client` | 7.10.1 | db | Database client | Proposed (Step 0) |
| `@prisma/adapter-mariadb` | 7.10.1 | db | Prisma 7 driver adapter for MySQL (Prisma 7 has no mysql2 adapter) | Proposed (Step 0) |
| `mariadb` | 3.5.4 | db | MySQL driver used by the adapter and the admin scripts; 3.5.4 fixes the 2026 high-severity advisories | Proposed (Step 0) |
| `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express` | 12.6.3 | api | HTTP framework (system-design §2). ESM; every injection names its token with `@Inject`, so no decorator metadata is emitted | Proposed (Step 1) |
| `reflect-metadata`, `rxjs` | 0.2.2, 7.8.2 | api | Peer dependencies of NestJS | Proposed (Step 1) |
| `@node-rs/argon2` | 2.2.2 | api | Argon2id password hashing (SEC-AU-2); prebuilt binaries, no install script | Proposed (Step 1) |
| `otplib` | 13.6.0 | api | TOTP two-step codes (RFC 6238) with replay protection by time step (SEC-AU-3) | Proposed (Step 1) |
| `helmet` | 9.0.0 | api | Security headers: strict CSP, HSTS, no sniffing (SEC-WEB-1) | Proposed (Step 1) |
| `nodemailer` | 10.6.5 | api | Sends account emails (invite, reset, lockout) through SMTP; Mailpit on developer PCs | Proposed (Step 1) |
| `pino` | 10.4.0 | api, worker | JSON logs with redaction of secrets and personal data (SEC-LG-1) | Proposed (Step 1) |
| `react`, `react-dom` | 19.3.1 | web | Screens (system-design §2) | Proposed (Step 1) |
| `react-router` | 8.5.3 | web | Screen routes | Proposed (Step 1) |
| `@tanstack/react-query` | 5.108.7 | web | Server data cache and refresh | Proposed (Step 1) |
| `react-hook-form`, `@hookform/resolvers` | 7.93.0, 7.0.12 | web | Forms validated with the same zod rules as the API | Proposed (Step 1) |
| `pdfkit` | 0.21.0 | documents | Draws invoice PDFs; no headless browser | Proposed (Step 3) |
| `dejavu-fonts-ttf` | 2.37.3 | documents | Unicode font embedded in PDFs, so names print correctly (exception E-3) | Proposed (Step 3) |
| `express` | 5.3.0 | api | The request body readers for `/v1` and uploads; already the platform NestJS runs on | Proposed (Step 7) |
| `csv-parse` | 7.0.3 | documents | Reads uploaded CSV sales files | Proposed (Step 7) |
| `saxes` | 6.0.0 | documents | Reads the XML inside uploaded XLSX files; refuses DOCTYPE, resolves no external entities | Proposed (Step 7) |
| `@simplewebauthn/server`, `@simplewebauthn/browser` | 14.2.0 | api, web | Passkeys (WebAuthn) as a second step (SEC-AU-3); the server package does the signature and origin checks | Proposed (Step 7) |
| `yazl` | 3.3.1 | api | Writes the ZIP of the full data export (`@types/yazl` 3.3.1 in development). MIT; one dependency (`buffer-crc32`); no install script | Proposed (Step 8) |
| `age-encryption` | 0.3.1 | backup | Encrypts backups to the officers' public keys with age (SEC-BK-2). BSD-3-Clause; pure JavaScript on the `@noble`/`@scure` libraries; no install script | Proposed (Step 8) |
| `qrcode` | 1.5.4 | web | Draws the authenticator set-up QR code in the browser, so the secret never goes to a third-party service | Proposed (Step 1) |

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
| `@types/express`, `@types/nodemailer` | 5.0.6, 8.0.2 | api | Types | Proposed (Step 1) |
| `@types/pdfkit` | 0.17.7 | documents | Types | Proposed (Step 3) |
| `vite`, `@vitejs/plugin-react` | 8.4.2, 6.3.1 | web | Dev server and build of the screens to static files | Proposed (Step 1) |
| `tailwindcss`, `@tailwindcss/vite` | 4.3.5 | web | Styles, built to one CSS file (no inline styles at run time) | Proposed (Step 1) |
| `@types/react`, `@types/react-dom`, `@types/qrcode` | 19.3.3, 19.3.0, 1.5.6 | web | Types | Proposed (Step 1) |

Install scripts allowed (`allowBuilds` in `pnpm-workspace.yaml`): `prisma`, `@prisma/engines`, `esbuild`, `@swc/core`. Any other package with an install script fails the install (`strictDepBuilds`).

## Exceptions

| # | What | Why | Remove when |
|---|---|---|---|
| E-1 | `trustPolicyExclude: prisma@7.10.1` | The `prisma` CLI 7.10.x was published by Prisma's own bot account without provenance, while 7.9.x had it, so pnpm's `no-downgrade` trust policy refuses it. Every runtime Prisma package of 7.10.1 (client, adapter, engines, config) has provenance. Going back to 7.9.1 would bring `mariadb` 3.4.5, which has high-severity advisories. The CLI runs only on developer PCs, in CI and at deploy, never in the running app | A Prisma 7 CLI release with provenance is available |
| E-2 | `overrides: effect@<3.22.1 → 3.22.6` | `@prisma/config` 7.10.1 pins `effect` 3.20.0, affected by GHSA-7589-6fvf-x4pw (ReDoS). 3.22.6 is the same major version. Only the config loader uses it, on our own config file | `@prisma/config` depends on a fixed `effect` |
| E-3 | Licence: `dejavu-fonts-ttf` 2.37.3 (reported as "Unknown") | The font embedded in invoice PDFs. Bitstream Vera licence with public-domain changes: free to embed and ship, not to be sold on its own. **Needs sign-off** | A font with a standard SPDX licence replaces it |
| E-4 | Licence: `mariadb` 3.5.4 is LGPL-2.1-or-later | The MySQL driver Prisma 7 uses; it runs in the app. Used unmodified as a separate package, which LGPL allows. Installed copies given to clients (Mode A) must include its licence and let the library be replaced. Found on 16 December 2026, when the licence check was fixed to cover every workspace. **Needs sign-off** | Prisma offers a MySQL driver under a permissive licence |
| E-5 | Licence: `elkjs` 0.11.1 is EPL-2.0 | Comes with Prisma Studio inside the `prisma` CLI. Developer tool only. It is not in the `api`, `worker`, `backup` or `web` images (they hold production dependencies only), but **the `tools` image carries the whole workspace, so it is there**. **Needs sign-off** | Prisma drops it |
| E-6 | `overrides: mysql2@<3.25.0 → 3.25.0` | The `prisma` CLI 7.10.1 pins `mysql2` 3.24.4, affected by GHSA-f763-mv98-7rv9 (SQL injection under the server's NO_BACKSLASH_ESCAPES mode), published 23 December 2026. 3.25.0 (29 November) is the same major version. The app does not use `mysql2`: it reaches MySQL through `mariadb`. Only the CLI carries it | `prisma` depends on `mysql2` 3.25.0 or later |
