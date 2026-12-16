# EIRS – Electronic Invoicing and Reporting System

Local development on Windows with Laragon. Made-up data only: production data is never copied to a developer PC.

## Layout

| Folder | What is in it |
|---|---|
| apps/web | React + TypeScript screens (Vite, Tailwind) |
| apps/api | Node.js + TypeScript REST API |
| apps/worker | Background worker: BIR sending, retries, backups |
| apps/fake-bir | Fake BIR EIS server for local tests (port 4000) |
| packages/shared | Types and input-check rules shared by screens and API |
| packages/db | Database schema and migrations |
| packages/bir-adapter | Everything specific to BIR's format and connection |
| deploy | Server set-up, PM2 config, Docker files for Mode A |
| docs | Specifications, approved packages, runbooks |

## Set up a developer PC

1. Install Laragon. Stop XAMPP or any other Apache/MySQL first (ports 80, 443, 3306).
2. Start Laragon: Apache, MySQL 8.4, Mailpit.
3. Install Node.js 24 LTS and pnpm (version is pinned in `package.json`). Use the VS Code terminal: Laragon's own terminal puts its Node 22 first.
4. Run once: `git config core.longpaths true`
5. Create the databases in HeidiSQL (Laragon > Database), with your own password:

   ```sql
   CREATE DATABASE eirs_dev  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
   CREATE DATABASE eirs_test CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
   CREATE USER 'eirs_app'@'localhost' IDENTIFIED BY '<password>';
   GRANT ALL PRIVILEGES ON eirs_dev.*  TO 'eirs_app'@'localhost';
   GRANT ALL PRIVILEGES ON eirs_test.* TO 'eirs_app'@'localhost';
   ```

6. Copy `.env.example` to `.env` and fill it in. Make the development keys:

   ```sh
   mkdir keys
   openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out keys/dev-jws-private.pem
   openssl pkey -in keys/dev-jws-private.pem -pubout -out keys/dev-jws-public.pem
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"   # FIELD_ENCRYPTION_KEY
   ```

7. Clone into `C:\laragon\www\eirs`, then `pnpm install` and `pnpm dev`. After moving the folder, delete `node_modules` and run `pnpm install` again.

## Local addresses

| What | Address |
|---|---|
| Screens | http://localhost:5173 (sends /api to the API) |
| API | http://localhost:3000 |
| Fake BIR | http://localhost:4000 |
| Mailpit inbox | http://localhost:8025 |
| MySQL | 127.0.0.1:3306 |

## Rules

- The repo lives in `C:\laragon\www\eirs`. Laragon publishes every folder in `www` as a website, so the `.htaccess` file blocks all web access to this folder. Never delete it; check that http://eirs.test/.env shows 403 Forbidden.
- Never commit `.env` or `keys/`. Real BIR and client keys never go on a developer PC.
- `.env` on a developer PC always points BIR_BASE_URL at the fake BIR server.
