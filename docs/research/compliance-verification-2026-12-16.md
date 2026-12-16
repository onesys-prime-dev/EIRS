# EIRS plan compliance verification

Research date: 16 December 2026. Scope: every "as reported" or "to confirm" item in the EIRS plan (`docs/` in the repo), checked against primary sources where they could be read, then against firm and news summaries.

**Status labels:** **Confirmed** = matches the plan. **Different** = the plan must change. **Unknown** = no reliable source yet.
**Source labels:** **[BIR]**, **[NPC]**, **[Law]** = read in the official text. **[Summary]** = firm, news or vendor summary only.

## How the sources were read

| Area | Best source reached | Limits |
|---|---|---|
| BIR EIS technical specs | **BIR's own files**, downloaded from the EIS Certification Portal back end: API Development Guide v2.3, JSON File Format v2.1, Certification User Guide v1.2, API Error Solution Table v1.1; RMC 98-2026 PDF | RR 8-2022, 11-2025, 26-2025 not read in full |
| RMC 110-2026 (ESP accreditation) | **Annex A**: your local copy (`EIRS system plan/RMC No. 110-2026 ANNEX A.pdf`), which has a text layer, BIR "received" stamp 12 Oct 2026. Main circular: summaries only (online copies are image scans) | Exact ESP definition and timeline clauses not read verbatim |
| RMC 98-2026, RR 7-2024 (invoicing) | RR 7-2024 full text (third-party copy, before RR 11-2024 amendments); RMC 98-2026 through summaries and the BIR PDF | RR 11-2024 changes to invoice fields not checked |
| EO 119 s. 2026 | Supreme Court E-Library copy (read through a summarising tool) | Implementing guidelines not found; signing date wording needs checking against the official PDF |
| Special discounts | RR 7-2010 full text; others through summaries | Accountant must get RR 5-2017, RR 13-2020, RR 1-2023, RR 7-2024 §6(B), RMC 38-2012 |
| Data Privacy Act | **NPC PDFs read directly**, including two circulars issued in the last month | No NPC opinion on PWD/senior ID numbers as sensitive data |
| Tech standards and versions | Official docs, release notes, npm registry | GitHub attestation rule for private repos needs a re-check |

---

## 1. The ten findings that change the plan most

1. **BIR's EIS files are newer than the plan assumes.**
   - API Development Guide **v2.3** is dated 30 Jul 2026 and was posted 15 Oct 2026. The JSON File Format is **v2.1**, dated 26 Sep 2026. Both replace the 2.0 and 2.01 versions the plan cites.
   - Debit memo is being removed: JSON v2.1 drops document type 02. Service billing (04) and official receipt (05) are already gone. Only **01 Invoice** and **03 Credit Memo** remain. Increases go on a new invoice.
2. **EIS needs one document per VAT class, not one per invoice.**
   - A customer invoice may mix VATable, zero-rated and exempt lines (RR 7-2024).
   - EIS must receive **one e-invoice per transaction class**. All of them share the invoice number, but each has **its own 24-character EIS unique ID**.
   - The data model ties one EIS unique ID to one invoice, and must change.
3. **BIR has no cancel or void service.** Corrections are new documents (a credit memo, or a new invoice) that carry a correction code and the original's ID. Issued e-invoices may never be deleted or changed.
4. **Records are kept for 5 years, not 10.** Under the EOPT Act rules (RR 7-2024 Sec. 4), counting starts the day after the return deadline. The plan's "10 years" is the old rule.
5. **Outage invoices must be replaced, not just keyed in.**
   - During downtime the taxpayer issues a BIR-authorized manual invoice. Afterwards it issues a **replacement e-invoice** that quotes the manual invoice number.
   - The plan's "enter the paper invoice under its paper number" flow must change.
6. **Mode B cannot use Hostinger or standard Cloudflare.**
   - Hostinger has no Philippine location, and a VPS location cannot be changed after set-up. Cloudflare's data-localisation regions do not include the Philippines or ASEAN.
   - Mode B needs Philippine hosting, plus a WAF the company runs itself or a local provider's.
7. **Mode A may still need ESP accreditation.**
   - RMC 110-2026 excludes only a system used exclusively by **one taxpayer and its branches** (in-house systems). It covers anyone who "commercially offers" e-invoicing software or services.
   - No source says licensed on-premise software is exempt. Do not sell Mode A until BIR answers in writing.
8. **Discount rules differ from the plan's placeholders.**
   - Senior Citizen and PWD: confirmed as 20%, VAT-exempt.
   - Solo Parent: **10%, VAT-exempt**, only on baby items for a child aged 6 or under.
   - Athletes and Coaches: **20%, not VAT-exempt.** VAT is charged on the discounted price.
   - There is also a separate **5% grocery discount** for seniors and PWDs, capped at ₱125 a week.
9. **Two new privacy circulars apply.**
   - **NPC Circular 2026-02** (2 Dec 2026) bans photocopying senior and PWD IDs. It allows recording only **name, ID type and ID number**.
   - **NPC Circular 2026-01** (24 Nov 2026) requires a privacy impact assessment for processing seniors' and PWDs' data and sensitive personal information.
10. **Several technical choices are out of date.**
    - Node 24 has been in maintenance since 20 Oct 2026; Node 26 is now Active LTS.
    - NestJS is on major 12; Prisma 7 reaches MySQL only through `@prisma/adapter-mariadb`.
    - pnpm 11 replaced `onlyBuiltDependencies` with `allowBuilds`.
    - The NIST AAL2 session timeouts are 24 hours overall and 1 hour idle (both "should").

---

## 2. BIR EIS technical specifications

