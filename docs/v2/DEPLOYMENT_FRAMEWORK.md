# OPP-DEPLOY-001: Branch-Aware Deployment & Migration Framework

> **Repository:** `/Volumes/SamsungT7/Applications/cardpointers/project-analysis`  
> **Primary Development Branch:** `pointwise-v2` · **Production Default Branch:** `main` · **Staging Branch:** `develop`

---

## 1. Current Deployment Assessment (Verified Source Audit)

### Existing Components & True State
- **Orchestration:** Docker Compose V2 (`docker-compose.yml` for local dev, `docker-compose.prod.yml` for server deployments) fronted by Caddy (`deploy/Caddyfile`, `Caddyfile.tailscale`, `Caddyfile.hybrid`). **No Kubernetes or Terraform manifests exist** in the repository, and no `deploy-prod.sh` / `deploy-staging.sh` files exist.
- **Deploy entrypoints:**
  - `deploy/deploy.sh`: host updater supporting `--no-pull`, `--registry`, `--skip-backup`, `--if-changed`. Previously rejected positional branch arguments (`Unknown option`) and defaulted `--if-changed` hints to `origin/main`, performing plain `git pull --ff-only` against whatever branch happened to be checked out.
  - `scripts/promote-to-prod.sh`: SSH push-promoter from developer workstations. Defaults `--ref origin/main` and hardcodes `.pw-production` server marker, `PW_PROMOTE_DEPLOY_CMD` (`deploy/deploy.sh --no-pull`).
  - `deploy/install.sh`, `deploy/lib.sh`, `deploy/check-env.sh`: first-time host provisioning, secrets generation, and `.env` validation.
  - `Makefile`: wraps local dev/CI targets (`check`, `lint`, `build`, `prisma-check`, `sync-check`, `test-deploy`, `promote`).
- **Database & Migrations:**
  - Three PostgreSQL databases on Postgres 16.4 (`pointwise`, `loyaltysync`, `benefitsync`) plus Redis (`0`, `2`, `3`).
  - `backend/docker/entrypoint.sh` runs `npx prisma migrate deploy` automatically on API container startup (`RUN_MIGRATIONS=true`), while workers/scheduler/notification disable it (`RUN_MIGRATIONS=false`).
  - `loyaltysync/Dockerfile` and `benefitsync/Dockerfile` execute `node scripts/ensure-db.js && npx prisma migrate deploy && node dist/main.js`. Both `loyaltysync-worker` and `benefitsync-worker` inherit that same entrypoint command unless isolated cleanly.
- **CI/CD Pipelines:**
  - `.github/workflows/ci.yml`: runs `make check`, `make build`, Postgres/Redis `make test-integration`, and dependency `npm audit` on `main`, `develop`, `pointwise-v2`.
  - `deploy/examples/github-actions-deploy.yml`: inactive example workflow hardcoded to `branches: [main]`, `git reset --hard origin/main`, `environment: production`, and building only `backend` + `frontend` (omitting `loyaltysync` and `benefitsync`).

### Key Risks & Bottlenecks Identified
1. **Hardcoded Compose Project & Ports (`docker-compose.prod.yml`):** `name: pointwise-prod`, fixed `pointwise` / `loyaltysync` / `benefitsync` database names, and host port bindings (`127.0.0.1:4100:4100`, `127.0.0.1:4200:4200`) prevented running isolated staging or preview stacks on a shared Docker host.
2. **Incomplete Rollback:** `deploy/deploy.sh` tagged/restored `:rollback` images for only `backend` and `frontend`, leaving `loyaltysync` and `benefitsync` unrolled on failure.
3. **Branch-Switch Migration Drift Hazard:** Deploying a feature branch with a new Prisma migration against a shared database and then rolling back or switching to `main` leaves applied migrations missing from `backend/prisma/migrations/` (`prisma migrate status` error/drift), blocking clean subsequent deploys.
4. **No Non-Production Secret Guardrail:** `deploy/check-env.sh` did not prevent non-`main` branches from running with live Stripe keys (`sk_live_*`) or colliding with the production `PW_PUBLIC_URL`.

