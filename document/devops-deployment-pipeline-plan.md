# DevOps & Deployment Pipeline — The Ship-It Infrastructure

## Execution amendment — 2026-10-26

- **Plan ID / stage:** CI / A; backend CI foundation is in progress. Verified chunks and remaining gates are listed in [implementation-status.html](implementation-status.html#stage-0-baseline-decisions-and-bootable-platform).
- **Required completed gates:** PG. Dependencies refer to delivered interfaces in [modules.md](modules.md), not completed future feature catalogues.
- **Scope owner:** Own CI, immutable artifacts, deployment and rollback. Add lint/type/test/migration gates at the beginning of development.
- **Fresh-start baseline:** As of the 2026-10-26 fresh-start reset ([plan-execution-contract.md](plan-execution-contract.md#scope-decision--fresh-start-no-existing-code-dependency-2026-10-26)), the only files under `mcp/` are `document/`, `README.md`, `AGENTS.md`, `CLAUDE.md`, and `.gitignore`. This plan is a build spec for an empty filesystem — any references below to "current" source, pre-existing modules, 9-model schema, stub guard, or a running `compose.yaml` are historical; apply this plan to the greenfield build.
- **Correction:** CI does not wait for all modules. Deploy existing slices only. EKS, Terraform, replicas and HA are later operating milestones with workload/cost approval.
- **Acceptance gate:** A deliberately failing test blocks merge; staging migration uses the migrator role; the previous compatible app artifact can be restored.
- **Backend artifact progress — 2026-10-31:** Added `docker/backend.Dockerfile` as a provider-neutral API-only image. OpenSSL is installed in the build/runtime base so Prisma selects the OpenSSL 3 engine correctly. Its `migrate` mode requires `DATABASE_MIGRATION_URL`; default `serve` never applies schema changes. The image health check calls `/health/ready`. The backend CI workflow builds by source SHA and saves a checksummed archive; its main-branch job is configured to publish a digest-pinned GHCR image. `docker/deploy-backend.sh` gates replacement on readiness and restores the previous digest on health failure. The checked-in isolated staging Compose project provisioned a non-superuser/non-BYPASSRLS migrator, applied all 11 migrations, passed readiness, and restored the prior digest after a deliberately unhealthy candidate. Hosted merge enforcement and GHCR publication proof are tracked separately as B00.8.1 and B00.9.1. The local all-in-one `Dockerfile` remains the development path.
- **B00.13 topology decision — 2026-10-31:** The root and isolated staging Compose targets each run one API process and connect directly to PostgreSQL. Live snapshots show low connection counts against configured limits; no production multi-instance topology, connection budget, or sustained saturation evidence exists. PgBouncer remains deferred under the conditional gate in [database-operations-plan.md](database-operations-plan.md#pgbouncer-activation-decision--b0013-2026-10-31). Migrations continue to use the direct database endpoint.
- **Recovery gate:** Apply the rollout, rollback, tenant-isolation and test requirements in [plan-execution-contract.md](plan-execution-contract.md#delivery-gates). Capture evidence before marking this plan complete.

This amendment and the [execution contract](plan-execution-contract.md) supersede conflicting examples, prerequisites, estimates and current-state claims below. The remaining sections describe the proposed target, not deployed capabilities. Packages, model counts and queue counts are proposals until verified against the lockfile/schema.


> **Status**: Partial — backend artifact/deploy mechanics and isolated local staging acceptance pass; hosted CI/GHCR publication and required branch protection remain. See [implementation-status.html](implementation-status.html#stage-0-baseline-decisions-and-bootable-platform).
> **Last reviewed**: 2026-10-31
> **Scope**: The complete build, test, deploy, and operate infrastructure that turns source code into a running production system. Covers: `Dockerfile` (multi-stage build for NestJS backend), `docker-compose.yml` (complete local dev stack with PostgreSQL, PgBouncer, Redis, Prometheus, Grafana, Loki, Tempo, exporters), GitHub Actions CI pipeline (lint, type-check, unit test, integration test with real PostgreSQL+Redis, Prisma migration validation, security scanning, Docker image build+push), GitHub Actions CD pipeline (staging auto-deploy on main merge, production deploy with manual approval gate, database migration as pre-deploy job, rollback procedure), Kubernetes manifests (API Deployment + Worker Deployment separation, Services, Ingress with Cloudflare, HPA with custom metrics, PodDisruptionBudget, ConfigMaps, Secrets), secrets management (external-secrets-operator → AWS Secrets Manager), environment variable catalog (every env var referenced across 31 plans), database migration strategy in CI/CD (init container with `mcp_migrator` user, migration locking, rollback), frontend build & deployment (Vite → Cloudflare Pages), PgBouncer sidecar deployment, Redis Sentinel StatefulSet, Infrastructure as Code (Terraform modules for AWS EKS, RDS, ElastiCache, Cloudflare, S3), cert-manager + Let's Encrypt TLS, Kubernetes NetworkPolicies, Promtail log shipping, DORA metrics tracking, and the deployment observability that monitors the pipeline itself. This module deploys EVERYTHING that the other 31 modules built but none ship.  
> **NOT to be confused with**: Individual module code (what each service does). Those modules define WHAT to build. This module defines HOW it gets built, tested, containerized, deployed, scaled, and operated in production.  
> **Depends on**: PG; authoritative gates are listed above and in [modules.md](modules.md).
> **Consumed by**: Every engineer who commits code — the pipeline runs on every push  
> **Tech stack**: Docker 27 · Docker Compose 2.x · GitHub Actions · Kubernetes 1.31 · Helm 3.16 · Terraform 1.9 · cert-manager 1.16 · external-secrets-operator 0.10 · Cloudflare (DNS/CDN/WAF) · GitHub Container Registry (ghcr.io) · Promtail 3.x · AWS EKS · AWS RDS · AWS ElastiCache

---

## Table of Contents

1. [Why This Module Exists](#1-why-this-module-exists)
2. [Architecture Overview — Deployment Topology](#2-architecture-overview--deployment-topology)
3. [Design Decisions — Technology Choices](#3-design-decisions--technology-choices)
4. [Dockerfile — Backend Multi-Stage Build](#4-dockerfile--backend-multi-stage-build)
5. [Dockerfile — Frontend Build](#5-dockerfile--frontend-build)
6. [Docker Compose — Complete Local Development Stack](#6-docker-compose--complete-local-development-stack)
7. [Docker Compose — Service Configuration Details](#7-docker-compose--service-configuration-details)
8. [GitHub Actions CI — Pipeline Architecture](#8-github-actions-ci--pipeline-architecture)
9. [GitHub Actions CI — Job Definitions](#9-github-actions-ci--job-definitions)
10. [GitHub Actions CD — Staging Deployment](#10-github-actions-cd--staging-deployment)
11. [GitHub Actions CD — Production Deployment](#11-github-actions-cd--production-deployment)
12. [Kubernetes — API Server Deployment](#12-kubernetes--api-server-deployment)
13. [Kubernetes — Worker Deployment](#13-kubernetes--worker-deployment)
14. [Horizontal Pod Autoscaler & PodDisruptionBudget](#14-horizontal-pod-autoscaler--poddisruptionbudget)
15. [Kubernetes Services, Ingress & TLS](#15-kubernetes-services-ingress--tls)
16. [Secrets Management — external-secrets-operator](#16-secrets-management--external-secrets-operator)
17. [Environment Variable Catalog](#17-environment-variable-catalog)
18. [Database Migration in CI/CD](#18-database-migration-in-cicd)
19. [Frontend Build & Deployment — Cloudflare Pages](#19-frontend-build--deployment--cloudflare-pages)
20. [PgBouncer & Redis Sentinel Deployment](#20-pgbouncer--redis-sentinel-deployment)
21. [Infrastructure as Code — Terraform](#21-infrastructure-as-code--terraform)
22. [Network Policies & Pod Security](#22-network-policies--pod-security)
23. [How This Module Connects to All Others](#23-how-this-module-connects-to-all-others)
24. [Configuration Files Produced (No NestJS Module)](#24-configuration-files-produced-no-nestjs-module)
25. [DORA Metrics & Deployment Observability](#25-dora-metrics--deployment-observability)
26. [Security Considerations](#26-security-considerations)
27. [Testing Strategy](#27-testing-strategy)
28. [Failure Scenarios & Recovery Playbook](#28-failure-scenarios--recovery-playbook)
29. [Execution Order](#29-execution-order)

---

## 1. Why This Module Exists

### The Problem

```
RIGHT NOW — 31 MODULES DEFINE WHAT TO BUILD, BUT NOBODY DEFINES HOW TO SHIP IT:

API GATEWAY PLAN says:          "/health + /ready endpoints"              — but no K8s probe config points at them
DATABASE OPERATIONS says:       "Prisma migrations, 62 models, 7 phases" — but no CI step runs `prisma migrate deploy`
REDIS OPERATIONS says:          "Redis Sentinel for production HA"        — but no StatefulSet deploys Sentinel
BACKGROUND JOBS says:           "4-pod deployment, leader election"       — but no K8s Deployment creates those pods
OBSERVABILITY says:             "Docker Compose for Grafana stack"        — but no docker-compose.yml exists
SECURITY HARDENING says:        "npm audit + Snyk + gitleaks + semgrep"   — but no CI pipeline runs them
DATABASE OPERATIONS says:       "4 DB users: mcp_app, mcp_migrator..."    — but no secrets management creates them
ALL 31 PLANS say:               "NestJS 11 + Prisma 6 + PostgreSQL 16"   — but no Dockerfile containerizes it
BACKGROUND JOBS says:           "terminationGracePeriodSeconds: 60"       — but no K8s manifest sets it
BILLING PLAN says:              "STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET"— but no secret rotation strategy
OBSERVABILITY says:             "pino logs to stdout → Loki"              — but no log shipper (Promtail) is deployed
SECURITY HARDENING says:        "Cloudflare Pro WAF/CDN"                  — but no Terraform provisions Cloudflare
DATABASE OPERATIONS says:       "RPO <5min, RTO <30min, daily snapshots"  — but no backup cron is configured
BACKGROUND JOBS says:           "Workers should NOT serve HTTP traffic"   — but no separate Worker Deployment exists

CROSS-CUTTING GAPS:
├─ No Dockerfile → can't containerize the application
├─ No docker-compose.yml → every dev manually installs PostgreSQL, Redis, Prometheus, Grafana
├─ No CI pipeline → security scans, tests, type-checks don't run automatically
├─ No CD pipeline → deployment is manual (or doesn't exist)
├─ No K8s manifests → application can't run in production
├─ No secrets management → env vars are copy-pasted, never rotated
├─ No environment variable catalog → 80+ env vars scattered across 31 plans
├─ No migration strategy → deploying schema changes is undefined
├─ No frontend deployment → React app has no hosting strategy
├─ No Terraform → cloud resources are ClickOps, undocumented, unreproducible
├─ No network policies → every pod can talk to every pod (security violation)
└─ No DORA metrics → no visibility into deployment health

THIS IS THE SHIP-IT MODULE:
├─ Without it, code exists only on a developer's laptop
├─ With it, every commit is built, tested, scanned, containerized, deployed, and monitored
├─ It turns 31 plan documents into a running production system
└─ It's the last mile that makes everything else real
```

### Why It Must Be One Module

Every plan references infrastructure it assumes exists: health probes, container images, managed databases, secret injection, migration workflows, monitoring sidecars. Splitting deployment across individual plans would create 31 competing deployment strategies. One module owns the pipeline from `git push` to running pod.

---

## 2. Architecture Overview — Deployment Topology

### Production Topology

```
                                    ┌──────────────────────┐
                                    │   Cloudflare Pro     │
                                    │  WAF · CDN · DNS     │
                                    │  (Security Hardening) │
                                    └──────────┬───────────┘
                                               │
                              ┌────────────────┼────────────────┐
                              │                │                │
                              ▼                ▼                ▼
                    ┌─────────────┐  ┌─────────────┐  ┌──────────────┐
                    │ Cloudflare  │  │   AWS ALB    │  │  Cloudflare  │
                    │   Pages     │  │  (Ingress)   │  │   Pages      │
                    │  Frontend   │  │              │  │   Docs/Blog  │
                    └─────────────┘  └──────┬───────┘  └──────────────┘
                                           │
                              ┌────────────┼────────────┐
                              │                         │
                              ▼                         ▼
                    ┌───────────────────┐    ┌───────────────────┐
                    │  API Deployment   │    │ Worker Deployment  │
                    │    (4 replicas)   │    │   (2-4 replicas)   │
                    │                   │    │                    │
                    │ NestJS HTTP server│    │ BullMQ processors  │
                    │ /health + /ready  │    │ 20 queues, 49      │
                    │ Serves REST API   │    │   workers/pod      │
                    │ SSE for MCP       │    │ 25+ cron jobs      │
                    │ OpenTelemetry     │    │ Leader election    │
                    │                   │    │ No HTTP server     │
                    │ PgBouncer sidecar │    │ PgBouncer sidecar  │
                    └────────┬──────────┘    └─────────┬──────────┘
                             │                         │
                    ┌────────┼─────────────────────────┼────────┐
                    │        ▼                         ▼        │
                    │  ┌───────────┐            ┌───────────┐   │
                    │  │ PgBouncer │            │ PgBouncer │   │
                    │  │  sidecar  │            │  sidecar  │   │
                    │  └─────┬─────┘            └─────┬─────┘   │
                    │        │                        │         │
                    │        ▼                        ▼         │
                    │  ┌─────────────────────────────────────┐  │
                    │  │       AWS RDS PostgreSQL 16         │  │
                    │  │  Primary + Read Replica             │  │
                    │  │  Multi-AZ, automated backups        │  │
                    │  │  4 users: app, migrator, readonly,  │  │
                    │  │           platform_admin             │  │
                    │  └─────────────────────────────────────┘  │
                    │                                           │
                    │  ┌─────────────────────────────────────┐  │
                    │  │    AWS ElastiCache Redis 7.x        │  │
                    │  │  3-node Sentinel (HA)               │  │
                    │  │  cache + queue + pubsub connections │  │
                    │  └─────────────────────────────────────┘  │
                    │                                           │
                    │              AWS EKS Cluster              │
                    └───────────────────────────────────────────┘

    OBSERVABILITY SIDEPLANE:
    ┌──────────────────────────────────────────────────────────────────┐
    │  Prometheus   →  scrapes /metrics from API + Worker pods        │
    │  Promtail     →  ships stdout logs to Loki (DaemonSet)          │
    │  Tempo        →  receives OTLP traces from OpenTelemetry SDK    │
    │  Grafana      →  dashboards, alerting → Slack/PagerDuty         │
    │  Sentry       →  error tracking (SaaS, @sentry/nestjs)          │
    │  postgres_exporter → scrapes PostgreSQL metrics                  │
    │  redis_exporter    → scrapes Redis metrics                       │
    └──────────────────────────────────────────────────────────────────┘
```

### Local Development Topology

```
    docker compose up
    ┌──────────────────────────────────────────────────────┐
    │                                                      │
    │  ┌──────────┐  ┌──────────┐  ┌──────────────────┐   │
    │  │PostgreSQL│  │  Redis   │  │   PgBouncer      │   │
    │  │   :5432  │  │  :6379   │  │     :6432        │   │
    │  └──────────┘  └──────────┘  └──────────────────┘   │
    │                                                      │
    │  ┌──────────┐  ┌──────────┐  ┌──────────────────┐   │
    │  │Prometheus│  │ Grafana  │  │ Loki + Tempo     │   │
    │  │  :9090   │  │  :3001   │  │  :3100 / :4318   │   │
    │  └──────────┘  └──────────┘  └──────────────────┘   │
    │                                                      │
    │  ┌──────────────────┐  ┌─────────────────────────┐  │
    │  │ postgres_exporter│  │   redis_exporter        │  │
    │  │     :9187        │  │      :9121              │  │
    │  └──────────────────┘  └─────────────────────────┘  │
    │                                                      │
    │  Docker Compose (infrastructure only)                │
    └──────────────────────────────────────────────────────┘

    Host machine (not containerized — hot reload):
    ┌────────────────────────────────────────────────┐
    │  NestJS dev server    → localhost:3000          │
    │  Vite dev server      → localhost:5173          │
    │  Bull Board           → localhost:3000/admin/q  │
    └────────────────────────────────────────────────┘
```

---

## 3. Design Decisions — Technology Choices

### Decision 1: Kubernetes vs. ECS vs. Bare EC2

| Criteria | Kubernetes (EKS) | ECS Fargate | Bare EC2 |
|---|---|---|---|
| Pod separation (API vs Worker) | Native — separate Deployments | Separate Services + Task Defs | Manual process management |
| HPA with custom metrics | Native — KEDA or metrics-server | Application Auto Scaling (limited custom metrics) | CloudWatch alarms → ASG |
| PgBouncer sidecar | Native sidecar container | Sidecar in same Task Definition | Co-located process |
| Prometheus scraping | Native ServiceMonitor | Custom discovery, awkward | Manual config |
| Network policies | Native NetworkPolicy | Security Groups only | Security Groups only |
| Init containers (migrations) | Native | Not supported | Scripts |
| Community ecosystem | Massive — Helm charts for everything | AWS-only | N/A |
| Complexity | Higher initial setup | Lower | Lowest |
| Cost at scale | Lower (spot nodes, bin packing) | Higher (per-vCPU-second) | Lowest |

**Decision**: **Kubernetes (AWS EKS)**.

**Why**: The architecture demands pod-level separation (API vs Worker), init containers for migrations, PgBouncer sidecars, Prometheus scraping with ServiceMonitors, network policies, and HPA with custom BullMQ metrics. ECS cannot do init containers or Kubernetes-native observability. The complexity tax is paid once in Terraform; the operational benefits compound across 31 modules.

### Decision 2: GitHub Actions vs. GitLab CI vs. Jenkins

| Criteria | GitHub Actions | GitLab CI | Jenkins |
|---|---|---|---|
| Integration with GitHub repos | Native | Requires mirror | Plugin |
| Managed runners | Yes (ubuntu-latest) | Yes (shared runners) | Self-hosted only |
| Service containers (PostgreSQL, Redis) | Native `services:` block | Native `services:` block | Docker-in-Docker |
| Cost | 2,000 free minutes/month, then $0.008/min | 400 free minutes | Free (self-hosted) |
| Matrix builds | Native | Parallel keyword | Plugin |
| OIDC for AWS | Native (configure-aws-credentials) | Native | Plugin |
| Marketplace actions | 20,000+ | Fewer | Plugins |
| Caching | actions/cache, built-in | Built-in | Plugin |

**Decision**: **GitHub Actions**.

**Why**: Code is on GitHub. Native service containers for integration tests. OIDC federation for AWS (no long-lived credentials). GitHub Container Registry (ghcr.io) for images. The ecosystem (actions/cache, docker/build-push-action, aws-actions/configure-aws-credentials) covers every need without custom scripting.

### Decision 3: Helm vs. Raw Manifests vs. Kustomize

| Criteria | Helm 3 | Raw Manifests | Kustomize |
|---|---|---|---|
| Templating | Go templates | None | Patches/overlays |
| Environment differences | values-staging.yaml vs values-production.yaml | Duplicate files | overlays/staging, overlays/production |
| Dependency management | Chart dependencies | Manual | Manual |
| Rollback | `helm rollback` | `kubectl rollout undo` | `kubectl rollout undo` |
| Release history | Built-in (Secrets) | None | None |
| Complexity | Medium | Low | Low-Medium |
| Community charts | Thousands | N/A | N/A |

**Decision**: **Helm 3** for application charts, raw manifests for cluster-level resources (NetworkPolicies, namespaces).

**Why**: Helm's values files cleanly separate staging from production config. The built-in rollback via `helm rollback` tracks every release with its full manifest set. Go templates handle the API vs Worker deployment pattern with a single chart and two value overrides. For cluster-level resources that don't vary per environment (NetworkPolicies, RBAC), raw manifests are simpler.

### Decision 4: Trunk-Based Development vs. GitFlow

| Criteria | Trunk-Based | GitFlow |
|---|---|---|
| Branch model | main + short-lived feature branches (< 2 days) | main, develop, release/*, feature/*, hotfix/* |
| Merge frequency | Multiple times per day | Weekly release cadence |
| CI/CD complexity | Simple — main is always deployable | Complex — multiple long-lived branches |
| Merge conflicts | Rare (short branches) | Common (long-lived branches) |
| Rollback | Deploy previous commit | Cherry-pick to release branch |
| Team size fit | 1-20 engineers | 20+ with release managers |

**Decision**: **Trunk-Based Development**.

**Why**: Small team, continuous deployment to staging, manual gate to production. Feature flags (from Tenant Config/Quotas plan) handle in-progress features. No need for release branches — every commit to main is a deployable artifact.

### Decision 5: Container Registry — ghcr.io vs. ECR

| Criteria | GitHub Container Registry | AWS ECR |
|---|---|---|
| Integration with CI | Native (same auth) | Requires aws-actions/configure-aws-credentials |
| Integration with EKS | Requires imagePullSecret | Native (IAM role) |
| Cost | Free for public, included with GitHub | $0.10/GB/month storage |
| Image scanning | GitHub Advisory DB | Amazon Inspector |
| Cross-region replication | No | Yes |

**Decision**: **AWS ECR**.

**Why**: EKS pulls from ECR without imagePullSecrets (IAM role on node group). Cross-region replication for DR. Amazon Inspector for vulnerability scanning. Same AWS account — no network egress cost.

### Decision 6: Secrets Management — Sealed Secrets vs. External Secrets Operator vs. Vault

| Criteria | Sealed Secrets | External Secrets Operator | HashiCorp Vault |
|---|---|---|---|
| Secret source | Encrypted in Git | AWS Secrets Manager / SSM | Vault server |
| Rotation | Re-encrypt + redeploy | Automatic (refreshInterval) | Automatic (lease-based) |
| Complexity | Low | Medium | High |
| Cost | Free | ESO free + AWS Secrets Manager ($0.40/secret/month) | Vault server + ops |
| Audit trail | Git history | AWS CloudTrail | Vault audit log |
| Team fit | Small teams | Medium teams | Large teams with dedicated platform team |

**Decision**: **External Secrets Operator (ESO) → AWS Secrets Manager**.

**Why**: ESO syncs secrets from AWS Secrets Manager into K8s Secrets automatically. AWS CloudTrail provides audit logging for secret access. Automatic rotation via `refreshInterval` without redeployment. No Vault server to operate. ~50 secrets × $0.40 = $20/month — trivial.

---

## 4. Dockerfile — Backend Multi-Stage Build

### Why Multi-Stage

The NestJS application requires `devDependencies` (TypeScript compiler, Prisma CLI) at build time but not at runtime. A multi-stage build produces a production image with only runtime dependencies, reducing image size from ~1.2GB to ~350MB and attack surface accordingly.

### Complete Dockerfile

```dockerfile
# ============================================================
# Stage 1: Dependencies
# Install ALL dependencies (dev + prod) for building
# ============================================================
FROM node:22.11-alpine3.20 AS deps

WORKDIR /app

# Copy only package files first for layer caching
COPY package.json package-lock.json ./
COPY prisma ./prisma/

# Install all dependencies (including devDependencies for build)
RUN npm ci --ignore-scripts \
    && npx prisma generate

# ============================================================
# Stage 2: Builder
# Compile TypeScript → JavaScript
# ============================================================
FROM node:22.11-alpine3.20 AS builder

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/package.json ./package.json
COPY --from=deps /app/prisma ./prisma

# Copy source code
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src

# Build NestJS application
RUN npm run build

# ============================================================
# Stage 3: Production Dependencies
# Install only production dependencies
# ============================================================
FROM node:22.11-alpine3.20 AS prod-deps

WORKDIR /app

COPY package.json package-lock.json ./
COPY prisma ./prisma/

RUN npm ci --omit=dev --ignore-scripts \
    && npx prisma generate \
    && npm cache clean --force

# ============================================================
# Stage 4: Runner
# Minimal production image
# ============================================================
FROM node:22.11-alpine3.20 AS runner

# Security: run as non-root user
RUN addgroup --system --gid 1001 mcp \
    && adduser --system --uid 1001 --ingroup mcp mcp

WORKDIR /app

# Copy production dependencies
COPY --from=prod-deps --chown=mcp:mcp /app/node_modules ./node_modules
COPY --from=prod-deps --chown=mcp:mcp /app/package.json ./package.json

# Copy compiled application
COPY --from=builder --chown=mcp:mcp /app/dist ./dist

# Copy Prisma schema + migrations (needed for prisma migrate deploy at runtime)
COPY --from=builder --chown=mcp:mcp /app/prisma ./prisma

# Copy OpenTelemetry bootstrap (loaded via -r flag before NestJS starts)
# The tracing.ts is compiled to dist/tracing.js by the builder stage
# No separate copy needed — it's in dist/

# Security: no shell for the app user would break debugging,
# but Alpine's ash is minimal enough.

# Switch to non-root user
USER mcp

# Expose NestJS port
EXPOSE 3000

# Health check — hits /health endpoint
# References: API Gateway plan section 12 — /health returns 200 when server is up
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:3000/health || exit 1

# OpenTelemetry requires -r flag to load tracing.ts before app bootstrap
# References: Observability plan section 14 — tracing.ts loaded via Node -r
ENV NODE_ENV=production
ENV NODE_OPTIONS="--enable-source-maps"

# Entrypoint: node with OpenTelemetry bootstrap
CMD ["node", "-r", "./dist/tracing.js", "dist/main.js"]
```

### Worker Dockerfile Override

Workers reuse the same image but run a different entry point. The Helm chart passes a different `CMD` via the `command` field in the Deployment spec:

```yaml
# In the Worker Deployment (section 13):
command: ["node"]
args: ["-r", "./dist/tracing.js", "dist/worker-main.js"]
```

`worker-main.js` bootstraps NestJS with the same modules but does NOT call `app.listen()` — it only starts BullMQ processors and the cron scheduler. This is defined in the Background Job Infrastructure plan.

### Image Size Budget

| Stage | Contents | Size |
|---|---|---|
| deps | All node_modules + Prisma client | ~800MB |
| builder | Compiled JS in dist/ | ~15MB |
| prod-deps | Production node_modules only | ~280MB |
| runner (final) | Alpine + Node.js + prod deps + dist + Prisma | ~350MB |

### Build Arguments & Labels

```dockerfile
# Added before the runner stage for metadata:
ARG GIT_SHA
ARG BUILD_DATE
ARG VERSION

LABEL org.opencontainers.image.source="https://github.com/org/mcp-server"
LABEL org.opencontainers.image.revision="${GIT_SHA}"
LABEL org.opencontainers.image.created="${BUILD_DATE}"
LABEL org.opencontainers.image.version="${VERSION}"
```

### .dockerignore

```
node_modules
dist
.git
.github
.vscode
*.md
docker-compose*.yml
coverage
.env*
.nyc_output
test
e2e
docs
mcp-project/mcp/document
```

---

## 5. Dockerfile — Frontend Build

### Frontend Build Strategy

The React 19 + Ant Design 5 + Vite 7 frontend is built to static assets and deployed to Cloudflare Pages (section 19). The Dockerfile is used only for CI consistency — the actual deployment uses the Cloudflare Pages build pipeline.

```dockerfile
# ============================================================
# Frontend Dockerfile — CI build verification only
# Production deployment uses Cloudflare Pages (section 19)
# ============================================================
FROM node:22.11-alpine3.20 AS frontend-builder

WORKDIR /app

# Copy package files
COPY frontend/package.json frontend/package-lock.json ./

# Install dependencies
RUN npm ci

# Copy source
COPY frontend/ ./

# Build with Vite
ARG VITE_API_URL
ARG VITE_SENTRY_DSN
ARG VITE_ENVIRONMENT

RUN npm run build

# Verification: ensure build output exists and is reasonable size
RUN test -d dist \
    && test -f dist/index.html \
    && echo "Frontend build: $(du -sh dist | cut -f1)"

# ============================================================
# Serve stage — only for local Docker testing, NOT production
# ============================================================
FROM nginx:1.27-alpine AS frontend-serve

COPY --from=frontend-builder /app/dist /usr/share/nginx/html

# SPA routing: all paths → index.html
COPY frontend/nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:80/ || exit 1
```

### Frontend nginx.conf (Local/CI Only)

```nginx
server {
    listen 80;
    server_name _;
    root /usr/share/nginx/html;
    index index.html;

    # SPA routing — serve index.html for all routes
    location / {
        try_files $uri $uri/ /index.html;
    }

    # Cache static assets aggressively (Vite adds content hashes)
    location /assets/ {
        expires 1y;
        add_header Cache-Control "public, immutable";
    }

    # API proxy for local Docker testing
    location /api/ {
        proxy_pass http://api:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
    }
}
```

---

## 6. Docker Compose — Complete Local Development Stack

### Philosophy

Local development runs infrastructure in Docker (PostgreSQL, Redis, PgBouncer, Prometheus, Grafana, Loki, Tempo, exporters) but runs the NestJS backend and Vite frontend on the host for hot-reload. One command — `docker compose up -d` — starts everything a developer needs.

### Complete docker-compose.yml

```yaml
# docker-compose.yml — MCP Server Local Development Stack
# Usage: docker compose up -d
# Then: npm run start:dev (backend) and npm run dev (frontend) on host

version: "3.9"

services:
  # ──────────────────────────────────────────────────────────
  # Core Data Stores
  # ──────────────────────────────────────────────────────────

  postgres:
    image: postgres:16.4-alpine
    container_name: mcp-postgres
    restart: unless-stopped
    ports:
      - "5432:5432"
    environment:
      POSTGRES_DB: mcp_dev
      POSTGRES_USER: postgres
      POSTGRES_PASSWORD: postgres
      # Enable required extensions on database creation
      POSTGRES_INITDB_ARGS: "--auth-host=scram-sha-256"
    volumes:
      - postgres_data:/var/lib/postgresql/data
      - ./scripts/init-db.sql:/docker-entrypoint-initdb.d/01-init.sql:ro
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres -d mcp_dev"]
      interval: 10s
      timeout: 5s
      retries: 5
    # PostgreSQL tuning for development (smaller than production)
    command: >
      postgres
        -c shared_preload_libraries='pg_stat_statements'
        -c pg_stat_statements.track=all
        -c log_min_duration_statement=100
        -c log_statement=ddl
        -c max_connections=100
        -c shared_buffers=256MB
        -c work_mem=16MB
        -c maintenance_work_mem=128MB
        -c effective_cache_size=512MB
        -c random_page_cost=1.1
        -c wal_level=replica

  pgbouncer:
    image: bitnami/pgbouncer:1.23.1
    container_name: mcp-pgbouncer
    restart: unless-stopped
    ports:
      - "6432:6432"
    environment:
      POSTGRESQL_HOST: postgres
      POSTGRESQL_PORT: "5432"
      POSTGRESQL_DATABASE: mcp_dev
      POSTGRESQL_USERNAME: postgres
      POSTGRESQL_PASSWORD: postgres
      PGBOUNCER_POOL_MODE: transaction
      PGBOUNCER_MAX_CLIENT_CONN: "200"
      PGBOUNCER_DEFAULT_POOL_SIZE: "20"
      PGBOUNCER_MIN_POOL_SIZE: "5"
      PGBOUNCER_RESERVE_POOL_SIZE: "5"
      PGBOUNCER_SERVER_TLS_SSLMODE: "disable"
      PGBOUNCER_IGNORE_STARTUP_PARAMETERS: "extra_float_digits,search_path"
    depends_on:
      postgres:
        condition: service_healthy

  redis:
    image: redis:7.4-alpine
    container_name: mcp-redis
    restart: unless-stopped
    ports:
      - "6379:6379"
    command: >
      redis-server
        --appendonly yes
        --maxmemory 256mb
        --maxmemory-policy allkeys-lru
        --save 60 1000
        --save 300 100
        --loglevel notice
        --timeout 300
        --tcp-keepalive 60
    volumes:
      - redis_data:/data
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 5s
      retries: 5

  # ──────────────────────────────────────────────────────────
  # Observability Stack
  # References: Observability Stack plan — section 26
  # ──────────────────────────────────────────────────────────

  prometheus:
    image: prom/prometheus:v2.54.1
    container_name: mcp-prometheus
    restart: unless-stopped
    ports:
      - "9090:9090"
    volumes:
      - ./infra/prometheus/prometheus.yml:/etc/prometheus/prometheus.yml:ro
      - ./infra/prometheus/alert-rules.yml:/etc/prometheus/alert-rules.yml:ro
      - prometheus_data:/prometheus
    command:
      - "--config.file=/etc/prometheus/prometheus.yml"
      - "--storage.tsdb.retention.time=15d"
      - "--web.enable-lifecycle"

  grafana:
    image: grafana/grafana:11.2.2
    container_name: mcp-grafana
    restart: unless-stopped
    ports:
      - "3001:3000"
    environment:
      GF_SECURITY_ADMIN_USER: admin
      GF_SECURITY_ADMIN_PASSWORD: admin
      GF_AUTH_ANONYMOUS_ENABLED: "true"
      GF_AUTH_ANONYMOUS_ORG_ROLE: Admin
    volumes:
      - grafana_data:/var/lib/grafana
      - ./infra/grafana/provisioning:/etc/grafana/provisioning:ro
      - ./infra/grafana/dashboards:/var/lib/grafana/dashboards:ro
    depends_on:
      - prometheus
      - loki
      - tempo

  loki:
    image: grafana/loki:3.2.1
    container_name: mcp-loki
    restart: unless-stopped
    ports:
      - "3100:3100"
    volumes:
      - ./infra/loki/loki-config.yml:/etc/loki/local-config.yaml:ro
      - loki_data:/loki
    command: -config.file=/etc/loki/local-config.yaml

  tempo:
    image: grafana/tempo:2.6.1
    container_name: mcp-tempo
    restart: unless-stopped
    ports:
      - "4318:4318"   # OTLP HTTP receiver (OpenTelemetry SDK sends here)
      - "3200:3200"   # Tempo query frontend
    volumes:
      - ./infra/tempo/tempo-config.yml:/etc/tempo/config.yaml:ro
      - tempo_data:/tmp/tempo
    command: -config.file=/etc/tempo/config.yaml

  # ──────────────────────────────────────────────────────────
  # Exporters
  # References: Database Operations plan section 20, Redis Operations plan section 19
  # ──────────────────────────────────────────────────────────

  postgres-exporter:
    image: prometheuscommunity/postgres-exporter:v0.15.0
    container_name: mcp-postgres-exporter
    restart: unless-stopped
    ports:
      - "9187:9187"
    environment:
      DATA_SOURCE_NAME: "postgresql://postgres:postgres@postgres:5432/mcp_dev?sslmode=disable"
    depends_on:
      postgres:
        condition: service_healthy

  redis-exporter:
    image: oliver006/redis_exporter:v1.63.0
    container_name: mcp-redis-exporter
    restart: unless-stopped
    ports:
      - "9121:9121"
    environment:
      REDIS_ADDR: "redis://redis:6379"
    depends_on:
      redis:
        condition: service_healthy

volumes:
  postgres_data:
  redis_data:
  prometheus_data:
  grafana_data:
  loki_data:
  tempo_data:

networks:
  default:
    name: mcp-network
```

### Database Initialization Script (scripts/init-db.sql)

```sql
-- scripts/init-db.sql
-- Creates extensions and database users referenced in Database Operations plan section 17

-- Extensions (referenced across plans)
CREATE EXTENSION IF NOT EXISTS "pg_stat_statements";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "pgaudit";

-- Create application database users
-- In dev, all users use same password. In production, managed by AWS Secrets Manager.
CREATE USER mcp_app WITH PASSWORD 'mcp_app_dev';
CREATE USER mcp_migrator WITH PASSWORD 'mcp_migrator_dev';
CREATE USER mcp_readonly WITH PASSWORD 'mcp_readonly_dev';
CREATE USER mcp_platform_admin WITH PASSWORD 'mcp_platform_admin_dev';

-- Grant privileges matching production roles
GRANT CONNECT ON DATABASE mcp_dev TO mcp_app, mcp_migrator, mcp_readonly, mcp_platform_admin;

-- mcp_migrator: full DDL access for Prisma migrations
ALTER USER mcp_migrator WITH CREATEDB;
GRANT ALL PRIVILEGES ON DATABASE mcp_dev TO mcp_migrator;

-- mcp_app: DML only (SELECT, INSERT, UPDATE, DELETE) — granted per-table after migrations
-- mcp_readonly: SELECT only — granted per-table after migrations
-- mcp_platform_admin: bypass RLS — granted per-table after migrations

-- RLS configuration: mcp_app must obey RLS
ALTER USER mcp_app SET row_security TO on;
ALTER USER mcp_platform_admin SET row_security TO off;
```

---

## 7. Docker Compose — Service Configuration Details

### Prometheus Configuration (infra/prometheus/prometheus.yml)

```yaml
# infra/prometheus/prometheus.yml
# Scrape configuration for local development
# References: Observability plan section 4-5, Database Ops section 20, Redis Ops section 19

global:
  scrape_interval: 15s
  evaluation_interval: 15s

rule_files:
  - "alert-rules.yml"

scrape_configs:
  # NestJS application metrics
  # API Gateway plan section 27 — /metrics endpoint via prom-client
  - job_name: "mcp-api"
    static_configs:
      - targets: ["host.docker.internal:3000"]
    metrics_path: /metrics
    scrape_interval: 10s

  # PostgreSQL exporter
  # Database Operations plan section 20
  - job_name: "postgres"
    static_configs:
      - targets: ["postgres-exporter:9187"]

  # Redis exporter
  # Redis Operations plan section 19
  - job_name: "redis"
    static_configs:
      - targets: ["redis-exporter:9121"]

  # Prometheus self-monitoring
  - job_name: "prometheus"
    static_configs:
      - targets: ["prometheus:9090"]
```

### Loki Configuration (infra/loki/loki-config.yml)

```yaml
# infra/loki/loki-config.yml
# Minimal local development configuration
# References: Observability plan section 12

auth_enabled: false

server:
  http_listen_port: 3100

common:
  path_prefix: /loki
  storage:
    filesystem:
      chunks_directory: /loki/chunks
      rules_directory: /loki/rules
  replication_factor: 1
  ring:
    kvstore:
      store: inmemory

schema_config:
  configs:
    - from: 2024-01-01
      store: tsdb
      object_store: filesystem
      schema: v13
      index:
        prefix: index_
        period: 24h

limits_config:
  retention_period: 168h    # 7 days for local dev
  max_query_length: 721h
```

### Tempo Configuration (infra/tempo/tempo-config.yml)

```yaml
# infra/tempo/tempo-config.yml
# References: Observability plan section 13

server:
  http_listen_port: 3200

distributor:
  receivers:
    otlp:
      protocols:
        http:
          endpoint: 0.0.0.0:4318

storage:
  trace:
    backend: local
    local:
      path: /tmp/tempo/traces
    wal:
      path: /tmp/tempo/wal

metrics_generator:
  registry:
    external_labels:
      source: tempo
  storage:
    path: /tmp/tempo/generator/wal
    remote_write:
      - url: http://prometheus:9090/api/v1/write
        send_exemplars: true
```

### Grafana Provisioning (infra/grafana/provisioning/datasources/datasources.yml)

```yaml
# infra/grafana/provisioning/datasources/datasources.yml
apiVersion: 1

datasources:
  - name: Prometheus
    type: prometheus
    access: proxy
    url: http://prometheus:9090
    isDefault: true
    editable: false

  - name: Loki
    type: loki
    access: proxy
    url: http://loki:3100
    editable: false
    jsonData:
      derivedFields:
        - datasourceUid: tempo
          matcherRegex: '"traceId":"([a-f0-9]+)"'
          name: TraceID
          url: "$${__value.raw}"

  - name: Tempo
    type: tempo
    access: proxy
    url: http://tempo:3200
    uid: tempo
    editable: false
    jsonData:
      tracesToLogs:
        datasourceUid: loki
        tags: ["service.name"]
        mappedTags: [{ key: "service.name", value: "service" }]
        filterByTraceID: true
      serviceMap:
        datasourceUid: prometheus
```

### Local DX Commands (package.json scripts)

```jsonc
{
  "scripts": {
    // Infrastructure
    "infra:up": "docker compose up -d",
    "infra:down": "docker compose down",
    "infra:reset": "docker compose down -v && docker compose up -d",
    "infra:logs": "docker compose logs -f",

    // Database
    "db:migrate": "npx prisma migrate dev",
    "db:seed": "npx prisma db seed",
    "db:reset": "npx prisma migrate reset",
    "db:studio": "npx prisma studio",

    // Development
    "start:dev": "nest start --watch",
    "start:debug": "nest start --debug --watch",

    // Full local setup (one command)
    "setup": "npm ci && npm run infra:up && sleep 5 && npm run db:migrate && npm run db:seed",

    // Type checking and linting
    "typecheck": "tsc --noEmit",
    "lint": "eslint 'src/**/*.ts'",
    "lint:fix": "eslint 'src/**/*.ts' --fix",

    // Testing
    "test": "jest",
    "test:watch": "jest --watch",
    "test:cov": "jest --coverage",
    "test:e2e": "jest --config ./test/jest-e2e.json",

    // Build
    "build": "nest build",
    "build:docker": "docker build -t mcp-server:local ."
  }
}
```

---

## 8. GitHub Actions CI — Pipeline Architecture

### Pipeline Trigger Strategy

```
TRUNK-BASED DEVELOPMENT:
├─ Feature branch → main (Pull Request)
│   ├─ CI runs on: pull_request (opened, synchronize, reopened)
│   ├─ All checks must pass before merge (branch protection)
│   └─ Squash merge only
│
├─ Main branch
│   ├─ CI runs on: push to main
│   ├─ Build + push Docker image (tagged with git SHA + latest)
│   └─ Auto-deploy to staging (CD pipeline, section 10)
│
└─ Release tagging
    ├─ Git tag v*.*.* (semantic versioning)
    ├─ Build + push Docker image (tagged with version)
    └─ Manual approval gate → production deploy (CD pipeline, section 11)
```

### CI Job Dependency Graph

```
                    ┌──────────────┐
                    │   checkout   │
                    │   + cache    │
                    └──────┬───────┘
                           │
          ┌────────────────┼────────────────┐
          │                │                │
          ▼                ▼                ▼
   ┌──────────┐    ┌──────────┐    ┌──────────────┐
   │   lint   │    │typecheck │    │  security    │
   │          │    │          │    │   scan       │
   └──────────┘    └──────────┘    │              │
          │                │       │ npm audit    │
          │                │       │ gitleaks     │
          │                │       │ eslint-sec   │
          │                │       │ semgrep      │
          │                │       └──────────────┘
          │                │                │
          └────────┬───────┘                │
                   │                        │
                   ▼                        │
          ┌───────────────┐                 │
          │  unit-test    │                 │
          │ (no services) │                 │
          └───────┬───────┘                 │
                  │                         │
                  ▼                         │
        ┌──────────────────┐                │
        │ integration-test │                │
        │ (PostgreSQL +    │                │
        │  Redis services) │                │
        │ + Prisma migrate │                │
        └────────┬─────────┘                │
                 │                          │
                 ▼                          ▼
        ┌──────────────────────────────────────┐
        │          build-and-push              │
        │  (Docker build, tag, push to ECR)    │
        │  Only on: push to main OR tag v*.*   │
        └──────────────────────────────────────┘
```

### Complete CI Workflow

```yaml
# .github/workflows/ci.yml
name: CI

on:
  pull_request:
    branches: [main]
    types: [opened, synchronize, reopened]
  push:
    branches: [main]
    tags: ["v*.*.*"]

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

env:
  NODE_VERSION: "22.11"
  REGISTRY: ${{ secrets.AWS_ACCOUNT_ID }}.dkr.ecr.${{ secrets.AWS_REGION }}.amazonaws.com
  IMAGE_NAME: mcp-server

permissions:
  contents: read
  id-token: write    # OIDC for AWS
  security-events: write   # CodeQL / SARIF uploads

jobs:
  # ────────────────────────────────────────────────────────
  # Job 1: Lint
  # ────────────────────────────────────────────────────────
  lint:
    name: Lint
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: npm

      - run: npm ci

      - name: ESLint
        run: npx eslint 'src/**/*.ts' --format=json --output-file=eslint-report.json || true

      - name: Prettier check
        run: npx prettier --check 'src/**/*.ts'

  # ────────────────────────────────────────────────────────
  # Job 2: Type Check
  # ────────────────────────────────────────────────────────
  typecheck:
    name: Type Check
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: npm

      - run: npm ci
      - run: npx prisma generate
      - run: npx tsc --noEmit

  # ────────────────────────────────────────────────────────
  # Job 3: Security Scanning
  # References: Security Hardening plan sections 16-18
  # ────────────────────────────────────────────────────────
  security:
    name: Security Scan
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0   # Full history for gitleaks

      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: npm

      - run: npm ci

      # npm audit — check for known vulnerabilities
      # Security Hardening plan section 16
      - name: npm audit (production deps)
        run: npm audit --omit=dev --audit-level=high
        continue-on-error: true

      # Gitleaks — secret scanning
      # Security Hardening plan section 18
      - name: Gitleaks
        uses: gitleaks/gitleaks-action@v2.3.7
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}

      # ESLint security plugin
      # Security Hardening plan section 17
      - name: ESLint Security
        run: npx eslint 'src/**/*.ts' --rule '{"security/detect-object-injection":"warn","security/detect-non-literal-fs-filename":"warn","security/detect-eval-with-expression":"error","security/detect-child-process":"warn","security/detect-non-literal-regexp":"warn"}'
        continue-on-error: true

      # Semgrep — SAST
      # Security Hardening plan section 17
      - name: Semgrep
        uses: returntocorp/semgrep-action@v1
        with:
          config: >-
            p/javascript
            p/typescript
            p/nodejs
            p/owasp-top-ten
            p/sql-injection
        continue-on-error: true

  # ────────────────────────────────────────────────────────
  # Job 4: Unit Tests
  # ────────────────────────────────────────────────────────
  unit-test:
    name: Unit Tests
    runs-on: ubuntu-latest
    timeout-minutes: 15
    needs: [lint, typecheck]
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: npm

      - run: npm ci
      - run: npx prisma generate

      - name: Run unit tests
        run: npx jest --ci --coverage --testPathIgnorePatterns='e2e|integration'
        env:
          NODE_ENV: test

      - name: Upload coverage
        uses: actions/upload-artifact@v4
        with:
          name: coverage
          path: coverage/lcov.info

  # ────────────────────────────────────────────────────────
  # Job 5: Integration Tests
  # Runs with real PostgreSQL + Redis service containers
  # ────────────────────────────────────────────────────────
  integration-test:
    name: Integration Tests
    runs-on: ubuntu-latest
    timeout-minutes: 20
    needs: [unit-test]

    services:
      postgres:
        image: postgres:16.4-alpine
        env:
          POSTGRES_DB: mcp_test
          POSTGRES_USER: postgres
          POSTGRES_PASSWORD: postgres
        ports:
          - 5432:5432
        options: >-
          --health-cmd "pg_isready -U postgres"
          --health-interval 10s
          --health-timeout 5s
          --health-retries 5

      redis:
        image: redis:7.4-alpine
        ports:
          - 6379:6379
        options: >-
          --health-cmd "redis-cli ping"
          --health-interval 10s
          --health-timeout 5s
          --health-retries 5

    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: npm

      - run: npm ci
      - run: npx prisma generate

      # Run Prisma migrations against test database
      # Database Operations plan section 10 — migration validation in CI
      - name: Run Prisma migrations
        run: npx prisma migrate deploy
        env:
          DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/mcp_test"

      # Validate migration files are in sync with schema
      - name: Validate migration drift
        run: npx prisma migrate diff --from-migrations ./prisma/migrations --to-schema-datamodel ./prisma/schema.prisma --exit-code
        env:
          DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/mcp_test"

      - name: Run integration tests
        run: npx jest --ci --testPathPattern='(integration|e2e)'
        env:
          NODE_ENV: test
          DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/mcp_test"
          REDIS_URL: "redis://localhost:6379"

  # ────────────────────────────────────────────────────────
  # Job 6: Build & Push Docker Image
  # Only runs on push to main or version tags
  # ────────────────────────────────────────────────────────
  build-and-push:
    name: Build & Push
    runs-on: ubuntu-latest
    timeout-minutes: 20
    needs: [integration-test, security]
    if: github.event_name == 'push'

    steps:
      - uses: actions/checkout@v4

      # OIDC authentication to AWS — no long-lived credentials
      # Security Hardening plan — no secrets in CI env
      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ secrets.AWS_CI_ROLE_ARN }}
          aws-region: ${{ secrets.AWS_REGION }}

      - name: Login to Amazon ECR
        id: ecr-login
        uses: aws-actions/amazon-ecr-login@v2

      - name: Set up Docker Buildx
        uses: docker/setup-buildx-action@v3

      # Determine image tags
      - name: Docker metadata
        id: meta
        uses: docker/metadata-action@v5
        with:
          images: ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}
          tags: |
            type=sha,prefix=
            type=ref,event=branch
            type=semver,pattern={{version}}
            type=semver,pattern={{major}}.{{minor}}
            type=raw,value=latest,enable={{is_default_branch}}

      - name: Build and push
        uses: docker/build-push-action@v6
        with:
          context: .
          push: true
          tags: ${{ steps.meta.outputs.tags }}
          labels: ${{ steps.meta.outputs.labels }}
          cache-from: type=gha
          cache-to: type=gha,mode=max
          build-args: |
            GIT_SHA=${{ github.sha }}
            BUILD_DATE=${{ github.event.head_commit.timestamp }}
            VERSION=${{ steps.meta.outputs.version }}
          platforms: linux/amd64
```

---

## 9. GitHub Actions CI — Job Definitions (Detailed)

### Prisma Migration Validation

The integration-test job (section 8) validates migrations, but there are additional checks worth detailing:

```yaml
# Additional migration checks (part of integration-test job)

# 1. Check for destructive operations
- name: Check for destructive migrations
  run: |
    # Scan migration files for DROP TABLE, DROP COLUMN, ALTER TABLE ... DROP
    DESTRUCTIVE=$(grep -rn -E 'DROP TABLE|DROP COLUMN|ALTER.*DROP' prisma/migrations/ --include="*.sql" || true)
    if [ -n "$DESTRUCTIVE" ]; then
      echo "::warning::Destructive migration detected:"
      echo "$DESTRUCTIVE"
      echo "DESTRUCTIVE_MIGRATION=true" >> "$GITHUB_ENV"
    fi

# 2. Prisma schema validation
- name: Validate Prisma schema
  run: npx prisma validate

# 3. Ensure migration file count matches schema changes
- name: Check for pending migrations
  run: npx prisma migrate status
  env:
    DATABASE_URL: "postgresql://postgres:postgres@localhost:5432/mcp_test"
```

### Test Coverage Thresholds

```jsonc
// jest.config.ts — coverage thresholds enforced in CI
{
  "coverageThreshold": {
    "global": {
      "branches": 70,
      "functions": 75,
      "lines": 80,
      "statements": 80
    }
  }
}
```

### Frontend CI (Parallel Job)

```yaml
# Added to .github/workflows/ci.yml as a parallel job

  frontend-ci:
    name: Frontend CI
    runs-on: ubuntu-latest
    timeout-minutes: 10
    defaults:
      run:
        working-directory: frontend
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: npm
          cache-dependency-path: frontend/package-lock.json

      - run: npm ci

      - name: Type check
        run: npx tsc --noEmit

      - name: Lint
        run: npx eslint 'src/**/*.{ts,tsx}'

      - name: Unit tests
        run: npx vitest run --coverage

      - name: Build
        run: npm run build
        env:
          VITE_API_URL: "https://api.staging.example.com"
          VITE_SENTRY_DSN: ""
          VITE_ENVIRONMENT: "ci"

      - name: Check bundle size
        run: |
          BUNDLE_SIZE=$(du -sb dist | cut -f1)
          MAX_SIZE=$((10 * 1024 * 1024))  # 10MB max
          if [ "$BUNDLE_SIZE" -gt "$MAX_SIZE" ]; then
            echo "::error::Bundle size ${BUNDLE_SIZE} exceeds 10MB limit"
            exit 1
          fi
          echo "Bundle size: $(du -sh dist | cut -f1)"
```

---

## 10. GitHub Actions CD — Staging Deployment

### Staging Deployment Strategy

```
STAGING DEPLOYMENT:
├─ Trigger: push to main (after CI passes)
├─ Steps:
│   1. Pull Docker image built by CI (tagged with git SHA)
│   2. Run database migrations (Prisma migrate deploy via K8s Job)
│   3. Helm upgrade API deployment (rolling update)
│   4. Helm upgrade Worker deployment (rolling update)
│   5. Smoke test (curl health endpoint)
│   6. Notify Slack
└─ Rollback: automatic if smoke test fails (helm rollback)
```

### Complete CD Staging Workflow

```yaml
# .github/workflows/cd-staging.yml
name: Deploy to Staging

on:
  workflow_run:
    workflows: ["CI"]
    branches: [main]
    types: [completed]

concurrency:
  group: deploy-staging
  cancel-in-progress: false   # Never cancel an in-progress deploy

env:
  CLUSTER_NAME: mcp-staging
  NAMESPACE: mcp
  HELM_RELEASE: mcp

permissions:
  id-token: write
  contents: read

jobs:
  deploy-staging:
    name: Deploy to Staging
    runs-on: ubuntu-latest
    timeout-minutes: 15
    if: ${{ github.event.workflow_run.conclusion == 'success' }}

    environment:
      name: staging
      url: https://api.staging.mcpserver.com

    steps:
      - uses: actions/checkout@v4

      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ secrets.AWS_DEPLOY_ROLE_ARN }}
          aws-region: ${{ secrets.AWS_REGION }}

      - name: Login to ECR
        uses: aws-actions/amazon-ecr-login@v2

      - name: Update kubeconfig
        run: aws eks update-kubeconfig --name ${{ env.CLUSTER_NAME }} --region ${{ secrets.AWS_REGION }}

      - name: Set image tag
        run: echo "IMAGE_TAG=${GITHUB_SHA::7}" >> "$GITHUB_ENV"

      # Step 1: Database Migration (K8s Job)
      # References: section 18 — Database Migration in CI/CD
      - name: Run database migrations
        run: |
          helm upgrade --install mcp-migration ./helm/mcp-migration \
            --namespace ${{ env.NAMESPACE }} \
            --set image.tag=${{ env.IMAGE_TAG }} \
            --set image.repository=${{ secrets.AWS_ACCOUNT_ID }}.dkr.ecr.${{ secrets.AWS_REGION }}.amazonaws.com/mcp-server \
            --wait \
            --timeout 5m

      # Step 2: Deploy API servers
      - name: Deploy API
        run: |
          helm upgrade --install ${{ env.HELM_RELEASE }}-api ./helm/mcp-server \
            --namespace ${{ env.NAMESPACE }} \
            --values ./helm/mcp-server/values-staging.yaml \
            --set image.tag=${{ env.IMAGE_TAG }} \
            --set deploymentMode=api \
            --wait \
            --timeout 5m

      # Step 3: Deploy Workers
      - name: Deploy Workers
        run: |
          helm upgrade --install ${{ env.HELM_RELEASE }}-worker ./helm/mcp-server \
            --namespace ${{ env.NAMESPACE }} \
            --values ./helm/mcp-server/values-staging.yaml \
            --set image.tag=${{ env.IMAGE_TAG }} \
            --set deploymentMode=worker \
            --wait \
            --timeout 5m

      # Step 4: Smoke test
      - name: Smoke test
        run: |
          RETRIES=10
          for i in $(seq 1 $RETRIES); do
            STATUS=$(curl -s -o /dev/null -w "%{http_code}" https://api.staging.mcpserver.com/health || echo "000")
            if [ "$STATUS" = "200" ]; then
              echo "Health check passed"
              exit 0
            fi
            echo "Attempt $i/$RETRIES: status $STATUS, retrying in 10s..."
            sleep 10
          done
          echo "Smoke test failed after $RETRIES attempts"
          exit 1

      # Step 5: Rollback on failure
      - name: Rollback on failure
        if: failure()
        run: |
          echo "Rolling back to previous release..."
          helm rollback ${{ env.HELM_RELEASE }}-api --namespace ${{ env.NAMESPACE }}
          helm rollback ${{ env.HELM_RELEASE }}-worker --namespace ${{ env.NAMESPACE }}

      # Step 6: Notify
      - name: Notify Slack
        if: always()
        uses: slackapi/slack-github-action@v1.27.0
        with:
          payload: |
            {
              "text": "Staging deploy ${{ job.status }}: ${{ github.sha }} by ${{ github.actor }}",
              "blocks": [
                {
                  "type": "section",
                  "text": {
                    "type": "mrkdwn",
                    "text": "*Staging Deploy*: ${{ job.status == 'success' && '✅' || '❌' }} `${{ env.IMAGE_TAG }}`\n*Commit*: <${{ github.server_url }}/${{ github.repository }}/commit/${{ github.sha }}|${{ github.sha }}>\n*Author*: ${{ github.actor }}"
                  }
                }
              ]
            }
        env:
          SLACK_WEBHOOK_URL: ${{ secrets.SLACK_DEPLOY_WEBHOOK }}
          SLACK_WEBHOOK_TYPE: INCOMING_WEBHOOK
```

---

## 11. GitHub Actions CD — Production Deployment

### Production Deployment Strategy

```
PRODUCTION DEPLOYMENT:
├─ Trigger: manual dispatch (workflow_dispatch) with required inputs
│   ├─ image_tag: the git SHA or version tag to deploy
│   ├─ skip_migration: boolean (default false)
│   └─ dry_run: boolean (default false)
├─ Approval: GitHub environment protection rules (2 approvers required)
├─ Steps:
│   1. Verify image exists in ECR
│   2. Run database migrations (if not skipped)
│   3. Deploy API (rolling update, maxSurge=1, maxUnavailable=0)
│   4. Deploy Workers (rolling update)
│   5. Smoke test (health + readiness + sample API call)
│   6. Monitor error rate for 5 minutes (Prometheus query)
│   7. Notify Slack
└─ Rollback: manual via helm rollback or re-run with previous tag
```

### Complete CD Production Workflow

```yaml
# .github/workflows/cd-production.yml
name: Deploy to Production

on:
  workflow_dispatch:
    inputs:
      image_tag:
        description: "Docker image tag (git SHA or version)"
        required: true
        type: string
      skip_migration:
        description: "Skip database migration"
        required: false
        default: false
        type: boolean
      dry_run:
        description: "Dry run (helm diff only, no deploy)"
        required: false
        default: false
        type: boolean

concurrency:
  group: deploy-production
  cancel-in-progress: false

env:
  CLUSTER_NAME: mcp-production
  NAMESPACE: mcp
  HELM_RELEASE: mcp

permissions:
  id-token: write
  contents: read

jobs:
  verify:
    name: Verify Image
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ secrets.AWS_DEPLOY_ROLE_ARN }}
          aws-region: ${{ secrets.AWS_REGION }}

      - name: Verify image exists in ECR
        run: |
          MANIFEST=$(aws ecr batch-get-image \
            --repository-name mcp-server \
            --image-ids imageTag=${{ inputs.image_tag }} \
            --query 'images[0].imageManifest' \
            --output text 2>/dev/null || echo "NOT_FOUND")
          if [ "$MANIFEST" = "NOT_FOUND" ] || [ "$MANIFEST" = "None" ]; then
            echo "::error::Image mcp-server:${{ inputs.image_tag }} not found in ECR"
            exit 1
          fi
          echo "Image verified: mcp-server:${{ inputs.image_tag }}"

  deploy-production:
    name: Deploy to Production
    runs-on: ubuntu-latest
    timeout-minutes: 20
    needs: [verify]

    # GitHub environment protection rules enforce:
    # - Required reviewers (2 approvers)
    # - Wait timer (optional, e.g., 5 minutes)
    # - Branch restrictions (only from main)
    environment:
      name: production
      url: https://api.mcpserver.com

    steps:
      - uses: actions/checkout@v4

      - name: Configure AWS credentials
        uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: ${{ secrets.AWS_DEPLOY_ROLE_ARN }}
          aws-region: ${{ secrets.AWS_REGION }}

      - name: Update kubeconfig
        run: aws eks update-kubeconfig --name ${{ env.CLUSTER_NAME }} --region ${{ secrets.AWS_REGION }}

      # Database Migration
      - name: Run database migrations
        if: ${{ !inputs.skip_migration && !inputs.dry_run }}
        run: |
          helm upgrade --install mcp-migration ./helm/mcp-migration \
            --namespace ${{ env.NAMESPACE }} \
            --set image.tag=${{ inputs.image_tag }} \
            --set image.repository=${{ secrets.AWS_ACCOUNT_ID }}.dkr.ecr.${{ secrets.AWS_REGION }}.amazonaws.com/mcp-server \
            --wait \
            --timeout 10m

      # Dry run — show diff only
      - name: Helm diff (dry run)
        if: ${{ inputs.dry_run }}
        run: |
          helm diff upgrade ${{ env.HELM_RELEASE }}-api ./helm/mcp-server \
            --namespace ${{ env.NAMESPACE }} \
            --values ./helm/mcp-server/values-production.yaml \
            --set image.tag=${{ inputs.image_tag }} \
            --set deploymentMode=api

          helm diff upgrade ${{ env.HELM_RELEASE }}-worker ./helm/mcp-server \
            --namespace ${{ env.NAMESPACE }} \
            --values ./helm/mcp-server/values-production.yaml \
            --set image.tag=${{ inputs.image_tag }} \
            --set deploymentMode=worker

      # Deploy API
      - name: Deploy API
        if: ${{ !inputs.dry_run }}
        run: |
          helm upgrade --install ${{ env.HELM_RELEASE }}-api ./helm/mcp-server \
            --namespace ${{ env.NAMESPACE }} \
            --values ./helm/mcp-server/values-production.yaml \
            --set image.tag=${{ inputs.image_tag }} \
            --set deploymentMode=api \
            --wait \
            --timeout 10m

      # Deploy Workers
      - name: Deploy Workers
        if: ${{ !inputs.dry_run }}
        run: |
          helm upgrade --install ${{ env.HELM_RELEASE }}-worker ./helm/mcp-server \
            --namespace ${{ env.NAMESPACE }} \
            --values ./helm/mcp-server/values-production.yaml \
            --set image.tag=${{ inputs.image_tag }} \
            --set deploymentMode=worker \
            --wait \
            --timeout 10m

      # Extended smoke test for production
      - name: Production smoke test
        if: ${{ !inputs.dry_run }}
        run: |
          echo "=== Health Check ==="
          curl -sf https://api.mcpserver.com/health | jq .

          echo "=== Readiness Check ==="
          curl -sf https://api.mcpserver.com/ready | jq .

          echo "=== API Version ==="
          curl -sf https://api.mcpserver.com/api/v1 | jq .status

      # Monitor error rate for 5 minutes
      - name: Monitor error rate
        if: ${{ !inputs.dry_run }}
        run: |
          echo "Monitoring error rate for 5 minutes..."
          sleep 300

          # Query Prometheus for 5xx error rate
          ERROR_RATE=$(curl -s "https://prometheus.internal.mcpserver.com/api/v1/query" \
            --data-urlencode 'query=sum(rate(http_request_duration_seconds_count{status=~"5.."}[5m])) / sum(rate(http_request_duration_seconds_count[5m]))' \
            | jq -r '.data.result[0].value[1] // "0"')

          THRESHOLD="0.01"   # 1% error rate threshold
          if (( $(echo "$ERROR_RATE > $THRESHOLD" | bc -l) )); then
            echo "::error::Error rate $ERROR_RATE exceeds threshold $THRESHOLD — consider rollback"
            exit 1
          fi
          echo "Error rate: $ERROR_RATE (threshold: $THRESHOLD)"

      - name: Notify Slack
        if: always() && !inputs.dry_run
        uses: slackapi/slack-github-action@v1.27.0
        with:
          payload: |
            {
              "text": "🚀 Production deploy ${{ job.status }}: ${{ inputs.image_tag }} by ${{ github.actor }}",
              "blocks": [
                {
                  "type": "section",
                  "text": {
                    "type": "mrkdwn",
                    "text": "*Production Deploy*: ${{ job.status == 'success' && '✅' || '❌' }} `${{ inputs.image_tag }}`\n*Author*: ${{ github.actor }}\n*Migration*: ${{ inputs.skip_migration && 'Skipped' || 'Applied' }}"
                  }
                }
              ]
            }
        env:
          SLACK_WEBHOOK_URL: ${{ secrets.SLACK_DEPLOY_WEBHOOK }}
          SLACK_WEBHOOK_TYPE: INCOMING_WEBHOOK
```

---

## 12. Kubernetes — API Server Deployment

### Helm Chart Structure

```
helm/mcp-server/
├── Chart.yaml
├── values.yaml                  # Defaults
├── values-staging.yaml          # Staging overrides
├── values-production.yaml       # Production overrides
└── templates/
    ├── _helpers.tpl
    ├── deployment.yaml          # Shared template — mode switches API vs Worker
    ├── service.yaml             # Only for API mode
    ├── ingress.yaml             # Only for API mode
    ├── hpa.yaml
    ├── pdb.yaml
    ├── configmap.yaml
    ├── external-secret.yaml
    ├── networkpolicy.yaml
    └── serviceaccount.yaml
```

### values.yaml (Defaults)

```yaml
# helm/mcp-server/values.yaml

# Deployment mode: "api" or "worker"
deploymentMode: api

image:
  repository: ""    # Set by CI/CD
  tag: ""           # Set by CI/CD
  pullPolicy: IfNotPresent

# ──────────────────────────────────────────────
# API Mode Configuration
# ──────────────────────────────────────────────
api:
  replicaCount: 4
  port: 3000

  resources:
    requests:
      cpu: 250m
      memory: 512Mi
    limits:
      cpu: "1"
      memory: 1Gi

  # Probes — reference API Gateway plan section 12
  livenessProbe:
    httpGet:
      path: /health
      port: 3000
    initialDelaySeconds: 30
    periodSeconds: 30
    timeoutSeconds: 5
    failureThreshold: 3

  readinessProbe:
    httpGet:
      path: /ready
      port: 3000
    initialDelaySeconds: 10
    periodSeconds: 10
    timeoutSeconds: 5
    failureThreshold: 3

  # Rolling update — zero-downtime
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1
      maxUnavailable: 0

  # HPA
  autoscaling:
    enabled: true
    minReplicas: 4
    maxReplicas: 12
    targetCPUUtilization: 70
    targetMemoryUtilization: 80

  # PDB
  podDisruptionBudget:
    minAvailable: 3

# ──────────────────────────────────────────────
# Worker Mode Configuration
# ──────────────────────────────────────────────
worker:
  replicaCount: 2
  command: ["node"]
  args: ["-r", "./dist/tracing.js", "dist/worker-main.js"]

  resources:
    requests:
      cpu: 500m
      memory: 768Mi
    limits:
      cpu: "2"
      memory: 1.5Gi

  # Workers don't serve HTTP — use exec-based probe
  livenessProbe:
    exec:
      command:
        - node
        - -e
        - "require('http').get('http://localhost:3001/worker-health', (r) => process.exit(r.statusCode === 200 ? 0 : 1))"
    initialDelaySeconds: 30
    periodSeconds: 30
    timeoutSeconds: 10
    failureThreshold: 3

  readinessProbe:
    exec:
      command:
        - node
        - -e
        - "require('http').get('http://localhost:3001/worker-health', (r) => process.exit(r.statusCode === 200 ? 0 : 1))"
    initialDelaySeconds: 15
    periodSeconds: 15
    timeoutSeconds: 10
    failureThreshold: 3

  autoscaling:
    enabled: true
    minReplicas: 2
    maxReplicas: 8
    targetCPUUtilization: 60
    # Custom metric: BullMQ queue depth (via KEDA or prometheus-adapter)
    customMetrics:
      - type: Prometheus
        prometheus:
          query: sum(bullmq_jobs_active{namespace="mcp"})
          threshold: 100

  podDisruptionBudget:
    minAvailable: 1

# ──────────────────────────────────────────────
# Shared Configuration
# ──────────────────────────────────────────────
terminationGracePeriodSeconds: 60

# PgBouncer sidecar
pgbouncer:
  enabled: true
  image: bitnami/pgbouncer:1.23.1
  port: 6432
  resources:
    requests:
      cpu: 50m
      memory: 64Mi
    limits:
      cpu: 200m
      memory: 128Mi

serviceAccount:
  create: true
  annotations: {}
  # AWS IAM role for service account (IRSA) — ECR pull, Secrets Manager access
  # eksRoleArn: arn:aws:iam::role/mcp-server-role

nodeSelector: {}

tolerations: []

affinity:
  podAntiAffinity:
    preferredDuringSchedulingIgnoredDuringExecution:
      - weight: 100
        podAffinityTerm:
          labelSelector:
            matchExpressions:
              - key: app.kubernetes.io/name
                operator: In
                values:
                  - mcp-server
          topologyKey: kubernetes.io/hostname
```

### Deployment Template (templates/deployment.yaml)

```yaml
# helm/mcp-server/templates/deployment.yaml
{{- $mode := .Values.deploymentMode -}}
{{- $config := index .Values $mode -}}

apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ include "mcp-server.fullname" . }}-{{ $mode }}
  labels:
    {{- include "mcp-server.labels" . | nindent 4 }}
    app.kubernetes.io/component: {{ $mode }}
spec:
  {{- if not $config.autoscaling.enabled }}
  replicas: {{ $config.replicaCount }}
  {{- end }}
  selector:
    matchLabels:
      {{- include "mcp-server.selectorLabels" . | nindent 6 }}
      app.kubernetes.io/component: {{ $mode }}
  strategy:
    {{- if eq $mode "api" }}
    {{- toYaml $config.strategy | nindent 4 }}
    {{- else }}
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1
      maxUnavailable: 0
    {{- end }}
  template:
    metadata:
      labels:
        {{- include "mcp-server.selectorLabels" . | nindent 8 }}
        app.kubernetes.io/component: {{ $mode }}
      annotations:
        # Force rollout on config changes
        checksum/config: {{ include (print $.Template.BasePath "/configmap.yaml") . | sha256sum }}
        # Prometheus scraping
        prometheus.io/scrape: "true"
        prometheus.io/port: "{{ $config.port | default 3000 }}"
        prometheus.io/path: "/metrics"
    spec:
      serviceAccountName: {{ include "mcp-server.serviceAccountName" . }}
      terminationGracePeriodSeconds: {{ .Values.terminationGracePeriodSeconds }}

      {{- with .Values.affinity }}
      affinity:
        {{- toYaml . | nindent 8 }}
      {{- end }}

      {{- with .Values.nodeSelector }}
      nodeSelector:
        {{- toYaml . | nindent 8 }}
      {{- end }}

      {{- with .Values.tolerations }}
      tolerations:
        {{- toYaml . | nindent 8 }}
      {{- end }}

      # Security context — pod level
      securityContext:
        runAsNonRoot: true
        runAsUser: 1001
        runAsGroup: 1001
        fsGroup: 1001
        seccompProfile:
          type: RuntimeDefault

      containers:
        # ── Main Application Container ──
        - name: {{ $mode }}
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          imagePullPolicy: {{ .Values.image.pullPolicy }}

          {{- if eq $mode "worker" }}
          command: {{ toYaml $config.command | nindent 12 }}
          args: {{ toYaml $config.args | nindent 12 }}
          {{- end }}

          ports:
            - name: http
              containerPort: {{ $config.port | default 3000 }}
              protocol: TCP

          envFrom:
            - configMapRef:
                name: {{ include "mcp-server.fullname" . }}-config
            - secretRef:
                name: {{ include "mcp-server.fullname" . }}-secrets

          env:
            - name: POD_NAME
              valueFrom:
                fieldRef:
                  fieldPath: metadata.name
            - name: POD_IP
              valueFrom:
                fieldRef:
                  fieldPath: status.podIP
            - name: NODE_NAME
              valueFrom:
                fieldRef:
                  fieldPath: spec.nodeName
            # PgBouncer sidecar connection
            {{- if .Values.pgbouncer.enabled }}
            - name: DATABASE_URL
              value: "postgresql://$(DB_USER):$(DB_PASSWORD)@localhost:{{ .Values.pgbouncer.port }}/$(DB_NAME)?pgbouncer=true&connection_limit=20"
            {{- end }}
            # Deployment mode for NestJS conditional module loading
            - name: DEPLOYMENT_MODE
              value: {{ $mode }}

          livenessProbe:
            {{- toYaml $config.livenessProbe | nindent 12 }}

          readinessProbe:
            {{- toYaml $config.readinessProbe | nindent 12 }}

          resources:
            {{- toYaml $config.resources | nindent 12 }}

          # Security context — container level
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop:
                - ALL

          volumeMounts:
            - name: tmp
              mountPath: /tmp

        # ── PgBouncer Sidecar ──
        {{- if .Values.pgbouncer.enabled }}
        - name: pgbouncer
          image: {{ .Values.pgbouncer.image }}
          ports:
            - name: pgbouncer
              containerPort: {{ .Values.pgbouncer.port }}
          env:
            - name: POSTGRESQL_HOST
              valueFrom:
                secretKeyRef:
                  name: {{ include "mcp-server.fullname" . }}-secrets
                  key: DB_HOST
            - name: POSTGRESQL_PORT
              value: "5432"
            - name: POSTGRESQL_DATABASE
              valueFrom:
                secretKeyRef:
                  name: {{ include "mcp-server.fullname" . }}-secrets
                  key: DB_NAME
            - name: POSTGRESQL_USERNAME
              valueFrom:
                secretKeyRef:
                  name: {{ include "mcp-server.fullname" . }}-secrets
                  key: DB_USER
            - name: POSTGRESQL_PASSWORD
              valueFrom:
                secretKeyRef:
                  name: {{ include "mcp-server.fullname" . }}-secrets
                  key: DB_PASSWORD
            - name: PGBOUNCER_POOL_MODE
              value: transaction
            - name: PGBOUNCER_MAX_CLIENT_CONN
              value: "100"
            - name: PGBOUNCER_DEFAULT_POOL_SIZE
              value: "25"
            - name: PGBOUNCER_IGNORE_STARTUP_PARAMETERS
              value: "extra_float_digits,search_path"
            - name: PGBOUNCER_SERVER_TLS_SSLMODE
              value: require
          resources:
            {{- toYaml .Values.pgbouncer.resources | nindent 12 }}
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: false   # PgBouncer needs writable filesystem
            capabilities:
              drop:
                - ALL
          livenessProbe:
            tcpSocket:
              port: {{ .Values.pgbouncer.port }}
            initialDelaySeconds: 10
            periodSeconds: 30
        {{- end }}

      volumes:
        - name: tmp
          emptyDir: {}
```

---

## 13. Kubernetes — Worker Deployment

### Why Separate API and Worker Deployments

```
THE PROBLEM WITH A SINGLE DEPLOYMENT:
├─ API pods serve HTTP requests — latency-sensitive, scales on request volume
├─ Worker pods process BullMQ jobs — throughput-sensitive, scales on queue depth
├─ Cron leader election (Background Jobs plan section 14) requires exactly ONE
│   leader per cluster, but cron should NOT run on API pods
├─ API pods need readinessProbe on HTTP /ready — workers don't serve HTTP
├─ Workers need higher CPU/memory (49 concurrent workers per pod)
├─ HPA targets differ: API scales on CPU/request rate, Workers on queue depth
├─ If workers are in the same pod as API, a slow job can starve HTTP handling
└─ If API pods run cron, every pod starts all 25+ cron jobs → N-way duplication

THE SOLUTION:
├─ API Deployment: serves HTTP, no BullMQ processors, no cron
│   ├─ NestJS bootstraps with: app.listen(3000)
│   ├─ Modules loaded: all HTTP controllers, guards, middleware
│   └─ DEPLOYMENT_MODE=api → conditional module loading skips BullMQ processors
│
├─ Worker Deployment: runs BullMQ + cron, no HTTP serving
│   ├─ NestJS bootstraps with: worker-main.ts (no app.listen)
│   ├─ Modules loaded: all BullMQ processors, event listeners, cron handlers
│   ├─ DEPLOYMENT_MODE=worker → conditional module loading skips HTTP controllers
│   ├─ Cron leader election: only 1 of N worker pods runs scheduled tasks
│   └─ Exposes minimal HTTP on port 3001 for health checks only
│
└─ Both share: PrismaService, RedisService, CacheService, all domain services
```

### Worker-Specific values-production.yaml Overrides

```yaml
# helm/mcp-server/values-production.yaml (relevant worker section)

worker:
  replicaCount: 4    # 4 worker pods in production (49 workers each = ~196 total)
  
  resources:
    requests:
      cpu: 500m
      memory: 1Gi
    limits:
      cpu: "2"
      memory: 2Gi

  autoscaling:
    enabled: true
    minReplicas: 4
    maxReplicas: 12
    targetCPUUtilization: 60

  podDisruptionBudget:
    minAvailable: 2
```

### worker-main.ts Bootstrap Pattern

```typescript
// src/worker-main.ts
// Bootstrap NestJS for worker mode — no HTTP listener
// References: Background Jobs plan section 4

import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';

async function bootstrapWorker() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  // Minimal HTTP for worker health checks (K8s probes)
  // Port 3001 — distinct from API port 3000
  const healthApp = await NestFactory.create(WorkerHealthModule);
  await healthApp.listen(3001);

  // Graceful shutdown
  // References: Background Jobs plan section 17
  app.enableShutdownHooks();

  process.on('SIGTERM', async () => {
    // Drain workers → release leader → close Redis → close DB
    await app.close();
    await healthApp.close();
  });
}

bootstrapWorker();
```

### Conditional Module Loading in AppModule

```typescript
// src/app.module.ts — conditional loading based on DEPLOYMENT_MODE
// API mode: loads HTTP controllers, skips BullMQ processors
// Worker mode: loads BullMQ processors + cron, skips HTTP controllers

const isApiMode = process.env.DEPLOYMENT_MODE !== 'worker';
const isWorkerMode = process.env.DEPLOYMENT_MODE === 'worker';

@Module({
  imports: [
    // Always loaded
    DatabaseModule,
    RedisModule,
    // ...domain services

    // API-only modules
    ...(isApiMode ? [
      // HTTP controllers, guards, interceptors
      AuthModule,
      ApiGatewayModule,
      // ...all controller modules
    ] : []),

    // Worker-only modules
    ...(isWorkerMode ? [
      BackgroundJobModule,     // BullMQ processors + event listeners
      ScheduleModule.forRoot(), // @nestjs/schedule for cron
    ] : []),
  ],
})
export class AppModule {}
```

---

## 14. Horizontal Pod Autoscaler & PodDisruptionBudget

### HPA — API Deployment

```yaml
# helm/mcp-server/templates/hpa.yaml
{{- $mode := .Values.deploymentMode -}}
{{- $config := index .Values $mode -}}
{{- if $config.autoscaling.enabled }}
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: {{ include "mcp-server.fullname" . }}-{{ $mode }}
  labels:
    {{- include "mcp-server.labels" . | nindent 4 }}
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: {{ include "mcp-server.fullname" . }}-{{ $mode }}
  minReplicas: {{ $config.autoscaling.minReplicas }}
  maxReplicas: {{ $config.autoscaling.maxReplicas }}
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: {{ $config.autoscaling.targetCPUUtilization }}
    - type: Resource
      resource:
        name: memory
        target:
          type: Utilization
          averageUtilization: {{ $config.autoscaling.targetMemoryUtilization | default 80 }}
    {{- if and (eq $mode "worker") $config.autoscaling.customMetrics }}
    # Custom metric: BullMQ queue depth via prometheus-adapter
    - type: Pods
      pods:
        metric:
          name: bullmq_queue_depth
        target:
          type: AverageValue
          averageValue: "100"
    {{- end }}
  behavior:
    scaleUp:
      stabilizationWindowSeconds: 60
      policies:
        - type: Pods
          value: 2
          periodSeconds: 60
    scaleDown:
      stabilizationWindowSeconds: 300     # 5 min cooldown before scale-down
      policies:
        - type: Pods
          value: 1
          periodSeconds: 120
{{- end }}
```

### PDB

```yaml
# helm/mcp-server/templates/pdb.yaml
{{- $mode := .Values.deploymentMode -}}
{{- $config := index .Values $mode -}}
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: {{ include "mcp-server.fullname" . }}-{{ $mode }}
  labels:
    {{- include "mcp-server.labels" . | nindent 4 }}
spec:
  minAvailable: {{ $config.podDisruptionBudget.minAvailable }}
  selector:
    matchLabels:
      {{- include "mcp-server.selectorLabels" . | nindent 6 }}
      app.kubernetes.io/component: {{ $mode }}
```

### HPA Scaling Decision Matrix

| Signal | API Pods | Worker Pods | Threshold | Action |
|---|---|---|---|---|
| CPU utilization | Primary | Primary | >70% (API), >60% (Worker) | Scale up |
| Memory utilization | Secondary | Secondary | >80% | Scale up |
| Request rate (http_requests_total) | Informational | N/A | >1000 RPS per pod | Consider scale-up |
| BullMQ queue depth | N/A | Primary custom | >100 active jobs | Scale up workers |
| BullMQ job wait time | N/A | Informational | p95 >30s | Alert + scale up |
| Error rate | Informational | Informational | >1% 5xx | Alert, don't scale |

### prometheus-adapter Configuration (for Custom Metrics HPA)

```yaml
# infra/prometheus-adapter/config.yaml
# Maps Prometheus metrics → Kubernetes custom metrics API
# Required for HPA to use BullMQ queue depth

rules:
  - seriesQuery: 'bullmq_jobs_active{namespace="mcp"}'
    resources:
      overrides:
        namespace: {resource: "namespace"}
        pod: {resource: "pod"}
    name:
      as: "bullmq_queue_depth"
    metricsQuery: 'sum(bullmq_jobs_active{namespace="mcp"}) by (pod)'
```

---

## 15. Kubernetes Services, Ingress & TLS

### Service (API Only)

```yaml
# helm/mcp-server/templates/service.yaml
{{- if eq .Values.deploymentMode "api" }}
apiVersion: v1
kind: Service
metadata:
  name: {{ include "mcp-server.fullname" . }}-api
  labels:
    {{- include "mcp-server.labels" . | nindent 4 }}
spec:
  type: ClusterIP
  ports:
    - name: http
      port: 80
      targetPort: 3000
      protocol: TCP
    - name: metrics
      port: 9090
      targetPort: 3000
      protocol: TCP
  selector:
    {{- include "mcp-server.selectorLabels" . | nindent 4 }}
    app.kubernetes.io/component: api
{{- end }}
```

### Ingress with Cloudflare

```yaml
# helm/mcp-server/templates/ingress.yaml
{{- if eq .Values.deploymentMode "api" }}
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: {{ include "mcp-server.fullname" . }}-api
  labels:
    {{- include "mcp-server.labels" . | nindent 4 }}
  annotations:
    # AWS ALB Ingress Controller
    kubernetes.io/ingress.class: alb
    alb.ingress.kubernetes.io/scheme: internet-facing
    alb.ingress.kubernetes.io/target-type: ip
    alb.ingress.kubernetes.io/listen-ports: '[{"HTTPS":443}]'
    alb.ingress.kubernetes.io/ssl-redirect: "443"
    alb.ingress.kubernetes.io/certificate-arn: {{ .Values.ingress.certificateArn }}
    # Health check configuration — matches API Gateway plan section 12
    alb.ingress.kubernetes.io/healthcheck-path: /health
    alb.ingress.kubernetes.io/healthcheck-interval-seconds: "15"
    alb.ingress.kubernetes.io/healthcheck-timeout-seconds: "5"
    alb.ingress.kubernetes.io/healthy-threshold-count: "2"
    alb.ingress.kubernetes.io/unhealthy-threshold-count: "3"
    # Connection draining — wait for in-flight requests during rolling update
    alb.ingress.kubernetes.io/target-group-attributes: deregistration_delay.timeout_seconds=30
    # WAF — Cloudflare sits in front, but ALB can add AWS WAF as defense-in-depth
    # Security Hardening plan section 15 — Cloudflare Pro WAF/CDN
spec:
  rules:
    - host: api.mcpserver.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: {{ include "mcp-server.fullname" . }}-api
                port:
                  number: 80
{{- end }}
```

### TLS Strategy

```
TLS ARCHITECTURE:
├─ Client → Cloudflare: Cloudflare Universal SSL (managed by Cloudflare)
│   ├─ Full (Strict) mode: Cloudflare validates origin certificate
│   └─ TLS 1.2 minimum (Security Hardening plan)
│
├─ Cloudflare → ALB: Cloudflare Origin Certificate
│   ├─ Generated in Cloudflare dashboard → stored in AWS ACM
│   ├─ 15-year validity, auto-renewed by Cloudflare
│   └─ ALB terminates this TLS connection
│
├─ ALB → Pod: Plaintext HTTP within VPC
│   ├─ Internal traffic stays within VPC private subnets
│   ├─ Network policies restrict which pods can talk to each other
│   └─ Acceptable trade-off: mTLS inside VPC adds latency with marginal security gain
│
└─ Pod → PostgreSQL/Redis: TLS required
    ├─ RDS: ssl=true in connection string (AWS manages certs)
    ├─ ElastiCache: in-transit encryption enabled
    └─ PgBouncer sidecar → RDS: server_tls_sslmode=require
```

### cert-manager (Alternative for Non-Cloudflare Setups)

```yaml
# Only needed if NOT using Cloudflare + ALB
# For internal services, cert-manager + Let's Encrypt:

apiVersion: cert-manager.io/v1
kind: ClusterIssuer
metadata:
  name: letsencrypt-production
spec:
  acme:
    server: https://acme-v02.api.letsencrypt.org/directory
    email: ops@mcpserver.com
    privateKeySecretRef:
      name: letsencrypt-production-key
    solvers:
      - dns01:
          cloudflare:
            apiTokenSecretRef:
              name: cloudflare-api-token
              key: api-token
```

---

## 16. Secrets Management — external-secrets-operator

### Architecture

```
SECRET FLOW:
├─ Source of truth: AWS Secrets Manager
│   ├─ One secret per service: mcp/production/database, mcp/production/redis, etc.
│   ├─ Rotation: AWS Lambda rotates DB passwords every 30 days
│   └─ Audit: AWS CloudTrail logs every secret access
│
├─ Sync to K8s: External Secrets Operator (ESO)
│   ├─ ExternalSecret CRD defines what to sync
│   ├─ SecretStore authenticates to AWS via IRSA (IAM Role for Service Account)
│   ├─ refreshInterval: 1h (secrets re-synced every hour)
│   └─ Creates standard K8s Secret objects → consumed by pods via envFrom
│
└─ No secrets in Git: ever
    ├─ Helm values reference secret names, not secret values
    ├─ .env files are .gitignored
    └─ CI uses OIDC → no AWS access keys stored in GitHub
```

### SecretStore

```yaml
# infra/k8s/external-secrets/secret-store.yaml
apiVersion: external-secrets.io/v1beta1
kind: ClusterSecretStore
metadata:
  name: aws-secrets-manager
spec:
  provider:
    aws:
      service: SecretsManager
      region: us-east-1
      auth:
        jwt:
          serviceAccountRef:
            name: external-secrets-sa
            namespace: external-secrets
```

### ExternalSecret for MCP Server

```yaml
# helm/mcp-server/templates/external-secret.yaml
apiVersion: external-secrets.io/v1beta1
kind: ExternalSecret
metadata:
  name: {{ include "mcp-server.fullname" . }}-secrets
  labels:
    {{- include "mcp-server.labels" . | nindent 4 }}
spec:
  refreshInterval: 1h
  secretStoreRef:
    kind: ClusterSecretStore
    name: aws-secrets-manager
  target:
    name: {{ include "mcp-server.fullname" . }}-secrets
    creationPolicy: Owner
  data:
    # Database credentials
    # References: Database Operations plan section 17 — 4 DB users
    - secretKey: DB_HOST
      remoteRef:
        key: mcp/{{ .Values.environment }}/database
        property: host

    - secretKey: DB_NAME
      remoteRef:
        key: mcp/{{ .Values.environment }}/database
        property: dbname

    - secretKey: DB_USER
      remoteRef:
        key: mcp/{{ .Values.environment }}/database
        property: username

    - secretKey: DB_PASSWORD
      remoteRef:
        key: mcp/{{ .Values.environment }}/database
        property: password

    # Redis credentials
    # References: Redis Operations plan section 22 — Redis Auth
    - secretKey: REDIS_PASSWORD
      remoteRef:
        key: mcp/{{ .Values.environment }}/redis
        property: password

    - secretKey: REDIS_SENTINEL_HOST
      remoteRef:
        key: mcp/{{ .Values.environment }}/redis
        property: sentinel_host

    # JWT keys
    # References: Session & Token Architecture plan — RS256 keys
    - secretKey: JWT_PRIVATE_KEY
      remoteRef:
        key: mcp/{{ .Values.environment }}/jwt
        property: private_key

    - secretKey: JWT_PUBLIC_KEY
      remoteRef:
        key: mcp/{{ .Values.environment }}/jwt
        property: public_key

    # Stripe
    # References: Checkout & Payment Processing plan
    - secretKey: STRIPE_SECRET_KEY
      remoteRef:
        key: mcp/{{ .Values.environment }}/stripe
        property: secret_key

    - secretKey: STRIPE_WEBHOOK_SECRET
      remoteRef:
        key: mcp/{{ .Values.environment }}/stripe
        property: webhook_secret

    # Encryption
    # References: Data Isolation plan — AES-256-GCM
    - secretKey: ENCRYPTION_MASTER_KEY
      remoteRef:
        key: mcp/{{ .Values.environment }}/encryption
        property: master_key

    # Sentry
    # References: Observability plan section 18
    - secretKey: SENTRY_DSN
      remoteRef:
        key: mcp/{{ .Values.environment }}/sentry
        property: dsn

    # Email
    # References: Tenant Provisioning plan section 21 — transactional emails
    - secretKey: EMAIL_API_KEY
      remoteRef:
        key: mcp/{{ .Values.environment }}/email
        property: api_key
```

### Secret Rotation Strategy

| Secret | Rotation Period | Method | Downtime |
|---|---|---|---|
| DB passwords (mcp_app, mcp_migrator) | 30 days | AWS Secrets Manager Lambda rotation | Zero — ESO syncs new password, pods pick up on restart |
| JWT RS256 key pair | 90 days | Background Jobs plan section 19 (automated rotation job) | Zero — both old and new keys valid during overlap window |
| Stripe API keys | Manual (on compromise only) | Re-generate in Stripe dashboard → update AWS Secrets Manager | Zero — ESO syncs within refreshInterval |
| ENCRYPTION_MASTER_KEY | Never rotate (wrapped keys rotate) | Key envelope pattern — master key wraps data keys | N/A |
| Redis password | 90 days | AWS Secrets Manager rotation | Brief — ElastiCache applies immediately, ESO syncs within 1h |

---

## 17. Environment Variable Catalog

### Complete Catalog — Every Env Var Across 31 Plans

This is the authoritative registry. Every environment variable referenced in any plan is listed here with its source plan, type (config vs secret), and default.

#### Application Core

| Variable | Plan Source | Type | Default (dev) | Description |
|---|---|---|---|---|
| `NODE_ENV` | API Gateway | Config | `development` | Node.js environment |
| `PORT` | API Gateway §4 | Config | `3000` | HTTP listen port |
| `API_PREFIX` | API Gateway §5 | Config | `api` | URL prefix for all API routes |
| `API_VERSION` | API Gateway §5 | Config | `v1` | Current API version |
| `DEPLOYMENT_MODE` | This plan §13 | Config | `api` | `api` or `worker` — controls module loading |
| `LOG_LEVEL` | Observability §11 | Config | `debug` | Pino log level (debug/info/warn/error) |
| `CORS_ORIGINS` | API Gateway §6 | Config | `http://localhost:5173` | Comma-separated allowed origins |
| `TRUST_PROXY` | Security Hardening §13 | Config | `false` | Express trust proxy setting |
| `REQUEST_TIMEOUT_MS` | API Gateway §14 | Config | `30000` | Global request timeout |
| `GRACEFUL_SHUTDOWN_TIMEOUT_MS` | API Gateway §17 | Config | `55000` | Time to drain before force kill |

#### Database

| Variable | Plan Source | Type | Default (dev) | Description |
|---|---|---|---|---|
| `DATABASE_URL` | Database Ops §4 | Secret | `postgresql://postgres:postgres@localhost:6432/mcp_dev?pgbouncer=true` | Prisma connection string (via PgBouncer) |
| `DATABASE_DIRECT_URL` | Database Ops §7 | Secret | `postgresql://postgres:postgres@localhost:5432/mcp_dev` | Direct connection (bypasses PgBouncer — for migrations) |
| `DATABASE_READONLY_URL` | Database Ops §8 | Secret | (same as DATABASE_URL in dev) | Read replica connection |
| `DB_HOST` | Database Ops §6 | Secret | `localhost` | PostgreSQL host |
| `DB_PORT` | Database Ops §6 | Config | `5432` | PostgreSQL port |
| `DB_NAME` | Database Ops §6 | Secret | `mcp_dev` | Database name |
| `DB_USER` | Database Ops §17 | Secret | `postgres` | App database user |
| `DB_PASSWORD` | Database Ops §17 | Secret | `postgres` | App database password |
| `DB_STATEMENT_TIMEOUT_MS` | Database Ops §13 | Config | `30000` | Per-query timeout |
| `DB_POOL_SIZE` | Database Ops §6 | Config | `20` | Prisma connection pool size |

#### Redis

| Variable | Plan Source | Type | Default (dev) | Description |
|---|---|---|---|---|
| `REDIS_URL` | Redis Ops §4 | Config | `redis://localhost:6379` | Redis connection URL |
| `REDIS_PASSWORD` | Redis Ops §22 | Secret | (none in dev) | Redis AUTH password |
| `REDIS_SENTINEL_HOST` | Redis Ops §16 | Secret | (none in dev — standalone) | Sentinel host for HA |
| `REDIS_SENTINEL_PORT` | Redis Ops §16 | Config | `26379` | Sentinel port |
| `REDIS_SENTINEL_MASTER_NAME` | Redis Ops §16 | Config | `mymaster` | Sentinel master name |
| `REDIS_KEY_PREFIX` | Redis Ops §7 | Config | `mcp:` | Key namespace prefix |
| `REDIS_CACHE_TTL_SECONDS` | Redis Ops §6 | Config | `300` | Default cache TTL |

#### Authentication & Security

| Variable | Plan Source | Type | Default (dev) | Description |
|---|---|---|---|---|
| `JWT_PRIVATE_KEY` | Session/Token §2 | Secret | (dev RSA key) | RS256 private key (PEM) |
| `JWT_PUBLIC_KEY` | Session/Token §2 | Secret | (dev RSA key) | RS256 public key (PEM) |
| `JWT_ACCESS_TOKEN_TTL` | Session/Token §2 | Config | `900` | Access token TTL in seconds (15 min) |
| `JWT_REFRESH_TOKEN_TTL` | Session/Token §2 | Config | `604800` | Refresh token TTL in seconds (7 days) |
| `ENCRYPTION_MASTER_KEY` | Data Isolation §7 | Secret | (dev key) | AES-256-GCM master encryption key |
| `CSRF_SECRET` | Auth §3 | Secret | (dev secret) | CSRF double-submit cookie secret |
| `SESSION_COOKIE_DOMAIN` | Session/Token §4 | Config | `localhost` | Cookie domain |
| `MFA_ISSUER` | Auth Methods §6 | Config | `MCP Server` | TOTP issuer name |
| `PASSWORD_BCRYPT_ROUNDS` | Auth Methods §3 | Config | `12` | Argon2 time cost |

#### Stripe / Billing

| Variable | Plan Source | Type | Default (dev) | Description |
|---|---|---|---|---|
| `STRIPE_SECRET_KEY` | Checkout §2 | Secret | `sk_test_...` | Stripe API key |
| `STRIPE_WEBHOOK_SECRET` | Webhook Processing §3 | Secret | `whsec_...` | Stripe webhook signing secret |
| `STRIPE_API_VERSION` | Product Catalog §2 | Config | `2025-04-30.basil` | Stripe API version |

#### Observability

| Variable | Plan Source | Type | Default (dev) | Description |
|---|---|---|---|---|
| `SENTRY_DSN` | Observability §18 | Secret | (empty in dev) | Sentry error tracking DSN |
| `SENTRY_ENVIRONMENT` | Observability §18 | Config | `development` | Sentry environment tag |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Observability §14 | Config | `http://localhost:4318` | OpenTelemetry collector endpoint |
| `OTEL_SERVICE_NAME` | Observability §14 | Config | `mcp-server` | OTel service name |
| `OTEL_TRACES_SAMPLER` | Observability §14 | Config | `parentbased_traceidratio` | Trace sampling strategy |
| `OTEL_TRACES_SAMPLER_ARG` | Observability §14 | Config | `1.0` (dev), `0.1` (prod) | Sampling ratio |
| `METRICS_ENABLED` | Observability §5 | Config | `true` | Enable /metrics endpoint |
| `LOKI_URL` | Observability §12 | Config | `http://localhost:3100` | Loki push URL (for pino-loki) |

#### Background Jobs

| Variable | Plan Source | Type | Default (dev) | Description |
|---|---|---|---|---|
| `BULLMQ_PREFIX` | Background Jobs §4 | Config | `bull:` | BullMQ key prefix in Redis |
| `CRON_LEADER_ENABLED` | Background Jobs §14 | Config | `true` | Enable cron leader election |
| `CRON_LEADER_TTL_MS` | Background Jobs §14 | Config | `30000` | Leader lock TTL |
| `CRON_LEADER_HEARTBEAT_MS` | Background Jobs §14 | Config | `10000` | Leader heartbeat interval |

#### Email

| Variable | Plan Source | Type | Default (dev) | Description |
|---|---|---|---|---|
| `EMAIL_PROVIDER` | Tenant Provisioning §21 | Config | `console` | Email provider: `resend`, `ses`, `console` |
| `EMAIL_API_KEY` | Tenant Provisioning §21 | Secret | (none in dev) | Resend/SES API key |
| `EMAIL_FROM_ADDRESS` | Tenant Provisioning §21 | Config | `noreply@mcpserver.com` | Default sender address |
| `EMAIL_FROM_NAME` | Tenant Provisioning §21 | Config | `MCP Server` | Default sender name |

#### Frontend

| Variable | Plan Source | Type | Default (dev) | Description |
|---|---|---|---|---|
| `VITE_API_URL` | Frontend | Config | `http://localhost:3000` | Backend API URL |
| `VITE_SENTRY_DSN` | Frontend | Config | (empty) | Sentry DSN for frontend |
| `VITE_ENVIRONMENT` | Frontend | Config | `development` | Environment name |

### ConfigMap Template

```yaml
# helm/mcp-server/templates/configmap.yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: {{ include "mcp-server.fullname" . }}-config
  labels:
    {{- include "mcp-server.labels" . | nindent 4 }}
data:
  NODE_ENV: {{ .Values.environment | default "production" }}
  PORT: "3000"
  API_PREFIX: "api"
  API_VERSION: "v1"
  LOG_LEVEL: {{ .Values.logLevel | default "info" }}
  CORS_ORIGINS: {{ .Values.corsOrigins | default "" }}
  TRUST_PROXY: "true"
  REQUEST_TIMEOUT_MS: "30000"
  GRACEFUL_SHUTDOWN_TIMEOUT_MS: "55000"
  DB_PORT: "5432"
  DB_STATEMENT_TIMEOUT_MS: {{ .Values.dbStatementTimeoutMs | default "30000" | quote }}
  DB_POOL_SIZE: {{ .Values.dbPoolSize | default "20" | quote }}
  REDIS_SENTINEL_PORT: "26379"
  REDIS_SENTINEL_MASTER_NAME: "mymaster"
  REDIS_KEY_PREFIX: "mcp:"
  REDIS_CACHE_TTL_SECONDS: "300"
  JWT_ACCESS_TOKEN_TTL: "900"
  JWT_REFRESH_TOKEN_TTL: "604800"
  SESSION_COOKIE_DOMAIN: {{ .Values.cookieDomain | default "" }}
  MFA_ISSUER: "MCP Server"
  STRIPE_API_VERSION: "2025-04-30.basil"
  SENTRY_ENVIRONMENT: {{ .Values.environment | default "production" }}
  OTEL_EXPORTER_OTLP_ENDPOINT: {{ .Values.otelEndpoint | default "" }}
  OTEL_SERVICE_NAME: "mcp-server"
  OTEL_TRACES_SAMPLER: "parentbased_traceidratio"
  OTEL_TRACES_SAMPLER_ARG: {{ .Values.otelSamplingRatio | default "0.1" | quote }}
  METRICS_ENABLED: "true"
  BULLMQ_PREFIX: "bull:"
  CRON_LEADER_ENABLED: "true"
  CRON_LEADER_TTL_MS: "30000"
  CRON_LEADER_HEARTBEAT_MS: "10000"
  EMAIL_PROVIDER: {{ .Values.emailProvider | default "resend" }}
  EMAIL_FROM_ADDRESS: {{ .Values.emailFromAddress | default "noreply@mcpserver.com" }}
  EMAIL_FROM_NAME: "MCP Server"
```

---

## 18. Database Migration in CI/CD

### Migration Architecture

```
MIGRATION STRATEGY:
├─ Dev: npx prisma migrate dev (interactive, creates migration files)
├─ CI: npx prisma migrate deploy (non-interactive, applies pending migrations)
│   └─ Runs in integration-test job with throwaway PostgreSQL
├─ Staging/Production: Kubernetes Job (pre-deploy)
│   ├─ Uses mcp_migrator DB user (full DDL privileges)
│   ├─ Init container pattern — runs BEFORE app pods start
│   ├─ Migration locking — only one migration job runs at a time (K8s Job)
│   └─ On failure: deployment stops, alert fires, manual resolution required
└─ Rollback: prisma migrate resolve → manual SQL if needed
```

### Migration Helm Chart

```yaml
# helm/mcp-migration/templates/job.yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: mcp-migration-{{ .Release.Revision }}
  labels:
    app.kubernetes.io/component: migration
  annotations:
    "helm.sh/hook": pre-install,pre-upgrade
    "helm.sh/hook-weight": "-5"
    "helm.sh/hook-delete-policy": before-hook-creation
spec:
  backoffLimit: 1    # Don't retry failed migrations — manual intervention needed
  activeDeadlineSeconds: 300   # 5 minute timeout
  template:
    metadata:
      labels:
        app.kubernetes.io/component: migration
    spec:
      restartPolicy: Never
      serviceAccountName: mcp-migration-sa

      securityContext:
        runAsNonRoot: true
        runAsUser: 1001

      containers:
        - name: migrate
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag }}"
          command: ["npx"]
          args: ["prisma", "migrate", "deploy"]
          env:
            # Direct connection — bypasses PgBouncer for DDL operations
            # Database Operations plan §7 — PgBouncer can't handle DDL
            - name: DATABASE_URL
              valueFrom:
                secretKeyRef:
                  name: mcp-migration-secrets
                  key: DATABASE_DIRECT_URL
          resources:
            requests:
              cpu: 100m
              memory: 256Mi
            limits:
              cpu: 500m
              memory: 512Mi
```

### Migration Safety Rules

```
MIGRATION SAFETY:
├─ NEVER run migrations through PgBouncer
│   └─ PgBouncer transaction mode breaks DDL that spans multiple statements
│   └─ Use DATABASE_DIRECT_URL (direct to PostgreSQL)
│
├─ NEVER run concurrent migrations
│   └─ Prisma acquires _prisma_migrations table lock
│   └─ K8s Job spec ensures only one migration runs at a time
│
├─ Destructive operations require manual approval
│   └─ CI scans for DROP TABLE, DROP COLUMN in migration files
│   └─ Flagged migrations require PR approval from 2 reviewers
│
├─ Zero-downtime migration patterns
│   └─ Add column: add nullable → backfill → make NOT NULL (3 deploys)
│   └─ Rename column: add new → copy data → update code → drop old (3 deploys)
│   └─ Drop column: remove from code → deploy → drop column (2 deploys)
│   └─ Add index: CREATE INDEX CONCURRENTLY (non-blocking)
│
└─ Rollback strategy
    └─ Prisma doesn't auto-rollback failed migrations
    └─ Manual: prisma migrate resolve --rolled-back <migration_name>
    └─ Then apply corrective migration
    └─ Keep rollback SQL scripts alongside forward migrations
```

---

## 19. Frontend Build & Deployment — Cloudflare Pages

### Why Cloudflare Pages

```
DECISION:
├─ Frontend is a static SPA (React 19 + Vite 7 → HTML/CSS/JS bundle)
├─ No SSR needed — all dynamic data comes from the NestJS API
├─ Cloudflare Pages provides:
│   ├─ Global CDN (300+ edge locations)
│   ├─ Automatic HTTPS
│   ├─ Preview deployments per PR (unique URL)
│   ├─ Instant rollback (redeploy any previous build)
│   ├─ 500 free builds/month, unlimited bandwidth
│   └─ Already using Cloudflare for DNS and WAF (Security Hardening plan)
└─ Alternative considered: S3 + CloudFront — more setup, same result, costs money
```

### Cloudflare Pages Configuration

```yaml
# Cloudflare Pages project settings (configured via Wrangler or dashboard)
# Build configuration:
#   Framework preset: None (custom)
#   Build command: npm run build
#   Build output directory: dist
#   Root directory: frontend
#   Node.js version: 22

# Environment variables per environment:
# Production:
#   VITE_API_URL: https://api.mcpserver.com
#   VITE_SENTRY_DSN: <production DSN>
#   VITE_ENVIRONMENT: production
#
# Preview (staging):
#   VITE_API_URL: https://api.staging.mcpserver.com
#   VITE_SENTRY_DSN: <staging DSN>
#   VITE_ENVIRONMENT: staging
```

### Cloudflare Pages CI/CD Integration

```yaml
# Added to .github/workflows/ci.yml as a step in the build job

  deploy-frontend:
    name: Deploy Frontend
    runs-on: ubuntu-latest
    needs: [frontend-ci]
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: ${{ env.NODE_VERSION }}
          cache: npm
          cache-dependency-path: frontend/package-lock.json

      - name: Install dependencies
        working-directory: frontend
        run: npm ci

      - name: Build
        working-directory: frontend
        run: npm run build
        env:
          VITE_API_URL: ${{ vars.VITE_API_URL }}
          VITE_SENTRY_DSN: ${{ secrets.VITE_SENTRY_DSN }}
          VITE_ENVIRONMENT: ${{ vars.ENVIRONMENT }}

      - name: Deploy to Cloudflare Pages
        uses: cloudflare/wrangler-action@v3
        with:
          apiToken: ${{ secrets.CLOUDFLARE_API_TOKEN }}
          accountId: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
          command: pages deploy frontend/dist --project-name=mcp-frontend --branch=main
```

### Frontend Routing Headers (_headers File)

```
# frontend/public/_headers
# Cloudflare Pages custom headers

/*
  X-Frame-Options: DENY
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=()

/assets/*
  Cache-Control: public, max-age=31536000, immutable
```

### Frontend Routing Redirects (_redirects File)

```
# frontend/public/_redirects
# SPA routing — all paths serve index.html
/*    /index.html    200
```

---

## 20. PgBouncer & Redis Sentinel Deployment

### PgBouncer — Sidecar Pattern

```
DECISION: SIDECAR vs. STANDALONE DEPLOYMENT

SIDECAR (chosen):
├─ Each API/Worker pod gets its own PgBouncer container
├─ Application connects to localhost:6432 (no network hop)
├─ Pool is per-pod: 25 server connections × 6 pods = 150 connections to RDS
├─ Pros:
│   ├─ No single point of failure (PgBouncer crash = one pod unhealthy)
│   ├─ No network latency for the connection pool
│   ├─ Simple configuration (env vars in same pod spec)
│   └─ Lifecycle coupled to application (scales together)
├─ Cons:
│   ├─ More total server connections than centralized pool
│   └─ Slight memory overhead per pod (~64MB)
└─ Total connections budget:
    ├─ API pods: 4 pods × 25 connections = 100 connections
    ├─ Worker pods: 4 pods × 25 connections = 100 connections
    ├─ Migration job: 1 direct connection (bypasses PgBouncer)
    ├─ Read replica: separate pool, not through PgBouncer
    └─ Total: ~200 server connections (RDS allows 1000+)

STANDALONE (rejected):
├─ Single PgBouncer deployment (2 replicas behind a Service)
├─ Single point of failure risk
├─ Extra network hop
└─ More efficient pooling but harder to operate
```

The PgBouncer sidecar is configured in the Deployment template (section 12). Key configuration from the Database Operations plan:

| Parameter | Value | Rationale |
|---|---|---|
| `pool_mode` | `transaction` | Prisma uses short transactions; session mode breaks with connection limits |
| `default_pool_size` | `25` | RDS connection budget ÷ number of pods |
| `max_client_conn` | `100` | Prisma opens up to `connection_limit` from `DATABASE_URL` |
| `reserve_pool_size` | `5` | Burst buffer |
| `server_tls_sslmode` | `require` | Encrypt PgBouncer → RDS connection |
| `ignore_startup_parameters` | `extra_float_digits,search_path` | Prisma sends these; PgBouncer rejects by default |

### Redis — AWS ElastiCache with Cluster Mode

```
REDIS DEPLOYMENT STRATEGY:

DEVELOPMENT (Docker Compose):
├─ Single Redis instance (redis:7.4-alpine)
├─ No Sentinel
├─ Persistence: appendonly yes
└─ Memory: 256MB

PRODUCTION (AWS ElastiCache):
├─ Engine: Redis 7.x
├─ Node type: cache.r7g.large (2 vCPU, 13.07 GB)
├─ Configuration:
│   ├─ Cluster Mode: Disabled (single-shard for simplicity)
│   ├─ Multi-AZ: Enabled (automatic failover)
│   ├─ Read Replicas: 2 (1 primary + 2 replicas)
│   ├─ Encryption at rest: Enabled
│   ├─ Encryption in transit: Enabled
│   ├─ Auth: Required (password from AWS Secrets Manager)
│   └─ Maintenance window: Sun 03:00-05:00 UTC
│
├─ Connection Strategy (from Redis Operations plan §9):
│   ├─ Cache connection → primary (read/write)
│   ├─ Queue connection → primary (BullMQ read/write)
│   ├─ PubSub connection → replica (read-only, offloads primary)
│   └─ All 3 use ioredis@^5.4.x
│
└─ Application connects via:
    ├─ ioredis Sentinel-compatible URL
    ├─ ElastiCache primary endpoint: master.mcp-redis.xxxxx.use1.cache.amazonaws.com
    └─ ioredis handles failover automatically
```

### ElastiCache Terraform (Cross-reference to section 21)

```hcl
# Defined in terraform/modules/elasticache/main.tf
# See section 21 for full Terraform module structure

resource "aws_elasticache_replication_group" "redis" {
  replication_group_id = "mcp-redis-${var.environment}"
  description          = "MCP Server Redis cluster"

  engine               = "redis"
  engine_version       = "7.1"
  node_type            = var.node_type     # cache.r7g.large for production
  num_cache_clusters   = 3                 # 1 primary + 2 replicas

  port                 = 6379
  parameter_group_name = aws_elasticache_parameter_group.redis.name
  subnet_group_name    = aws_elasticache_subnet_group.redis.name
  security_group_ids   = [aws_security_group.redis.id]

  automatic_failover_enabled = true
  multi_az_enabled           = true

  at_rest_encryption_enabled = true
  transit_encryption_enabled = true
  auth_token                 = var.redis_password

  maintenance_window = "sun:03:00-sun:05:00"
  snapshot_window    = "01:00-02:00"
  snapshot_retention_limit = 7

  tags = var.tags
}
```

---

## 21. Infrastructure as Code — Terraform

### Module Structure

```
terraform/
├── environments/
│   ├── staging/
│   │   ├── main.tf           # Module composition
│   │   ├── variables.tf      # Staging-specific vars
│   │   ├── terraform.tfvars  # Staging values
│   │   └── backend.tf        # S3 backend for state
│   └── production/
│       ├── main.tf
│       ├── variables.tf
│       ├── terraform.tfvars
│       └── backend.tf
├── modules/
│   ├── vpc/                  # VPC, subnets, NAT gateway
│   │   ├── main.tf
│   │   ├── variables.tf
│   │   └── outputs.tf
│   ├── eks/                  # EKS cluster, node groups, IRSA
│   │   ├── main.tf
│   │   ├── variables.tf
│   │   └── outputs.tf
│   ├── rds/                  # RDS PostgreSQL, parameter groups, backups
│   │   ├── main.tf
│   │   ├── variables.tf
│   │   └── outputs.tf
│   ├── elasticache/          # ElastiCache Redis, parameter groups
│   │   ├── main.tf
│   │   ├── variables.tf
│   │   └── outputs.tf
│   ├── ecr/                  # ECR repository, lifecycle rules
│   │   ├── main.tf
│   │   ├── variables.tf
│   │   └── outputs.tf
│   ├── cloudflare/           # DNS records, page rules, WAF
│   │   ├── main.tf
│   │   ├── variables.tf
│   │   └── outputs.tf
│   ├── secrets/              # AWS Secrets Manager secrets
│   │   ├── main.tf
│   │   ├── variables.tf
│   │   └── outputs.tf
│   ├── s3/                   # Backup bucket, Terraform state bucket
│   │   ├── main.tf
│   │   ├── variables.tf
│   │   └── outputs.tf
│   └── iam/                  # IAM roles (CI, EKS nodes, ESO)
│       ├── main.tf
│       ├── variables.tf
│       └── outputs.tf
└── global/                   # Shared resources (state bucket, DynamoDB lock table)
    ├── main.tf
    └── backend.tf
```

### EKS Module (Abbreviated)

```hcl
# terraform/modules/eks/main.tf

module "eks" {
  source  = "terraform-aws-modules/eks/aws"
  version = "~> 20.0"

  cluster_name    = "mcp-${var.environment}"
  cluster_version = "1.31"

  vpc_id     = var.vpc_id
  subnet_ids = var.private_subnet_ids

  cluster_endpoint_public_access  = true
  cluster_endpoint_private_access = true

  # EKS managed node groups
  eks_managed_node_groups = {
    # General workloads (API + Worker pods)
    general = {
      instance_types = var.node_instance_types  # ["m7i.large"] for prod
      min_size       = var.node_min_size        # 3 for prod
      max_size       = var.node_max_size        # 8 for prod
      desired_size   = var.node_desired_size    # 4 for prod

      labels = {
        workload = "general"
      }
    }
  }

  # OIDC provider for IRSA (IAM Roles for Service Accounts)
  enable_irsa = true

  # Cluster add-ons
  cluster_addons = {
    coredns                = { most_recent = true }
    kube-proxy             = { most_recent = true }
    vpc-cni                = { most_recent = true }
    aws-ebs-csi-driver     = { most_recent = true }
  }

  tags = var.tags
}

# IRSA — IAM role for MCP server pods (ECR pull, Secrets Manager read)
module "mcp_server_irsa" {
  source  = "terraform-aws-modules/iam/aws//modules/iam-role-for-service-accounts-eks"
  version = "~> 5.0"

  role_name = "mcp-server-${var.environment}"

  oidc_providers = {
    main = {
      provider_arn = module.eks.oidc_provider_arn
      namespace_service_accounts = ["mcp:mcp-server"]
    }
  }

  role_policy_arns = {
    ecr_read     = "arn:aws:iam::policy/AmazonEC2ContainerRegistryReadOnly"
    secrets_read = aws_iam_policy.secrets_read.arn
  }
}
```

### RDS Module (Abbreviated)

```hcl
# terraform/modules/rds/main.tf

module "rds" {
  source  = "terraform-aws-modules/rds/aws"
  version = "~> 6.0"

  identifier = "mcp-${var.environment}"

  engine               = "postgres"
  engine_version       = "16.4"
  family               = "postgres16"
  major_engine_version = "16"
  instance_class       = var.instance_class  # db.r7g.large for prod

  allocated_storage     = var.allocated_storage    # 100 GB
  max_allocated_storage = var.max_allocated_storage # 500 GB (autoscaling)
  storage_encrypted     = true

  db_name  = "mcp_${var.environment}"
  username = "mcp_admin"
  port     = 5432

  multi_az               = var.environment == "production"
  db_subnet_group_name   = aws_db_subnet_group.rds.name
  vpc_security_group_ids = [aws_security_group.rds.id]

  # Backup — References: Database Operations plan §18
  # RPO <5min → continuous backup (PITR), RTO <30min → Multi-AZ failover
  backup_retention_period = 35     # 35 days
  backup_window           = "02:00-03:00"
  maintenance_window      = "sun:03:00-sun:05:00"

  # Deletion protection
  deletion_protection = var.environment == "production"
  skip_final_snapshot = var.environment != "production"

  # Performance Insights
  performance_insights_enabled          = true
  performance_insights_retention_period = 7

  # Enhanced Monitoring
  monitoring_interval = 60
  monitoring_role_arn = aws_iam_role.rds_monitoring.arn

  # Parameters — References: Database Operations plan §16
  parameters = [
    { name = "shared_preload_libraries", value = "pg_stat_statements,pgaudit", apply_method = "pending-reboot" },
    { name = "pg_stat_statements.track", value = "all" },
    { name = "log_min_duration_statement", value = "100" },
    { name = "log_statement", value = "ddl" },
    { name = "pgaudit.log", value = "ddl,role" },
    { name = "rds.force_ssl", value = "1" },
    { name = "random_page_cost", value = "1.1" },
    { name = "effective_cache_size", value = "{DBInstanceClassMemory*3/4}" },
  ]

  # Read Replica — References: Database Operations plan §8
  create_db_instance_read_replica = var.create_read_replica

  tags = var.tags
}
```

### Terraform State Management

```hcl
# terraform/environments/production/backend.tf
terraform {
  backend "s3" {
    bucket         = "mcp-terraform-state"
    key            = "production/terraform.tfstate"
    region         = "us-east-1"
    encrypt        = true
    dynamodb_table = "mcp-terraform-locks"
  }
}
```

### Cloudflare Module

```hcl
# terraform/modules/cloudflare/main.tf

resource "cloudflare_zone" "main" {
  account_id = var.cloudflare_account_id
  zone       = var.domain     # mcpserver.com
  plan       = "pro"          # Security Hardening plan §15 — Cloudflare Pro
}

# API DNS record → ALB
resource "cloudflare_record" "api" {
  zone_id = cloudflare_zone.main.id
  name    = "api"
  content = var.alb_dns_name
  type    = "CNAME"
  proxied = true     # Orange cloud — traffic through Cloudflare WAF/CDN
}

# Frontend DNS record → Cloudflare Pages
resource "cloudflare_record" "frontend" {
  zone_id = cloudflare_zone.main.id
  name    = "app"
  content = var.pages_domain    # mcp-frontend.pages.dev
  type    = "CNAME"
  proxied = true
}

# WAF rules — References: Security Hardening plan §15
resource "cloudflare_ruleset" "waf" {
  zone_id = cloudflare_zone.main.id
  name    = "MCP WAF Rules"
  kind    = "zone"
  phase   = "http_request_firewall_managed"

  rules {
    action = "execute"
    action_parameters {
      id = "efb7b8c949ac4650a09736fc376e9aee"   # Cloudflare Managed Ruleset
    }
    expression  = "true"
    description = "Execute Cloudflare Managed Ruleset"
    enabled     = true
  }

  rules {
    action = "execute"
    action_parameters {
      id = "c2e184081120413c86c3ab7e14069605"   # OWASP Core Ruleset
    }
    expression  = "true"
    description = "Execute OWASP Core Ruleset"
    enabled     = true
  }
}

# SSL/TLS configuration
resource "cloudflare_zone_settings_override" "ssl" {
  zone_id = cloudflare_zone.main.id

  settings {
    ssl              = "full_strict"
    min_tls_version  = "1.2"
    tls_1_3          = "on"
    always_use_https = "on"
    automatic_https_rewrites = "on"
  }
}
```

---

## 22. Network Policies & Pod Security

### Network Policy — API Pods

```yaml
# infra/k8s/network-policies/api-netpol.yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: mcp-api-netpol
  namespace: mcp
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/name: mcp-server
      app.kubernetes.io/component: api
  policyTypes:
    - Ingress
    - Egress
  ingress:
    # Allow traffic from ALB (Ingress controller)
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
          podSelector:
            matchLabels:
              app.kubernetes.io/name: aws-load-balancer-controller
      ports:
        - port: 3000
          protocol: TCP

    # Allow Prometheus scraping
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: monitoring
          podSelector:
            matchLabels:
              app: prometheus
      ports:
        - port: 3000
          protocol: TCP

  egress:
    # PostgreSQL (via PgBouncer sidecar — localhost)
    - to:
        - ipBlock:
            cidr: 127.0.0.1/32
      ports:
        - port: 6432
          protocol: TCP

    # Redis (ElastiCache)
    - to:
        - ipBlock:
            cidr: 10.0.0.0/8     # VPC CIDR
      ports:
        - port: 6379
          protocol: TCP

    # DNS resolution
    - to:
        - namespaceSelector: {}
          podSelector:
            matchLabels:
              k8s-app: kube-dns
      ports:
        - port: 53
          protocol: UDP
        - port: 53
          protocol: TCP

    # HTTPS egress (Stripe API, Sentry, Cloudflare, email provider)
    - to:
        - ipBlock:
            cidr: 0.0.0.0/0
            except:
              - 10.0.0.0/8
              - 172.16.0.0/12
              - 192.168.0.0/16
      ports:
        - port: 443
          protocol: TCP

    # OpenTelemetry collector (Tempo)
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: monitoring
      ports:
        - port: 4318
          protocol: TCP
```

### Network Policy — Worker Pods

```yaml
# infra/k8s/network-policies/worker-netpol.yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: mcp-worker-netpol
  namespace: mcp
spec:
  podSelector:
    matchLabels:
      app.kubernetes.io/name: mcp-server
      app.kubernetes.io/component: worker
  policyTypes:
    - Ingress
    - Egress
  ingress:
    # Workers receive NO inbound traffic except Prometheus
    - from:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: monitoring
          podSelector:
            matchLabels:
              app: prometheus
      ports:
        - port: 3001    # Worker health endpoint
          protocol: TCP
  egress:
    # Same as API pods — DB, Redis, external HTTPS, DNS, OTel
    - to:
        - ipBlock:
            cidr: 127.0.0.1/32
      ports:
        - port: 6432
          protocol: TCP
    - to:
        - ipBlock:
            cidr: 10.0.0.0/8
      ports:
        - port: 6379
          protocol: TCP
    - to:
        - namespaceSelector: {}
          podSelector:
            matchLabels:
              k8s-app: kube-dns
      ports:
        - port: 53
          protocol: UDP
        - port: 53
          protocol: TCP
    - to:
        - ipBlock:
            cidr: 0.0.0.0/0
            except:
              - 10.0.0.0/8
              - 172.16.0.0/12
              - 192.168.0.0/16
      ports:
        - port: 443
          protocol: TCP
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: monitoring
      ports:
        - port: 4318
          protocol: TCP
```

### Pod Security Standards

```yaml
# All pods use Restricted security context (section 12):
securityContext:
  runAsNonRoot: true           # Never run as root
  runAsUser: 1001              # mcp user from Dockerfile
  runAsGroup: 1001
  fsGroup: 1001
  seccompProfile:
    type: RuntimeDefault       # Default seccomp profile
  
# Container level:
securityContext:
  allowPrivilegeEscalation: false
  readOnlyRootFilesystem: true   # Writable via emptyDir volumes only
  capabilities:
    drop:
      - ALL                      # No Linux capabilities
```

### Namespace Labels

```yaml
# infra/k8s/namespace.yaml
apiVersion: v1
kind: Namespace
metadata:
  name: mcp
  labels:
    # Enforce Pod Security Standards at namespace level
    pod-security.kubernetes.io/enforce: restricted
    pod-security.kubernetes.io/audit: restricted
    pod-security.kubernetes.io/warn: restricted
```

---

## 23. How This Module Connects to All Others

### Deployment Dependency Map

```
THIS MODULE DEPLOYS / CONFIGURES:
├─ API Gateway plan           → Dockerfile CMD, port 3000, /health + /ready probes, env vars
├─ Database Operations plan   → PostgreSQL (RDS), PgBouncer sidecar, migration job, init-db.sql
├─ Redis Operations plan      → Redis (ElastiCache), Sentinel config, connection env vars
├─ Background Jobs plan       → Worker Deployment (separate from API), leader election env vars
├─ Observability plan         → Docker Compose Grafana stack, Promtail DaemonSet, Prometheus scraping
├─ Security Hardening plan    → CI security scanning, network policies, pod security, Cloudflare WAF
├─ Auth plans (5)             → JWT key secrets, cookie domain, MFA issuer env vars
├─ Multi-Tenancy plans (5)    → RLS DB user config, tenant context env vars
├─ Billing plans (4)          → Stripe secrets, webhook secret
├─ Compliance plan            → Encryption master key secret
├─ Webhook plans (2)          → Outbound webhook config, circuit breaker env vars
├─ Audit Log plan             → Audit queue config (via Background Jobs worker)
├─ IP Allowlisting plan       → Network security env vars
├─ Settings plan              → Email provider env vars
├─ Platform Admin plan        → Bull Board access (via API deployment)
├─ Onboarding plan            → Email config env vars
├─ Search & Filtering plan    → PostgreSQL extensions (pg_trgm) in init-db.sql
└─ Config/Quotas plan         → Feature flag env vars
```

### What Each Plan Already Defined (and This Plan Implements)

| Plan | What It Defined | What This Plan Implements |
|---|---|---|
| API Gateway | `/health`, `/ready`, `main.ts` bootstrap | K8s liveness/readiness probes pointing at these endpoints |
| Database Ops | 4 DB users, PgBouncer config, migration ordering | init-db.sql creates users, PgBouncer sidecar, migration K8s Job |
| Redis Ops | 3 connection types, Sentinel config, memory budget | ElastiCache Terraform, connection env vars per type |
| Background Jobs | 4-pod assumption, leader election, graceful shutdown | Worker Deployment (4 replicas), DEPLOYMENT_MODE env var, terminationGracePeriodSeconds |
| Observability | Docker Compose for local stack, Prometheus scrape config | Full docker-compose.yml, prometheus.yml, Promtail DaemonSet |
| Security Hardening | npm audit, Snyk, gitleaks, semgrep, Cloudflare WAF | CI security scan job, Cloudflare Terraform module |

---

## 24. Configuration Files Produced (No NestJS Module)

### Why This Module Has No NestJS Module

This is the only plan in the project that does NOT produce a NestJS module. Every other plan creates a `*.module.ts` file that registers providers and controllers within the NestJS dependency injection container. This module creates infrastructure configuration files that exist OUTSIDE the application runtime:

```
FILES THIS MODULE PRODUCES:

Application Container:
├─ Dockerfile                            # Backend container build
├─ .dockerignore                         # Build exclusions
├─ frontend/Dockerfile                   # Frontend CI build

Local Development:
├─ docker-compose.yml                    # Complete local infra stack
├─ scripts/init-db.sql                   # PostgreSQL initialization
├─ infra/prometheus/prometheus.yml       # Prometheus scrape config
├─ infra/prometheus/alert-rules.yml      # Prometheus alert rules
├─ infra/grafana/provisioning/           # Grafana data sources + dashboards
├─ infra/loki/loki-config.yml            # Loki configuration
├─ infra/tempo/tempo-config.yml          # Tempo configuration

CI/CD:
├─ .github/workflows/ci.yml             # CI pipeline
├─ .github/workflows/cd-staging.yml      # Staging deployment
├─ .github/workflows/cd-production.yml   # Production deployment

Kubernetes:
├─ helm/mcp-server/Chart.yaml           # Helm chart
├─ helm/mcp-server/values.yaml          # Default values
├─ helm/mcp-server/values-staging.yaml   # Staging overrides
├─ helm/mcp-server/values-production.yaml# Production overrides
├─ helm/mcp-server/templates/           # K8s manifest templates
├─ helm/mcp-migration/                  # Migration job chart
├─ infra/k8s/network-policies/          # NetworkPolicies
├─ infra/k8s/namespace.yaml             # Namespace definition
├─ infra/k8s/external-secrets/          # ESO configuration
├─ infra/prometheus-adapter/config.yaml  # Custom metrics for HPA

Infrastructure:
├─ terraform/modules/vpc/               # VPC Terraform module
├─ terraform/modules/eks/               # EKS Terraform module
├─ terraform/modules/rds/               # RDS Terraform module
├─ terraform/modules/elasticache/       # ElastiCache Terraform module
├─ terraform/modules/ecr/               # ECR Terraform module
├─ terraform/modules/cloudflare/        # Cloudflare Terraform module
├─ terraform/modules/secrets/           # Secrets Manager Terraform module
├─ terraform/modules/s3/                # S3 Terraform module
├─ terraform/modules/iam/               # IAM Terraform module
├─ terraform/environments/staging/      # Staging environment
└─ terraform/environments/production/   # Production environment

Application Code (minimal):
├─ src/worker-main.ts                   # Worker bootstrap entry point
└─ Conditional module loading in app.module.ts (DEPLOYMENT_MODE check)

Total: ~60 configuration files
```

---

## 25. DORA Metrics & Deployment Observability

### The Four DORA Metrics

| Metric | Definition | Target | How We Measure |
|---|---|---|---|
| **Deployment Frequency** | How often code deploys to production | Multiple times per week | Count of `cd-production` workflow runs with `status=success` |
| **Lead Time for Changes** | Time from commit to production | < 1 day | `production_deploy_timestamp - commit_timestamp` from GitHub API |
| **Mean Time to Restore (MTTR)** | Time to recover from production failure | < 1 hour | `recovery_timestamp - incident_start_timestamp` from PagerDuty/Grafana |
| **Change Failure Rate** | % of deployments causing rollback | < 5% | `rollback_count / deploy_count` from Helm release history |

### Deployment Prometheus Metrics

```typescript
// Emitted by a deploy-notify webhook or CI post-deploy step
// These are pushed to Prometheus Pushgateway after each deploy

const deploymentMetrics = {
  // Counter: total deploys
  'deployment_total': {
    type: 'counter',
    labels: ['environment', 'status', 'trigger'],
    help: 'Total number of deployments',
  },
  // Histogram: deploy duration
  'deployment_duration_seconds': {
    type: 'histogram',
    labels: ['environment'],
    buckets: [60, 120, 300, 600, 900],
    help: 'Time from deploy start to healthy pods',
  },
  // Gauge: current deployed version
  'deployment_info': {
    type: 'gauge',
    labels: ['environment', 'git_sha', 'version', 'deployed_by'],
    help: 'Currently deployed version info',
  },
  // Counter: rollbacks
  'deployment_rollback_total': {
    type: 'counter',
    labels: ['environment', 'reason'],
    help: 'Total number of rollbacks',
  },
};
```

### Grafana Dashboard — Deployment Overview

```
DEPLOYMENT DASHBOARD PANELS:
├─ Row 1: DORA Metrics
│   ├─ Deploy frequency (deploys/week, bar chart)
│   ├─ Lead time for changes (hours, gauge)
│   ├─ MTTR (hours, gauge)
│   └─ Change failure rate (%, gauge with red/yellow/green zones)
│
├─ Row 2: Deploy Timeline
│   ├─ Deploy history (table: timestamp, SHA, deployer, duration, status)
│   ├─ Active rollouts (K8s rollout status)
│   └─ Pending migrations
│
├─ Row 3: Post-Deploy Health
│   ├─ Error rate (5xx) overlaid with deploy markers
│   ├─ P95 latency overlaid with deploy markers
│   └─ Pod restart count
│
└─ Row 4: Infrastructure
    ├─ Node utilization (CPU/memory per EKS node)
    ├─ Pod distribution across nodes
    └─ HPA scaling events
```

---

## 26. Security Considerations

### CI/CD Security

| Threat | Mitigation |
|---|---|
| Long-lived AWS credentials in GitHub | OIDC federation — no access keys stored, role assumed per workflow run |
| Secrets in logs | GitHub Actions secret masking, `add-mask` for dynamic values |
| Supply chain attack (malicious npm package) | `npm ci` (uses lockfile exactly), `npm audit --audit-level=high`, Snyk continuous monitoring |
| Compromised GitHub Action | Pin actions to SHA, not tag: `actions/checkout@abcdef1234` |
| Unauthorized deploy to production | GitHub environment protection rules: 2 required approvers, branch restriction to `main` |
| Secret leakage in Docker image layers | Multi-stage build, secrets never COPY'd into image, only injected at runtime via env vars |
| Container vulnerability | ECR image scanning (Amazon Inspector), base image pinned to specific Alpine version |

### Kubernetes Security

| Threat | Mitigation |
|---|---|
| Container escape | `seccompProfile: RuntimeDefault`, `readOnlyRootFilesystem`, `capabilities: drop ALL` |
| Privilege escalation | `runAsNonRoot: true`, `allowPrivilegeEscalation: false` |
| Lateral movement | NetworkPolicies restrict pod-to-pod traffic (section 22) |
| RBAC over-privilege | Service accounts get minimal IAM roles via IRSA |
| Secret exposure | ExternalSecrets from AWS Secrets Manager, not ConfigMaps or Git |
| Image tampering | ECR immutable tags, image digest verification |
| Namespace isolation | Pod Security Standards: `restricted` enforcement on `mcp` namespace |

### Infrastructure Security

| Threat | Mitigation |
|---|---|
| Terraform state secrets | S3 backend with encryption at rest + DynamoDB locking |
| RDS public access | Private subnets only, Security Groups restrict to VPC CIDR |
| Redis public access | ElastiCache in private subnet, auth required, in-transit encryption |
| DNS hijacking | Cloudflare DNSSEC enabled |
| DDoS | Cloudflare Pro DDoS protection + AWS Shield Standard |

---

## 27. Testing Strategy

### Deployment Testing Layers

```
TESTING PYRAMID FOR INFRASTRUCTURE:
│
│  ┌──────────────────────────────────────┐
│  │    Production Smoke Test             │  ← Post-deploy health check (curl /health)
│  │    (section 10-11)                   │
│  └──────────────────────────────────────┘
│
│  ┌──────────────────────────────────────┐
│  │    Staging Validation                │  ← Full deploy to staging, integration tests
│  │    (auto on main merge)              │
│  └──────────────────────────────────────┘
│
│  ┌──────────────────────────────────────┐
│  │    Docker Build Verification         │  ← Image builds, starts, serves /health
│  │    (CI build-and-push job)           │
│  └──────────────────────────────────────┘
│
│  ┌──────────────────────────────────────┐
│  │    Integration Tests (CI)            │  ← Real PostgreSQL + Redis services
│  │    (section 8-9)                     │
│  └──────────────────────────────────────┘
│
│  ┌──────────────────────────────────────┐
│  │    Unit Tests (CI)                   │  ← No external dependencies
│  │    (section 8-9)                     │
│  └──────────────────────────────────────┘
│
│  ┌──────────────────────────────────────┐
│  │    Static Analysis (CI)              │  ← Lint, typecheck, security scan
│  │    (section 8-9)                     │
│  └──────────────────────────────────────┘
```

### Infrastructure Testing

| Test Type | Tool | What It Tests | When It Runs |
|---|---|---|---|
| Helm chart validation | `helm lint` + `helm template` | Chart renders valid K8s YAML | CI (every PR) |
| Terraform plan | `terraform plan` | Infrastructure changes are expected | CI (infra PRs) |
| Terraform validate | `terraform validate` | HCL syntax is correct | CI (infra PRs) |
| Docker image scan | Amazon Inspector / Trivy | No critical CVEs in container | CI (after build) |
| Smoke test | `curl /health` | App starts and serves traffic | Post-deploy (staging + prod) |
| Rollback drill | Manual | `helm rollback` works correctly | Monthly |
| DR drill | Manual | Database restore from backup, RTO <30min | Monthly (Database Ops plan §18) |
| Chaos test | AWS Fault Injection Service | Pod kill, node drain, AZ failure | Quarterly |

### Helm Chart Tests

```yaml
# helm/mcp-server/templates/tests/test-connection.yaml
apiVersion: v1
kind: Pod
metadata:
  name: "{{ include "mcp-server.fullname" . }}-test"
  labels:
    {{- include "mcp-server.labels" . | nindent 4 }}
  annotations:
    "helm.sh/hook": test
spec:
  containers:
    - name: wget
      image: busybox
      command: ['wget']
      args: ['{{ include "mcp-server.fullname" . }}-api:80/health', '-O', '-']
  restartPolicy: Never
```

---

## 28. Failure Scenarios & Recovery Playbook

### Scenario 1: Deploy Fails — Pods Crash Loop

```
SYMPTOMS:
├─ New pods enter CrashLoopBackOff
├─ Readiness probe fails
├─ Rolling update stalls (maxUnavailable=0 prevents killing healthy pods)

DIAGNOSIS:
├─ kubectl logs <pod> -n mcp --previous    # Crash logs
├─ kubectl describe pod <pod> -n mcp       # Events
├─ kubectl get events -n mcp --sort-by='.lastTimestamp'

RECOVERY:
├─ Automatic: maxUnavailable=0 means old pods stay running
├─ Manual: helm rollback mcp-api -n mcp
│   └─ Helm restores previous Deployment spec
│   └─ K8s rolls forward to previous image tag
│   └─ Include: helm rollback mcp-worker -n mcp
├─ Post-mortem: investigate crash cause, fix, re-deploy

PREVENTION:
├─ Staging deploys catch most crashes before production
├─ Health check start delay (initialDelaySeconds: 30) prevents premature probe failure
└─ Pod anti-affinity spreads pods across nodes
```

### Scenario 2: Migration Fails

```
SYMPTOMS:
├─ Migration K8s Job status: Failed
├─ Application pods NOT updated (migration is Helm pre-hook)
├─ _prisma_migrations table shows failed migration

DIAGNOSIS:
├─ kubectl logs job/mcp-migration-<revision> -n mcp
├─ Connect to RDS: check _prisma_migrations table for failed state
├─ Check if partial DDL was applied

RECOVERY:
├─ Step 1: Assess damage
│   └─ Was the migration partially applied? (CREATE TABLE succeeded, ADD COLUMN failed?)
│   └─ SELECT * FROM _prisma_migrations WHERE finished_at IS NULL;
│
├─ Step 2: Resolve the failed migration
│   └─ npx prisma migrate resolve --rolled-back <migration_name>
│   └─ Manually revert any partial DDL changes
│
├─ Step 3: Fix the migration
│   └─ Update the migration SQL file
│   └─ Or create a new corrective migration
│
├─ Step 4: Re-deploy
│   └─ Push fix to main → CI → staging → production

PREVENTION:
├─ Test migrations against staging database first
├─ CI validates migrations against test database (section 9)
├─ Destructive migration PR requires 2 approvers
├─ Follow expand/contract migration pattern for schema changes
└─ Keep rollback SQL alongside forward migrations
```

### Scenario 3: Redis Failover

```
SYMPTOMS:
├─ ElastiCache primary node becomes unreachable
├─ Application logs: Redis connection errors
├─ BullMQ jobs stall

RECOVERY:
├─ Automatic: ElastiCache Multi-AZ promotes replica to primary (~30s)
├─ ioredis reconnects automatically (reconnectOnError config from Redis Ops plan)
├─ BullMQ stalled job recovery kicks in (stalledInterval from Background Jobs plan)
├─ Cache-aside pattern: cache miss → DB fallback (from Redis Ops plan §15)
│
├─ Monitoring:
│   ├─ redis_exporter detects node down
│   ├─ Grafana alert fires (redis_up == 0)
│   └─ PagerDuty notification

PREVENTION:
├─ ElastiCache Multi-AZ with automatic failover
├─ Application fail-open for cache, fail-closed for auth sessions
└─ Monthly failover drill (AWS Console → modify replication group → failover)
```

### Scenario 4: Node Drain / Scaling Event

```
SYMPTOMS:
├─ EKS node being drained (upgrade, spot interruption, scaling down)
├─ Pods being evicted

RECOVERY:
├─ Automatic: PodDisruptionBudget ensures minAvailable pods stay running
├─ terminationGracePeriodSeconds: 60 gives time for:
│   ├─ ALB deregistration (30s drain from Ingress annotation)
│   ├─ In-flight requests complete
│   ├─ BullMQ workers drain active jobs (Background Jobs plan §17)
│   ├─ Cron leader release (Background Jobs plan §14)
│   └─ Redis/DB connections close gracefully
├─ K8s scheduler places evicted pods on healthy nodes
├─ HPA creates new pods if below minReplicas

PREVENTION:
├─ PDB minAvailable: 3 (API), 1 (Worker)
├─ Pod anti-affinity: pods spread across nodes
├─ Multiple AZs: nodes in at least 2 availability zones
└─ EKS managed node group: rolling upgrade strategy
```

### Scenario 5: Complete Cluster Failure (DR)

```
RECOVERY:
├─ Database: RDS Multi-AZ automatic failover (RTO <5min)
│   └─ Cross-region: restore from snapshot to new region (RTO <30min)
│
├─ Redis: ElastiCache failover (RTO ~30s)
│   └─ Cold start: application functional without cache (slower, not broken)
│
├─ Application: Re-deploy to new EKS cluster
│   ├─ Terraform apply → create new cluster
│   ├─ Deploy Helm charts → restore application
│   └─ Update Cloudflare DNS → point to new ALB
│   └─ RTO: ~30min
│
├─ Frontend: Cloudflare Pages independent (survives backend outage)
│
└─ Total DR RTO: <30 minutes (matches Database Operations plan §18)
```

---

## 29. Execution Order

### Phase 1: Local Development Foundation (20 hours)

| # | Task | Hours | Dependencies |
|---|---|---|---|
| 1.1 | Create Dockerfile (backend, multi-stage) | 3 | None |
| 1.2 | Create .dockerignore | 0.5 | None |
| 1.3 | Create docker-compose.yml (PostgreSQL, PgBouncer, Redis) | 4 | None |
| 1.4 | Create scripts/init-db.sql (extensions, users, grants) | 2 | 1.3 |
| 1.5 | Add Prometheus, Grafana, Loki, Tempo to docker-compose | 4 | 1.3 |
| 1.6 | Create infra config files (prometheus.yml, loki, tempo, grafana datasources) | 3 | 1.5 |
| 1.7 | Add postgres_exporter, redis_exporter to docker-compose | 1.5 | 1.5 |
| 1.8 | Add package.json DX scripts (infra:up, setup, etc.) | 1 | 1.3 |
| 1.9 | Test: docker compose up → all services healthy | 1 | All above |

**Milestone**: `docker compose up && npm run setup` gives every developer a fully working local environment with observability.

### Phase 2: CI Pipeline (16 hours)

| # | Task | Hours | Dependencies |
|---|---|---|---|
| 2.1 | Create .github/workflows/ci.yml — lint + typecheck jobs | 2 | Phase 1 |
| 2.2 | Add security scan job (npm audit, gitleaks, eslint-security, semgrep) | 3 | 2.1 |
| 2.3 | Add unit test job | 2 | 2.1 |
| 2.4 | Add integration test job (PostgreSQL + Redis services, Prisma migrate) | 4 | 2.3 |
| 2.5 | Add frontend CI job (typecheck, lint, test, build, bundle size) | 2 | 2.1 |
| 2.6 | Add build-and-push job (Docker build, ECR push) | 2 | 2.4 |
| 2.7 | Configure branch protection rules on main | 1 | 2.6 |

**Milestone**: Every PR is automatically linted, type-checked, tested, security-scanned, and built.

### Phase 3: Kubernetes & Helm (24 hours)

| # | Task | Hours | Dependencies |
|---|---|---|---|
| 3.1 | Create Helm chart structure (Chart.yaml, _helpers.tpl) | 2 | Phase 2 |
| 3.2 | Create Deployment template (API mode) with PgBouncer sidecar | 4 | 3.1 |
| 3.3 | Create Deployment template (Worker mode) with conditional loading | 4 | 3.2 |
| 3.4 | Implement worker-main.ts bootstrap and DEPLOYMENT_MODE conditional | 3 | 3.3 |
| 3.5 | Create Service + Ingress templates | 2 | 3.2 |
| 3.6 | Create HPA + PDB templates | 2 | 3.2, 3.3 |
| 3.7 | Create ConfigMap + ExternalSecret templates | 2 | 3.2 |
| 3.8 | Create migration Job Helm chart | 2 | 3.1 |
| 3.9 | Create NetworkPolicies (API + Worker) | 2 | 3.2, 3.3 |
| 3.10 | Create values-staging.yaml + values-production.yaml | 1 | All above |

**Milestone**: `helm install` deploys the complete application to a K8s cluster.

### Phase 4: CD Pipelines & Infrastructure (20 hours)

| # | Task | Hours | Dependencies |
|---|---|---|---|
| 4.1 | Create cd-staging.yml workflow | 3 | Phase 3 |
| 4.2 | Create cd-production.yml workflow with approval gate | 3 | 4.1 |
| 4.3 | Configure GitHub environments (staging, production) with protection rules | 1 | 4.2 |
| 4.4 | Set up ESO (external-secrets-operator) + ClusterSecretStore | 2 | Phase 3 |
| 4.5 | Set up prometheus-adapter for custom HPA metrics | 2 | 3.6 |
| 4.6 | Set up Promtail DaemonSet for log shipping | 2 | Phase 3 |
| 4.7 | Configure frontend Cloudflare Pages deployment | 2 | Phase 2 |
| 4.8 | Create DORA metrics dashboard in Grafana | 2 | Phase 3 |
| 4.9 | End-to-end test: commit → CI → staging deploy → smoke test | 3 | All above |

**Milestone**: Code merged to main automatically deploys to staging. Production deploy requires manual approval.

### Phase 5: Terraform & Production Hardening (16 hours)

| # | Task | Hours | Dependencies |
|---|---|---|---|
| 5.1 | Create Terraform module: VPC | 2 | None |
| 5.2 | Create Terraform module: EKS | 3 | 5.1 |
| 5.3 | Create Terraform module: RDS (PostgreSQL) | 2 | 5.1 |
| 5.4 | Create Terraform module: ElastiCache (Redis) | 2 | 5.1 |
| 5.5 | Create Terraform module: ECR + IAM | 1 | None |
| 5.6 | Create Terraform module: Cloudflare (DNS, WAF, SSL) | 2 | None |
| 5.7 | Create Terraform module: Secrets Manager | 1 | None |
| 5.8 | Create staging environment composition (terraform/environments/staging/) | 1 | 5.1-5.7 |
| 5.9 | Create production environment composition | 1 | 5.8 |
| 5.10 | Validate: terraform plan for staging | 1 | 5.8 |

**Milestone**: `terraform apply` provisions all cloud infrastructure. No ClickOps.

---

### Total Estimate

| Phase | Description | Hours |
|---|---|---|
| Phase 1 | Local Development Foundation | 20 |
| Phase 2 | CI Pipeline | 16 |
| Phase 3 | Kubernetes & Helm | 24 |
| Phase 4 | CD Pipelines & Infrastructure | 20 |
| Phase 5 | Terraform & Production Hardening | 16 |
| **Total** | | **96 hours** |

### New Dependencies Introduced

| Package/Tool | Version | Purpose | Install Location |
|---|---|---|---|
| Docker | 27.x | Container runtime | Developer machine + CI |
| Docker Compose | 2.x | Local dev orchestration | Developer machine |
| Helm | 3.16.x | K8s package manager | CI/CD runner |
| Terraform | 1.9.x | Infrastructure as Code | CI/CD runner + developer machine |
| kubectl | 1.31.x | K8s CLI | CI/CD runner + developer machine |
| aws-cli | 2.x | AWS operations | CI/CD runner |
| wrangler | 3.x | Cloudflare Pages deploy | CI/CD runner |
| external-secrets-operator | 0.10.x | K8s secret sync | EKS cluster (Helm chart) |
| prometheus-adapter | 0.12.x | Custom metrics for HPA | EKS cluster (Helm chart) |
| Promtail | 3.x | Log shipping to Loki | EKS cluster (DaemonSet) |

### Risk Register

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| EKS node failure during deploy | Medium | Medium | PDB + pod anti-affinity + Multi-AZ |
| Migration breaks production | Low | Critical | Staging validation + destructive migration review + expand/contract pattern |
| ECR image pull failure | Low | High | ECR cross-region replication + image caching on nodes |
| Secrets Manager rotation breaks app | Low | High | ESO refreshInterval: 1h + rotation testing in staging |
| Terraform state corruption | Very Low | Critical | S3 versioning + DynamoDB locking + state backup |
| CI flaky tests block deploys | Medium | Medium | Test retry (3x), quarantine flaky tests, separate required/optional checks |
| Cloudflare outage | Very Low | High | AWS ALB as fallback (update DNS), Cloudflare has 99.99% SLA |
