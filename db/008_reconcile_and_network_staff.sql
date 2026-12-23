-- 008_reconcile_and_network_staff.sql:
-- 1) Reconcile additive schema gaps for existing API routes (without altering 001-007)
-- 2) B1: Partner approval, agreements, and site readiness checks
-- 3) B2: Employer-scoped workforce memberships and handover fields

-- Reconcile memberships: status + employer scoping (T02, T05, T18)
ALTER TABLE memberships
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS employer_type TEXT NOT NULL DEFAULT 'hq'
    CHECK (employer_type IN ('hq', 'branch')),
  ADD COLUMN IF NOT EXISTS employer_branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS handover_notes TEXT;

-- Keep status aligned with legacy active flag for any pre-existing rows
UPDATE memberships
SET status = CASE WHEN active THEN 'active' ELSE 'suspended' END
WHERE status = 'active' AND active = false;

-- Prevent duplicate concurrent active assignment for the same account+role+branch
CREATE UNIQUE INDEX IF NOT EXISTS idx_memberships_active_unique_scope
  ON memberships (account_id, role, branch_id)
  WHERE status = 'active' AND active = true AND branch_id IS NOT NULL;

-- Reconcile admission_log: allow NULL batch_id for C2 Awaiting Batch admissions
ALTER TABLE admission_log
  ALTER COLUMN batch_id DROP NOT NULL;

-- Reconcile audit_events: allow non-UUID string target_ref & metadata JSONB
ALTER TABLE audit_events
  ALTER COLUMN target DROP NOT NULL;

ALTER TABLE audit_events
  ADD COLUMN IF NOT EXISTS target_ref TEXT,
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

-- B1: Partner agreements (never auto-activates branch; T03)
CREATE TABLE IF NOT EXISTS partner_agreements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  franchise_application_id UUID REFERENCES franchise_applications(id) ON DELETE SET NULL,
  branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  agreement_no TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'signed', 'active', 'expired', 'terminated')),
  signed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  document_key TEXT,
  approved_by UUID REFERENCES accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_partner_agreements_branch ON partner_agreements(branch_id);
CREATE INDEX IF NOT EXISTS idx_partner_agreements_app ON partner_agreements(franchise_application_id);

-- B1: Site readiness checklist items before manual HQ activation (T03)
CREATE TABLE IF NOT EXISTS site_readiness_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  checklist_item TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'passed', 'failed')),
  notes TEXT,
  checked_by UUID REFERENCES accounts(id) ON DELETE SET NULL,
  checked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (branch_id, checklist_item)
);

CREATE INDEX IF NOT EXISTS idx_site_readiness_branch ON site_readiness_checks(branch_id);

-- Track franchise application linkage to created onboarding branch (inactive by default)
ALTER TABLE franchise_applications
  ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES accounts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS review_notes TEXT;

