# Remote support procedure (Mode A)

For: our support engineers and the client's administrators. Execution-plan S8.8; security-baseline MA-5.
**Principle: we have no standing access to a client's server. The client opens each session, for a set
time, through a channel the client controls, and it is recorded in the client's own audit trail.**

## Rules

1. **Written consent for each session.** An email or ticket from the client's administrator that says what we may do, on which
   system, and from when to when (no more than **8 hours**; a longer job is several sessions). A verbal "yes" is not enough.
2. **The client's channel.** Access is by something the client controls and can switch off: a remote-desktop or
   screen-share session they start, or a temporary account and VPN access they create and delete afterwards. We never
   leave a key, a user or a tunnel behind. We never keep a password they give us.
3. **Least access.** We look at logs and settings first. We do not read invoice or customer data unless the problem cannot be
   found otherwise, and then only the records the consent names. Nothing is copied off the server unless the consent says so;
   if it does, the copy is deleted when the ticket closes and the deletion is noted on the ticket.
4. **No secrets.** We never ask for, read out or copy BIR keys, backup keys, passwords or the files in `/opt/eirs/secrets`.
5. **Two people on our side** for any change to the database or to settings: one acts, one reviews the commands from the
   ticket notes. A change is done only after a fresh backup.
6. **Everything is recorded** on the ticket: who, when, what was looked at, what was changed (commands), and the result.

## Steps

1. **Request.** The client's administrator sends the consent (template below).
2. **Open the record** in the client's audit trail. The client's administrator runs, or watches us run, on the server:

   ```sh
   /opt/eirs/ctl.sh run --rm tools pnpm --filter @eirs/api support-session \
     --tin 123456789 --who "Our engineer's name" --consent "Ticket 2027-0042" --minutes 120 \
     --reason "Why we need access"
   ```

   This records `support.session_opened` with the end time. It does not give access by itself.
3. **Work**, inside the time and the consent.
4. **Close.** At the end, or when the time runs out, whichever is first:

   ```sh
   /opt/eirs/ctl.sh run --rm tools pnpm --filter @eirs/api support-session \
     --tin 123456789 --who "Our engineer's name" --end --notes "What was done"
   ```

   Then the client removes the access they gave (account, VPN, screen-share). The administrator confirms on the ticket.
5. **Review.** Once a month, the operations lead compares the sessions on our tickets with `support.session_opened`
   and `support.session_closed` in a few clients' audit trails (the client sends an audit export). A session on a ticket
   with no record, or a record with no ticket, is investigated.

## Consent template

```
To: EIRS support        From: <client administrator name, role>      Date: ________
System: <name of the installation>  TIN: <TIN>
We ask for remote support from ____:____ to ____:____ (Philippine time), on ________ (at most 8 hours).
Reason: __________________________________________________________
You may: [ ] read logs and settings   [ ] restart programs   [ ] apply a software update
         [ ] change settings (name them): ___________________
         [ ] look at invoice or customer records (name which): ___________________
You may not copy data off the server unless ticked: [ ] copy ____________ (deleted when the ticket closes)
Access will be given by: ______________________ (our channel); we will remove it at the end.
Signed: ____________________
```

## What this does not cover

- Mode B (we host the system): its support grants are built into the platform screens and have their own rules (security-baseline AZ-4).
- Emergencies: a client who is down at night still sends the consent (a message is enough); we do not act without it.
