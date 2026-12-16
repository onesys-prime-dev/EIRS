# EIRS documents

| Document | Read it for |
|---|---|
| [execution-plan.md](execution-plan.md) | What to do, in what order: build steps 0 to 9, tasks, gates, decisions, gaps to fix first |
| [system-design.md](system-design.md) | How the system is built: parts, code layout, modules, issuing, tax, BIR sending, audit, deployment, testing |
| [data-model.md](data-model.md) | Every table and column, database users and grants, triggers, retention |
| [api-and-screens.md](api-and-screens.md) | Permission matrix, every API endpoint, client API, reports, screens |
| [security-baseline.md](security-baseline.md) | Security controls (SEC-xx), standards, settings, checks |
| [dependencies.md](dependencies.md) | Approved packages (Annex A item 15.3) and recorded exceptions |
| [fake-bir-assumptions.md](fake-bir-assumptions.md) | What the fake BIR server assumes about BIR's EIS API, to check against BIR's files (S0.10) |
| [research/compliance-verification-2026-12-16.md](research/compliance-verification-2026-12-16.md) | Research findings behind the plan: BIR EIS files, RMC 110-2026, RMC 98-2026, EO 119, discounts, NPC, versions |

The company-level plans (EIRS Full Plan, System Proposal, EIRS Checklist.xlsx, Annex A files) and the Technical and Functional Specifications are kept outside this repository. When a design here changes a value in the specifications, update the specifications too: Annex A item 14 must describe the real system.
