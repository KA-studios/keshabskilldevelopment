import { NextResponse } from "next/server";
import { QueryTypes } from "sequelize";
import { z } from "zod";
import { ALL_HQ_ROLES, requireHqRoles } from "@/server/auth/hqGuard";
import { getAuthUser } from "@/server/auth/session";
import { initModels } from "@/server/db/models";
import { getSequelize } from "@/server/db/sequelize";

export async function getHqDashboard(req: Request) {
  const guard = await requireHqRoles(req, ALL_HQ_ROLES);
  if (!guard.ok) return guard.response;

  const { Membership, Course, Branch } = initModels();
  const sequelize = getSequelize();

  const [memberships, courses, branches, recentAuditEvents, statsRows] =
    await Promise.all([
      Membership.findAll({
        where: { account_id: guard.user.id, active: true },
        attributes: ["role", "branch_id"],
        raw: true,
      }),
      Course.findAll({
        attributes: ["id", "slug", "title", "published"],
        order: [["title", "ASC"]],
        raw: true,
      }),
      Branch.findAll({
        attributes: ["id", "code", "name", "active", "admission_enabled"],
        order: [["name", "ASC"]],
        raw: true,
      }),
      sequelize
        .query(
          `SELECT ae.id, ae.action, ae.target, ae.target_ref, ae.metadata,
                  ae.at_time, a.email AS actor_email
           FROM audit_events ae
           LEFT JOIN accounts a ON a.id = ae.actor
           ORDER BY ae.at_time DESC
           LIMIT 25`,
          { type: QueryTypes.SELECT }
        )
        .catch(() => []),
      sequelize
        .query<{
          enrolled_students: number;
          open_leads: number;
          valid_certificates: number;
          total_audit_events: number;
        }>(
          `SELECT
             (SELECT COUNT(*)::int FROM enrollments) AS enrolled_students,
             (SELECT COUNT(*)::int FROM crm_leads WHERE stage <> 'closed') AS open_leads,
             (SELECT COUNT(*)::int FROM certificates WHERE status = 'valid') AS valid_certificates,
             (SELECT COUNT(*)::int FROM audit_events) AS total_audit_events`,
          { type: QueryTypes.SELECT }
        )
        .catch(() => [
          {
            enrolled_students: 0,
            open_leads: 0,
            valid_certificates: 0,
            total_audit_events: 0,
          },
        ]),
    ]);

  return NextResponse.json({
    user: guard.user,
    roles: guard.roles,
    memberships,
    courses,
    branches,
    recentAuditEvents,
    stats: statsRows[0] ?? {
      enrolled_students: 0,
      open_leads: 0,
      valid_certificates: 0,
      total_audit_events: 0,
    },
  });
}

export async function getHqAuditEvents(req: Request) {
  const guard = await requireHqRoles(req, ["hq_admin", "hq_auditor", "admin"]);
  if (!guard.ok) return guard.response;

  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
  const action = (url.searchParams.get("action") ?? "").trim();
  const limit = Math.min(
    Math.max(Number.parseInt(url.searchParams.get("limit") ?? "50", 10) || 50, 1),
    200
  );
  const offset = Math.max(
    Number.parseInt(url.searchParams.get("offset") ?? "0", 10) || 0,
    0
  );

  const sequelize = getSequelize();
  const events = await sequelize
    .query(
      `SELECT ae.id, ae.action, ae.target, ae.target_ref, ae.metadata,
              ae.at_time, a.email AS actor_email
       FROM audit_events ae
       LEFT JOIN accounts a ON a.id = ae.actor
       WHERE (:action = '' OR ae.action = :action)
         AND (
           :q = ''
           OR lower(ae.action) LIKE :qLike
           OR lower(COALESCE(a.email, '')) LIKE :qLike
           OR lower(COALESCE(ae.target_ref, '')) LIKE :qLike
         )
       ORDER BY ae.at_time DESC
       LIMIT :limit OFFSET :offset`,
      {
        type: QueryTypes.SELECT,
        replacements: { action, q, qLike: `%${q}%`, limit, offset },
      }
    )
    .catch(() => []);

  return NextResponse.json({ events, limit, offset });
}

