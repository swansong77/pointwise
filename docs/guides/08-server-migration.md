# Guide 8: Move PointWise to another server

Use this guide when PointWise already runs somewhere and should run on a different machine. The source can be the development stack on your Mac or an older server. One command, run on the machine PointWise runs on now, moves all of it: the code, the settings, and the PointWise, LoyaltySync and BenefitSync databases. It then checks the result and switches over. You do not copy files, edit `.env` or restore anything by hand.

**Time:** about 20–40 minutes, mostly the image build on the new server. PointWise stays usable during the build. It is paused only for the export and restore, a few minutes for a household-sized database. **Cost:** nothing beyond the new server.

## In short

```bash
# on the machine PointWise runs on now, in the project folder
bash deploy/migrate.sh --to you@new-server --domain pointwise.example.com --check   # checks both machines, changes nothing
bash deploy/migrate.sh --to you@new-server --domain pointwise.example.com           # shows the plan, asks "yes", then moves it
```

Then save the new server's `.env` in a password manager (step 6 below).

## What moves and what does not

| | Moves | Notes |
|---|---|---|
| Members, wallets, cards, spending, transactions, benefits, history, preferences | yes | the full PointWise backup, decrypted on the way out and re-encrypted with the new server's key |
| LoyaltySync and BenefitSync (connections, saved sign-ins, runners, run history) | yes | every table, row counts checked; moved to the new server's keys so the connections keep working |
| Settings you set in `.env` (bank, Stripe/LemonSqueezy billing, and AI provider keys, OAuth apps, feature switches, SMTP) | yes | only values the production stack reads (`docker-compose.prod.yml`); the plan lists each one |
| Values that point at the old machine (`localhost`, MailHog, Ollama on your Mac, `dev-…` keys) | no | listed in the plan as "left behind"; set a server equivalent in `.env` later if you need it |
| Development defaults (relaxed rate limits, mock billing, open sign-up) | no | the server uses production defaults |
| Secrets (database password, sign-in keys, encryption keys, service keys, backup passphrase) | no, new ones | members sign in again once. `--keep-secrets` reuses the old ones instead (see below) |
| Passkeys | no | a passkey is bound to the old address. Members add them again in Settings |
| Phone push subscriptions | no | turn notifications on again on each phone |
| Queued background jobs | no | the scheduler creates new ones |
| Old backups in `backups/` | no | copy them yourself if you want them (`scp backups/*.pwbackup you@new-server:/opt/pointwise/backups/`) |

## Before you start

**On the new server:**

1. Linux (or macOS) with Docker and Compose v2, usable by your user without `sudo`. That is Guide 2, Part 1, steps 1–3. On Ubuntu:
   ```bash
   curl -fsSL https://get.docker.com | sudo sh
   sudo usermod -aG docker $USER      # then sign out and back in
   sudo apt install -y openssl tar curl
   ```
2. A folder for PointWise that your user can write to. The default is `/opt/pointwise`. The script creates it if it can (directly, or with password-less `sudo`). Otherwise it tells you to run this once:
   ```bash
   sudo mkdir -p /opt/pointwise && sudo chown $USER /opt/pointwise
   ```
3. If you use a domain, its DNS points at the server, and ports 80 and 443 are open (Guide 2, "Decide how people will reach it").

**On the machine PointWise runs on now:**

1. PointWise is running: the development stack (`bash start.sh`) or the production stack. The script finds which one by itself.
2. The project folder is a git checkout. By default the code is copied from the last commit. Add `--worktree` to copy the folder as it is, including uncommitted changes.
3. Key-based SSH to the server works without a password prompt:
   ```bash
   ssh-copy-id you@new-server       # once, if you have not
   ssh you@new-server true          # must return without asking anything
   ```
   For a different key or port, pass them along: `--ssh-opts "-i ~/.ssh/pointwise_ed25519 -p 2222"`.

## Step by step

### 1. Choose how people will reach the new server