| Plan item | Plan said | Finding | Status | Source |
|---|---|---|---|---|
| Document versions | Guide 2.0 (Feb 2022), JSON 2.01, cert guide 1.2 | **Guide v2.3 (30 Jul 2026), JSON v2.1 (26 Sep 2026, "BIR Change Request")**, cert guide still v1.2 (20 May 2022), Error table v1.1 | Different | [BIR] Downloads posts 1331, 19, 1074 |
| Login | AES-256 session key sent encrypted with BIR's public key; 6-hour token | Client sends a random 32-character key with user ID and password, encrypted with BIR's RSA public key. BIR returns a **token and its own session key** (two symmetric keys). Token valid **6 hours** | Confirmed, with detail | [BIR] Guide v2.3 |
| Signed headers | Signed with application key | Headers `accreditationId` (EIS Cert Number), `applicationId`, `datetime`, plus `authToken` after login. Signature keyed with the application key for login, the session key after | Confirmed | [BIR] Guide v2.3 |
| Invoice signing | JWS RS256 with taxpayer key | RSA PKCS#1 v1.5 + SHA-256 (same as RS256) | Confirmed | [BIR] Guide v2.3 |
| Batch encryption | AES-256 | **AES-256-CBC, PKCS5 padding**; BIR's sample code takes the IV from the first 16 characters of the key | Confirmed, with detail | [BIR] Guide v2.3 |
| Signing key "shown once" | Private key shown only once on BIR's portal | Not in BIR's files: the guide only says download the credentials file and keep it safe. The claim comes from bir-eis.ph | Different (unsupported) | [BIR] Cert guide v1.2 |
| Batch limits | 1–100 invoices, up to 1,000 items | Confirmed: 1–100 invoices per batch, 1–1,000 lines per invoice. **Sandbox rate limit: one call every 10 seconds** (error E19). No payload size limit found | Confirmed + new limit | [BIR] Guide v2.3 |
| EIS unique ID | 24 chars: date + EIS cert ID + control number | **YYYYMMDD + 8-digit EIS Cert Number (2-digit source code + 6 digits) + 8 uppercase letters/digits.** Wrong date → ERR002; wrong cert number → ERR006. Two guide examples are wrong; the "24 zeros" placeholder is 25 in the JSON file | Confirmed, with detail | [BIR] Guide v2.3, JSON v2.1 |
| Results | Inquiry or callback | Inquiry polling, or an optional callback to your server (**HTTP PUT**). Final registration "within the next business day" | Confirmed + detail | [BIR] Guide v2.3 |
| Certification tests | 5, or 7 with callback | Confirmed in the cert guide and RMC 98-2026 | Confirmed | [BIR] |
| Result codes | SUC001, SYN002, SYN003, SYN004, ERR001, ERR002, ERR004 | Meanings confirmed. v2.3 adds **ERR006** (cert number) and **ERR011–ERR015** (incl. RBE codes); full request error set E01–E99 | Confirmed + new codes | [BIR] Guide v2.3, Error table v1.1 |
| Clock skew | 10 minutes | Guide v2.3 says **10 minutes**; error table says 15. Design for 10 | Confirmed (conflict noted) | [BIR] |
| Approved server address | BIR-approved address for live | Production accepts calls only from **up to 4 whitelisted IPs per application**. Production URL emailed after the Permit to Transmit is approved | Confirmed + detail | [BIR] Cert guide; [Summary] |
| Cancel service | None reported | **No cancel/void service.** Services are login, submit, inquiry, callback only. Corrections are new documents with a correction code and the original's ID | Confirmed | [BIR] Guide v2.3; RMC 98-2026 |
| Document types | Invoice, service billing, OR, credit memo, debit memo | 04 and 05 deleted. **JSON v2.1 also removes 02 (debit memo)**; guide v2.3 still lists it. RMC 98-2026: decreases by credit memo, increases by new invoice | Different | [BIR] |
| VAT-class split | Separate invoices if required | **Required for EIS**: one e-invoice per TransClass (01 VATable, 02 zero-rated, 03 exempt, 04 RBE local sales), same invoice number, separate EIS unique IDs. The printed invoice can stay one document | Different (resolved) | [BIR] Guide v2.3 §5, JSON v2.1 |
| 3-day transmission | No later than 3 calendar days | From RR 8-2022 via Grant Thornton; RR text not read. No EIS rejection of late data found | Confirmed by summary | [Summary] |
| Permit to Transmit | Needed for live sending | PTT applies **only upon notice or directive from the Commissioner**; e-sales reporting is separate and not yet triggered | Different (deferred) | [BIR] RMC 98-2026 |

## 3. RMC No. 110-2026 (ESP accreditation)

