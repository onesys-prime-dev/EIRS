# Notice templates (draft)

For: the Compliance Officer. Execution-plan S9.2; security-baseline IR-2. **Drafts for review by the Compliance Officer and a lawyer. The legal triggers and addressees must be confirmed with BIR and the NPC before first use; they are not settled in this repository.** Fill in only facts. Do not guess a cause, and never attach personal data.

## A. Serious incident report to BIR (within 24 hours)

```
To: <RDO / LTS office>            From: <name, role, EIRS provider>      Date and time sent: ________
Subject: Report of a security incident affecting the electronic invoicing system

1. Who we are: <registered name>, TIN <TIN>, <ESP accreditation / PTI numbers if any>.
2. When it began, when we found it, whether it is over: ________
3. What happened, in plain words (facts only): ________
4. Which taxpayers and which invoices or records may be affected (counts, not lists): ________
5. Whether any invoice data was changed, lost or shown to someone who should not see it: ________
6. What we have done so far: ________
7. What we will do next, and when you will hear from us again: ________
8. Contact for this incident: <name, role, mobile, email>
```

## B. Personal data breach notice to the NPC (within 72 hours of knowing)

Sent by the **controller's** data protection officer (in Mode A, the client; in Mode B, the client, with our help as their processor). We give the client what they need within 24 hours.

```
To: National Privacy Commission      From: <controller>, DPO <name>      Date and time: ________
1. Nature of the breach: what happened, when, how found: ________
2. Personal data involved (kinds, not the data) and approximate number of people: ________
3. Likely consequences for those people: ________
4. Measures taken to address the breach and to reduce harm: ________
5. Whether the people have been told, how and when: ________
6. Contact person: <DPO name, mobile, email>
(If some facts are not yet known, say so and give the date of the next update.)
```

## C. Notice to the people affected

```
Subject: A security incident involving your personal data
What happened and when: ________ (plain words)
What information about you was involved: ________
What this may mean for you, and what you can do now: ________
What we have done, and what we are doing to stop it happening again: ________
Who to contact with questions: <name, email, phone>
```

## D. Notice from us to a client (within 24 hours of confirming their data was involved)

```
Subject: Security incident affecting <client>'s EIRS data         Ticket: ________
At <time> we found <what>. It affects <which of your records, as counts>. It began at about ________ and <is / is not> over.
What we have done: ________.   What we need you to do: ________ (for example change passwords, check invoices from ____ to ____).
You may have duties to notify the NPC (within 72 hours of knowing) and BIR. We will give you the facts you need for those notices by ________.
Contact: <name, mobile>. Next update by: ________.
```

## E. Security advisory to Mode A clients

```
Subject: EIRS security update <version>             Severity: <critical/high/medium>
What is affected: ________   Fixed in: <version> (signed update; run update.sh with the bundle and its .sigstore.json)
What could happen if you do not update: ________   Workaround until you can: ________
Update within: ________ days. Questions: <contact>
```