These are the same choices as in Guide 2:

| Option | Gives | Use when |
|---|---|---|
| `--domain pointwise.example.com` | `https://pointwise.example.com` with a free certificate | the server is on the internet and the name points at it |
| `--private-address http://192.168.1.20` | plain HTTP on your network | a home server reached only from your own network or VPN |
| `--tailscale` | private HTTPS at the machine's tailnet name | phones and laptops on your tailnet ([Guide 7](07-phone-app.md)) |
| `--hybrid` | the same private HTTPS name on your home network **and** through Tailscale | a home server used both at home and away; prepare it first with `scripts/server-clean-and-prep.sh` ([hybrid runbook](../DEPLOYMENT_HYBRID.md)) |

The time zone is taken from the current PointWise. Use `--timezone Europe/Berlin` to set another one.

### 2. Check first

```bash
bash deploy/migrate.sh --to you@new-server --domain pointwise.example.com --check
```

This checks Docker, git and openssl on this machine, and that every PointWise service is running. It checks SSH, Docker, openssl and tar on the server, and that the folder there is writable. It also looks at what is already on the server. Then it prints the plan and stops. **Nothing is changed on either machine.**

Read the plan:

- **Code:** which commit, or "this folder as it is" with `--worktree`. A warning means you have uncommitted changes that will not be copied.
- **Server state:** `empty`, `installed` (PointWise is there but has no accounts), or `has-data` (it has accounts, and the move is refused unless you add `--replace`).
- **Carried over:** the setting names that travel. Values are never printed.
- **Left behind:** settings that point at this machine.
- **Members:** how many accounts move. The script checks this number again at the end.

### 3. Run it

```bash
bash deploy/migrate.sh --to you@new-server --domain pointwise.example.com
```

It shows the same plan and asks you to type `yes`. Add `--yes` to skip the question, for example in a script. Then it works through eight steps:

| Step | What happens | PointWise here |
|---|---|---|
| 1. Check | as in `--check` | running |
| 2. Code | copies the code (git archive, or the folder with `--worktree`) and records the commit in `.pointwise-commit` | running |
| 3. Settings | the server's installer writes `.env` with fresh secrets and the new address; the carried settings are added and the result is validated | running |
| 4. Build | builds the images on the server (logged; the last lines are shown if it fails) | running |
| 5. Export | stops the services that write. Takes a full PointWise backup and exports the LoyaltySync and BenefitSync databases, all encrypted with a one-time key, and records every table's row count | **paused** |
| 6. Copy | copies the bundle over SSH to `backups/migration-<time>/` on the server and compares SHA-256 checksums | paused |
| 7. Restore and start | restores both sync databases and checks every row count. Moves the sync services to the server's keys and restores PointWise (verified). Starts everything, waits for each service to be healthy, checks that both sync services accept PointWise's new key and that the address answers, and compares the number of accounts | paused |
| 8. Switch over | stops PointWise here (its data is kept), or starts it again with `--keep-local-running` | stopped |

The one-time key travels only over SSH standard input, never on a command line or in a file. The server deletes the uploaded bundle when the restore ends, whether it succeeded or not.

### 4. Check it in the browser

Open the address the script printed and sign in with your usual email and password. Everyone signs in again once unless you used `--keep-secrets`. Look at a wallet, the dashboard and Settings → Integrations. Saved loyalty and issuer connections should be there and still connected.

### 5. Reconnect the clients

- **Browser extensions (PointWise Companion & legacy) and phone app:** change the PointWise address to the new one. Phones: open the new address and add it to the home screen again ([Guide 7](07-phone-app.md)).
- **Passkeys and push notifications:** each member adds them again in Settings.
- **PointWise Sync on your Mac** (the local runner for LoyaltySync/BenefitSync) stays paired, because its keys moved with the database. On the server, the sync services listen only on `127.0.0.1`, so reach them through SSH:
  ```bash
  ssh -N -L 4100:127.0.0.1:4100 -L 4200:127.0.0.1:4200 you@new-server &
  bash sync.sh start
  ```
  Keep that SSH session open while the runner works, or use `autossh` or a launchd job to keep it up.

