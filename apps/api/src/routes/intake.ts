import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { pool } from "../db.js";
import { hasAnyRole, hasBranchRole, recordAuditEvent } from "../lib/rbac.js";
import { requireAuth } from "../middleware/auth.js";

export const intakeRouter = Router();
intakeRouter.use(requireAuth);

const INTAKE_BRANCH_ROLES = ["branch_manager", "counselor", "coordinator"] as const;
const FINANCE_BRANCH_ROLES = ["branch_manager", "branch_finance"] as const;

const convertInquirySchema = z.object({
  branchId: z.string().uuid().optional().nullable(),
  consentGiven: z.boolean().default(true),
  pipeline: z.string().trim().min(1).max(80).default("student"),
});

const leadTransferDecisionSchema = z.object({
  decision: z.enum(["accept", "reject"]),
  targetOwnerId: z.string().uuid().optional(),
});

const applyCourseSchema = z.object({
  courseId: z.string().uuid(),
  branchId: z.string().uuid(),
  crmLeadId: z.string().uuid().optional().nullable(),
  consentGiven: z.boolean(),
});

const seatHoldSchema = z.object({
  registrationId: z.string().uuid(),
  batchId: z.string().uuid(),
  expiresInMinutes: z.number().int().min(5).max(1440).default(60),
});

const placeAwaitingSchema = z.object({
  batchId: z.string().uuid(),
  requestKey: z.string().min(1).max(200),
});

const feeStatusSchema = z.object({
  status: z.enum(["unpaid", "partial", "paid", "waived", "refunded"]),
  note: z.string().trim().max(500).optional(),
});

const scheduleSchema = z.object({
  batchId: z.string().uuid(),
  room: z.string().trim().min(1).max(80),
  instructorId: z.string().uuid().optional().nullable(),
  dayOfWeek: z.number().int().min(0).max(6),
  startTime: z.string().regex(/^\d{2}:\d{2}$/, "Use HH:MM"),
  endTime: z.string().regex(/^\d{2}:\d{2}$/, "Use HH:MM"),
});

const transferSchema = z.object({
  enrollmentId: z.string().uuid(),
  targetBatchId: z.string().uuid(),
  reason: z.string().trim().min(2).max(500).optional(),
  emergencyBulk: z.boolean().optional().default(false),
});

const uuidSchema = z.string().uuid();