---

## 2. Branch-Aware Deployment Design

### Single-Command Interface (Backward Compatible)
Root wrapper `./deploy.sh` delegates cleanly to `deploy/deploy.sh`:

```bash
./deploy.sh                                 # Deploys 'main' (prod) by default
./deploy.sh pointwise-v2                    # Deploys 'pointwise-v2' (preview-pointwise-v2)
./deploy.sh feature/chase-ur-enhancement    # Deploys 'feature/chase-ur-enhancement' (preview-chase-ur-enhancement)
DEPLOY_BRANCH=pointwise-v2 ./deploy.sh      # Env-var override
./deploy.sh --branch develop --env staging  # Explicit branch + environment
```

> **Updated 2026-12-23.** One folder is one environment. A folder is production unless its settings file says
> `PW_ENVIRONMENT=<name>`; a staging or preview deploy is refused there. Production takes `main`, a branch merged into it, the
> branch its `.env` names in `PW_DEPLOY_BRANCH`, or anything with `--allow-unmerged`. Where the older text below differs, this and
> `deploy/tests/test-branch-safety.sh` hold.

### Branch Resolution Priority Order
1. **Explicit CLI parameter:** Positional `<branch>` argument or `--branch <name>`.
2. **Environment variable:** `DEPLOY_BRANCH`.
3. **Settings file:** `PW_DEPLOY_BRANCH`.
4. **Default branch:** `main` (refused when the folder is on another branch, so a server is never switched by accident).

### Deterministic Environment, Compose Project & DB Derivation (`deploy/lib.sh`)

| Branch Pattern | Environment Name | Compose Project (`COMPOSE_PROJECT_NAME`) | Postgres DBs (`PW_DB_NAME` / `LS_DB_NAME` / `BS_DB_NAME`) |
|---|---|---|---|
| `main` | `prod` | `pointwise-prod` | `pointwise`, `loyaltysync`, `benefitsync` |
| `develop` | `staging` | `pointwise-staging` | `pointwise_staging`, `loyaltysync_staging`, `benefitsync_staging` |
| `pointwise-v2` | `preview-pointwise-v2` | `pointwise-preview-pointwise-v2` | `pointwise_preview_pointwise_v2`, ... |
| `feature/<name>` | `preview-<slug>` | `pointwise-preview-<slug>` | `pointwise_preview_<slug>`, ... |

- For `prod` (`main`), every default matches existing production installations byte-for-byte (`pointwise-prod`, `pointwise`/`loyaltysync`/`benefitsync`, `.env`).
- A non-prod environment uses a `.env` with `PW_ENVIRONMENT`, `.env.<env>` or `deploy/env/<env>.env`; never production's `.env`.
- Images are named `pointwise/<service>:<env>`. Branches other than `feature/<name>`, and names over 40 characters, get a checksum so two never share an environment.

---

## 3. Migration Safety Design (`deploy/check-migrations.sh` & `entrypoint.sh`)

```mermaid
flowchart LR
    A["Checkout target branch"] --> B["prisma validate (backend, ls, bs) + prisma-check"]
    B --> C{"DB reachable?"}
    C -- No (cold boot) --> F["Seed/boot stack; entrypoint runs validate + migrate deploy"]
    C -- Yes --> D["prisma migrate status"]
    D --> E{"Drift / applied-missing / failed migration?"}
    E -- Yes --> X["ABORT BEFORE DEPLOY (show resolve/restore guidance)"]
    E -- No --> G{"Pending SQL contains DROP / TRUNCATE?"}
    G -- Yes --> W["WARN operator + require pre-deploy backup"]
    G -- No --> F
```

