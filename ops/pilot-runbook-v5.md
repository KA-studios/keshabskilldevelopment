# KSDF V5 Pilot Verification, Drills & Runbook (`F1–F3` + `A2` Notes)

> **Status:** Development / Pre-Pilot — synthetic data only until named release owner signs off.

## 1. A2 · Clean Database Setup & Environment Notes

- **Verified locally (2026-12-23):** Ephemeral clean **PostgreSQL 18** cluster (`initdb --encoding=UTF8 --no-locale`):
  - **Baseline (`001`–`007`):** Run 1 applied 7 numbered migrations (`seed.sql` excluded). Run 2 skipped all 7 (`already applied`). `pgcrypto` `1.4` installed cleanly. Row counts: `accounts = 0`, `branches = 0`, `courses = 0`.
  - **Expanded (`001`–`011`):** Run 1 applied 11 numbered migrations (`008_reconcile_and_network_staff.sql` through `011_workforce_network_support.sql`). Run 2 skipped all 11 (`migration_count = 11`).
- **Required environment variables:**
  - `DATABASE_URL` — PostgreSQL connection string (use separate DB credentials per environment).
  - `JWT_SECRET` — minimum 32 characters (never commit or hardcode).
  - `API_PORT` (default `4100`), `CORS_ORIGIN` (default `http://localhost:3000`).
  - `NEXT_PUBLIC_API_URL` (default `http://localhost:4100`).
- **PostgreSQL 16 compatibility note:** Local host provides PostgreSQL 18; no PG18-only syntax is used in `001`–`011`. Run `npm run db:migrate` twice against a clean PostgreSQL 16 CI container before pilot cutover.
- **No modifications made to `db/001`–`db/007`.** Schema reconciliation (`memberships.status`, nullable `admission_log.batch_id`, nullable `audit_events.target` + `target_ref` + `metadata`) lives strictly in `db/008_reconcile_and_network_staff.sql`.

---

## 2. F1 · 22-Journey Acceptance Matrix (`T01–T22`)