// C1 / T08: Convert inquiry into deduplicated CRM contact + lead
intakeRouter.post("/inquiries/:id/convert", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid inquiry id" });
    return;
  }
  const parsed = convertInquirySchema.safeParse(req.body ?? {});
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
    const allowed = parsed.data.branchId
      ? await hasBranchRole(client, actorId, parsed.data.branchId, INTAKE_BRANCH_ROLES)
      : await hasAnyRole(client, actorId, ["admin", "hq_admin", "hq_operations", "branch_manager", "counselor"]);
    if (!allowed) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const inqRes = await client.query<{
      id: string;
      full_name: string;
      phone: string;
      email: string | null;
      crm_lead_id: string | null;
    }>(
      `SELECT id, full_name, phone, email, crm_lead_id
       FROM inquiries
       WHERE id = $1
       FOR UPDATE`,
      [idParsed.data]
    );
    if (inqRes.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Inquiry not found" });
      return;
    }

    const inq = inqRes.rows[0];
    if (inq.crm_lead_id) {
      await client.query("COMMIT");
      res.json({ leadId: inq.crm_lead_id, deduplicated: true });
      return;
    }

    // Deduplicate contact by phone or email
    const existingContact = await client.query<{ id: string }>(
      `SELECT id FROM crm_contacts
       WHERE phone = $1 OR ($2::text IS NOT NULL AND email = $2)
       LIMIT 1`,
      [inq.phone, inq.email]
    );
    const contactId =
      existingContact.rowCount && existingContact.rowCount > 0
        ? existingContact.rows[0].id
        : (
            await client.query<{ id: string }>(
              `INSERT INTO crm_contacts (name, phone, email)
               VALUES ($1, $2, $3)
               RETURNING id`,
              [inq.full_name, inq.phone, inq.email]
            )
          ).rows[0].id;

    // T08: Repeat submission links one existing open lead for the same contact + pipeline
    const existingLead = await client.query<{ id: string }>(
      `SELECT id FROM crm_leads
       WHERE contact = $1 AND pipeline = $2 AND stage NOT IN ('closed', 'admitted')
       LIMIT 1`,
      [contactId, parsed.data.pipeline]
    );
    const deduplicated = Boolean(existingLead.rowCount && existingLead.rowCount > 0);
    const leadId = deduplicated
      ? existingLead.rows[0].id
      : (
          await client.query<{ id: string }>(
            `INSERT INTO crm_leads (contact, pipeline, stage, branch, source, owner_id)
             VALUES ($1, $2, 'new', $3, 'inquiry', $4)
             RETURNING id`,
            [contactId, parsed.data.pipeline, parsed.data.branchId ?? null, actorId]
          )
        ).rows[0].id;

    await client.query(
      `UPDATE inquiries
       SET crm_lead_id = $1,
           consent_given = $2,
           consent_at = CASE WHEN $2 THEN now() ELSE NULL END,
           assigned_to = $3,
           status = 'converted'
       WHERE id = $4`,
      [leadId, parsed.data.consentGiven, actorId, inq.id]
    );

    await recordAuditEvent(client, actorId, "intake.inquiry.converted", inq.id, {
      leadId,
      deduplicated,
    });
    await client.query("COMMIT");
    res.status(deduplicated ? 200 : 201).json({ leadId, contactId, deduplicated });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Convert inquiry error:", err);
    res.status(500).json({ error: "Failed to convert inquiry" });
  } finally {
    client.release();
  }
});

// T08: Rejected lead transfer retains prior owner
intakeRouter.post("/leads/:id/transfer-decision", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid lead id" });
    return;
  }
  const parsed = leadTransferDecisionSchema.safeParse(req.body);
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

  try {
    if (!(await hasAnyRole(pool, actorId, ["admin", "hq_admin", "branch_manager", "counselor"]))) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const leadRes = await pool.query<{ id: string; owner_id: string | null; pending_transfer_to: string | null }>(
      `SELECT id, owner_id, pending_transfer_to FROM crm_leads WHERE id = $1`,
      [idParsed.data]
    );
    if (leadRes.rowCount === 0) {
      res.status(404).json({ error: "Lead not found" });
      return;
    }
    const lead = leadRes.rows[0];
    if (parsed.data.decision === "reject") {
      const updated = await pool.query(
        `UPDATE crm_leads
         SET pending_transfer_to = NULL, version = version + 1
         WHERE id = $1
         RETURNING id, owner_id, pending_transfer_to, version`,
        [lead.id]
      );
      await recordAuditEvent(pool, actorId, "crm.lead_transfer.rejected", lead.id, {
        retainedOwnerId: lead.owner_id,
      });
      res.json({ lead: updated.rows[0], ownerRetained: true });
      return;
    }

    const newOwner = parsed.data.targetOwnerId ?? lead.pending_transfer_to;
    if (!newOwner) {
      res.status(400).json({ error: "targetOwnerId is required to accept transfer" });
      return;
    }
    const updated = await pool.query(
      `UPDATE crm_leads
       SET owner_id = $1, pending_transfer_to = NULL, version = version + 1
       WHERE id = $2
       RETURNING id, owner_id, pending_transfer_to, version`,
      [newOwner, lead.id]
    );
    await recordAuditEvent(pool, actorId, "crm.lead_transfer.accepted", lead.id, {
      newOwnerId: newOwner,
    });
    res.json({ lead: updated.rows[0], ownerRetained: false });
  } catch (err) {
    console.error("Lead transfer decision error:", err);
    res.status(500).json({ error: "Failed to process lead transfer decision" });
  }
});

