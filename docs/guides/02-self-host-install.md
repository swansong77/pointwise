# Guide 2: Install PointWise on your own server, and set it up for everyday use

This guide takes you from an empty server to a working PointWise that you and your household sign in to. It has two parts: **the installer** (whoever looks after the server) and **first-time setup for members** (everyone who will use it).

**Time:** about 30 minutes, most of it waiting for the first build. **Cost:** nothing beyond the server itself. PointWise needs no paid service, key or subscription to run.

## What you will end up with

- PointWise at an address such as `https://pointwise.example.com`, with HTTPS.
- One administrator account (you). No sample accounts, no published passwords.
- A real-card catalog loaded, an encrypted nightly backup, and automatic restarts after a reboot.
- Only ports 80 and 443 open. The database, Redis and the API are not reachable from outside.
- LoyaltySync and BenefitSync running and connected. Members connect loyalty programs and card issuers in Settings → Integrations, and sign in on the services' own pages at `<your address>/loyaltysync/…` and `/benefitsync/…`. PointWise never signs in anywhere itself. No real program or issuer connector is turned on until you review its terms ([sync safety](../loyaltysync-sync-safety.md)).

## Before you start

### 1. A server

| | Minimum | Comfortable |
|---|---|---|
| CPU | 2 cores | 4 cores |
| RAM | 4 GB | 8 GB (the first build is the heaviest part) |
| Disk | 20 GB | 40 GB (backups grow with use) |
| System | 64-bit Linux with Docker (Ubuntu 22.04 or 24.04, Debian 12 are what this guide uses) | |

Where it can live: a small cloud server, a spare computer or a mini PC at home, or a NAS that runs Docker. If it will hold your real card information, a machine you control at home is a perfectly good choice.

### 2. Decide how people will reach it

| Choice | Pick it when | What you need |
|---|---|---|
| **A. A public name with HTTPS** | you want to reach it from anywhere, on any device | a domain name (or a free sub-domain from a dynamic-DNS service) that points at the server, and ports 80 and 443 open to the internet |
| **B. A private address, home network only** | only people at home use it | the server's address on your network, such as `192.168.1.20`. No HTTPS, so sign-in details cross your home network unencrypted. Fine for a trusted home network, not for anything else. |
| **C. Private access from anywhere, through Tailscale** | you want remote access without exposing the server, and the phone app with notifications | the free Tailscale on the server and on each device. Install with `--tailscale` (or switch later with `bash deploy/tailscale.sh`): PointWise gets a private `https://<name>.tailXXXX.ts.net` address. Guide 7 has the steps. |

> **Who can create an account?** The installer sets up a **private server**: sign-up is closed (`PUBLIC_SIGNUP=false` in `.env`). You are the administrator; you add accounts with `deploy/make-admin.sh`, and household owners invite their members with a link. To let anyone who can reach the address sign up, set `PUBLIC_SIGNUP=true` and run the installer again; with choice A that means the whole internet, so prefer **B or C** if you open it. Servers installed before this setting keep open sign-up until you add `PUBLIC_SIGNUP=false`. A public address is also what makes password reset and e-mail links work from outside, so A and C trade convenience against exposure.

### 3. Things to have ready

- The server's address and a way to sign in over SSH.
- Your e-mail address (you become the administrator).
- Your time zone, as an IANA name such as `America/New_York` (the default), `America/Chicago`, `America/Denver` or `America/Los_Angeles`. `timedatectl list-timezones` lists them all. Use the name, not an abbreviation: `America/New_York` switches between EDT and EST by itself; a fixed `EDT` would be an hour off all winter, and the installer refuses it.
- A place to keep secrets: a password manager. The installer prints a few values you must save.
- Optional: an outgoing mail account (see "Turn on e-mail" below). Without one, PointWise works but cannot send password-reset or digest e-mails.

## The fast way: one command

