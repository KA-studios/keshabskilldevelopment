-- 011_workforce_network_support.sql:
-- E1: Employer-specific leave requests & payslips (T02, T05, T18)
-- E2: Network flags & branch licenses (T19, T20)
-- E3: Notices, HQ-restricted support tickets, and attachments (T22)

-- E1: Leave requests scoped by employer
CREATE TABLE IF NOT EXISTS leave_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  employer_type TEXT NOT NULL CHECK (employer_type IN ('hq', 'branch')),
  employer_branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  leave_type TEXT NOT NULL CHECK (leave_type IN ('casual', 'sick', 'earned', 'unpaid')),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by UUID REFERENCES accounts(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);

CREATE INDEX IF NOT EXISTS idx_leave_requests_account ON leave_requests(account_id, created_at DESC);

-- E1: Payslips (T02: own payslip only; T05: HQ sees no branch payroll)
CREATE TABLE IF NOT EXISTS payslips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  employer_type TEXT NOT NULL CHECK (employer_type IN ('hq', 'branch')),
  employer_branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  period_month TEXT NOT NULL CHECK (period_month ~ '^\d{4}-\d{2}$'),
  gross_amount NUMERIC NOT NULL CHECK (gross_amount >= 0),
  net_amount NUMERIC NOT NULL CHECK (net_amount >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, period_month, employer_type)
);

-- E2: Network flags (T19: never suspends branch operations)
CREATE TABLE IF NOT EXISTS network_flags (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  severity TEXT NOT NULL DEFAULT 'warning'
    CHECK (severity IN ('info', 'warning', 'critical')),
  category TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'resolved')),
  created_by UUID REFERENCES accounts(id) ON DELETE SET NULL,
  resolved_by UUID REFERENCES accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_network_flags_branch ON network_flags(branch_id, status);

-- E2: Branch licenses (T20: passing expiry alone changes no permissions)
CREATE TABLE IF NOT EXISTS branch_licenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
  license_no TEXT UNIQUE NOT NULL,
  issuer TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'expired', 'closed')),
  closed_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_branch_licenses_branch ON branch_licenses(branch_id, expires_at);

-- E3: Notices (global, branch, hq)
CREATE TABLE IF NOT EXISTS notices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope TEXT NOT NULL CHECK (scope IN ('global', 'branch', 'hq')),
  branch_id UUID REFERENCES branches(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  published_by UUID REFERENCES accounts(id) ON DELETE SET NULL,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notices_scope ON notices(scope, published_at DESC);

-- E3: Support tickets (T22: hq_only stays strictly outside branch search & access)
CREATE TABLE IF NOT EXISTS support_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  routing TEXT NOT NULL CHECK (routing IN ('hq_only', 'branch')),
  branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  assigned_to UUID REFERENCES accounts(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_routing ON support_tickets(routing, branch_id, created_at DESC);

-- E3: Support ticket attachments (T22: strictly inherits parent ticket routing scope)
CREATE TABLE IF NOT EXISTS ticket_attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id UUID NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  object_key TEXT NOT NULL,
  uploaded_by UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ticket_attachments_ticket ON ticket_attachments(ticket_id);

