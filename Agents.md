# Agents.md — KSDF Platform

This file defines the workspace context, architecture rules, and task guidelines for AI agents working in this repository.

## Project Overview
**Keshab Skill Development Foundation (KSDF)** training, admissions, and operations platform.
- **Documentation:** All product, architecture, database, RBAC, and API specs live in `docs/`.
- **Roadmap:** Follow `docs/13-implementation-roadmap-and-release-gates.md` in order (currently transitioning from Phase 0 to Phase 1).

## Completed Tasks
- Imported all 15 KSDF Notion specification pages into `docs/` and all 10 V5 Handbook chapters into `docs/v5/`.
- Recreated `docs/13-implementation-roadmap-and-release-gates.md` for a from-scratch Next.js + Express.js build.
- Implemented **Phase 0 (Foundation & Infrastructure)**:
  - Monorepo workspace (`package.json`, `.env.example`, `.gitignore`, `contracts/`, `ops/`).
  - Express + TypeScript + Zod API (`apps/api`) with `GET /ready` database health check.
  - Next.js App Router web app (`apps/web`).
  - PostgreSQL core schema (`db/001_core.sql`) and migration runner (`db/migrate.mjs`).
- Implemented **V5 Sprint A + B3/C2/D2/D3 Fixes** (25/25 baseline API tests passing):
  - **A1:** Cookie + Bearer session continuity (`requireAuth`, `/login`, `/register`, `/refresh`, `/logout`) and `401` redirect to `/login` on `/student`, `/branch`, `/hq`.
  - **A2:** Numbered-only SQL migrations in `db/migrate.mjs` (excluding `seed.sql`); verified twice cleanly on ephemeral local PostgreSQL 18 (`001`–`007` and `001`–`011`, `pgcrypto` 1.4, zero sample rows).
  - **A3 / E2:** Server-side RBAC & branch/HQ scope enforcement (`admissions.ts`, `portal.rbac.test.ts`).
  - **B3:** Live `/courses`, `/courses/[slug]`, and `/centers` wired to `/api/v1/public/*` with fallback.
  - **C2:** `Awaiting Batch` (zero seat consumption) + `requestKey` idempotency on `POST /api/v1/admissions/admit`.
  - **D2 / D3:** Published-only student results (`/api/v1/student/me/results`) and public certificate verification tests (`/api/v1/public/verify/:code`).
- Implemented **V5 Slices B1–B2, C1/C3, D1–D3, E1–E3 & F1–F3 Runbook** (44/44 API tests passing, sequential migrations `008`–`011` with `001`–`007` untouched):
  - **B1–B2 (`db/008`, `lib/rbac.ts`, `routes/network.ts`, `HqNetworkTab`, `HqWorkforceTab`):** Schema reconciliation (additive), partner applications/agreements/site readiness with manual activation gate (`T03`), branch session lock (`T04`), and scoped workforce assignment UI.
  - **C1 & C3 (`db/009`, `routes/intake.ts`, `BranchCrmTab`, `BranchStaffTab`):** Inquiry-to-CRM deduplication & rejected transfer owner retention (`T08`), cross-branch single active application (`T09`), permanent `student_number` placement (`T10`), append-only fee status history (`T11`), conflict-safe batch scheduling (`T12`), and atomic sorted-lock transfers (`T17`).
  - **D1–D3 (`db/010`, `routes/academicOps.ts`, `HqCredentialsTab`):** Replay-safe teacher attendance & non-double-counting topic logs (`T13`), absent-vs-zero external marks (`T14`), HQ-exams-only result publish (`T01`, `T15`), and open-review-blocked credential issuance (`T16`).
  - **E1–E3 (`db/011`, `routes/hr.ts`, `routes/support.ts`, `routes/network.ts`, `StudentSupportTab`):** Own-only payslips (`T02`), branch payroll isolated from HQ (`T05`), immediate exit session revocation (`T18`), non-blocking flags & restricted export (`T19`), license closure preserving academic history (`T20`), and HQ-only ticket/attachment privacy (`T22`).
  - **F1–F3 (`ops/pilot-runbook-v5.md`, `.github/workflows/pre-pilot-pg16.yml`, `e2e/`, `ops/`):** `T01–T22` traceability matrix, PG16 CI workflow, Playwright desktop/mobile E2E + axe specs (`e2e/`), zero-dependency load probe (`ops/load-test.mjs`), static Concept E a11y check (`ops/a11y-static-check.mjs`), and `pg_dump`/`pg_restore` drill scripts (`ops/backup-restore-drill.{sh,ps1}`).
