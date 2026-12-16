# EIRS architecture, data flow and data lineage (v1)

Diagrams for Annex A items 14.1 (architecture) and 14.2 (data flow, draft), task S0.12. Trust boundaries are numbered **TB-1** to **TB-8**; the threat model ([threat-models/system.md](threat-models/system.md)) uses the same numbers. Details of each part are in [system-design.md](system-design.md).

Version 1, 16 December 2026. Update with each step; the diagrams must describe the real system (C14).

---

## 1. Context

```mermaid
flowchart LR
  subgraph People
    CU["Client users<br/>admin, cashier, accountant, auditor"]
    ST["Our staff (Mode B)<br/>ESP admin, ESP support"]
  end
  POS["Client POS / accounting system"]
  EIRS(["EIRS"])
  BIR["BIR EIS<br/>(certification / production)"]
  WH["Client webhook endpoint"]
  MAIL["Email (SMTP)"]
  LIC["License server (Mode A)"]

  CU -- "HTTPS, session + 2-step" --> EIRS
  ST -- "VPN + HTTPS, named accounts" --> EIRS
  POS -- "HTTPS /v1, API key" --> EIRS
  EIRS -- "HTTPS, signed + encrypted (BIR scheme)" --> BIR
  BIR -. "PUT callback (optional)" .-> EIRS
  EIRS -- "HTTPS, HMAC-signed" --> WH
  EIRS -- "TLS" --> MAIL
  EIRS -- "HTTPS, license ID only" --> LIC
```

## 2. Parts and trust boundaries

```mermaid
flowchart TB
  subgraph TB1["TB-1 Internet"]
    B["Browser"]
    P["Client POS"]
  end
  subgraph TB2["TB-2 Edge (server)"]
    WAF["WAF + anti-DDoS<br/>(Mode B)"]
    NG["Nginx: TLS, headers,<br/>static files, proxy"]
  end
  subgraph TB3["TB-3 Application (server, service user)"]
    API["apps/api (NestJS)<br/>auth · permissions · company filter · audit"]
    WK["apps/worker<br/>BIR sending · PDFs · webhooks · imports · anchors"]
    FS[("File store<br/>outside web root, encrypted")]
  end
  subgraph TB4["TB-4 Database (localhost only)"]
    DB[("MySQL 8.4<br/>eirs_app: data only<br/>eirs_migrator: schema")]
  end
  subgraph TB5["TB-5 Outside services"]
    BIR["BIR EIS"]
    WH["Client webhooks"]
    SMTP["SMTP"]
  end
  subgraph TB6["TB-6 Admin network (VPN)"]
    ADM["Staff and admins"]
  end
  subgraph TB7["TB-7 Build and release"]
    GH["GitHub: repo, Actions,<br/>signed images"]
  end
  subgraph TB8["TB-8 Backups (off-server)"]
    BK[("Encrypted backups,<br/>delete-protected")]
  end

  B --> WAF --> NG
  P --> WAF
  NG -- "127.0.0.1:3000" --> API
  API --> DB
  WK --> DB
  API --> FS
  WK --> FS
  WK -- "allowlisted egress" --> BIR
  WK -- "address-checked egress" --> WH
  WK --> SMTP
  ADM -- "SSH / admin screens" --> NG
  GH -- "deploy key, signed artefacts" --> TB3
  DB -- "binlogs + full dumps" --> BK
```

| Boundary | What crosses it | Main controls |
|---|---|---|
| TB-1 → TB-2 | Every request from the internet | TLS 1.2/1.3 (CR-1), WAF (INF-4), rate limits (WEB-2, API-5) |
| TB-2 → TB-3 | Proxied requests to the API on loopback | Trusted-proxy header handling, security headers (WEB-1) |
| TB-3 → TB-4 | All database access | `eirs_app` with least privilege, triggers (DB-2, DB-3), company filter (AZ-3) |
| TB-3 → TB-5 | BIR traffic, webhooks, email | Outbound allowlist (INF-6), BIR signing/encryption (KM-3), webhook address checks (API-7) |
| TB-6 → TB-2/3 | Staff and administrator access | VPN only, named accounts, 2-step, support grants (AU-7, AZ-4, INF-2) |
| TB-7 → TB-3 | Code and releases | Pinned actions, reviews, CODEOWNERS, signed artefacts (SC-1 to SC-6) |
| TB-4 → TB-8 | Backups | Encrypted, cannot be deleted from the server (BK-1 to BK-3) |
| Mode A: client server | The whole of TB-2 to TB-4 runs on the client's server | Hardened images, no shared secrets, signed updates (MA-1 to MA-6) |