1. **Schema & Sync Parity:** `deploy/check-migrations.sh` runs `npx prisma validate` across `backend`, `loyaltysync`, and `benefitsync` plus `diff -u backend/prisma/schema.prisma database/schema.prisma` before building or pulling containers.
2. **Pre-Deploy Migration Status & Drift Detection:** When Postgres is reachable, compares `_prisma_migrations` of all three databases with the checked-out migrations (`prisma migrate status` calls a database that is ahead "up to date") and rejects deployments if a migration previously failed (`Following migration have failed`) or if the database has applied migrations absent from the checked-out branch (`not found in migrations directory` — preventing accidental downgrade onto a mutated DB).
3. **Destructive Change Warnings:** Scans newly pending `.sql` migrations for `DROP TABLE`, `DROP COLUMN`, or `TRUNCATE` and prints a loud pre-deploy warning requiring a verified backup (`BACKUP_PASSPHRASE`).
4. **Hardened Container Bootstrapping (`backend/docker/entrypoint.sh` & `backend/scripts/ensure-db.js`):** Ensures isolated `PW_DB_NAME` exists before running `prisma validate` and `prisma migrate deploy`.

---

## 4. Database Strategy Review (Shared Postgres vs Per-Environment Database)

| Criterion | Shared Database (Single `pointwise` DB) | Per-Environment Logical DBs (Recommended) | Dedicated DB Host per Preview |
|---|---|---|---|
| **Migration safety** | Severe risk: feature branch migrations break `main` & sibling branches | High: isolated `_prisma_migrations` per branch/env | Highest |
| **Data isolation** | None (test/seed data leaks into other branches) | Complete row & user isolation per env | Complete physical isolation |
| **Operational overhead** | Low initially, catastrophic cleanup after schema conflicts | Very low (`ensure-db.js` / `CREATE DATABASE` automatically) | High (extra VM/RDS provisioning) |
| **Cost** | Minimal | **$0 marginal infra cost** on self-hosted Postgres / Docker | Linear cost per branch |

**Recommendation:** Use **Per-Environment Isolated Databases** (`pointwise_staging`, `pointwise_preview_<slug>`, plus matching `loyaltysync_*` and `benefitsync_*` databases) inside the isolated Compose stack (or dedicated Postgres server for Staging/Production), with zero shared database mutation across branches.

---

## 5. Rollback Strategy

Every deploy records `.pointwise-commit` (previous SHA), `.pw-previous-branch` (previous branch), and tags `:rollback` Docker images across all 4 services (`backend`, `frontend`, `loyaltysync`, `benefitsync`):

1. **Application Rollback (Automatic on Unhealthy Start):** `deploy/deploy.sh` restores `:rollback` tags across `backend`, `frontend`, `loyaltysync`, `benefitsync` (`--no-deps` / `up -d`) and verifies health.
2. **Migration Rollback:**
   - **Forward-fix preferred** in production.
   - If an irreversible or breaking migration ran before health failure, restore the pre-deploy encrypted snapshot created automatically at `./backups/<timestamp>.pwbackup` via `bash deploy/restore.sh --target <env> backups/<file>` (tested end-to-end with `bash docker/migrate/rehearse.sh`).
3. **Configuration Rollback:** Because `.env` files are never overwritten by git pulls and live outside `git archive`, restoring `.pointwise-commit` / checking out the prior commit restores Compose and app config immediately.

---

## 6. Environment Architecture & Naming Standards

| Environment | Git Trigger / Ref | URL Pattern | Host Ports (multi-env override) | Data Persistence |
|---|---|---|---|---|
| **Production (`prod`)** | `main` | `https://pointwise.example.com` (Tailscale/Caddy 80/443) | `PW_HTTP_PORT=80`, `PW_LS_HOST_PORT=4100`, `PW_BS_HOST_PORT=4200` | Long-lived encrypted backups (`14` days) |
| **Staging (`staging`)** | `develop` | `https://staging.pointwise.example.com` | `PW_HTTP_PORT=8081`, `PW_LS_HOST_PORT=4101`, `PW_BS_HOST_PORT=4201` | Periodic DB reset / synthetic seed allowed |
| **Preview (`preview-*`)** | `pointwise-v2`, `feature/*` | `https://preview-<slug>.pointwise.example.com` | Allocated dynamically (`81xx` / `41xx`) or isolated host | Ephemeral; tear down on branch deletion |