| ID | Journey | Enforcement (API / DB) | Automated Test Coverage | Live-DB / Browser E2E |
|---|---|---|---|---|
| T01 | Governance · Owner | `POST /api/v1/academic-ops/results/:id/publish` (`EXAM_PUBLISH_ROLES`) | `academics.d1d3.test.ts` | Pending |
| T02 | HQ workforce · Own payslip | `GET /api/v1/hr/payslips/me` (`WHERE account_id = $1`) | `hr-support.e1e3.test.ts` | Pending |
| T03 | Franchise intake · No auto-activation | `POST /api/v1/network/partners/applications/:id/review` (`active=false, admission_enabled=false`) | `network.b1.test.ts` | Pending |
| T04 | Branch setup · Session lock | `POST /api/v1/network/session/select-branch` | `network.b1.test.ts` | Pending |
| T05 | Branch workforce · Payroll isolation | `GET /api/v1/hr/payslips/branch/:branchId` + `idx_memberships_active_unique_scope` | `hr-support.e1e3.test.ts` | Pending |
| T06 | Catalog · Revision isolation | `POST /api/v1/academics/courses/:id/versions` (`curriculum_versions`) | `live-db.races.test.ts` (PG18 passed) | Spec in `e2e/t01-t22.spec.ts` |
| T07 | Discovery · Public catalog | `GET /api/v1/public/courses`, `/centers` (published/active only, no prices) | `public.b3.test.ts` | Spec in `e2e/t01-t22.spec.ts` |
| T08 | Student CRM · Dedup & rejected transfer | `POST /api/v1/intake/inquiries/:id/convert`, `leads/:id/transfer-decision` | `intake.c1c3.test.ts` | Spec in `e2e/t01-t22.spec.ts` |
| T09 | Registration · Cross-branch dedup | `idx_registrations_active_course_per_account` + `POST /api/v1/intake/applications` | `intake.c1c3.test.ts` + `live-db.races.test.ts` (PG18 passed) | Spec in `e2e/t01-t22.spec.ts` |
| T10 | Admissions · Student number & placement | `POST /api/v1/admissions/admit` + `POST /api/v1/intake/enrollments/:id/place` | `admissions.c2.test.ts` + `live-db.races.test.ts` (PG18 passed) | Spec in `e2e/t01-t22.spec.ts` |
| T11 | Fee status · Append-only | `fee_status_history` + `POST /api/v1/intake/enrollments/:id/fee-status` | `intake.c1c3.test.ts` | Spec in `e2e/t01-t22.spec.ts` |
| T12 | Scheduling · Conflict check | `POST /api/v1/intake/schedules` (`409` on overlap) | `intake.c1c3.test.ts` | Spec in `e2e/t01-t22.spec.ts` |
| T13 | Teaching · Replay-safe attendance & topics | `POST /api/v1/academic-ops/attendance` + `/progress` (`UNIQUE (session, module)`) | `academics.d1d3.test.ts` | Spec in `e2e/t01-t22.spec.ts` |
| T14 | Exams · Absent vs zero | `POST /api/v1/academic-ops/marks` (`is_absent`, `marks_obtained NULL`) | `academics.d1d3.test.ts` | Spec in `e2e/t01-t22.spec.ts` |
| T15 | Results · Draft hidden & pass notice | `GET /api/v1/student/me/results` + `POST /api/v1/academic-ops/results/:id/publish` | `student.d2.test.ts` | Spec in `e2e/t01-t22.spec.ts` |
| T16 | Credentials · Review blocks issue | `POST /api/v1/academic-ops/credentials/issue` (`409` if open `result_reviews`) | `academics.d1d3.test.ts` | Spec in `e2e/t01-t22.spec.ts` |
| T17 | Transfers · Atomic swap & bulk move | `POST /api/v1/intake/transfers` (sorted `FOR UPDATE` locks) | `intake.c1c3.test.ts` + `live-db.races.test.ts` (PG18 passed) | Spec in `e2e/t01-t22.spec.ts` |
| T18 | Staff exit · Immediate revocation | `POST /api/v1/hr/employees/:id/exit` (revokes `auth_sessions` + `memberships`) | `hr-support.e1e3.test.ts` | Spec in `e2e/t01-t22.spec.ts` |
| T19 | Network · Flag non-blocking & export | `POST /api/v1/network/flags`, `GET /api/v1/network/flags/export` | `network.b1.test.ts` | Spec in `e2e/t01-t22.spec.ts` |
| T20 | Licenses · Closure keeps history | `POST /api/v1/network/licenses`, `branches/:id/close` | `network.b1.test.ts` | Spec in `e2e/t01-t22.spec.ts` |
| T21 | Publishing · CMS private preview | `cms_pages` + `cms_revisions` (`published_revision` only) | `live-db.races.test.ts` (PG18 passed) | Spec in `e2e/t01-t22.spec.ts` |
| T22 | Support · HQ-only privacy | `GET /api/v1/support/tickets`, `/tickets/:id/attachments` | `hr-support.e1e3.test.ts` | Spec in `e2e/t01-t22.spec.ts` |

---

## 3. F2 · Operational Drills (Load, Accessibility, Backup/Restore, Rollback)

### Load Drill (Synthetic Staging Only)
- Start API + PostgreSQL staging copy with synthetic data.
- Probe readiness (`GET /ready`), public catalog (`GET /api/v1/public/courses`), and authenticated dashboard (`GET /api/v1/student/dashboard`).
- Example command (using `npx autocannon`):
  - `npx autocannon -c 25 -d 30 http://localhost:4100/api/v1/public/courses`
- Record p95 latency, error rate (target `< 1%`), and DB pool saturation.

### Accessibility Checklist (Concept E UI)
- Verify tokens (`#faf8f2` ivory, `#061c42` navy, `#00604d` emerald, `#ffb518` saffron) pass WCAG AA contrast.
- Confirm `44px` minimum height on buttons, inputs, links, and nav items (`portal.module.css`).
- Confirm `:focus-visible` outline (`2px solid #061c42`) is visible on keyboard Tab traversal across `/login`, `/student`, `/branch`, `/hq`.
- Verify mobile bottom bar renders cleanly at `375px` width with zero horizontal overflow.

### Backup & Restore Drill (Monthly + Pre-Release)
1. Snapshot: `pg_dump --format=custom --no-owner "$DATABASE_URL" > ksdf_backup.dump`
2. Restore into an **independent empty database** with outbound email/SMS disabled:
   `pg_restore --no-owner --dbname="$RESTORE_DATABASE_URL" ksdf_backup.dump`
