# Client onboarding kit (Mode A)

For: our onboarding and operations staff, working with a new client's owner and IT person.
Execution-plan S8.7. What is certain and what is not is marked: **Unknown** means BIR has not published it
as of 16 December 2026 (see [the compliance research](../research/compliance-verification-2026-12-16.md)).
Do not tell a client an Unknown item as fact.

## 0. Before anything

- The client is told the real dates: e-invoicing is due **31 December 2026** for e-commerce sellers,
  large taxpayers and taxpayers using computerized accounting or invoicing software; POS users are
  deferred (RMC 98-2026). We do not install before the Step 8 release gate is passed and BIR has
  answered whether client-installed software needs ESP accreditation (research §10, question 1).
- A signed contract, a data privacy statement that says the client controls its data in Mode A, and the
  client's named data protection officer. The client registers the system with the NPC if the
  thresholds apply (NPC Circular 2022-04).

## 1. Order of work

| Step | Who | What | Done when |
| --- | --- | --- | --- |
| 1 | Client | Choose the server (their premises or a Philippine data centre; EO 119 treatment is Unknown, so ask BIR before storing outside the Philippines) and a **fixed public IP address** for it | Address written in the checklist |
| 2 | Client | Apply for the **Permit to Issue (PTI) Electronic Invoice** at their RDO. BIR acts within **20 working days**. Head office and branches share one PTI number. **Requirements for the application are Unknown** (not issued as of 14 Dec 2026): ask the RDO and write down what they ask for | PTI number in hand |
| 3 | Us | Install on the server ([deploy/mode-a/README.md](../../deploy/mode-a/README.md)), load the licence, create the company | First sign-in works, restore test done |
| 4 | Client | Sign up on the **EIS certification portal**, as the person BIR will know as the contact | Portal account |
| 5 | Client + us | Enter the client's **BIR keys** in EIRS (stored encrypted, shown once, never to us). **The keys screen and the connection test come with Step 6 and do not exist yet** | Keys saved, test connection passes |
| 6 | Client + us | Tell BIR the server's fixed address: production accepts calls only from up to **4 whitelisted addresses per application** | BIR confirms |
| 7 | Client + us | Run the **certification tests** (5 tests, 7 if a callback address is used) with the certification user guide v1.2. In certification BIR allows one call per 10 seconds | Certificate number issued |
| 8 | Us | Enter the **EIS certificate number** in the company settings. Invoices cannot be issued without it | First live invoice goes |

**Within six months of the PTI** the EIS certification must be done, or BIR may revoke the PTI. Put
the date in the checklist the day the PTI arrives.

## 2. Permit to Transmit (PTT)

Earlier plans listed a Permit to Transmit as a required step. RMC 98-2026 says it applies **only when the Commissioner gives
notice or a directive**, and e-sales reporting is separate and not yet started. So: not part of onboarding today.
If BIR issues the directive, add the step then. Do not invent a template before BIR publishes one.

## 3. What the client must provide to us

- Registered name, TIN (9 digits and branch code), RDO code, business address, whether VAT-registered.
- The first administrator's name and email address (a mailbox only that person reads).
- The server's name and address, who administers it, and the mail server details (host, port, user).
- The names of two backup officers, each with a public backup key made on an offline computer.
- The location of off-server backup storage that the server can write to but not delete from.

## 4. What we must never ask for or keep

- Their BIR keys, passwords or the authenticator codes. They type the keys into their own screen.
- Their backup private keys. We never hold them.
- A copy of their data on our PCs. Development PCs use made-up data only.

## 5. After going live

- Week 1: look at "Failed sends" on the dashboard with the client; confirm backups and the restore test date.
- Month 1: the first sample restore from the client's off-server copy.
- Give the client [the security guide](client-security-guide.md) and walk through it once.
- Tell the client how to ask for help: [remote support](../support/remote-support.md). We have no access unless they open it.

## 6. Checklist to print

```
Client: ______________________  TIN: ______________  Branch codes: ______
[ ] Contract and privacy statement   [ ] DPO named          [ ] NPC registration checked
[ ] Server ready  IP: ____________   [ ] Backup storage (write, no delete): ________________
[ ] PTI applied  date: ______  PTI no.: ____________  EIS certification due by: __________
[ ] Installed (version ____)         [ ] Licence loaded    [ ] First restore test  date: ______
[ ] Backup officers (2) keys made    [ ] Admin invited and enrolled authenticator
[ ] EIS portal account               [ ] BIR keys entered by client
[ ] Server address told to BIR       [ ] Certification tests passed  cert. no.: __________
[ ] Security guide handed over       [ ] Remote support procedure explained
```