---

## 7. Security & Secret Separation Review

1. **Production Guardrails (`deploy/check-env.sh --branch --env`):**
   - Rejects `BILLING_PROVIDER=stripe` with live `sk_live_` keys or `lemonsqueezy` live keys on non-`prod` (`staging`, `preview-*`) deployments unless explicitly bypassed in break-glass debugging.
   - Rejects deploying a non-`prod` branch when `PW_PUBLIC_URL` matches `PW_PROD_PUBLIC_URL` (prevents OAuth callback/passkey RP collisions).
   - Verifies `.env.<env>` permissions (`600`), secret lengths (`>= 32` chars), zero `CHANGE_ME` placeholders, and clean separate `TOKEN_ENC_KEY`, `LS_MASTER_KEY`, `BS_MASTER_KEY`, and `POSTGRES_PASSWORD` per environment.

---

## 8. GitHub Actions CI/CD Design (`.github/workflows/deploy.yml` & `ci.yml`)

- **`ci.yml`:** Triggers on `push` and `pull_request` for `main`, `develop`, `pointwise-v2`, and `feature/**` running lint, `sync-check`, `prisma-check`, unit suites, full builds, and Postgres/Redis integration suites.
- **`deploy.yml`:** Branch-aware CD workflow supporting push & `workflow_dispatch` (`branch`, `environment`, `rollback_ref`):
  - Derives environment (`main` -> `production`, `develop` -> `staging`, `pointwise-v2` -> `preview-pointwise-v2`, `feature/*` -> `preview-<slug>`).
  - Builds & pushes **all 4 images** (`pointwise-backend`, `pointwise-frontend`, `pointwise-loyaltysync`, `pointwise-benefitsync`) tagged with `<env>-<short-sha>`.
  - Gated behind GitHub Environment approvals/secrets (`DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_PATH`, and `vars.DEPLOY_ENABLED == 'true'` or manual dispatch so forks/CI without deploy targets stay green).

---

## 9. Phased Implementation Plan & Validation Checklist

- **Phase 1 (Core Branch Support & Safety):** Root `./deploy.sh`, branch resolution (`CLI` > `DEPLOY_BRANCH` > `main`), 4-service `:rollback` tagging in `deploy/deploy.sh`, parameterized `docker-compose.prod.yml` project/DB/port variables, and `deploy/check-migrations.sh`.
- **Phase 2 (Environment Isolation & Security):** Isolated `PW_ENV_FILE` resolution (`.env.<env>`), `backend/scripts/ensure-db.js`, `deploy/check-env.sh` live-secret/URL collision guards, and branch-aware `scripts/promote-to-prod.sh`.
- **Phase 3 (GitHub Actions Automation):** Branch-aware `.github/workflows/deploy.yml` & updated `deploy/examples/github-actions-deploy.yml` + expanded `ci.yml` (`feature/**`).
- **Phase 4 (Governance & Validation):** Pre/post-deploy validation checklist verifying containers, health endpoints, background worker processes (`worker`, `scheduler`, `notification-service`, `loyaltysync-worker`, `benefitsync-worker`), migrations, and automated bash tests (`deploy/tests/test-branch-deploy.sh`).

### Deployment Validation Checklist
1. `deploy/check-env.sh --branch <branch> --env <env>` passes with zero live-secret leakage.
2. `deploy/check-migrations.sh` confirms `prisma validate`, `prisma-check`, and clean migration status without drift.
3. Postgres & Redis healthy; `backend`, `frontend`, `caddy`, `loyaltysync`, `benefitsync` containers pass healthchecks.
4. Worker containers (`worker`, `scheduler`, `notification-service`, `loyaltysync-worker`, `benefitsync-worker`) report `running` (non-restarting).
5. `/login` and `/api/v1/health` (via internal or Caddy proxy) return HTTP 200; loyalty/benefit/offer sync health endpoints respond cleanly.
6. Pre-deploy `.pointwise-commit` and `:rollback` image tags recorded for immediate recovery.
