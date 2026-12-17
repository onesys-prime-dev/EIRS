# EIRS documents

| Document | Read it for |
|---|---|
| [execution-plan.md](execution-plan.md) | What to do, in what order: build steps 0 to 9, tasks, gates, decisions, gaps to fix first |
| [system-design.md](system-design.md) | How the system is built: parts, code layout, modules, issuing, tax, BIR sending, audit, deployment, testing |
| [data-model.md](data-model.md) | Every table and column, database users and grants, triggers, retention |
| [api-and-screens.md](api-and-screens.md) | Permission matrix, every API endpoint, client API, reports, screens |
| [client-api.md](client-api.md) | Guide for POS developers: keys, issuing, retries, webhooks, file upload |
| [key-rotation.md](key-rotation.md) | How to rotate the field encryption key |
| [backup-and-restore.md](backup-and-restore.md) | Backups: what is copied, how often, the officers' keys, restoring to a moment, the monthly test |
| [../deploy/mode-a/README.md](../deploy/mode-a/README.md) | Installing and updating EIRS on a client's server (Docker; written, not yet run) |
| [onboarding/client-onboarding-kit.md](onboarding/client-onboarding-kit.md), [onboarding/client-security-guide.md](onboarding/client-security-guide.md) | What we do with a new client (PTI, EIS certification, keys) and what the client must do to stay secure |
| [runbooks/incident-response.md](runbooks/incident-response.md), [runbooks/notice-templates.md](runbooks/notice-templates.md), [runbooks/recovery-and-load-tests.md](runbooks/recovery-and-load-tests.md) | Step 9 drafts: incident steps and roster, BIR and NPC notice templates, recovery and load test plans (prepared, not yet exercised) |
| [support/remote-support.md](support/remote-support.md) | How we may reach a client's server: consent, time limit, record |
| [security-baseline.md](security-baseline.md) | Security controls (SEC-xx), standards, settings, checks |
| [architecture.md](architecture.md) | Architecture, trust boundaries, data flow and data lineage diagrams (Annex A 14.1, 14.2) |
| [threat-models/system.md](threat-models/system.md) | Threat model for the whole system (STRIDE), with control status |
| [threat-models/step-1.md](threat-models/step-1.md) | Threat model for Step 1: sign-in, sessions, permissions, company separation, audit anchors |
| [threat-models/step-2.md](threat-models/step-2.md) to [step-5.md](threat-models/step-5.md), [step-6.md](threat-models/step-6.md), [step-7.md](threat-models/step-7.md), [step-8.md](threat-models/step-8.md) | Threat model for each later step's new features |
| [decisions/](decisions/README.md) | Decision records D-01 to D-15 |
| [dependencies.md](dependencies.md) | Approved packages (Annex A item 15.3) and recorded exceptions |
| [fake-bir-assumptions.md](fake-bir-assumptions.md) | What the fake BIR server assumes about BIR's EIS API, to check against BIR's files (S0.10) |
| [research/compliance-verification-2026-12-16.md](research/compliance-verification-2026-12-16.md) | Research findings behind the plan: BIR EIS files, RMC 110-2026, RMC 98-2026, EO 119, discounts, NPC, versions |

The company-level plans (EIRS Full Plan, System Proposal, EIRS Checklist.xlsx, Annex A files) and the Technical and Functional Specifications are kept outside this repository. When a design here changes a value in the specifications, update the specifications too: Annex A item 14 must describe the real system.
