import { Router } from "express";
import { z } from "zod";
import { pool } from "../db.js";
import {
  getActiveMemberships,
  hasAnyRole,
  recordAuditEvent,
} from "../lib/rbac.js";
import { requireAuth } from "../middleware/auth.js";

export const hrRouter = Router();
hrRouter.use(requireAuth);

const createLeaveSchema = z.object({
  employerType: z.enum(["hq", "branch"]),
  employerBranchId: z.string().uuid().optional().nullable(),
  leaveType: z.enum(["casual", "sick", "earned", "unpaid"]),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().max(500).optional(),
});

const exitSchema = z.object({
  employerType: z.enum(["hq", "branch"]),
  employerBranchId: z.string().uuid().optional().nullable(),
  handoverNotes: z.string().trim().max(2000).optional(),
});

const uuidSchema = z.string().uuid();

// T02: Employee sees ONLY their own payslips (and their duties list)
hrRouter.get("/payslips/me", async (req, res) => {
  const actorId = req.user?.id;
  if (!actorId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (!pool) {
    res.status(503).json({ error: "Database unavailable" });
    return;
  }
  try {
    const [memberships, payslipsRes] = await Promise.all([
      getActiveMemberships(pool, actorId),
      pool.query(
        `SELECT id, employer_type, employer_branch_id, period_month, gross_amount, net_amount, created_at
         FROM payslips
         WHERE account_id = $1
         ORDER BY period_month DESC`,
        [actorId]
      ),
    ]);
    res.json({
      duties: memberships.map((m) => ({ role: m.role, branchId: m.branch_id })),
      payslips: payslipsRes.rows,
    });
  } catch (err) {
    console.error("Own payslips error:", err);
    res.status(500).json({ error: "Failed to load payslips" });
  }
});

// T05: HQ sees NO branch payroll — strictly scoped to employing branch owner/manager
hrRouter.get("/payslips/branch/:branchId", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.branchId);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid branch id" });
    return;
  }
  const actorId = req.user?.id;
  if (!actorId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (!pool) {
    res.status(503).json({ error: "Database unavailable" });
    return;
  }
  try {
    const memberships = await getActiveMemberships(pool, actorId);
    const isBranchOwnerForTarget = memberships.some(
      (m) =>
        m.branch_id === idParsed.data &&
        (m.role === "branch_manager" || m.role === "branch_owner")
    );
    if (!isBranchOwnerForTarget) {
      res.status(403).json({
        error: "Branch payroll is isolated to the employing branch owner/manager; HQ access is denied",
      });
      return;
    }
    const result = await pool.query(
      `SELECT id, account_id, period_month, gross_amount, net_amount, created_at
       FROM payslips
       WHERE employer_type = 'branch' AND employer_branch_id = $1
       ORDER BY period_month DESC`,
      [idParsed.data]
    );
    res.json({ payslips: result.rows });
  } catch (err) {
    console.error("Branch payroll error:", err);
    res.status(500).json({ error: "Failed to load branch payroll" });
  }
});

// E1: Leave requests
hrRouter.post("/leave-requests", async (req, res) => {
  const parsed = createLeaveSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid input", details: parsed.error.flatten() });
    return;
  }
  const actorId = req.user?.id;
  if (!actorId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (!pool) {
    res.status(503).json({ error: "Database unavailable" });
    return;
  }
  const d = parsed.data;
  if (d.endDate < d.startDate) {
    res.status(400).json({ error: "endDate must be on or after startDate" });
    return;
  }
  try {
    const result = await pool.query(
      `INSERT INTO leave_requests
         (account_id, employer_type, employer_branch_id, leave_type, start_date, end_date, reason, status)
       VALUES ($1, $2, $3, $4, $5::date, $6::date, $7, 'pending')
       RETURNING id, employer_type, employer_branch_id, leave_type, start_date, end_date, status, created_at`,
      [
        actorId,
        d.employerType,
        d.employerType === "branch" ? d.employerBranchId ?? null : null,
        d.leaveType,
        d.startDate,
        d.endDate,
        d.reason ?? null,
      ]
    );
    await recordAuditEvent(pool, actorId, "hr.leave_requested", result.rows[0].id);
    res.status(201).json({ leaveRequest: result.rows[0] });
  } catch (err) {
    console.error("Create leave request error:", err);
    res.status(500).json({ error: "Failed to submit leave request" });
  }
});

// E1 / T18: Exit revokes login immediately; unfinished handover NEVER prolongs login
hrRouter.post("/employees/:id/exit", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid employee id" });
    return;
  }
  const parsed = exitSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid input", details: parsed.error.flatten() });
    return;
  }
  const actorId = req.user?.id;
  if (!actorId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  if (!pool) {
    res.status(503).json({ error: "Database unavailable" });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const allowed =
      parsed.data.employerType === "hq"
        ? await hasAnyRole(client, actorId, ["admin", "hq_admin", "hq_hr"])
        : parsed.data.employerBranchId
          ? (await getActiveMemberships(client, actorId)).some(
              (m) =>
                m.branch_id === parsed.data.employerBranchId &&
                (m.role === "branch_manager" || m.role === "branch_owner")
            )
          : false;

    if (!allowed) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "Employer HR authority required" });
      return;
    }

    const upd = await client.query(
      `UPDATE memberships
       SET active = false,
           status = 'exited',
           valid_until = now(),
           handover_notes = COALESCE($2, handover_notes)
       WHERE account_id = $1 AND role <> 'student' AND active = true
       RETURNING id, role, status, valid_until`,
      [idParsed.data, parsed.data.handoverNotes ?? null]
    );
    await client.query(
      `UPDATE auth_sessions SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL`,
      [idParsed.data]
    );
    await recordAuditEvent(client, actorId, "hr.employee.exited", idParsed.data, {
      handoverPending: Boolean(parsed.data.handoverNotes),
      loginRevokedImmediately: true,
    });
    await client.query("COMMIT");
    res.json({
      exitedMemberships: upd.rows,
      loginRevokedImmediately: true,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Employee exit error:", err);
    res.status(500).json({ error: "Failed to process employee exit" });
  } finally {
    client.release();
  }
});