// T09: Single active application per person + course across branches
intakeRouter.post("/applications", async (req, res) => {
  const parsed = applyCourseSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid input", details: parsed.error.flatten() });
    return;
  }
  if (!parsed.data.consentGiven) {
    res.status(400).json({ error: "Applicant consent is required" });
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
    const result = await pool.query(
      `INSERT INTO registrations (account_id, course_id, branch_id, crm_lead_id, consent_given, status)
       VALUES ($1, $2, $3, $4, true, 'pending')
       RETURNING id, account_id, course_id, branch_id, crm_lead_id, status, created_at`,
      [actorId, parsed.data.courseId, parsed.data.branchId, parsed.data.crmLeadId ?? null]
    );
    res.status(201).json({ registration: result.rows[0] });
  } catch (err) {
    const pgErr = err as { code?: string };
    if (pgErr.code === "23505") {
      res.status(409).json({
        error: "An active application already exists for this course across branches",
      });
      return;
    }
    console.error("Intake application error:", err);
    res.status(500).json({ error: "Failed to submit application" });
  }
});

// C3: Create a time-bound seat hold
intakeRouter.post("/seat-holds", async (req, res) => {
  const parsed = seatHoldSchema.safeParse(req.body);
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
    const batchRes = await client.query<{ id: string; branch_id: string; capacity: number; active: boolean }>(
      `SELECT id, branch_id, capacity, active FROM batches WHERE id = $1 FOR UPDATE`,
      [parsed.data.batchId]
    );
    if (batchRes.rowCount === 0 || !batchRes.rows[0].active) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Active batch not found" });
      return;
    }
    const batch = batchRes.rows[0];
    if (!(await hasBranchRole(client, actorId, batch.branch_id, INTAKE_BRANCH_ROLES))) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "Forbidden for this batch" });
      return;
    }
    const occupancyRes = await client.query<{ occupied: string }>(
      `SELECT (
         (SELECT COUNT(*) FROM placements WHERE batch_id = $1 AND active = true) +
         (SELECT COUNT(*) FROM seat_holds WHERE batch_id = $1 AND status = 'active' AND expires_at > now())
       )::text AS occupied`,
      [batch.id]
    );
    if (Number(occupancyRes.rows[0]?.occupied ?? 0) >= batch.capacity) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "No seats available to hold in this batch" });
      return;
    }
    const holdRes = await client.query(
      `INSERT INTO seat_holds (registration_id, batch_id, held_by, status, expires_at)
       VALUES ($1, $2, $3, 'active', now() + ($4 || ' minutes')::interval)
       RETURNING id, registration_id, batch_id, status, expires_at, created_at`,
      [parsed.data.registrationId, batch.id, actorId, String(parsed.data.expiresInMinutes)]
    );
    await recordAuditEvent(client, actorId, "intake.seat_hold.created", holdRes.rows[0].id, {
      batchId: batch.id,
      registrationId: parsed.data.registrationId,
    });
    await client.query("COMMIT");
    res.status(201).json({ hold: holdRes.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Seat hold error:", err);
    res.status(500).json({ error: "Failed to create seat hold" });
  } finally {
    client.release();
  }
});

