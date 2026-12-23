import type { Pool, PoolClient } from "pg";

export interface ActiveMembership {
  id: string;
  role: string;
  branch_id: string | null;
  active: boolean;
  status?: string;
  employer_type?: string;
  employer_branch_id?: string | null;
}

type Queryable = Pick<Pool | PoolClient, "query">;

export const HQ_ROLES = [
  "admin",
  "hq_admin",
  "hq_academics",
  "hq_academic",
  "hq_credentials",
  "hq_exams",
  "hq_hr",
  "hq_workforce",
  "hq_operations",
  "hq_partner_reviewer",
  "hq_cms",
  "hq_editor",
  "hq_auditor",
] as const;

export async function getActiveMemberships(
  db: Queryable,
  accountId: string
): Promise<ActiveMembership[]> {
  const res = await db.query<ActiveMembership>(
    `SELECT id, role, branch_id, active, status, employer_type, employer_branch_id
     FROM memberships
     WHERE account_id = $1
       AND active = true
       AND status = 'active'
       AND valid_from <= now()
       AND (valid_until IS NULL OR valid_until > now())`,
    [accountId]
  );
  return res.rows;
}

export async function hasAnyRole(
  db: Queryable,
  accountId: string,
  allowedRoles: readonly string[]
): Promise<boolean> {
  const memberships = await getActiveMemberships(db, accountId);
  return memberships.some((m) => allowedRoles.includes(m.role));
}

export async function hasBranchRole(
  db: Queryable,
  accountId: string,
  branchId: string,
  branchRoles: readonly string[],
  hqOverrideRoles: readonly string[] = ["admin", "hq_admin", "hq_operations"]
): Promise<boolean> {
  const memberships = await getActiveMemberships(db, accountId);
  return memberships.some(
    (m) =>
      hqOverrideRoles.includes(m.role) ||
      (branchRoles.includes(m.role) && m.branch_id === branchId)
  );
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function recordAuditEvent(
  db: Queryable,
  actorId: string,
  action: string,
  target: string,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  const targetUuid = UUID_REGEX.test(target) ? target : null;
  await db.query(
    `INSERT INTO audit_events (actor, action, target, target_ref, metadata)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [actorId, action, targetUuid, target, JSON.stringify(metadata)]
  );
}