export async function getBranchDashboard(req: Request) {
  const user = await getAuthUser(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sequelize = getSequelize();
  const { Branch } = initModels();
  const memberships = await sequelize.query<{
    role: string;
    branch_id: string | null;
  }>(
    `SELECT role, branch_id
     FROM memberships
     WHERE account_id = :accountId
       AND active = true
       AND (valid_from IS NULL OR valid_from <= now())
       AND (valid_until IS NULL OR valid_until >= now())`,
    { type: QueryTypes.SELECT, replacements: { accountId: user.id } }
  );

  const branchRoleSet = new Set([
    "branch_admin",
    "branch_manager",
    "counselor",
    "coordinator",
    "teacher",
    "instructor",
    "hq_admin",
    "admin",
  ]);
  const branchMemberships = memberships.filter(
    (m) =>
      branchRoleSet.has(m.role) &&
      (!user.branchId || m.branch_id === user.branchId)
  );
  if (branchMemberships.length === 0) {
    return NextResponse.json(
      { error: "Forbidden: branch staff access required." },
      { status: 403 }
    );
  }

  const isGlobal =
    !user.branchId &&
    branchMemberships.some((m) => ["hq_admin", "admin"].includes(m.role));
  const allowedBranchIds = branchMemberships
    .map((m) => m.branch_id)
    .filter((id): id is string => Boolean(id));

  if (!isGlobal && allowedBranchIds.length === 0) {
    return NextResponse.json(
      { error: "Forbidden: no active branch assignment found." },
      { status: 403 }
    );
  }

  const branches = isGlobal
    ? await Branch.findAll({
        attributes: ["id", "code", "name", "active", "admission_enabled"],
        order: [["name", "ASC"]],
        raw: true,
      })
    : await Branch.findAll({
        where: { id: allowedBranchIds },
        attributes: ["id", "code", "name", "active", "admission_enabled"],
        order: [["name", "ASC"]],
        raw: true,
      });

  const branchIdParam = new URL(req.url).searchParams.get("branchId");
  let requestedBranchId: string | undefined;
  if (branchIdParam !== null) {
    const parsedBranchId = z.string().uuid().safeParse(branchIdParam);
    if (!parsedBranchId.success) {
      return NextResponse.json(
        { error: "Provide a valid branchId." },
        { status: 400 }
      );
    }
    requestedBranchId = parsedBranchId.data;
  }
  const branchId = requestedBranchId ?? branches[0]?.id;
  if (!branchId) {
    return NextResponse.json({
      user,
      memberships,
      branches,
      batches: [],
      pendingRegistrations: [],
    });
  }
  if (!branches.some((branch) => branch.id === branchId)) {
    return NextResponse.json(
      { error: "Forbidden: branch access denied." },
      { status: 403 }
    );
  }

  const [batches, pendingRegistrations] = await Promise.all([
    sequelize.query(
      `SELECT b.id, b.branch_id, b.course_id, b.capacity, b.active, c.title AS course_title,
              CASE WHEN b.active THEN 'active' ELSE 'inactive' END AS status
       FROM batches b
       LEFT JOIN courses c ON c.id = b.course_id
       WHERE b.branch_id = :branchId
       ORDER BY b.created_at DESC
       LIMIT 50`,
      {
        type: QueryTypes.SELECT,
        replacements: { branchId },
      }
    ),
    sequelize.query(
      `SELECT r.id, r.reference_no, r.course_id, r.status, r.remarks,
              a.email AS student_email, a.full_name AS student_name,
              c.title AS course_title, b.name AS branch_name, r.branch_id
       FROM registrations r
       LEFT JOIN accounts a ON a.id = r.account_id
       LEFT JOIN courses c ON c.id = r.course_id
       LEFT JOIN branches b ON b.id = r.branch_id
       WHERE r.status = 'pending'
         AND r.branch_id = :branchId
       ORDER BY r.created_at DESC`,
      {
        type: QueryTypes.SELECT,
        replacements: { branchId },
      }
    ),
  ]);

  return NextResponse.json({
    user,
    memberships,
    branches,
    batches,
    pendingRegistrations,
  });
}

export async function getStudentDashboard(req: Request) {
  const user = await getAuthUser(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sequelize = getSequelize();
  try {
    const [registrations, enrollments, notices] = await Promise.all([
      sequelize.query(
        `SELECT r.id,
                c.title AS course_title,
                b.name AS branch_name,
                r.status,
                r.created_at
         FROM registrations r
         JOIN courses c ON c.id = r.course_id
         JOIN branches b ON b.id = r.branch_id
         WHERE r.account_id = $1
         ORDER BY r.created_at DESC`,
        { bind: [user.id], type: QueryTypes.SELECT }
      ),
      sequelize.query(
        `SELECT e.id,
                c.title AS course_title,
                b.name AS branch_name,
                p.batch_id,
                e.created_at AS enrolled_at
         FROM enrollments e
         JOIN registrations r ON r.id = e.registration_id
         JOIN courses c ON c.id = e.course_id
         JOIN branches b ON b.id = e.branch_id
         LEFT JOIN LATERAL (
           SELECT batch_id
           FROM placements
           WHERE enrollment_id = e.id AND active = true
           ORDER BY created_at DESC
           LIMIT 1
         ) p ON true
         WHERE r.account_id = $1
         ORDER BY e.created_at DESC`,
        { bind: [user.id], type: QueryTypes.SELECT }
      ),
      sequelize
        .query(
          `SELECT n.id, n.scope, n.title, n.body, n.published_at
           FROM notices n
           WHERE n.scope = 'global'
              OR (
                n.scope = 'branch'
                AND n.branch_id IN (
                  SELECT branch_id FROM registrations WHERE account_id = $1
                  UNION
                  SELECT e.branch_id
                  FROM enrollments e
                  JOIN registrations r ON r.id = e.registration_id
                  WHERE r.account_id = $1
                )
              )
           ORDER BY n.published_at DESC
           LIMIT 10`,
          { bind: [user.id], type: QueryTypes.SELECT }
        )
        .catch(() => []),
    ]);

    return NextResponse.json({
      user,
      registrations,
      enrollments,
      notices,
    });
  } catch (err) {
    console.error("Failed to fetch student dashboard:", err);
    return NextResponse.json(
      { error: "Unable to load student dashboard right now." },
      { status: 500 }
    );
  }
}