3. Reconcile counts and integrity digests:
   ```sql
   SELECT version FROM schema_migrations ORDER BY version;
   SELECT (SELECT count(*) FROM enrollments) AS enrollments,
          (SELECT count(*) FROM placements WHERE active = true) AS active_placements,
          (SELECT count(*) FROM certificates) AS certificates,
          (SELECT count(*) FROM audit_events) AS audit_events,
          (SELECT count(*) FROM outbox WHERE delivered_at IS NULL) AS pending_outbox;
   ```
4. Record measured RTO (restore time) and RPO (data loss window).

### Rollback Procedure
- Pause traffic on elevated 5xx, auth violation, or lost audit events.
- Roll back API/Web containers to prior compatible build tag (all `008`–`011` migrations are additive/widening, so prior readers remain compatible).
- Reconcile any committed `admission_log`, `enrollments`, and `outbox` rows before resuming.

### Recorded Local Evidence (2026-12-23 · Ephemeral PostgreSQL 18 + Local API)
- **Live-DB concurrency & isolation (`apps/api/tests/live-db.races.test.ts`):** `6/6` passed (`613ms`) covering `T09`, `T10` (+ idempotent replay + altered payload `409`), `T17` sorted-lock transfer race, seat hold expiry, `T06` catalog revision isolation, and `T21` CMS private preview.
- **Backup & Restore Drill (`ops/backup-restore-drill.ps1`):** `PASS` — dump `1752ms` (`114415` bytes), **measured RTO = `1589ms`**, **measured RPO = `0` rows** (snapshot point), row counts matched (`11|0|0|0|0|0|0|0`), certificate digests matched.

- Seeded local backup/restore drill (2026-12-23): dump 389ms (115178 bytes), RTO=920ms, RPO=0 rows (snapshot point), counts 11|3|3|1|0|1|0|0, certificate SHA-256 digests matched.
- Pending external/human gates: PostgreSQL 16 CI run (`pre-pilot-pg16.yml`), Playwright desktop/mobile E2E + axe (`T01–T22`), staging load & backup/restore drills, and named pilot owner sign-off.

- **Load Probe (`ops/load-test.mjs`, 150 requests × 15 concurrency each, 0% errors):**
  - `GET /ready`: `396.8` RPS · `p50=16.4ms` · `p95=151.8ms` · `p99=256.1ms`
  - `GET /api/v1/public/courses`: `1368` RPS · `p50=10.1ms` · `p95=19.8ms` · `p99=20.9ms`
  - `GET /api/v1/public/centers`: `2128.2` RPS · `p50=5.9ms` · `p95=13.2ms` · `p99=18.6ms`
- **Static Concept E & A11y check (`ops/a11y-static-check.mjs`):** `7/7` passed (`#faf8f2`, `#061c42`, `#00604d`, `#ffb518`, `:focus-visible`, `44px` targets, mobile breakpoint `<=767px`).

---

## 4. F3 · Pilot Sign-Off Checklist (₹0 Initial Profile)

- [x] `npm --workspace=apps/api run build` passing
- [x] `npm --workspace=apps/api test` passing (44/44 unit/route tests; live-DB suite cleanly gated on `DATABASE_URL`)
- [x] `npm --workspace=apps/web run build` passing
- [x] Clean DB migrations `001`–`011` verified twice for idempotency + `pgcrypto 1.4` (PG 18 local)
- [x] Live-DB concurrency & isolation tests executed locally against clean PG 18 (`6/6` passed: `T06`, `T09`, `T10`, `T17`, `T21`, seat hold expiry)
- [x] Local backup/restore drill completed (`RTO=1589ms`, `RPO=0` rows at snapshot point)
- [x] Local load probe (`0%` error rate) & static Concept E a11y audit (`7/7`) passed
- [x] GitHub Actions CI workflow (`.github/workflows/pre-pilot-pg16.yml`), Playwright specs (`e2e/`), and DR/load scripts (`ops/`) committed
- [ ] Run `.github/workflows/pre-pilot-pg16.yml` on GitHub CI with `postgres:16` container (Docker daemon not running on local workstation)
- [ ] Execute Playwright Chromium desktop/mobile E2E + `@axe-core/playwright` scan against live staging/CI (`e2e/t01-t22.spec.ts`, `e2e/accessibility.spec.ts`)
- [ ] Repeat staging load test & backup/restore drill against populated synthetic staging DB
- [ ] **Named pilot release owner sign-off:** `_________________________` · Date: `____-__-__` (required before enabling paid SMS/email/storage/devices)

