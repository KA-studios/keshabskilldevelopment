-- 010_academics_marks_reviews_credentials.sql:
-- D1: Replay-safe teacher attendance & non-double-counting topic progress (T13)
-- D2: External marks, absence distinct from zero, makeup linking, reviews (T14, T15)
-- D3: Credential review/job gate (T16: open review blocks issuance even if queued)

ALTER TABLE attendance
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS correction_reason TEXT,
  ADD COLUMN IF NOT EXISTS recorded_by UUID REFERENCES accounts(id) ON DELETE SET NULL;

-- Prevent duplicate topic progress rows for the same session + module (T13)
CREATE UNIQUE INDEX IF NOT EXISTS idx_topic_logs_session_module_unique
  ON topic_logs (session, module);

ALTER TABLE exam_attempts
  ADD COLUMN IF NOT EXISTS marks_obtained NUMERIC,
  ADD COLUMN IF NOT EXISTS is_absent BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_makeup BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS linked_attempt_id UUID REFERENCES exam_attempts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS result_outcome TEXT NOT NULL DEFAULT 'pending'
    CHECK (result_outcome IN ('pending', 'pass', 'fail', 'absent'));

-- D2: Re-evaluation / result reviews (T15, T16)
CREATE TABLE IF NOT EXISTS result_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  exam_attempt_id UUID NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
  requested_by UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'resolved', 'rejected')),
  resolution_notes TEXT,
  resolved_by UUID REFERENCES accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_result_reviews_attempt_open
  ON result_reviews (exam_attempt_id)
  WHERE status = 'open';

-- D3: Credential issuance jobs (T16)
CREATE TABLE IF NOT EXISTS credential_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  enrollment_id UUID NOT NULL REFERENCES enrollments(id) ON DELETE CASCADE,
  award_type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'blocked_review', 'issued', 'failed')),
  certificate_id UUID REFERENCES certificates(id) ON DELETE SET NULL,
  requested_by UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_credential_jobs_enrollment
  ON credential_jobs (enrollment_id, created_at DESC);

ALTER TABLE certificates
  ADD COLUMN IF NOT EXISTS issued_by UUID REFERENCES accounts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS revoked_reason TEXT,
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

