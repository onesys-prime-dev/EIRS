# Incident response runbook (template)

For: whoever is on call, the Technical Officer and the Compliance Officer. Execution-plan S9.2, S9.5; security-baseline IR-1 to IR-3.
**Status: prepared, not yet exercised.** Names, phone numbers and response times are blanks to fill in (response times come from System Proposal C9, which is kept outside this repository). Nothing here counts as done until the tabletop exercise at the end has been held and its findings fixed.

## 1. Severity

| Level | Meaning | Examples | First response | Who is woken |
| --- | --- | --- | --- | --- |
| SEV-1 | Data wrongly changed or exposed, the audit trail broken, or invoicing stopped for many clients | `audit-verify` found a broken chain; an invoice's content hash differs from the stored one; a database dump or key leaked; the system cannot issue for any company | [C9: ____ minutes] | On-call, Technical Officer, Compliance Officer, management |
| SEV-2 | One client or one function badly hurt | Sending to BIR stopped for a company; backups failed for more than a day; a licence server outage that is lapsing clients | [C9: ____ minutes] | On-call, Technical Officer |
| SEV-3 | Degraded, with a workaround | Slow screens; one report failing; a webhook receiver failing | [C9: ____] | On-call during office hours |
| SEV-4 | Minor | Typo, cosmetic fault | [C9: ____] | Ticket |

Rule: when in doubt between two levels, take the higher one.

## 2. Roster (fill in)

| Role | Name | Mobile | Backup person |
| --- | --- | --- | --- |
| On-call engineer (week of ____) | | | |
| Technical Officer | | | |
| Compliance Officer / data protection officer | | | |
| Management contact | | | |
| Hosting provider support | | | |

The roster is reviewed every month, and the on-call phone is tested every week (a test message that must be acknowledged).

## 3. Steps

1. **Receive and record.** Open a ticket: time found, who found it, what was seen. Never put secrets or personal data in the ticket.
2. **Level it** (section 1) and wake the people for that level.
3. **Keep the evidence before changing anything.** Take a disk or database snapshot; copy the relevant logs (`audit_logs`, the API and worker logs, Nginx logs) to the evidence folder; note the time of each copy. Do not restart or "tidy up" first unless money or data is being lost every minute, and then write down what was done.
4. **Contain.** Choose the smallest step that stops the harm:
   - a stolen API key: revoke it (Settings > API keys);
   - a stolen user session or password: lock the user, end sessions, reset the password;
   - one company's data exposed: set that company read-only (platform screen) and cut the path;
   - a stolen server key (field key, pepper, audit anchor key): start [key-rotation.md](../key-rotation.md); for a licence signing key, issue a new key pair and a release that carries the new public key;
   - a broken audit chain: stop issuing for that company, run `audit-verify`, compare with the signed anchors written outside the database.
5. **Decide the notices** with the Compliance Officer **within 4 hours** of a SEV-1/2 (section 4).
6. **Recover.** Fix the cause, restore from backup only if data is lost ([backup-and-restore.md](../backup-and-restore.md)), run `audit-verify`, check number series and the last printed invoices.
7. **Review** in writing within 5 working days of every SEV-1 and SEV-2: timeline, cause, what worked, what failed, changes with owners and dates. Changes are tracked to the end.

## 4. Notices (templates in [notice-templates.md](notice-templates.md))

| Notice | To | When | By |
| --- | --- | --- | --- |
| Serious incident report | BIR: the RDO or LTS office, in writing | Within **24 hours** (from the plan's reading of the rules; **confirm the exact trigger and addressee with BIR**, research question not yet answered). For an accredited service provider, RMC 110-2026 adds a 24-hour incident report | Compliance Officer |
| Personal data breach | NPC, and the people affected | Within **72 hours** of knowing, when sensitive or identity data is involved and harm is likely (NPC Circular 16-03). Mode A: the client is the controller and notifies; we tell them at once | Controller's DPO |
| Notice to our clients | Each affected client | Within **24 hours** of confirming that their data was involved | Management contact |
| Security advisory to Mode A clients | All Mode A clients | When a fix is released that closes a hole (with the signed update) | Technical Officer |

## 5. Contacts for outsiders

`SECURITY.md` at the repository root and `/.well-known/security.txt` on the product's site say how to report a hole (IR-4). A report is acknowledged within [C9: ____] and handled as a SEV-level ticket.

## 6. Tabletop exercise (S9.5)

Held with the Technical Officer and the Compliance Officer, at least once before Mode B opens and then yearly. One hour, one scenario, a facilitator who does not play. Record decisions and gaps.

| Scenario | Questions to answer |
| --- | --- |
| A. `audit-verify` reports a broken chain for one company at 02:00 | Who is woken? What is the first thing you do? Who may issue meanwhile? How do you prove which rows changed? Who tells the client and BIR? |
| B. A client reports that someone issued invoices in their name overnight | How do you tell a stolen password, a stolen API key and an insider apart? What do you revoke? What does the client tell BIR? |
| C. The database server is gone (ransomware) | Where is the last backup? Who holds a backup key? What is the RPO you will actually meet? What do clients do with invoices in the gap? |
| D. A dependency we use is found to be malicious | How do we find which releases and clients have it? What do we tell Mode A clients and how do they update safely? |

Output: a short report with the date, who took part, what was decided, and the fixes with owners. Gate 9 asks for it.