| Plan item | Finding | Status | Source |
|---|---|---|---|
| Date and basis | Dated 12 Oct 2026, effective immediately. Based on NIRC 237/237-A, RR 8-2022, RR 11-2025 as amended by RR 26-2025, RMC 98-2026 | Confirmed | [Summary] KPMG US; Annex A stamp |
| **Annex A items 1–17** | Your local Annex A matches the plan's list item for item, including 4.1/4.2, 14.1–14.7, 15.1–15.5. Notable wording: item 1 sworn statement may be "notarized, electronically notarized, or apostilled". Item 15.2 names **firewall, anti-DDoS, web application firewall, anti-malware**. Item 15.3 needs a "favorable or secured result". Item 16 is a DRP "**with tested RTO and RPO**". Item 11 is required "if applicable". Applications are processed **only when complete** | Confirmed | [BIR] Annex A (local copy) |
| Scope / Mode A | Covers e-invoicing, sales reporting, migration, storage, validation, middleware and related services offered to taxpayers. Only exclusion: systems used **exclusively by one taxpayer and its branches** (stay under CAS/POS). No hosted vs on-premise line. One summary (Cleartax) says a solution "offered to a single customer" is outside scope, but also that "any company that markets a commercial solution" is an ESP | **Unknown** (risk: covered) | [Summary] KPMG, GT, QNE, Reyes Tacandong, Cleartax |
| Application window | 16–30 Oct 2026; extended to **1 Dec 2026** by a signed advisory ("Applications submitted after 01 December 2026 shall not be accepted"). No new window as of 16 Dec 2026. No accredited ESP list. BIR advisory (14 Sep 2026): no ESP is accredited and none may claim to be | Confirmed. Correction: the BusinessMirror piece of 23 Nov is an opinion column, not news | [Summary] KPMG PH; [BIR] advisory |
| Track record | Systems **"capable of processing"** at least 5 million transactions a year and **"supporting"** at least 1,000 active accounts, each of the 3 preceding years. Reads as a capacity test, not volumes processed | Different (wording) | [Summary] multiple |
| Partner route | Joint venture or consortium with a qualifying lead member is allowed (Annex A item 8) | Confirmed | [BIR] Annex A; [Summary] |
| Officers | Technical and Compliance Officers confirmed; KPMG US also lists data protection and security officers and an authorized representative | Confirmed + possible extra roles | [Summary] |
| Bonds, insurance | BIR "may require" performance bonds, cyber-risk and professional liability insurance | Confirmed (single source) | [Summary] Reyes Tacandong |
| Certifications at filing | ISO 27001/27017/27018, SOC 1/SOC 2 "**or their equivalents**"; EO 119; source code review; VAPT. Third-party certificates support but do not replace BIR testing. Unclear if all must be issued at filing | Confirmed; timing **Unknown** | [Summary]; [BIR] Annex A |
| Seven evaluation stages | Confirmed in the plan's order | Confirmed | [Summary] multiple |
| Duties after accreditation | Several sources: real or near-real time and **no later than 3 calendar days**; taxpayer owns data, no lock-in; prior approval for major changes; 5-year validity with annual review; renewal 60 days before expiry. Single source (Reyes Tacandong): resend within 3 days after an outage; incident report to RDO/LTS **within 24 hours**; BIR data requests (summary in 1 working day, full extracts in 3); fees "transparent, reasonable, proportionate, and fully disclosed before onboarding" | Confirmed (some single-source) | [Summary] |
| Demos before accreditation | Allowed if no live transactions and marked not yet authorized for production | Confirmed | [Summary] Reyes Tacandong, QNE |
| Filing office | ESP Accreditation Board Secretariat, Client Support Service, Room 610, 6th Floor, BIR National Office, Quezon City | Confirmed | [Summary] |
| Hosting under the RMC | ESP must disclose cloud and hosting providers and any foreign processor; hosting changes need prior disclosure or approval; certificate names the approved infrastructure | Confirmed | [Summary] BDB Law copy |

## 4. Taxpayer e-invoicing and invoice rules (RMC 98-2026, EOPT, RR 7-2024)

