# PointWise on a home server: LAN + Tailscale

This runbook covers running PointWise on a computer at home (in the examples, a Mac at `192.168.1.20`: use your own server's address). It is reached at **one private `https://` address**, on your home network and from anywhere through Tailscale, and nothing is opened to the internet. It covers:

| Part | What |
|---|---|
| [0](#0-one-time-preparation-of-the-server) | One-time setup of the server: SSH key, Docker, Tailscale, power |
| [1](#1-clean-up-and-prepare-server-clean-and-prepsh) | `scripts/server-clean-and-prep.sh`: back up and remove old test installs, firewall, certificate |
| [2](#2-move-your-data-there-once) | Move your current PointWise (data, settings, sync services) there, once |
| [3](#3-the-name-on-your-home-network) | Make the address work on your home network |
| [4](#4-promote-updates-promote-to-prodsh) | `scripts/promote-to-prod.sh`: ship merged code with one command |
| [5](#5-check-both-networks) | Check both networks, sign-in, cookies, passkeys, push, Google sign-in |
| [6](#6-when-something-goes-wrong) | Troubleshooting, undo, restore |

Every command below runs **on your development Mac, in the project folder**, unless it says "on the server".

## How it works

```
                 https://home-server.tailXXXX.ts.net      (one address, one certificate, one sign-in)
                 /                                   \
  home Wi-Fi: DNS entry → 192.168.1.20          away: Tailscale (MagicDNS) → 100.x.y.z
                 \                                   /
            the server, ports 80/443: Caddy (Tailscale's certificate for the name)
            ├── /               → web app (sign-in, pages)  → API → Postgres, Redis
            └── /loyaltysync/…, /benefitsync/…  → the sync services' own consent pages
  http://192.168.1.20  → redirected to the https address
  firewall (pf): 80/443 only from 192.168.1.0/24, the tailnet (100.64.0.0/10) and the server itself
```

**Why one address.** Sign-in (NextAuth) has a single address, and it uses it for redirects and for its `__Host-`/`Secure` cookies. Passkeys, push notifications, the phone app and the browser's crypto only work on an `https://` origin, and a passkey belongs to exactly one name. A second address on plain `http://192.168.1.20` would therefore mean no passkeys, no push, no Google sign-in and unencrypted cookies at home. With one `https` name everywhere, all of these behave the same at home and away, and a phone moving between them stays signed in.

The certificate is the free one Tailscale issues for the machine's `ts.net` name (`tailscale cert`, from Let's Encrypt). Caddy serves it itself, and the server renews it weekly.

The pieces:

| File | Role |
|---|---|
| `scripts/server-clean-and-prep.sh` → `deploy/server-prep.sh` | audit, back up and remove test leftovers; check Docker, Tailscale and sleep; certificate; firewall |
| `deploy/install.sh --hybrid`, `deploy/migrate.sh --hybrid`, `deploy/hybrid.sh` | write the hybrid settings (`PW_ACCESS=hybrid`, see [environment variables](environment-variables.md)) |
| `deploy/Caddyfile.hybrid` | the web server: the name with the certificate, and http → https |
| `deploy/check-env.sh` | the server's settings are complete (run before every promotion) |
| `scripts/promote-to-prod.sh` | checks here → ship the commit → the server's `deploy/deploy.sh` → checks from here |
| `deploy/launchd/com.pointwise.tscert.plist` (Linux: `deploy/systemd/pointwise-tscert.*`) | weekly certificate renewal |

## 0. One-time preparation of the server

On the **server** (the Mac at 192.168.1.20):

1. **Keep its address.** In your router, give it a DHCP reservation for `192.168.1.20`.
2. **Turn on SSH.** System Settings → General → Sharing → **Remote Login** on. Allow your user only.
3. **Install Docker Desktop**, open it once, and in Settings → General turn on **Start Docker Desktop when you sign in**. Turn on automatic login for this user, or stay signed in, because Docker Desktop only runs while someone is signed in.
4. **Never sleep.** `sudo pmset -a sleep 0`. Also turn on System Settings → Energy → **Start up automatically after a power failure**.
5. **Install Tailscale** (the standalone download from tailscale.com is the safest choice, see [Troubleshooting](#6-when-something-goes-wrong)) and sign in. In the [Tailscale admin console](https://login.tailscale.com/admin/dns), DNS page: turn on **MagicDNS**, then under **HTTPS Certificates** choose **Enable HTTPS**. Optionally rename the machine there (Machines → … → Edit machine name); the name becomes part of the address.

On your **development Mac**:

```bash
ssh-keygen -t ed25519            # only if you have no key yet (~/.ssh/id_ed25519)
ssh-copy-id you@192.168.1.20     # once; afterwards no password is asked
ssh you@192.168.1.20 true        # must return without a password prompt
```

Your development Mac should also run Tailscale, so the promotion script can check the Tailscale path too.

## 1. Clean up and prepare (`server-clean-and-prep.sh`)

### Audit first (changes nothing)

```bash
bash scripts/server-clean-and-prep.sh --to you@192.168.1.20
#   or: make server-prep TO=you@192.168.1.20
```

It copies `deploy/server-prep.sh` to `~/.pointwise-prep` on the server and runs it there. It then lists:

- **Docker:** projects, containers outside a project, and volumes left without containers.
- **Jobs:** launchd jobs (`~/Library/LaunchAgents`, `/Library/LaunchAgents`, `/Library/LaunchDaemons`; systemd units on Linux).
- **Other processes:** pm2 apps, and running Homebrew services (Caddy, nginx, Postgres, Redis).
- **Web server configs:** Caddy/nginx configs that mention PointWise or its ports.
- **Settings:** a `.env` already sitting in `/opt/pointwise` from an earlier install.
- **Ports:** who listens on PointWise's ports.

It then checks production readiness: Docker can pull images, Tailscale is up with HTTPS certificates on, the LAN address, and sleep.

Each item has a class:

| Class | Meaning | With `--apply` |
|---|---|---|
| `test` | named `pointwise*`, `cardpointers*`, `loyaltysync*`, `benefitsync*` or `project-analysis*`, runs `pointwise/*` images, or a `com.pointwise.*` job | backed up, then removed (asks for each) |
| `review` | might be PointWise's, might be yours: a Caddy/nginx/Postgres/Redis service, a proxy config using ports 3000/4000/4100/4200 | only with a yes to that item; never with `--force` |
| `protected` | production (once prepared, below) and the PointWise firewall job | never touched |
| `other` | everything else, including Tailscale, Docker and the system's own jobs | never touched (most are not even listed) |

### Then apply

```bash
bash scripts/server-clean-and-prep.sh --to you@192.168.1.20 --apply     # asks before each item; sudo asks for your password
bash scripts/server-clean-and-prep.sh --to you@192.168.1.20 --force     # no questions (review items are skipped)
```

For each test item, in this order:

1. **Back up** on the server to `pointwise-<UTC time>/` (mode 700, owned by you) in the backup folder: on macOS `~/.local/backups` (no sudo needed), on Linux `/var/backups`. For an external drive, add `--backup-root /Volumes/<drive>/backups`. The folder holds:
   - `settings/…`: every `.env`, `backend/.env` and `frontend/.env.local` of that project;
   - `postgres-<project>.sql.gz`: a `pg_dumpall` of a running PointWise Postgres (checked with `gzip -t` before anything is removed);
   - `volume-<name>.tgz`: every volume of the project, archived from inside Docker and checked;
   - `jobs/`, `proxy/`: copies of removed launchd/systemd files and disabled proxy configs;
   - `MANIFEST.txt`: SHA-256 of every file.
2. **Remove:** the containers, then each volume **only after its archive checked out**, then the project's networks. launchd/systemd jobs are unloaded and deleted, and pm2 apps deleted. A proxy config is renamed to `*.disabled-<time>`; reload that web server yourself. A project's folder is never deleted.

If a backup step fails, the script stops and nothing of that item is removed. On Linux without sudo, backups go to `~/.local/backups/` instead.

Then it **prepares** the server:

- **Production folder:** creates `/opt/pointwise` (owned by you) and writes `.pw-production` there. From then on, this folder's stack, settings and jobs are **protected**: running the script again never touches production.
- **Certificate:** gets Tailscale's certificate for the name into `/opt/pointwise/deploy/certs` (never committed).
- **Firewall (macOS):** installs pf rules that allow TCP 80/443 only from your LAN range (`192.168.1.0/24`, or `--lan-cidr`), the tailnet (`100.64.0.0/10`, `fd7a:115c:a1e0::/48`) and the server itself, and drop the rest.
  - The rules live in `/etc/pf.anchors/com.pointwise` and are loaded at boot by `/Library/LaunchDaemons/com.pointwise.pf.plist` into the anchor `com.apple/250.PointWise`, so `/etc/pf.conf` is not edited.
  - Other ports, Tailscale itself (UDP 41641) and outgoing traffic are untouched.
  - Undo with `--firewall-off`.
  - On Linux, the script prints `DOCKER-USER` iptables rules instead, because Docker's published ports bypass ufw.

Your home router already keeps the internet out (no port forwarding). The firewall is a second layer, for the day something on the network does forward a port.

Running the script again changes nothing new.

**Restoring something from the backup.** A project database is restored with `gunzip -c postgres-<project>.sql.gz | docker exec -i <a postgres container> psql -U <user> -d postgres`. A volume is restored with `docker volume create <name> && docker run --rm -v <name>:/v -i alpine tar xzf - -C /v < volume-<name>.tgz`.

## 2. Move your data there, once

PointWise currently runs on your development Mac (the Docker stack). Move all of it (accounts, wallets, history, LoyaltySync and BenefitSync with their saved connections, and settings) to the server, in hybrid mode:

```bash
bash deploy/migrate.sh --to you@192.168.1.20 --dir /opt/pointwise --hybrid --check   # checks both machines; changes nothing
bash deploy/migrate.sh --to you@192.168.1.20 --dir /opt/pointwise --hybrid           # the move (asks first)
```

[Guide 8](guides/08-server-migration.md) explains what moves and what doesn't. Passkeys and phone push don't move (they belong to the old address); add them again on the new one. Afterwards, save the server's `.env` (it holds every secret) in a password manager, and install the certificate renewal **on the server**:

```bash
ssh you@192.168.1.20 'cd /opt/pointwise && bash deploy/launchd/install-agents.sh --tscert'
#   Linux: sudo bash deploy/systemd/install-timers.sh --tscert
```

A fresh start instead (no data carried over): on the server, `cd /opt/pointwise && bash deploy/install.sh --hybrid --admin-email you@example.com` after copying the code there. `migrate.sh` is easier, though.

## 3. The name on your home network

Tailscale devices find `home-server.tailXXXX.ts.net` by themselves. Devices at home **without** Tailscale need the name to point at `192.168.1.20`. Pick one:

| Where | How |
|---|---|
| **Router** (best: covers every device) | a local DNS entry / "DNS rewrite" / "static DNS host": `home-server.tailXXXX.ts.net → 192.168.1.20` |
| **Pi-hole / AdGuard Home** | Local DNS → DNS Records: the same entry |
| **One computer** | add `192.168.1.20 home-server.tailXXXX.ts.net` to `/etc/hosts` (Windows: `C:\Windows\System32\drivers\etc\hosts`) |

Then `http://192.168.1.20` also leads there: it redirects to the name.

Things that bypass your router's DNS: iCloud Private Relay (turn off "Limit IP Address Tracking" for your Wi-Fi network, or Private Relay itself), browser "secure DNS" / DNS-over-HTTPS, and Android "Private DNS". If the name does not resolve at home, look there first. A phone that runs Tailscale at home simply uses the Tailscale path, which also works.

## 4. Promote updates (`promote-to-prod.sh`)

After a change is merged into `main`:

```bash
git checkout main && git pull --ff-only
bash scripts/promote-to-prod.sh --to you@192.168.1.20
#   or: make promote TO=you@192.168.1.20
```

| Step | What happens |
|---|---|
| 1. checks here | this checkout must be exactly `origin/main` with no uncommitted changes; then `make check` (type check, sync-platform copies, unit tests) and `make build` |
| 2. the server | reachable with your key, `/opt/pointwise` is marked production and installed, Docker runs; shows the commits between what runs there and what is shipped, and asks |
| 3. stage | `git archive` of the commit → `/opt/pointwise/.release-<commit>`; `deploy/check-env.sh` from the **new** code checks the server's `.env`: every required key set, no `CHANGE_ME`, secrets ≥ 32 characters, hybrid name and certificate in place, `docker compose config` accepts it. A problem stops here with nothing changed. |
| 4. switch files | the staged files are copied over; files deleted from the repository since the server's commit are deleted there. `.env`, `backups/`, `deploy/certs/`, `deploy/offsite.sh` and anything else of the server's own are kept. Then `deploy/hybrid.sh --refresh` re-reads the Tailscale name and LAN address and renews the certificate |
| 5. deploy | the server's `deploy/deploy.sh --no-pull`: encrypted backup to `backups/`, image build **before** the restart, restart (a few seconds of downtime while containers swap), migrations as the API starts, health checks, **automatic rollback** to the previous images if anything is unhealthy |
| 6. checks from here | `https://<name>/login` through the **LAN** (`curl --resolve <name>:443:192.168.1.20`) and through **Tailscale** (`--resolve <name>:443:100.x`); `http://192.168.1.20` redirects to the name; `/api/auth/csrf` sets a `__Host-` cookie with `Secure` |

Options: `--ref <commit>` ships another commit (the checkout must be at it), `--skip-build`, `--skip-checks` (the server still builds and health-checks), `--yes` (don't ask), `--dir`, `--ssh-opts`.

**If the deploy fails**, the server goes back to the previous containers by itself. The files are then the new code, so the script prints the command that ships the previous commit again (`--ref <previous> --skip-checks`). Database migrations may already have run; `deploy.sh` names the backup it took ([Guide 3, Rolling back](guides/03-automated-deployment.md)).

Production secrets stay on the server only. There is no `.env.production` on your development Mac; step 3 checks the real one where it lives.

## 5. Check both networks

`promote-to-prod.sh` does the checks below from your Mac on every promotion. By hand:

```bash
ssh you@192.168.1.20 'cd /opt/pointwise && bash deploy/hybrid.sh --status'   # name, LAN and Tailscale addresses, certificate expiry
N=home-server.tailXXXX.ts.net  TS=100.x.y.z                                # from the status above
curl -sI --resolve $N:443:192.168.1.20 https://$N/login | head -1          # LAN path: HTTP/2 200
curl -sI --resolve $N:443:$TS https://$N/login | head -1                    # Tailscale path: HTTP/2 200
curl -sI http://192.168.1.20/ | grep -i '^location'                         # → https://$N/
curl -s -D - -o /dev/null --resolve $N:443:192.168.1.20 https://$N/api/auth/csrf | grep -i set-cookie   # __Host-…; Secure
```

In a browser, once from a device on the home Wi-Fi **without** Tailscale and once from a phone on cellular **with** Tailscale:

| Check | Expect |
|---|---|
| address bar | `https://home-server.tailXXXX.ts.net`, padlock, no certificate warning |
| sign in, reload, sign out | works on both, and stays signed in when the phone switches networks |
| developer tools → Application → Cookies | `__Host-next-auth.csrf-token` and `__Secure-next-auth.session-token`, both **Secure**, SameSite=Lax |
| Settings → passkeys | adding one works; signing in with it works from both networks (same name) |
| notifications | turning on push works (needs https); a test notification arrives ([Guide 7](guides/07-phone-app.md)) |
| Google sign-in (if configured) | in Google Cloud Console, the OAuth client's authorized redirect URI is exactly `https://home-server.tailXXXX.ts.net/api/auth/callback/google`, the same on both networks |
| `http://192.168.1.20` | jumps to the https name |
| from outside (cellular, Tailscale **off**) | the name does not resolve or does not answer: nothing is exposed |

## 6. When something goes wrong

| Symptom | Cause and fix |
|---|---|
| `SSH is off on 192.168.1.20` / `Connection refused` | Remote Login is off on the server ([part 0](#0-one-time-preparation-of-the-server)) |
| `does not accept this machine's SSH key` | `ssh-copy-id you@192.168.1.20` |
| `Docker cannot download images here` | Over SSH, Docker cannot open the macOS keychain, and an empty `credsStore` does not help (Docker then uses its `osxkeychain` helper). On the server, install a helper that never touches the keychain, so public images are pulled anonymously: save `case "$1" in get) cat >/dev/null; echo "credentials not found in native keychain"; exit 1 ;; list) echo "{}" ;; *) cat >/dev/null ;; esac` (with a `#!/bin/sh` line) as `/opt/homebrew/bin/docker-credential-pwnone`, make it executable, and set `"credsStore": "pwnone"` in `~/.docker/config.json` (back it up first). `docker login` then no longer saves logins on that Mac |
| `chmod: …/pointwise-<time>: Permission denied` (older versions of the script, macOS) | `sudo mkdir -p /var/backups/…` had made `/var/backups` root-only (mode 700). The script now backs up to `~/.local/backups` on macOS; remove the empty leftover with `sudo rm -r /var/backups` if nothing else is in it |
| `Operation not permitted` reading an external drive over SSH | System Settings → General → Sharing → ⓘ next to Remote Login → **Allow full disk access for remote users** |
| `docker: command not found` over SSH | the scripts add `/usr/local/bin` and `/opt/homebrew/bin` themselves; for your own SSH commands, use `export PATH=/usr/local/bin:$PATH` |
| `HTTPS certificates are off for your tailnet` | admin console → DNS → Enable HTTPS (MagicDNS first) |
| `Could not get the certificate` | run the printed `tailscale cert …` on the server. Some Mac App Store builds of Tailscale cannot write the files outside their sandbox: install the standalone build from tailscale.com. On Linux it needs sudo |
| the name does not resolve at home | the DNS entry ([part 3](#3-the-name-on-your-home-network)), Private Relay, or the browser's secure DNS |
| certificate warning in the browser | you opened `https://192.168.1.20`: the certificate is for the name; use the name |
| sign-in loops back to the login page | you opened another address (an IP, `.local`, http); only the https name works for sign-in |
| ports 80/443 busy on the server | `bash deploy/server-prep.sh` (audit) shows who listens; another web server or an old `tailscale serve` (`tailscale serve --https=443 off`) |
| promote: `settings are not ready` | the listed keys in `/opt/pointwise/.env`; nothing was changed |
| promote: checks from here failed but the deploy is healthy | the LAN check needs your Mac on the home network; the Tailscale check needs Tailscale on your Mac |
| the certificate is close to expiry | `ssh you@192.168.1.20 'cd /opt/pointwise && bash deploy/hybrid.sh --refresh'`, and install the weekly renewal ([part 2](#2-move-your-data-there-once)) |
| the Tailscale name changed | `bash deploy/hybrid.sh --refresh` switches to the new name (members sign in again), then update the DNS entry and Google's redirect URI |

**Undo.**

| To undo | Command |
|---|---|
| Hybrid access | on the server: `bash deploy/hybrid.sh --off` restores the previous address (kept as `PW_PREVIOUS_*` in `.env`) |
| The firewall | `bash scripts/server-clean-and-prep.sh --to you@192.168.1.20 --firewall-off` |
| A removed test install | restore it from the backup folder, `pointwise-<time>/` ([part 1](#then-apply)) |
| A bad promotion | it rolls back by itself; to also put the files back, ship the previous commit with `--ref` |

**Tests** for these scripts (no second machine needed; fake SSH and Tailscale, throwaway Docker projects): `make test-deploy`, or `bash deploy/tests/test-hybrid.sh`, `test-server-prep.sh`, `test-promote.sh`.