### 6. Save the new secrets

The server's `.env` holds every new secret, including the backup passphrase. Without it the server's backups cannot be restored.

```bash
ssh you@new-server cat /opt/pointwise/.env
```

Put it in a password manager or on an encrypted drive. Then set up updates and off-site backups on the server ([Guide 3](03-automated-deployment.md)).

### 7. Keep the new server up to date

The folder on the server is a copy of the code, not a git checkout. The simplest way to update it is from this machine, after a change is merged:

```bash
bash scripts/promote-to-prod.sh --to you@server --dir /opt/pointwise     # checks here, then the server's deploy.sh
```

It needs the folder to be marked as production once (`bash scripts/server-clean-and-prep.sh --to you@server --apply`; the [hybrid runbook](../DEPLOYMENT_HYBRID.md) has the details). If you would rather have the server update itself (Guide 3's timer), turn the folder into a checkout once instead. Your `.env` and `backups/` are not tracked by git, so they are kept:

```bash
cd /opt/pointwise
git init -q && git remote add origin https://github.com/<you>/pointwise.git
git fetch -q origin && git reset --hard origin/main && git branch -M main && git branch -u origin/main
bash deploy/deploy.sh --no-pull     # rebuild from that commit and check it
```

Use the same branch you moved. `cat .pointwise-commit` shows which commit that was.

## Options

| Option | Meaning |
|---|---|
| `--to USER@HOST` | the new server (key-based SSH) |
| `--dir DIR` | where PointWise goes there (default `/opt/pointwise`) |
| `--ssh-opts "..."` | extra `ssh`/`scp` options, e.g. `"-i ~/.ssh/key -p 2222"` |
| `--domain`, `--private-address`, `--tailscale` | how the server is reached. Needed when the server has no PointWise yet; an existing install keeps its address |
| `--timezone ZONE` | the server's time zone (default: the current PointWise setting) |
| `--keep-secrets` | reuse this machine's sign-in and service keys, so members stay signed in. It is refused if they are development defaults, which is always the case on the development stack. Use it when moving between two real servers. With it, sessions and other short-lived records move too |
| `--keep-local-running` | start PointWise here again afterwards. Two copies then run scheduled syncs and send reminders, so turn one off soon |
| `--replace` | the server already has PointWise accounts: overwrite them. They are lost there; take a backup first (`bash deploy/backup.sh` on the server) |
| `--worktree` | copy this folder as it is, including uncommitted changes, instead of the last commit |
| `--check` (or `--dry-run`) | check both machines and show the plan; change nothing |
| `--yes` | do not ask for confirmation |
| `--help` | the summary at the top of the script |

## Examples

```bash
# Mac development stack → home server on the LAN, copying uncommitted work too
bash deploy/migrate.sh --to pat@192.168.1.20 --private-address http://192.168.1.20 --worktree

# Mac → a small cloud server with a domain, SSH on another port with its own key
bash deploy/migrate.sh --to ubuntu@203.0.113.7 --domain pw.example.org --ssh-opts "-i ~/.ssh/pw_ed25519 -p 2222"

# old server → new server, members stay signed in, folder in the home directory
bash deploy/migrate.sh --to pat@new-box --dir /home/pat/pointwise --tailscale --keep-secrets

# move again onto a server that already has a test copy
bash deploy/migrate.sh --to pat@new-box --domain pw.example.org --replace
```

## Safety

- **The old machine is never changed.** The script only reads from it, and its data stays where it was. If anything fails before step 7 finishes, the script starts PointWise there again by itself. After a successful move it is only stopped, and the stack's start command (`docker compose up -d`, or `docker compose -f docker-compose.prod.yml up -d` for a production stack) brings it back.
- **The server is not overwritten by accident.** A server with accounts is refused without `--replace`. The account check happens twice: before anything is copied, and again on the server just before the restore.
- **Everything is checked.** The bundle's checksums are compared after the copy. Every table's row count is compared after the restore. The PointWise restore runs its own verification and rolls back on a mismatch. The account count must match at the end.
- **Secrets stay off disk and off the screen.** The export is encrypted with a one-time key (AES-256, PBKDF2), which travels only over SSH standard input. Setting values are never printed. Working files on this machine live in a private temporary folder that is removed at the end. The uploaded bundle is deleted on the server.
- **No bank or issuer is contacted.** The move copies databases between your own machines. PointWise and the sync services do not sign in anywhere while it runs.

## When something goes wrong

| Message | Cause and fix |
|---|---|
| `Cannot reach … with an SSH key` | password sign-in is not used. Run `ssh-copy-id you@new-server`, or pass the key with `--ssh-opts "-i …"` |
| `Docker with Compose v2 is not usable by this user on the server` | install Docker, add your user to the `docker` group, then sign out and back in on the server |
| `Cannot create /opt/pointwise on the server` | run the `sudo mkdir … && sudo chown …` line it prints, or use `--dir` with a folder in your home directory |
| `PointWise is not running on this machine` or `… is not running here` | start it fully first (`bash start.sh`), wait until it is healthy, then run the script again |
| `The server already runs PointWise with N account(s)` | it is the right server but already in use. Add `--replace` only if those accounts may be lost |
| `Say how the server is reached` | the server is empty; add `--domain`, `--private-address` or `--tailscale` |
| `--keep-secrets: these are development defaults` | the development stack's keys are public, so they must not be reused on a server. Leave out `--keep-secrets` |
| `The build failed on the server` | the last 30 lines of the build are shown. Usually the server is out of disk space (`df -h`) or memory. Nothing here was changed, so fix it and run again |
| `… arrived damaged (checksum)` | the connection dropped during the copy. Run again |
| `the row counts differ` | the restore did not match the export (shown as a diff). The server is left stopped and the old machine starts again. Run again; if it repeats, keep the output and do not use `--replace` |
| `The API did not become healthy` | look at `docker compose -p pointwise-prod logs --tail 80 backend` on the server. Usually a carried setting is wrong. Fix it in the server's `.env`, then run the script again with `--replace` |
| `… did not answer from this server` (a warning) | the containers are healthy, but the address is not reachable yet. DNS may still point elsewhere, a firewall may be blocking it, or the certificate may still be being issued. Check again in a few minutes |
| `The move did not finish. Starting PointWise here again` | the step above it says why. The old machine is running again and unchanged; fix the cause and run again (with `--replace` if the server got as far as the restore) |

## For developers: rehearse it on one machine

`PW_MIGRATE_LOCAL_DIR` makes the "server" a folder on this machine. No SSH is used, and the server runs as a separate Docker project (`PW_MIGRATE_PROJECT`, default `pointwise-migtest`) on another port:

```bash
PW_MIGRATE_LOCAL_DIR=/tmp/pw-migtest bash deploy/migrate.sh --private-address http://localhost:8180 --worktree --keep-local-running --yes
# look at http://localhost:8180, then remove it:
docker compose -p pointwise-migtest -f /tmp/pw-migtest/docker-compose.prod.yml down -v && rm -rf /tmp/pw-migtest
```

Without `--keep-local-running` the rehearsal stops your development stack at the end, as a real move would. `docker compose up -d` starts it again.

The pieces are:

- `deploy/migrate.sh`: the part that runs on the old machine.
- `deploy/migrate-remote.sh`: the server part. Its subcommands are `state`, `settings`, `build` and `import`, and it reads secrets only from standard input.
- `sync-platform/src/cli/rekey.ts`: moves a sync service's data to the new server's keys. It re-wraps each tenant's data key and webhook secret under the new master key, moves PointWise's service key to the new one, and revokes the old admin key. It runs in one transaction and can be run again safely.