## 3. Data flow: issuing an invoice and sending it to BIR

```mermaid
sequenceDiagram
  autonumber
  actor U as Cashier (or POS via /v1)
  participant API as apps/api
  participant DB as MySQL
  participant W as apps/worker
  participant BIR as BIR EIS

  U->>API: Issue draft (session + CSRF, or API key)
  API->>API: Validate (zod), permission, company, tax engine totals
  API->>DB: BEGIN; lock series row FOR UPDATE; lock audit chain head
  API->>DB: INSERT invoice + items + claims (insert-only), content hash
  API->>DB: INSERT eis_documents (one per transaction class), jobs
  API->>DB: INSERT audit row (hash chain); COMMIT
  API-->>U: Serial number, totals, PDF link
  W->>DB: Claim job (SKIP LOCKED)
  W->>DB: Re-check content hash of the locked invoice
  W->>BIR: Login (if token expired), submit batch (≤100, signed + encrypted)
  BIR-->>W: Acknowledgement (submitId, ackId) → status "received"
  W->>BIR: Inquiry by submitId (or callback)
  BIR-->>W: Per-document result → "registered" or "failed_needs_action"
  W->>DB: UPDATE status columns only; audit row
```

If the reply is lost (step 11), the worker does not resend blindly: it asks by `submitId` first, so BIR never gets the same document twice (system-design §8.2).

## 4. Data lineage

Where each kind of data comes from, where it is stored, and where it goes. **enc** = encrypted at rest with AES-256-GCM (CR-2).

| Data | Source | Stored in | Goes to | Retention |
|---|---|---|---|---|
| Seller details (name, TIN, address, VAT status) | Client admin (company set-up) | `companies`, snapshot in each `invoices` row | Invoice PDF, BIR payload, reports | Company life; snapshots 5 years |
| Buyer name, address | Cashier or POS | `customers`, snapshot in `invoices` | PDF, BIR payload, reports | 5 years |
| Buyer TIN | Cashier or POS | `customers.tin` (enc) + blind index; `invoices.buyer_tin` (enc) | PDF, BIR payload | 5 years |
| Line items, prices, quantities | Cashier, POS, upload | `invoice_items` (insert-only) | PDF, BIR payload, sales and reports | 5 years |
| Totals, VAT breakdown | Tax engine (computed server-side) | `invoices`, `eis_documents` (per class) | PDF, BIR payload, reports | 5 years |
| Special discount claim: name, ID type, ID number (SC, PWD, SP, NAC); child's name (SP) | Cashier or POS | `invoice_discount_claims` (enc) | Special-category reports only; never to BIR beyond the discount amounts | 5 years |
| Serial numbers | `document_series` (locked counter) | `invoices.serial_number` | PDF, BIR (`CompInvoiceId`), reports | 5 years |
| EIS unique ID | Generated at issue | `eis_documents.eis_unique_id` | BIR payload, PDF | 5 years |
| BIR credentials and signing key | BIR portal download, entered once | `bir_credentials` (enc) | Worker memory only, when signing | Until revoked |
| BIR results | BIR EIS | `transmissions`, `eis_documents` status | Screens, alerts, webhooks | 5 years |
| User accounts, password hashes, TOTP secrets | Users | `users` (TOTP enc) | Nowhere | Account life |
| Audit trail | Every change | `audit_logs` (insert-only, hash-chained), daily signed anchors | Audit screens, exports, auditors | 5 years |
| Exports | User request | `generated_files` (encrypted file) | Client download | 7 days |

Personal data never goes to logs (LG-1), job payloads (IDs only), webhooks beyond what the client's own system sent, or the license server (MA-3).

## 5. Mode A deployment (client server)

```mermaid
flowchart LR
  subgraph Client server
    N["Nginx container"] --> A["api container"]
    A --> M[("MySQL container")]
    W["worker container"] --> M
    BKC["backup container"] --> M
  end
  W -- "HTTPS" --> BIR["BIR EIS"]
  W -- "license ID only" --> LIC["Our license server"]
  REG["Our signed images"] -. "update.sh verifies signature" .-> A
```

The installer creates every secret on the client's server (MA-2). We have no standing access; support sessions are opened by the client and recorded (MA-5).
