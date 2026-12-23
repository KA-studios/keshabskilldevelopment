-- 009_intake_holds_transfers_fees.sql:
-- C1: Inquiry-to-CRM-to-application consent/linkage & permanent student number
-- C3: Seat holds, batch schedules, append-only fee status history, and transfers

-- Permanent student number issued once per person (T10)
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS student_number TEXT UNIQUE;

-- Inquiry linkage to CRM, consent, and counselor assignment (C1, T08)
ALTER TABLE inquiries
  ADD COLUMN IF NOT EXISTS crm_lead_id UUID REFERENCES crm_leads(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS consent_given BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS consent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS assigned_to UUID REFERENCES accounts(id) ON DELETE SET NULL;

-- CRM lead ownership tracking (T08 rejected transfer retains prior owner)
ALTER TABLE crm_leads
  ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES accounts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS pending_transfer_to UUID REFERENCES accounts(id) ON DELETE SET NULL;

-- Application linkage to CRM & consent
ALTER TABLE registrations
  ADD COLUMN IF NOT EXISTS crm_lead_id UUID REFERENCES crm_leads(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS consent_given BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- T09: Prevent two concurrent active registrations for the same person + course across branches
CREATE UNIQUE INDEX IF NOT EXISTS idx_registrations_active_course_per_account
  ON registrations (account_id, course_id)
  WHERE status IN ('pending', 'waitlisted', 'approved');

-- Payload hash on admission_log so altered retry payloads with the same requestKey return 409
ALTER TABLE admission_log
  ADD COLUMN IF NOT EXISTS payload_hash TEXT;

-- C3: Seat holds (time-bound hold that does not double-book)
CREATE TABLE IF NOT EXISTS seat_holds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  registration_id UUID NOT NULL REFERENCES registrations(id) ON DELETE CASCADE,
  batch_id UUID NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  held_by UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'converted', 'released', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_seat_holds_batch_active
  ON seat_holds (batch_id, expires_at)
  WHERE status = 'active';

-- C3: Batch scheduling (T12: conflicting replacement leaves published schedule intact)
CREATE TABLE IF NOT EXISTS batch_schedules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
  room TEXT NOT NULL,
  instructor_id UUID REFERENCES accounts(id) ON DELETE SET NULL,
  day_of_week INTEGER NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'published'
    CHECK (status IN ('draft', 'published', 'replaced')),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_batch_schedules_lookup
  ON batch_schedules (day_of_week, status)
  WHERE status = 'published';

-- C3: Append-only fee status history (T11: preserves old status; no checkout/receipts/expense ledger)
CREATE TABLE IF NOT EXISTS fee_status_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id UUID NOT NULL REFERENCES enrollments(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('unpaid', 'partial', 'paid', 'waived', 'refunded')),
  note TEXT,
  recorded_by UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_fee_status_history_enrollment
  ON fee_status_history (enrollment_id, recorded_at DESC);

-- C3: Transfer requests (T17: atomic swap retains source on failure; HQ emergency bulk moves)
CREATE TABLE IF NOT EXISTS transfer_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id UUID NOT NULL REFERENCES enrollments(id) ON DELETE CASCADE,
  source_batch_id UUID REFERENCES batches(id) ON DELETE SET NULL,
  target_batch_id UUID NOT NULL REFERENCES batches(id) ON DELETE RESTRICT,
  source_branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  target_branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested', 'approved', 'completed', 'rejected')),
  reason TEXT,
  emergency_bulk BOOLEAN NOT NULL DEFAULT false,
  requested_by UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  approved_by UUID REFERENCES accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_transfer_requests_enrollment
  ON transfer_requests (enrollment_id, created_at DESC);

