# EIRS security guide for the client

For: the client's owner and the person who looks after their server. Plain words, no jargon where it can be avoided.
These are your duties under the Mode A agreement (security-baseline MA-6). We set the system up securely;
this is what keeps it so. EIRS runs on **your** server and the data stays with you.

## What you decide and keep safe

| Item | What to do |
| --- | --- |
| **Backup keys** | Two officers each keep a private backup key, offline (paper in a safe, or an offline device). Never on the server, never in email or chat. If both are lost, old backups cannot be opened and we cannot help. Check the keys yearly |
| **BIR keys** | You type them into EIRS yourself. They are stored encrypted. Do not email them or write them in a shared document |
| **Passwords and authenticator** | Every person signs in with their own password and a code from their authenticator app (or a passkey). Never share an account. Remove a person's access the day they leave (Settings > Users) |
| **Backup storage** | A place in the Philippines that the server can write to but **cannot delete from** (object lock of at least 30 days, or a share the server cannot delete from). Without it, someone who breaks into the server could also destroy the backups |
| **Server** | Install operating system updates every month and Docker updates when security fixes are published. Keep SSH open only to your administrators' addresses. Keep a firewall on |
| **Web certificate** | Keep a valid certificate for the system's name and renew before it ends. The first certificate we install lasts only 90 days |
| **Updates of EIRS** | We send a signed update. Run it within 30 days. Do not run an update that did not come from us with its signature file |
| **Data protection** | Name your own data protection officer. If you hold personal data of enough people, register with the NPC (Circular 2022-04). If personal data is lost or stolen, tell the NPC and the people affected within **72 hours** of knowing (Circular 16-03) |

## Check regularly

- **Weekly:** look at "Failed sends" on the dashboard and fix anything stuck (sending to BIR comes with Step 6). Check that the last backup is today's.
- **Monthly:** a person other than the administrator checks who has access. Do a sample restore from the off-server backups.
- **Twice a year:** a full recovery test: a new server, a restore, a check that invoices and totals match. Write down how long it took.
- **After any staff change:** remove access, change who holds a backup key if needed.

## If something goes wrong

| What happened | Do this |
| --- | --- |
| The server is down | Tell us. Issue **manual, BIR-authorized invoices** meanwhile. When EIRS is back, issue a replacement e-invoice for each, referring to the manual invoice number (RMC 98-2026) |
| You think someone got in | Switch the server's network off from the internet, tell us at once, and do not delete anything. Report to the NPC within 72 hours if personal data may be affected |
| You lost a password or phone | An administrator resets it (Settings > Users). The administrator's own reset is done with us after we check who you are |
| A backup key is lost or stolen | Tell us the same day. We add a new officer's key; new backups use it. Old backups stay readable by the keys that still exist |
| A message asks for a password, a code or a key "from EIRS support" | It is not from us. We never ask for them |

## Our access to your server

We have **no standing access**. When you ask for help, you open a support session: you give written consent, you set the
time (at most 8 hours), you give access by your own channel (for example, your own remote desktop or a VPN account
you create and then delete), and the session is written into your audit trail. See
[the remote support procedure](../support/remote-support.md). You can end it at any time.