On a fresh Linux server (Ubuntu, Debian, Fedora), after you have made your choice above and, for choice A, pointed the DNS name at the server (see "Choice A also needs DNS" in Part 1), sign in over SSH and run:

```bash
curl -fsSL https://raw.githubusercontent.com/swansong77/pointwise/main/deploy/get.sh | sudo bash -s -- \
  --domain pointwise.example.com --admin-email you@example.com --timezone America/New_York
```

`--timezone` can be left out: the default is `America/New_York`. For a private address instead, use `--private-address http://192.168.1.20` in place of `--domain`. Leave both options out and it asks you.

It installs what is missing (git, curl, OpenSSL and Docker through Docker's official script), opens ports 80 and 443 if the `ufw` firewall is on, downloads PointWise to `/opt/pointwise`, and runs the installer described in Part 2. When it ends, skip to "Save what it prints" in Part 2.

**If the repository is private**, the download needs a read-only access token (GitHub: Settings, Developer settings, Fine-grained tokens, this repository, Contents: read-only):

```bash
export PW_GIT_TOKEN=github_pat_xxxxxxxx
curl -fsSL -H "Authorization: token $PW_GIT_TOKEN" https://raw.githubusercontent.com/swansong77/pointwise/main/deploy/get.sh \
  | sudo PW_GIT_TOKEN="$PW_GIT_TOKEN" bash -s -- --domain pointwise.example.com --admin-email you@example.com
```

The token is used for the download only and is not stored. To get later updates from a private repository, add a read-only deploy key (Guide 3, A1).

Other settings: `PW_DIR=/somewhere` changes the install folder, `PW_BRANCH=...` the branch (the server then keeps following it), `PW_REPO=...` the repository (for a fork). Run it again at any time to refresh the download; your `.env` and data are kept.

Prefer to see what you run? Download it, read it, then run it: `curl -fsSLo get.sh <address>`, `less get.sh`, `sudo bash get.sh --domain ...`. The step-by-step version of the same thing is Parts 1 and 2 below.

## Part 1: Prepare the server

Sign in over SSH, then:

```bash
# 1. update
sudo apt update && sudo apt upgrade -y

# 2. install Docker (official script)
curl -fsSL https://get.docker.com | sudo sh

# 3. let your user run Docker, then sign out and back in
sudo usermod -aG docker "$USER"
exit
```

Sign in again and check:

```bash
docker run --rm hello-world       # prints "Hello from Docker!"
docker compose version            # v2.x
```

**Firewall.** Allow SSH, and the web ports only for choice A:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp             # choice A only (and B/C if they use these ports)
sudo ufw allow 443/tcp            # choice A only
sudo ufw enable
```

> Docker bypasses `ufw` for ports it publishes. That is safe here: the production stack publishes only Caddy's 80 and 443, nothing else.

**Choice A also needs DNS.** Create an `A` record (and `AAAA` if the server has IPv6) for your name that points at the server's public address. Check with `dig +short pointwise.example.com` that it answers with the server's address **before** you run the installer; the certificate is requested on first start, and a wrong record makes that fail.

## Part 2: Install

```bash
git clone <your repository address> pointwise
cd pointwise
```

Run the installer with the choice you made.

**Choice A, public name with HTTPS:**

```bash
bash deploy/install.sh --domain pointwise.example.com --admin-email you@example.com --timezone America/New_York
```

**Choice B or C, private address:**

```bash
bash deploy/install.sh --private-address http://192.168.1.20 --admin-email you@example.com --timezone America/New_York
```

If port 80 is already used on that machine, give a port: `--private-address http://192.168.1.20:8080`.

Leave out the options and the installer asks (for the time zone it offers `America/New_York`; press Enter to keep it). With `--yes` and no `--timezone`, it uses `America/New_York`. `PW_TIMEZONE=America/Chicago` works too, for scripts.

### What the installer does

1. Checks Docker and OpenSSL.
2. Writes `.env` (mode 600, never committed) with freshly generated random secrets: database password, session secrets, the key that encrypts stored logins, the backup passphrase, and the LoyaltySync and BenefitSync keys (`LS_MASTER_KEY`, `BS_MASTER_KEY`, the admin keys, and PointWise's tenant keys and webhook secrets). It also records the time zone as `TZ=` (checked against the server's list of zones).
3. Builds the images and starts the containers: database, Redis, API, background worker, scheduler, notification service, web app, LoyaltySync and BenefitSync (each with a worker), plus Caddy for HTTPS. Caddy passes only the sync services' consent and approval pages through; their APIs stay on the internal network. The first build takes **5 to 15 minutes**. The API applies the database migrations and loads the real-card catalog by itself.
4. Waits until each is healthy.
5. Creates your administrator account and prints a one-time password.

### Save what it prints

At the end you see:

- **Administrator e-mail and a generated password.** Shown once. Sign in, then change it (Settings).
- **`.env` location.** It holds every secret. Copy it into your password manager or an encrypted drive.
  - If you lose `TOKEN_ENC_KEY`, stored bank and mailbox logins become unreadable.
  - If you lose `LS_MASTER_KEY` or `BS_MASTER_KEY`, members must reconnect their loyalty programs or card issuers.
  - If you lose `BACKUP_PASSPHRASE`, backups cannot be opened.
- **Upgrading a server installed earlier:** `bash deploy/deploy.sh` adds any missing LoyaltySync and BenefitSync keys and starts both services. Existing values are never changed.
- **The backup passphrase.** Write it down separately from the server.

To pick your own administrator password instead, set it in the environment, not on the command line:

```bash
PW_ADMIN_PASSWORD='a long phrase with a number 7' bash deploy/install.sh --domain ...
```

(At least 10 characters, with a letter and a non-letter.)

### Check that it works

Open your address in a browser (`https://pointwise.example.com`). You should see the sign-in page. On the server:

```bash
docker compose -p pointwise-prod ps      # every service Up; backend, frontend, postgres, redis, loyaltysync, benefitsync (healthy)
```

If something is wrong, jump to "When something goes wrong" below.

## Part 3: First sign-in as administrator

1. Sign in with the e-mail and password the installer printed.
2. **Settings**, then change the password to one in your password manager.
3. Open **Admin**. You see Operations, Card Data, AI & MCP, and Backup & Migration. Look at these once:
   - **Operations**: all checks green.
   - **Backup & Migration**: the server's checks pass, and a backup exists after the first night (or press Back up now).
4. Open **Admin, Backup & Migration** and make a backup right now with your passphrase. Download it and keep it somewhere that is not this server. **A backup you have not restored is a hope, not a backup**, so do the restore test in Guide 3 once.

Your administrator account is also an ordinary member account. Many people use it for themselves; others make a second account for daily use. Both are fine.

## Part 4: Add the other people

With sign-up closed (the default), create each person's account on the server. The password is read from the environment so it does not land in your shell history; give it to them and ask them to change it in Settings:

```bash
PW_ADMIN_PASSWORD='a long password' bash deploy/make-admin.sh other@example.com
```

This makes them an administrator too. To make it an ordinary account, open **Admin**, **Users** and set their role back to USER. If you opened sign-up (`PUBLIC_SIGNUP=true`), people can instead choose **Sign up** themselves, with a password of at least 10 characters with a letter and a non-letter. To make an existing account an administrator:

```bash
bash deploy/make-admin.sh other@example.com
```

**Passkeys and two-step sign-in.** Everyone can add passkeys and turn on two-step sign-in in **Settings** (Guide 6, Step 1). Passkeys need an https address (choice A or C); they belong to that address, so if you later change `PW_PUBLIC_URL`, people add their passkeys again. If someone loses their phone and their recovery codes, open **Admin**, **Users** and choose **Reset** in the Two-step column after checking with them.

**Confirming email addresses.** Someone who signs up gets an email with a confirmation link (if mail is set up), and can send a new one from **Settings**. A Google or Apple sign-in is attached to an existing account only after its address is confirmed, so nobody can register your address first and receive your Google sign-in later. Without mail on the server, open **Admin**, **Users** and choose **Mark confirmed** after checking with the person. Accounts made with `deploy/make-admin.sh` are confirmed already.

For **a spouse, children and authorized users in one household**, one person (the account owner) holds the household and adds the others as members inside that account (Guide 6, Step 1). A member can be given their own sign-in by an invitation link (Household, Own sign-in); that is not a separate account, it is a restricted view of the household. A person who signs up separately gets a separate account, and accounts do not share data.

## Part 5: First-time setup for a member

This is what each person does once. About 10 minutes.

1. **Sign up or sign in.** You land on the Dashboard, empty at first.
2. **Settings, Profile.** Check your name. Your first name is used to greet you in briefings; it stays on the server (it is never part of what a cloud AI model could receive, see step 9).
3. **Add your cards.** Open **Wallet** and choose **Add a card**. Pick the card, add the date you opened it and its annual-fee date. The free plan holds 5 cards; see step 7 for more.
4. **Import what you already have.** Open **Import** and upload a spreadsheet or CSV (a statement export or your own tracker), or a PDF statement. Files are read on your server and the app shows what it found before saving anything. Do not upload anything you would not be willing to keep on this server.
5. **Look at Benefits.** Each card shows its credits, each with a date. Mark what you used; PointWise reminds you before each expires.
6. **Household (optional).** Open **Household**, add your spouse, children and authorized users, and say whose card is whose. This is what lets PointWise say "your spouse holds the best card for groceries" and work out the 5/24 position per person. Household needs the Pro plan.
7. **Plan.** Open **Settings, Subscription**. On your own server there is no charge: choosing **Pro** switches on unlimited cards and offers, household and offer alerts at no cost.
8. **Notifications.** In **Settings, Notifications** choose how you hear about things: in the app, by e-mail (needs mail set up, see below), or by browser notification. Turn on **Quiet Mode** if you want routine updates collected into one daily briefing, with only the critical ones sent at once.
9. **AI features (optional, off by default).**
   - **Copilot** (`/copilot`) plans and answers from your data. Switch **AI Mode** on in the command bar or Settings.
   - **Chief of Staff** (`/chief-of-staff`) ranks what needs doing, shows value at risk, a fee review and a 90-day roadmap. Switch it on in Settings.
   - Both work **without any cloud AI**: out of the box a built-in offline model answers, and everything is calculated on your server.
   - A cloud model (Anthropic, OpenAI or Gemini) is optional and needs the administrator to add a key. Even then, nothing leaves your server unless **you** give separate consent in Settings, and what is sent is a pseudonymized summary (no card numbers, names or amounts to the cent). Settings shows exactly what was sent.
10. **Spot-check.** Open **Dashboard** and **Offers**. You should see your cards, upcoming expirations and recommended next steps.

## Part 6: Everyday administration

| Task | How |
|---|---|
| Turn on e-mail | see below |
| Change the time zone | set `TZ=America/Chicago` (any IANA name) in `.env`, then `bash deploy/deploy.sh --no-pull`. Safe at any time: the database stores UTC and the background job schedule is in UTC; `TZ` changes log times, the default hour for new scheduled syncs and dates the server renders. Servers installed before this setting get `TZ=America/New_York` on their next deploy. |
| Update PointWise | `bash deploy/deploy.sh` (or automate it, Guide 3) |
| Back up | automatic every night inside Docker; `bash deploy/backup.sh` copies one to `./backups`. Copy `./backups` off the server regularly. |
| Restore | `bash deploy/restore.sh backups/<file>` (Guide 3, "Restore test") |
| See what is running | `docker compose -p pointwise-prod ps` |
| Read logs | `docker compose -p pointwise-prod logs -f --tail 100 backend` (or `frontend`, `caddy`, `worker`) |
| Stop or start | `docker compose -p pointwise-prod stop` / `start` (it also restarts itself after a reboot) |
| Add an administrator | `bash deploy/make-admin.sh someone@example.com` |
| Move to a new server | `bash deploy/migrate.sh --to you@new-server ...` ([Guide 8](08-server-migration.md)) |
| Turn on a cloud AI model | add `ANTHROPIC_API_KEY=...` (or `OPENAI_API_KEY`, `GEMINI_API_KEY`) to `.env`, then `bash deploy/deploy.sh --no-pull`. These are paid by you to the provider and optional. |

### Turn on e-mail

E-mail is used for password reset and digests. Any SMTP provider works, including the free tiers of Brevo, Mailgun and Amazon SES, your own mail host, or Gmail with an app password. Edit `.env`:

```
MAIL_DISABLED=false
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_USER=your-username
SMTP_PASSWORD=your-password
SMTP_SECURE=false          # true only for port 465
MAIL_FROM="PointWise <pointwise@your-domain.example>"
```

Then apply it with `bash deploy/deploy.sh --no-pull`. Test with **Forgot password** on the sign-in page.

### Keep it safe

- Keep the server's system updated (`sudo apt update && sudo apt upgrade`), and turn on unattended security updates.
- Use SSH keys and turn off SSH password sign-in.
- Do not open any port except 80 and 443 (or none for choice C).
- The `.env` file and `backups/` folder are private. They are in `.gitignore`; keep it that way.
- Never turn the sample accounts back on: nothing in this stack creates them.

## Move an existing PointWise to a new server

When PointWise already runs somewhere (your Mac's development stack, or an older server), you do not install from scratch. Run
one command on **that** machine instead, and it moves the code, the settings and all three databases to this server:

```bash
bash deploy/migrate.sh --to you@new-server --domain pointwise.example.com --check   # checks both machines, changes nothing
bash deploy/migrate.sh --to you@new-server --domain pointwise.example.com           # shows the plan, asks, then moves it
```

The new server only needs Part 1 (Docker). [Guide 8](08-server-migration.md) covers what moves, every option, and what to do
afterwards.

## When something goes wrong

| Symptom | Cause and fix |
|---|---|
| The installer says Docker is not usable | you did not sign out and back in after `usermod`; do that |
| The installer stops at "API did not become healthy" | `docker compose -p pointwise-prod logs --tail 80 backend`. Usually a wrong value in `.env`. |
| The certificate is not issued (browser warning, or `ERR_SSL`) | DNS does not yet point at this server, or 80/443 are blocked. Fix it, then `docker compose -p pointwise-prod restart caddy`; watch with `logs caddy`. |
| Sign-in loops or "invalid callback" | `PW_PUBLIC_URL` in `.env` differs from the address in the browser (http versus https, a missing `www.`). Make them identical, then `bash deploy/deploy.sh --no-pull`. |
| "Network error" after sign-in | the API is down: `docker compose -p pointwise-prod ps backend` |
| Port 80 or 443 already in use | the installer checks before it starts. With a private `http://` address it moves the unused HTTPS port aside by itself; if port 80 is taken it tells you which program has it and what to set (`PW_HTTP_PORT` and the same port in `PW_PUBLIC_URL`, in `.env`). With choice A (public name) HTTPS needs 80 and 443, so free them. |
| No e-mail arrives | check the SMTP values and `MAIL_DISABLED=false`; `logs backend` shows `mail to ... failed` with the reason |
| You forgot the administrator password | `bash deploy/make-admin.sh you@example.com` does not reset passwords. Use **Forgot password** (needs e-mail), or ask another administrator. |
| You want to start over | `docker compose -p pointwise-prod down -v` deletes **all data**, then delete `.env` and run the installer again |

## Next

[Guide 3](03-automated-deployment.md) updates the server by itself, takes off-site backups, and shows how to roll back.