| Plan item | Finding | Status | Source |
|---|---|---|---|
| RMC 98-2026 | Dated **22 Sep 2026**, effective immediately; keeps the **31 Dec 2026** deadline (set by RR 26-2025 amending RR 11-2025) | Confirmed | [BIR] PDF; [Summary] |
| Who is covered by 31 Dec 2026 | Small, medium, large e-commerce/internet sellers (not micro); LTS taxpayers; Large Taxpayers under EOPT/RR 8-2024; taxpayers using **CAS, CBA or other invoicing software**. Deferred: exporters, RBEs, **POS users**, others named by the Commissioner | Confirmed + detail | [Summary] KPMG PH, GT, Aureada, Taxumo |
| PTI | **Permit to Issue (PTI) Electronic Invoice** needed before the first e-invoice; BIR acts in **20 working days**; head office and branches share one PTI number; a different system needs a separate PTI; a system change needs a new or amended PTI. A CAS Acknowledgement Certificate does not by itself allow e-invoicing. PTI requirements still not issued (portal forum, 14 Dec 2026) | Confirmed; requirements **Unknown** | [BIR]; [Summary] |
| EIS certification | Within **6 months** of the PTI, or the PTI may be revoked | Confirmed | [BIR] RMC 98-2026 |
| What is an e-invoice | Made by a registered system in structured form, issued electronically, data extractable and transmittable. **Not** e-invoices: Word/Excel/Sheets documents, a PDF emailed alone, printouts from systems that cannot transmit | New | [Summary] |
| Title | Must contain the word **"Invoice"**, printed prominently (e.g. "Sales Invoice") | Confirmed (resolves C14 "confirm exact title") | [Law] RR 7-2024 §6(B) |
| Seller fields | Registered name; **"VAT Reg TIN"** or **"Non-VAT Reg TIN"** with branch code; branch address | Confirmed + exact labels | [Law] RR 7-2024 |
| Buyer fields | Space for name, address, TIN; mandatory on VAT invoices for sales **₱1,000 or more to a VAT-registered buyer**; not needed for B2C | New threshold | [Law] RR 7-2024 |
| VAT presentation | VAT-inclusive total, VAT shown separately; VATable / VAT / zero-rated / exempt breakdown; "VAT-Exempt Sale" / "Zero-rated Sale" labels. **Mixed classes on one printed invoice allowed** | Confirmed | [Law] RR 7-2024 |
| Discount block | SC/PWD (and similar) block: ID number, discount breakdown, 12% VAT exemption, signature (no signature for online/app purchases) | Confirmed | [Law] RR 7-2024 (fragmentary on TIN) |
| System footer | CAS/CBA invoices print **"REPRINT"** on reprints, and at the bottom the **PTU No. or Acknowledgement Certificate Control Number, the approved series range and date issued**. No rule found requiring the software provider's name or TIN | Different (adds fields) | [Law] RR 7-2024 |
| Supplementary documents | Official receipts are supplementary only after EOPT. Delivery receipts, credit/debit memos, billing statements, etc. must print **"THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX"** | New | [Law] RR 7-2024 |
| Numbering | Serial number printed prominently; separate series per invoice type; series per branch listed in the Acknowledgement Certificate annex. No explicit "no gaps" or prefix rule found (the plan's no-gap rule is stricter, which is fine) | Confirmed | [Law] RR 7-2024 |
| Retention | **5 years** from the day after the return deadline (or late filing date); invoices included; electronic storage allowed; kept longer if a protest or refund claim is pending. 10-year rule superseded. (KPMG cites RR 5-2024; RR 7-2024 text and GT cite RR 7-2024 Sec. 4) | **Different** | [Law] RR 7-2024; [Summary] |
| Offline issuance | Issue a **BIR-authorized (ATP) manual invoice**; after restoration issue a **replacement e-invoice referencing the manual invoice number** and reconcile. No deadline stated for the replacement | **Different** | [BIR] RMC 98-2026 |
| Corrections | Never delete or alter; decreases by authorized credit memo, increases by new e-invoice, both referencing the original. Separate rules on sales adjustments pending | Confirmed | [BIR] RMC 98-2026 |

## 5. EO 119 s. 2026, hosting and WAF

| Plan item | Finding | Status | Source |
|---|---|---|---|
| EO 119 | Signed **13 July 2026** (the copy read via a summarising tool said "May"; check the PDF). Covers government data of agencies, GOCCs and SUCs. Section 2 also covers government data processed or stored by **private parties for an agency, "as defined in the implementing guidelines"** | Confirmed | [Law] SC E-Library copy |
| Residency by class | Top Secret, Secret: Philippines only. **Confidential: Philippines unless the JOC-DC (DICT + NSC) gives prior approval.** Restricted: any secured cloud. Open: any secure cloud | New | [Law] |
| Implementing guidelines | Due ~11–12 Nov 2026 (120 days). **Not found** as of 16 Dec 2026 | Unknown (overdue) | — |
| How BIR uses it | RMC 110-2026 stage 4 requires a "Certification on compliance with EO No. 119 … and applicable government data governance requirements" (Annex A 15.1). E-invoices are "official tax administration records" controlled by BIR | Confirmed | [BIR] Annex A; [Summary] |
| Who certifies 15.1 | **No issuer named**; no DICT or third-party EO 119 scheme found. Likely a sworn attestation backed by contracts, diagrams and certificates, which BIR then tests | Unknown | — |
| Hostinger | **No Philippine location** (support page updated 4 Dec 2026). VPS locations: France, Germany, Lithuania, UK, India, Indonesia, Malaysia, USA, Brazil. **Location fixed after set-up**; moving = backup and reinstall | Confirmed (blocks Mode B) | Hostinger support |
| Hyperscalers | AWS: Manila **Local Zone** (subset of services under Singapore). Azure: from Singapore/Hong Kong. Google Cloud: edge/CDN only in Manila | New | Provider sites, news |
| Philippine options | ePLDT/VITRO (incl. sovereign "Pilipinas Cloud"), Converge Cloud (Angeles sovereign-cloud DC), ST Telemedia GDC (mostly colocation), Digital Edge, YCO Cloud, Digital Halo, A-FLOW. Retail VPS products and prices not checked | New | News, provider sites |
| Cloudflare / WAF | Cloudflare Regional Services: 39 regions, **no Philippine or ASEAN region** (Singapore nearest). Safer design: network-level DDoS protection that does not decrypt traffic, plus a **WAF run on the Philippine servers** (ModSecurity or Coraza with OWASP Core Rule Set). Any foreign WAF/CDN must be disclosed to BIR | **Different** | Cloudflare docs |
| DICT programmes | No DICT list of accredited cloud/data-centre providers. **D-TAP** (Jan 2026) accredits cybersecurity firms for VAPT and assessments: using one strengthens Annex A 15.3 | New | DICT D-TAP portal; news |

## 6. Special discounts

Worked check on a ₱1,120 VAT-inclusive sale:

| Category | Rate | VAT-exempt? | Order | Customer pays | Regulation |
|---|---|---|---|---|---|
| Senior Citizen | 20% | Yes | ÷1.12 → ₱1,000, less 20% | **₱800** | RR 7-2010 §7, §10 [Law] |
| PWD | 20% | Yes | Same | **₱800** | RR 5-2017 [Summary] |
| Solo Parent | **10%** | Yes | Same order (assumed; not seen in RR text) | **₱900** | RR 1-2023 (18 Jan 2023) [Summary] |
| National Athletes and Coaches | 20% | **No** | 20% off ₱1,000 = ₱800, then 12% VAT = ₱96 | **₱896** | RR 13-2020 (27 May 2020) [Summary] |

| Plan item | Finding | Status |
|---|---|---|
| SC/PWD coverage | Medicines, doctors' fees, medical/dental/lab, land/air/sea fares, hotels, restaurants, recreation, admissions, funeral services. **Restaurant exclusions**: no 20% on children's meals, party packages, bulk orders; delivery fees not discounted (RR 7-2010 §6) | Confirmed + exclusions |
| SC/PWD groceries | Separate **5%** on basic necessities and prime commodities, **capped at ₱125 a week** (on ₱2,500 of purchases) under JAO 24-02 (2024); one report says ₱500 a month | **New category** |
| Senior utilities | 5% on electricity and water if the meter is in the senior's name and use ≤100 kWh / 30 m³ a month; **not VAT-exempt** (RR 8-2010) | New (utility sellers only) |
| Solo Parent coverage | Parent of a child aged ≤6 with income under ₱250,000 a year; baby milk, supplements, diapers, prescribed medicines and vaccines for that child. No peso cap found | Different (narrow coverage) |
| Promo stacking | Senior gets the promo **or** the 20%, whichever is higher (RR 7-2010 §5). Only one 20% per transaction for a person in two categories | Confirmed (plan T-5) |
| Group meals | Only the claimant's own share; shared dishes: **VAT-exclusive total ÷ number of diners** (RMC 38-2012). Example: ₱4,480 for 4 diners with 1 senior → senior ₱800; others ₱3,000 + ₱360 VAT; bill ₱4,160. A 2024 DOJ opinion on PWD phone/online group orders could not be found | Confirmed (plan T-4) |
| Invoice and sales book | Invoice: full price and discount shown separately; beneficiary name, **ID number**, signature (none for online); for Solo Parent also the child's name. Sales book per category: name, ID number, full sales, discount, date, invoice number. Missing name/ID disallows the seller's deduction. BIR column layouts not found | Confirmed; formats **Unknown** |
| Seller treatment | Discount deducted from gross income (not with Optional Standard Deduction); sales booked at full price; input VAT on exempt sales not creditable | New (reports) |
| Rounding | No BIR rounding rule found | Unknown (plan T-2 stays an Accounting decision) |
| Changes 2024–2026 | **RR 7-2026** (reported 17 Oct 2026): cost-sharing of seniors' medicine discounts between drug retailers, wholesalers and manufacturers. Bills pending (SB 2494; Romualdez bill). No new RA found | New (drug sellers) |

## 7. Data Privacy Act (NPC)

| Plan item | Finding | Status | Source |
|---|---|---|---|
| Discount ID data | **NPC Circular 2026-02 (2 Dec 2026)**: no photocopying of SC/PWD IDs; record only **name, ID type and ID number** where BIR rules require them; online channels may take ID images but must mask or delete them. Businesses have **180 days** after it takes effect (publication date not found) | **Different** | [NPC] |
| Privacy impact assessment | **NPC Circular 2026-01 (24 Nov 2026)** replaces Advisory 2017-03 and the PIA parts of 2023-06. PIA required for 8 categories including sensitive personal information, financial data, 10,000+ individuals a year, **elderly or PWD**, and AI. A client may ask its processor to do the PIA. Compliance ~120 days after effect (reported effective 12 Dec 2026 → ~11 Apr 2027) | **Different** (deadline) | [NPC] |
| Registration (2022-04) | Mandatory at 250+ employees, SPI of 1,000+ individuals, or likely risk; automated decision-making always. Applies to processors. **§5(B): a processor running its own system as a service registers it; if the client supplies the system (on-premise), the client registers it.** One-year validity, renew in the 30 days before expiry; new system or DPO within 20 days | Confirmed + Mode A/B split | [NPC] |
| Security (2023-06) | In force 30 Mar 2024, compliance by 30 Mar 2025; repealed 16-01. **No named algorithm** (AES-256 was in 16-01, government only). Requires MFA or encrypted links for online access to SPI, password policy, retention policy, PIA on off-the-shelf software, privacy by default, business continuity plan, encrypted removable media, log retention, processor contracts. **§10: a hosting or storage provider is a processor** | Confirmed | [NPC] |
| Breach (16-03) | Still in force. **72 hours** to NPC and data subjects; full report in 5 days; the controller notifies and must contractually require its processor to report to it. §11: TIN and financial data enabling identity fraud make a breach notifiable. Advisory 2026-02 (11 May 2026): NPC's silence is never approval. Advisory 2026-03: processors also file the Annual Security Incident Report | Confirmed + detail | [NPC] |
| Sensitive data | Individual's **TIN is SPI** (Advisory Opinion 2023-002); a company's TIN is outside the Act. PWD status/ID and senior status/ID: no NPC opinion; reading RA 10173 §3(l), both are SPI | Confirmed / Inference | [NPC]; [Law] |
| Client contracts | Client → ESP is **outsourcing (IRR §43–45, 50)**, not data sharing; 9 mandatory processor clauses (IRR §44(b)); §44(a) requires stating the **geographic location** of processing | Different (contract type) | [NPC] IRR |
| Transfers abroad | No localisation rule in the DPA; client stays accountable (IRR §50); NPC model clauses (Advisory 2024-01) voluntary. (EO 119 and RMC 110 still drive Philippine hosting for BIR data) | Confirmed | [NPC] |
| Penalties | Circular 2022-01: fines 0.25–2% (major) or 0.5–3% (grave) of prior-year gross income, capped ₱5M per act; registration failures ₱50k–200k | New | [NPC] |

## 8. Technical standards and versions

| Plan item | Finding | Status | Source |
|---|---|---|---|
| OWASP ASVS 5.0 | 5.0.0 (30 May 2025) is current; 17 chapters V1–V17. **MFA = req. 6.3.3 at Level 2**. V7 sets no fixed times; 7.1.1, 7.3.1, 7.3.2 (L2) require documented idle and absolute timeouts with reasons for any departure from NIST. V16: e.g. 16.3.1 log all authentication, 16.4.2 tamper-protected logs | Confirmed | OWASP |
| NIST SP 800-63B-4 | Final **31 July 2025**. 15-char minimum single-factor, 8 with MFA; support ≥64; blocklist; no composition rules or forced rotation; ≤100 consecutive failures. **AAL2 reauthentication: 24 h overall, 1 h idle (SHOULD)**; 12 h / 15 min belong to AAL3. TOTP allowed at AAL2 but AAL2 must also **offer** a phishing-resistant option | Different (values; passkeys) | NIST |
| Argon2id | m = 19 MiB, t = 2, p = 1 still a listed minimum | Confirmed | OWASP cheat sheet |
| pnpm | pnpm 12 exists (12.0.0 26 Aug 2026; repo's 12.11.2 is 9 Oct 2026); current **12.29.0**; 13.0.0-alpha.0 on 11 Dec 2026; no advisory on 12.11.2. **Settings live in `pnpm-workspace.yaml`** (`.npmrc` only for auth, registry, TLS, proxy). **`onlyBuiltDependencies`/`neverBuiltDependencies`/`ignoredBuiltDependencies` removed in pnpm 11 → `allowBuilds` map.** Build scripts blocked by default; `strictDepBuilds` default true; `minimumReleaseAge` (minutes) default **1440**, plus `minimumReleaseAgeExclude`, `minimumReleaseAgeStrict`; **`trustPolicy` default `off`** (set `no-downgrade`); `blockExoticSubdeps` default true; pnpm 12 errors on misspelled settings | Different (names) | pnpm docs, releases |
| Node.js | **Node 24 → Maintenance LTS 20 Oct 2026, EOL 30 Apr 2028. Node 26 Active LTS since 28 Oct 2026** | Different | nodejs/Release |
| NestJS | Major **12** (12.0.0 27 Aug 2026; latest 12.7.0) | Update | npm |
| Prisma | **7** is current stable (`@prisma/client` 7.10.1); 8 is RC but the `prisma` CLI `latest` tag points to 8.0.0-rc.43 → **pin exact versions**. Prisma 7 reaches MySQL via **`@prisma/adapter-mariadb`** (no mysql2 adapter); interactive transactions time out after **5 s** by default. MySQL 8.4 support confirmed on the Prisma 8 docs page. `mariadb` driver had high-severity advisories in Aug/Oct 2026, **fixed in 3.5.4** | Different (adapter, pins) | Prisma docs, npm |
| MySQL | 8.4 LTS: premier to **30 Apr 2029**, extended to **30 Apr 2032**. 9.7 is the new LTS (21 Apr 2026). 8.0 ended Apr 2026. 8.4 documents `SKIP LOCKED`/`NOWAIT` and column-level `UPDATE (col)` grants | Confirmed | MySQL manual, endoflife.date |
| Libraries | `@node-rs/argon2` 2.2.2, `otplib` **13.6.0** (new major since Jan 2026; API changes not checked), `jose` 6.3.1: no advisories | Update | npm |
| GitHub attestations | SLSA v1.0 Build L2 (L3 with reusable workflows); `actions/attest@v4`. A docs excerpt says **attestations on private repos need GitHub Enterprise Cloud** (re-check). cosign maintained (v3.1.6) | Unknown → plan fallback | GitHub docs |

---

## 9. Changes needed in the EIRS docs

| Doc and section | Change |
|---|---|
| **system-design.md §8.1** | Rewrite login: client key + returned session key + 6 h token; headers `accreditationId`, `applicationId`, `datetime`, `authToken`; RSA PKCS#1 v1.5 SHA-256 per document; batch AES-256-CBC/PKCS5 with BIR's IV rule. Pin to guide v2.3 / JSON v2.1 (`v2_3/` folder). Callback is HTTP PUT |
| **system-design.md §8.2** | Throttle the certification environment to **one call per 10 s** per application (E19). Split each invoice into **one EIS document per TransClass** before batching. Add ERR006, ERR011–015 and E01–E99 to `classifyError`. Clock guard at **10 minutes** |
| **system-design.md §8.3** | Add a status between "received by BIR" (batch reference) and "registered" (final result, "within the next business day"). Base the 24 h and 48 h alerts on **received**, not registered |
| **system-design.md §6.3, §6.4; data-model.md §3 `discount_rules`** | Add rule fields: `vat_exempt`, **`vat_applied_after_discount`** (Athletes and Coaches), `discount_base` (VAT-exclusive), `eligible_item_flag`, `cap_amount` + `cap_period` (₱125/week grocery 5%), `excluded_item_flags` (children's meals, party packages, delivery fees). Seed: SC 20% exempt; PWD 20% exempt; SP 10% exempt (child ≤6 items); NAC 20% not exempt; SC/PWD grocery 5% capped. Mark T-4 and T-5 as answered by RMC 38-2012 and RR 7-2010 §5; T-1, T-2 (rounding) stay with Accounting |
| **system-design.md §7.1; data-model.md §5** | Move `eis_unique_id` from `invoices` to a new table **`eis_documents`** (`document_type, document_id, trans_class ENUM('01','02','03','04'), eis_unique_id CHAR(24) UNIQUE, amounts, transmission_status, bir_reference`). EIS ID format: `YYYYMMDD` + 8-digit EIS Cert Number + 8 `[A-Z0-9]`. Drop the "VAT-class split creates several invoices" option: the printed invoice stays one |
| **system-design.md §7.2; data-model.md §5; api-and-screens.md §1, §2** | Remove **debit memos** (doc type 02) from v1, or keep them behind a setting until BIR confirms; increases go on a new invoice. Credit memo carries the correction code and original's ID. Rename `memo.issue` → `credit_memo.issue` |
| **system-design.md §7.2 (manual invoices); data-model.md §5** | Replace "enter paper invoice under its paper number" with **issue a replacement e-invoice** (normal e-series number) that stores `replaces_manual_invoice_no` and date; reconciliation report of manual vs replacement |
| **system-design.md §7.4; api-and-screens.md §5** | Invoice template: title containing "Invoice"; "VAT Reg TIN"/"Non-VAT Reg TIN" + branch code; buyer fields mandatory for VAT sales ≥ ₱1,000 to VAT-registered buyers; VAT breakdown labels; discount block (ID number, signature line except online); **footer: Acknowledgement Certificate / PTU number, approved series range, date issued**, plus software name and version; **"REPRINT"** on reprints. Supplementary documents print "THIS DOCUMENT IS NOT VALID FOR CLAIM OF INPUT TAX". Add AC/PTU number and series range to `companies` / `document_series` |
| **data-model.md §4, §5 (claims tables)** | Remove `holder_tin` (not required; NPC 2026-02 allows name, ID type, ID number). Add `id_type`, `child_name` (Solo Parent). Never store ID images; if a future online channel takes images, mask/delete per NPC 2026-02 |
| **data-model.md §13; security-baseline.md AL-4, PR-4** | Retention **5 years** from the day after the return deadline (longer if a protest/refund is pending), replacing "planned 10 years". Ask BIR whether ESPs have a longer duty under RMC 110 |
| **execution-plan.md 1.2 D-12; security-baseline.md INF-4, INF-7** | Mode B: Hostinger ruled out (no PH location). Short-list ePLDT/VITRO, Converge Cloud, others. WAF: self-run ModSecurity or Coraza + OWASP CRS on the PH servers; DDoS protection that does not decrypt; disclose any foreign processor. Cloudflare only if BIR accepts foreign processing |
| **execution-plan.md 1.1 / 1.3; system-design.md §15** | Update "blocked" items: EIS specs, ID format, VAT split, cancel method and title are **resolved**. Still open: Mode A scope, EO 119 certifier, PTI requirements, special sales book formats, production URL, debit memo |
| **execution-plan.md S0.10** | Record that the v2.3 guide, JSON v2.1, cert guide v1.2 and error table v1.1 are on the portal (Downloads 1331, 19, 1074) and must be saved to `docs/bir/` (private repo only) |
| **execution-plan.md Step 8 / risks** | Add the **PTI** step (20 working days) before a client's first e-invoice; EIS certification within 6 months; PTT only on Commissioner's directive. Note **POS users are deferred** from the 31 Dec 2026 deadline |
| **security-baseline.md AU-5, §4** | Keep 15 min idle / 8 h absolute (stricter than NIST AAL2 24 h / 1 h), and record the reason (ASVS 7.1.1). Plan **passkeys/WebAuthn** as an option at AAL2 (NIST requires offering a phishing-resistant option) |
| **security-baseline.md AU-2** | Note NIST 800-63B-4 (31 Jul 2025): 8 minimum with MFA, 15 single-factor; 12 stays valid because MFA is required |
| **security-baseline.md SC-2; execution-plan.md S0.4, F4** | Use pnpm 12 names in `pnpm-workspace.yaml`: `allowBuilds`, `strictDepBuilds: true`, `minimumReleaseAge` (≥1440), `minimumReleaseAgeExclude`, **`trustPolicy: no-downgrade`**, `blockExoticSubdeps: true`. Remove `onlyBuiltDependencies`. Consider pnpm 12.29.0 |
| **security-baseline.md SC-6** | If private-repo attestations need Enterprise Cloud, fall back to cosign key-based signing plus SBOM and checksums |
| **security-baseline.md KM-3** | Drop "shown once on BIR's portal"; say the credentials file is downloaded once and stored encrypted |
| **security-baseline.md CR-5** | Record BIR's mandated AES-CBC and IV rule as a contained exception inside `packages/bir-adapter` |
| **security-baseline.md PR-1–PR-3, IR-2** | PIA under NPC 2026-01 (by ~11 Apr 2027). Mode A: client registers the system; Mode B: we register as processor (§5(B)). Client contract = outsourcing agreement with IRR §44(b) clauses and location of processing. Annual Security Incident Report as processor |
| **system-design.md §2 libraries; .nvmrc; package.json engines** | Decide Node 26 (Active LTS) vs staying on 24 (maintenance to Apr 2028). NestJS 12. Prisma 7 with `@prisma/adapter-mariadb` and `mariadb` ≥ 3.5.4, exact pins (not `latest`). Set the interactive transaction timeout explicitly for the issue transaction. otplib 13 |
| **execution-plan.md risks (A2 G2)** | Track record is "capable of processing", so a load-test and capacity evidence may count, but annual records for 3 years are still needed. JV/consortium route confirmed |

## 10. Decisions and questions

**For BIR (send in writing to the ESP Accreditation Board Secretariat, Room 610):**

1. Does a vendor licensing software that each taxpayer runs on its own servers (Mode A) need ESP accreditation, given the exclusion only for systems used exclusively by one taxpayer?
2. Who may issue the EO 119 certification (Annex A 15.1), and how is e-invoice data classified under EO 119 (Confidential would require Philippine storage)?
3. Must ISO 27001/27017/27018 and SOC 1/SOC 2 certificates be issued at filing, and what counts as an "equivalent"?
4. Is debit memo (type 02) supported in production, given JSON v2.1 removes it?
5. What does a PTI Electronic Invoice application require?
6. Are there prescribed column layouts for the Senior Citizen, PWD, Athletes and Coaches, and Solo Parent sales books?
7. Is there a deadline for replacement e-invoices after downtime?
8. Does an ESP have any retention duty beyond the taxpayer's 5 years?
9. When will the next accreditation window open?

**For Accounting:**

1. Approve the four rule rows in section 6, plus the 5% grocery rule and its weekly cap.
2. Decide rounding (no BIR rule found).
3. Confirm the Solo Parent order of computation from RR 1-2023.
4. Get the official texts: RR 5-2017, RR 13-2020, RR 1-2023, RR 7-2024 §6(B), RMC 38-2012, RR 7-2026 and JAO 24-02.

**For management:**

1. Choose a Philippine host for Mode B and staging, and a self-run WAF approach.
2. Decide whether to keep selling or preparing Mode A before BIR's written answer.
3. Decide whether to go after the track record directly or through a JV/consortium.
4. Appoint the DPO and start the PIA under NPC 2026-01.
5. Make the GitHub repo private before BIR files from the EIS portal go into `docs/bir/`.

**For the dev lead:**

1. Choose Node 26 or Node 24.
2. Apply the pnpm 12 setting names.
3. Re-check GitHub attestation availability on the plan you pay for.

## Sources

- **BIR EIS Certification Portal:**
  - Downloads post 1331: API Development Guide v2.3 and JSON File Format v2.1 — https://eis-cert.bir.gov.ph/#/downloads/1331
  - Post 19: Certification User Guide v1.2 — https://eis-cert.bir.gov.ph/#/downloads/19
  - Post 1074: API Error Solution Table v1.1 — https://eis-cert.bir.gov.ph/#/downloads/1074
- **BIR, RMC No. 98-2026** (22 Sep 2026) — https://bir-cdn.bir.gov.ph/BIR/pdf/RMC%20No.%2098-2026%20redacted.pdf
- **BIR, RMC No. 110-2026 Annex A** (received 12 Oct 2026) — local copy; online at https://assets.kpmg.com/content/dam/kpmgsites/ph/pdf/InTAX/2026/RMC-No-110-2026-ANNEX-A.pdf
- **BIR Tax Advisory** extending the ESP window to 1 Dec 2026 — https://assets.kpmg.com/content/dam/kpmgsites/ph/pdf/InTAX/2026/Signed-Tax-Advisory-ESPS-redacted.pdf
- **RMC 110-2026 summaries:**
  - KPMG PH — https://kpmg.com/ph/en/insights/2026/10/special-intax-october-2026-issue-1-volume-3.html
  - KPMG US — https://kpmg.com/us/en/taxnewsflash/news/2026/10/philippines-accreditation-framework-e-invoicing-service-providers.html
  - Grant Thornton PH — https://www.grantthornton.com.ph/insights/articles-and-updates1/tax-notes/bir-issues-rmc-110-2026-on-electronic-invoicing-service-providers-esps-accreditation/
  - Reyes Tacandong — https://www.reyestacandong.com/bir-rmc-no-110-2026-esp-accreditation-requirements/
  - QNE — https://qne.cloud/ph/bir-rmc-110-2026-esp-accreditation-requirements/
  - Cleartax — https://www.cleartax.com/ph/bir-e-invoicing-service-provider-rules
  - BDB Law copy — https://bdblaw.com.ph/images/advisory/226%20-%20BIR%20RMC%20No.%20110-2026.pdf
- **RMC 98-2026 summaries:**
  - KPMG PH — https://kpmg.com/ph/en/insights/2026/09/special-intax-september-2026-issue-1-volume-2.html
  - Grant Thornton PH — https://www.grantthornton.com.ph/insights/articles-and-updates1/tax-notes/rmc-no-98-2026-prescribing-policies-and-guidelines-on-the-issuance-of-electronic-invoice-under-rr-no-8-2022-and-rr-no-11-2025-as-amended-by-rr-no-26-2025/
  - Aureada Law — https://www.aureadalaw.com/post/bir-electronic-invoicing-rules-under-rmc-no-98-2026-what-philippine-businesses-need-to-know-before
  - Taxumo — https://www.taxumo.com/blog/bir-eis-explained-new-pti-and-downtime-rules-under-rmc-no-98-2026/
- **RR 7-2024 full text** (third-party copy) — https://www.offshore-management.com.ph/blog/wordpress/wp-content/uploads/2024/05/RR-7-2024_Full.pdf
- **Grant Thornton PH, record preservation under EOPT** — https://www.grantthornton.com.ph/insights/articles-and-updates1/tax-notes/eopt-is-here-updates-on-the-preservation-of-book-of-accounts-and-changes-in-taxpayer-registration/
- **EO No. 119 s. 2026:**
  - Supreme Court E-Library — https://elibrary.judiciary.gov.ph/thebookshelf/showdocs/5/101813
  - DataGuidance — https://www.dataguidance.com/opinion/philippines-executive-order-no-119-establishes
- **Hosting and WAF:**
  - Hostinger server locations — https://www.hostinger.com/support/1583267-where-are-hostinger-servers-located/
  - Cloudflare region support — https://developers.cloudflare.com/data-localization/region-support/
  - DICT D-TAP — https://dtap.dict.gov.ph/
- **Special discounts:**
  - RR 7-2010 — https://dev.lawyerly.ph/laws/55830
  - Grant Thornton PH (PWD) — https://www.grantthornton.com.ph/insights/articles-and-updates1/lets-talk-tax/implementing-the-pwd-tax-incentives/
  - Conventus Law (solo parents) — https://conventuslaw.com/report/philippines-solo-parents-discounts-and-vat-exemption/
  - Spin.ph (athletes) — https://www.spin.ph/life/guide/bir-makes-20-discount-for-nat-l-athletes-and-coaches-reality-a4598-20200530
  - RMC 38-2012 — https://www.scribd.com/document/558579779/64655RMC-No-38-2012
- **NPC:**
  - Circular 2026-02 — https://privacy.gov.ph/wp-content/uploads/2026/12/02-Dec-2026-Circular-Guidelines-on-the-Processing-of-Personal-Data-for-the-Availment-of-Privileges.pdf
  - Circular 2026-01 — https://privacy.gov.ph/wp-content/uploads/2026/11/24-Nov-2026-Circular-Updated-Guidelines-on-the-Conduct-of-PIA-newspaper-pub.pdf
  - Circular 2022-04 — https://privacy.gov.ph/wp-content/uploads/2023/05/Circular-2022-04.pdf
  - Circular 2023-06 — https://privacy.gov.ph/wp-content/uploads/2024/03/NPC-Circular-Repeal-16-01-Signed.pdf
  - Circular 16-03 — https://privacy.gov.ph/wp-content/uploads/2022/01/sgd-npc-circular-16-03-personal-data-breach-management.pdf
  - Circular 2022-01 — https://privacy.gov.ph/wp-content/uploads/2022/08/NPC-CIRCULAR-NO.-2022-01-GUIDELINES-ON-ADMINISTRATIVE-FINES-dated-08-AUGUST-2022-w-SGD.pdf
  - DPA IRR — https://privacy.gov.ph/implementing-rules-regulations-data-privacy-act-2012/
- **Standards and versions:**
  - NIST SP 800-63B-4 — https://pages.nist.gov/800-63-4/sp800-63b.html
  - OWASP Password Storage Cheat Sheet — https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
  - pnpm settings — https://pnpm.io/settings
  - pnpm 11 release — https://pnpm.io/blog/releases/11.0
  - pnpm 12 release — https://pnpm.io/blog/releases/12.0
  - Node.js release schedule — https://github.com/nodejs/Release
  - MySQL end-of-life dates — https://endoflife.date/mysql

The full notes, with every citation, are in `research_notes/EIRS plan compliance verification/` (seven files).