- Verified **Pre-Pilot Local Drills (2026-12-23 · ephemeral PostgreSQL 18 + local API):**
  - **Live-DB concurrency & isolation (`apps/api/tests/live-db.races.test.ts`):** `6/6` passed (`T06`, `T09`, `T10` + replay + altered payload `409`, `T17` sorted-lock race, seat hold expiry, `T21`).
  - **Backup/restore drill (`ops/backup-restore-drill.ps1`):** `PASS` (`RTO=1589ms`, `RPO=0` rows at snapshot, exact row counts & certificate digests matched).
  - **Load probe (`ops/load-test.mjs`):** `0%` errors across `/ready` (`p95=151.8ms`), `/api/v1/public/courses` (`p95=19.8ms`), `/api/v1/public/centers` (`p95=13.2ms`).
  - **Static a11y check (`ops/a11y-static-check.mjs`):** `7/7` passed.
## Pre-Pilot External/Human Sign-Off Gates
- - **Backup/restore drill (`ops/backup-restore-drill.ps1`):** `PASS` (`RTO=920ms`, `RPO=0` rows at snapshot, dump `389ms` / `115178` bytes, seeded counts `11|3|3|1|0|1|0|0` & certificate SHA-256 digests matched, `2026-12-23`).

## Remaining Tasks (Pre-Pilot External/Human Sign-Off Gates)
- **PostgreSQL 16 CI run:** Trigger `.github/workflows/pre-pilot-pg16.yml` on GitHub CI with `postgres:16` (Docker daemon unavailable on local Windows host).
- **Playwright Browser E2E (`F1`):** Execute `e2e/t01-t22.spec.ts` and `e2e/accessibility.spec.ts` (desktop & mobile Chromium + `@axe-core/playwright`) against live staging/CI.
- **Staging Drills & Sign-Off (`F2–F3`):** Repeat load & backup/restore drills on populated synthetic staging data, and record named pilot release owner sign-off in `ops/pilot-runbook-v5.md`.

## Tech Stack & Structure
- **Monorepo:** npm workspaces (`apps/web`, `apps/api`, `db/`, `contracts/`, `ops/`).
- **Web (`apps/web`):** Next.js (App Router), React, TypeScript.
- **API (`apps/api`):** Express, TypeScript, Zod, `pg` (PostgreSQL).
- **Database (`db/`):** PostgreSQL 16 with raw SQL migrations (`db/migrate.mjs`).

## Agent Rules
1. **Source of Truth:** Always check `docs/` before designing new tables, endpoints, or permissions.
2. **Modular Monolith:** Keep business logic in `apps/api`. Never duplicate admission, RBAC, or state-machine logic in `apps/web`.
3. **Database & Migrations:** Add sequential SQL files in `db/` (e.g., `002_*.sql`). Never modify already-applied migrations.
4. **Validation & Auth:** Validate all API inputs with Zod. Enforce server-side authorization and branch/resource scopes on every protected route.
5. **Commands:**
   - Install: `npm install`
   - Migrate DB: `npm run db:migrate`
   - Run API: `npm run dev:api`
   - Run Web: `npm run dev:web`
   - Build all: `npm run build`

## Development Guidelines
- **Frontend Modularity:** Keep page routes thin (`apps/web/src/app/<portal>/page.tsx`) and place tab/section components under `apps/web/src/components/portal/<portal>/` or `apps/web/src/components/home/`.
- **Styling:** Use Concept E tokens (`#faf8f2` ivory, `#061c42` navy, `#00604d` emerald, `#ffb518` saffron), `44px` minimum touch targets, and `:focus-visible` outlines.
- **Backend & Security:** Validate all inputs with Zod, enforce `requireAuth` + time-bound `memberships` scopes, never hardcode secrets, and log sensitive mutations to `audit_events`.
- **Verification Gate:** Before finishing any task, run `npm --workspace=apps/api run build`, `npm --workspace=apps/api test`, and `npm --workspace=apps/web run build`.