// C2 / T10: Place an existing Awaiting Batch enrollment later, issuing/reusing ONE permanent student_number
intakeRouter.post("/enrollments/:id/place", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid enrollment id" });
    return;
  }
  const parsed = placeAwaitingSchema.safeParse(req.body);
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
    const batchRes = await client.query<{ id: string; branch_id: string; course_id: string; capacity: number; active: boolean }>(
      `SELECT id, branch_id, course_id, capacity, active FROM batches WHERE id = $1 FOR UPDATE`,
      [parsed.data.batchId]
    );
    if (batchRes.rowCount === 0 || !batchRes.rows[0].active) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Active batch not found" });
      return;
    }
    const batch = batchRes.rows[0];
    if (!(await hasBranchRole(client, actorId, batch.branch_id, INTAKE_BRANCH_ROLES))) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "Forbidden for this branch" });
      return;
    }

    const enrRes = await client.query<{ id: string; registration_id: string; account_id: string; course_id: string; student_number: string | null }>(
      `SELECT e.id, e.registration_id, r.account_id, e.course_id, a.student_number
       FROM enrollments e
       JOIN registrations r ON r.id = e.registration_id
       JOIN accounts a ON a.id = r.account_id
       WHERE e.id = $1
       FOR UPDATE OF e`,
      [idParsed.data]
    );
    if (enrRes.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Enrollment not found" });
      return;
    }
    const enr = enrRes.rows[0];
    if (enr.course_id !== batch.course_id) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "Batch course does not match enrollment course" });
      return;
    }

    const payloadHash = crypto
      .createHash("sha256")
      .update(`${enr.id}:${batch.id}`)
      .digest("hex");
    const existingLog = await client.query<{ id: string; payload_hash: string | null; batch_id: string | null }>(
      `SELECT id, payload_hash, batch_id FROM admission_log WHERE request_key = $1 LIMIT 1`,
      [parsed.data.requestKey]
    );
    if (existingLog.rowCount && existingLog.rowCount > 0) {
      if (existingLog.rows[0].payload_hash && existingLog.rows[0].payload_hash !== payloadHash) {
        await client.query("ROLLBACK");
        res.status(409).json({ error: "requestKey already used with a different payload" });
        return;
      }
      await client.query("COMMIT");
      res.json({
        enrollmentId: enr.id,
        batchId: existingLog.rows[0].batch_id,
        studentNumber: enr.student_number,
        idempotentReplay: true,
        newConversionCreated: false,
      });
      return;
    }

    const countRes = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM placements WHERE batch_id = $1 AND active = true`,
      [batch.id]
    );
    if (Number(countRes.rows[0]?.count ?? 0) >= batch.capacity) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "Batch is full" });
      return;
    }

    // Issue or reuse ONE permanent student number (T10)
    const studentNumber =
      enr.student_number ??
      `KSDF-STU-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    if (!enr.student_number) {
      await client.query(`UPDATE accounts SET student_number = $1 WHERE id = $2`, [
        studentNumber,
        enr.account_id,
      ]);
    }

    const placementRes = await client.query(
      `INSERT INTO placements (enrollment_id, batch_id, active)
       VALUES ($1, $2, true)
       RETURNING id, enrollment_id, batch_id, active, created_at`,
      [enr.id, batch.id]
    );

    await client.query(
      `INSERT INTO admission_log (actor, request_key, registration_id, batch_id, enrollment_id, payload_hash)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [actorId, parsed.data.requestKey, enr.registration_id, batch.id, enr.id, payloadHash]
    );
    await recordAuditEvent(client, actorId, "intake.enrollment.placed", enr.id, {
      batchId: batch.id,
      studentNumber,
      newConversionCreated: false,
    });
    await client.query("COMMIT");
    res.status(201).json({
      placement: placementRes.rows[0],
      studentNumber,
      newConversionCreated: false,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Place enrollment error:", err);
    res.status(500).json({ error: "Failed to place enrollment" });
  } finally {
    client.release();
  }
});

// C3 / T11: Append-only fee status history (no checkout/receipts/reminders/expense ledger)
intakeRouter.get("/enrollments/:id/fee-status", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid enrollment id" });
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
    const enrRes = await pool.query<{ branch_id: string }>(
      `SELECT branch_id FROM enrollments WHERE id = $1`,
      [idParsed.data]
    );
    if (enrRes.rowCount === 0) {
      res.status(404).json({ error: "Enrollment not found" });
      return;
    }
    if (!(await hasBranchRole(pool, actorId, enrRes.rows[0].branch_id, FINANCE_BRANCH_ROLES))) {
      res.status(403).json({ error: "Branch finance access required" });
      return;
    }
    const historyRes = await pool.query(
      `SELECT id, enrollment_id, status, note, recorded_by, recorded_at
       FROM fee_status_history
       WHERE enrollment_id = $1
       ORDER BY recorded_at DESC`,
      [idParsed.data]
    );
    res.json({ history: historyRes.rows });
  } catch (err) {
    console.error("Get fee history error:", err);
    res.status(500).json({ error: "Failed to load fee status history" });
  }
});

intakeRouter.post("/enrollments/:id/fee-status", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid enrollment id" });
    return;
  }
  const parsed = feeStatusSchema.safeParse(req.body);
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
  try {
    const enrRes = await pool.query<{ branch_id: string }>(
      `SELECT branch_id FROM enrollments WHERE id = $1`,
      [idParsed.data]
    );
    if (enrRes.rowCount === 0) {
      res.status(404).json({ error: "Enrollment not found" });
      return;
    }
    if (!(await hasBranchRole(pool, actorId, enrRes.rows[0].branch_id, FINANCE_BRANCH_ROLES))) {
      res.status(403).json({ error: "Branch finance access required" });
      return;
    }
    // Always INSERT (append-only) so prior status is preserved (T11)
    const insertRes = await pool.query(
      `INSERT INTO fee_status_history (enrollment_id, status, note, recorded_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id, enrollment_id, status, note, recorded_by, recorded_at`,
      [idParsed.data, parsed.data.status, parsed.data.note ?? null, actorId]
    );
    await recordAuditEvent(pool, actorId, "intake.fee_status.recorded", idParsed.data, {
      status: parsed.data.status,
    });
    res.status(201).json({ entry: insertRes.rows[0], preservedPriorHistory: true });
  } catch (err) {
    console.error("Record fee status error:", err);
    res.status(500).json({ error: "Failed to record fee status" });
  }
});

// C3 / T12: Batch scheduling with conflict detection leaving published schedule intact
intakeRouter.post("/schedules", async (req, res) => {
  const parsed = scheduleSchema.safeParse(req.body);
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
  if (d.endTime <= d.startTime) {
    res.status(400).json({ error: "endTime must be after startTime" });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const batchRes = await client.query<{ branch_id: string }>(
      `SELECT branch_id FROM batches WHERE id = $1`,
      [d.batchId]
    );
    if (batchRes.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Batch not found" });
      return;
    }
    if (!(await hasBranchRole(client, actorId, batchRes.rows[0].branch_id, ["branch_manager", "coordinator"]))) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "Coordinator access required" });
      return;
    }

    const conflictRes = await client.query(
      `SELECT id FROM batch_schedules
       WHERE day_of_week = $1
         AND status = 'published'
         AND batch_id <> $2
         AND start_time < $4
         AND end_time > $3
         AND (room = $5 OR ($6::uuid IS NOT NULL AND instructor_id = $6))
       LIMIT 1`,
      [d.dayOfWeek, d.batchId, d.startTime, d.endTime, d.room, d.instructorId ?? null]
    );
    if (conflictRes.rowCount && conflictRes.rowCount > 0) {
      await client.query("ROLLBACK");
      res.status(409).json({
        error: "Schedule conflict detected; published schedule left intact",
      });
      return;
    }

    const schedRes = await client.query(
      `INSERT INTO batch_schedules (batch_id, room, instructor_id, day_of_week, start_time, end_time, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'published')
       RETURNING id, batch_id, room, instructor_id, day_of_week, start_time, end_time, status, version, created_at`,
      [d.batchId, d.room, d.instructorId ?? null, d.dayOfWeek, d.startTime, d.endTime]
    );
    await recordAuditEvent(client, actorId, "intake.schedule.published", schedRes.rows[0].id);
    await client.query("COMMIT");
    res.status(201).json({ schedule: schedRes.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Schedule publish error:", err);
    res.status(500).json({ error: "Failed to publish schedule" });
  } finally {
    client.release();
  }
});

// C3 / T17: Atomic batch transfer (retains source placement if target allocation fails)
intakeRouter.post("/transfers", async (req, res) => {
  const parsed = transferSchema.safeParse(req.body);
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
    const enrRes = await client.query<{ id: string; branch_id: string; course_id: string }>(
      `SELECT id, branch_id, course_id FROM enrollments WHERE id = $1`,
      [parsed.data.enrollmentId]
    );
    if (enrRes.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Enrollment not found" });
      return;
    }
    const enr = enrRes.rows[0];

    const isHq = await hasAnyRole(client, actorId, ["admin", "hq_admin", "hq_operations"]);
    if (parsed.data.emergencyBulk && !isHq) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "Only HQ can initiate emergency bulk moves" });
      return;
    }

    const oldPlacementRes = await client.query<{ id: string; batch_id: string }>(
      `SELECT id, batch_id FROM placements WHERE enrollment_id = $1 AND active = true LIMIT 1 FOR UPDATE`,
      [enr.id]
    );
    const sourceBatchId = oldPlacementRes.rows[0]?.batch_id ?? null;

    // Lock batches in consistent ID order to prevent deadlocks
    const batchIds = [sourceBatchId, parsed.data.targetBatchId]
      .filter((x): x is string => Boolean(x))
      .sort();
    const batchesRes = await client.query<{ id: string; branch_id: string; course_id: string; capacity: number; active: boolean }>(
      `SELECT id, branch_id, course_id, capacity, active
       FROM batches
       WHERE id = ANY($1::uuid[])
       ORDER BY id ASC
       FOR UPDATE`,
      [batchIds]
    );
    const targetBatch = batchesRes.rows.find((b) => b.id === parsed.data.targetBatchId);
    if (!targetBatch || !targetBatch.active) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Target batch not found or inactive; source placement retained" });
      return;
    }

    if (!isHq && targetBatch.branch_id !== enr.branch_id) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "Cross-branch transfers require HQ approval" });
      return;
    }
    if (!(isHq || (await hasBranchRole(client, actorId, enr.branch_id, ["branch_manager", "coordinator"])))) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "Forbidden" });
      return;
    }

    const capRes = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM placements WHERE batch_id = $1 AND active = true`,
      [targetBatch.id]
    );
    if (Number(capRes.rows[0]?.count ?? 0) >= targetBatch.capacity) {
      await client.query("ROLLBACK");
      res.status(409).json({
        error: "Target batch is full; source placement retained",
        sourcePlacementRetained: true,
      });
      return;
    }

    if (oldPlacementRes.rows[0]) {
      await client.query(`UPDATE placements SET active = false WHERE id = $1`, [
        oldPlacementRes.rows[0].id,
      ]);
    }
    const newPlacementRes = await client.query(
      `INSERT INTO placements (enrollment_id, batch_id, active)
       VALUES ($1, $2, true)
       RETURNING id, enrollment_id, batch_id, active, created_at`,
      [enr.id, targetBatch.id]
    );
    const transferReqRes = await client.query(
      `INSERT INTO transfer_requests
         (enrollment_id, source_batch_id, target_batch_id, source_branch_id, target_branch_id, status, reason, emergency_bulk, requested_by, approved_by)
       VALUES ($1, $2, $3, $4, $5, 'completed', $6, $7, $8, $8)
       RETURNING id, status, emergency_bulk`,
      [
        enr.id,
        sourceBatchId,
        targetBatch.id,
        enr.branch_id,
        targetBatch.branch_id,
        parsed.data.reason ?? null,
        parsed.data.emergencyBulk,
        actorId,
      ]
    );

    await recordAuditEvent(client, actorId, "intake.transfer.completed", transferReqRes.rows[0].id, {
      enrollmentId: enr.id,
      sourceBatchId,
      targetBatchId: targetBatch.id,
      emergencyBulk: parsed.data.emergencyBulk,
    });
    await client.query("COMMIT");
    res.status(201).json({
      placement: newPlacementRes.rows[0],
      transfer: transferReqRes.rows[0],
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Transfer error:", err);
    res.status(500).json({ error: "Transfer failed; source placement retained" });
  } finally {
    client.release();
  }
});

