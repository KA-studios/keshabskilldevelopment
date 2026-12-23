import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { pool } from "../db.js";
import { hasAnyRole, recordAuditEvent } from "../lib/rbac.js";
import { requireAuth } from "../middleware/auth.js";

export const academicOpsRouter = Router();
academicOpsRouter.use(requireAuth);

const EXAM_PUBLISH_ROLES = ["admin", "hq_admin", "hq_exams"] as const;
const CREDENTIAL_ROLES = ["admin", "hq_admin", "hq_credentials"] as const;
const TEACHING_ROLES = ["admin", "hq_admin", "branch_manager", "instructor", "teacher"] as const;

const attendanceSchema = z.object({
  sessionId: z.string().uuid(),
  placementId: z.string().uuid(),
  status: z.enum(["present", "absent", "late", "excused"]),
  idempotencyKey: z.string().min(4).max(160),
  correctionReason: z.string().trim().max(500).optional(),
});

const topicLogSchema = z.object({
  sessionId: z.string().uuid(),
  moduleId: z.string().uuid(),
  notes: z.string().trim().max(1000).optional(),
});

const recordMarksSchema = z.object({
  examId: z.string().uuid(),
  enrollmentId: z.string().uuid(),
  attemptNo: z.number().int().min(1).default(1),
  isAbsent: z.boolean().default(false),
  marksObtained: z.number().min(0).optional().nullable(),
  passMarks: z.number().min(0).default(40),
  isMakeup: z.boolean().default(false),
  linkedAttemptId: z.string().uuid().optional().nullable(),
});

const createReviewSchema = z.object({
  examAttemptId: z.string().uuid(),
  reason: z.string().trim().min(4).max(1000),
});

const resolveReviewSchema = z.object({
  status: z.enum(["resolved", "rejected"]),
  resolutionNotes: z.string().trim().min(2).max(1000),
});

const issueCredentialSchema = z.object({
  enrollmentId: z.string().uuid(),
  awardType: z.string().trim().min(2).max(100),
  jobId: z.string().uuid().optional(),
});

const uuidSchema = z.string().uuid();

// D1 / T13: Replay-safe teacher attendance (same idempotencyKey counts once)
academicOpsRouter.post("/attendance", async (req, res) => {
  const parsed = attendanceSchema.safeParse(req.body);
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
    if (!(await hasAnyRole(pool, actorId, TEACHING_ROLES))) {
      res.status(403).json({ error: "Teaching access required" });
      return;
    }
    const d = parsed.data;
    const existing = await pool.query(
      `SELECT session, placement, status, idempotency_key, recorded_at
       FROM attendance
       WHERE idempotency_key = $1
       LIMIT 1`,
      [d.idempotencyKey]
    );
    if (existing.rowCount && existing.rowCount > 0) {
      res.status(200).json({ attendance: existing.rows[0], replayed: true });
      return;
    }

    const insertRes = await pool.query(
      `INSERT INTO attendance (session, placement, status, idempotency_key, correction_reason, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING session, placement, status, idempotency_key, recorded_at`,
      [d.sessionId, d.placementId, d.status, d.idempotencyKey, d.correctionReason ?? null, actorId]
    );
    await recordAuditEvent(pool, actorId, "academics.attendance.recorded", d.sessionId, {
      placementId: d.placementId,
      status: d.status,
    });
    res.status(201).json({ attendance: insertRes.rows[0], replayed: false });
  } catch (err) {
    const pgErr = err as { code?: string };
    if (pgErr.code === "23505") {
      res.status(200).json({ replayed: true, doubleCounted: false });
      return;
    }
    console.error("Attendance record error:", err);
    res.status(500).json({ error: "Failed to record attendance" });
  }
});

// D1 / T13: Repeat topic logs never double-count progress
academicOpsRouter.post("/progress", async (req, res) => {
  const parsed = topicLogSchema.safeParse(req.body);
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
    if (!(await hasAnyRole(pool, actorId, TEACHING_ROLES))) {
      res.status(403).json({ error: "Teaching access required" });
      return;
    }
    const d = parsed.data;
    const insertRes = await pool.query(
      `INSERT INTO topic_logs (session, module, notes, logged_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (session, module) DO NOTHING
       RETURNING id, session, module, notes, logged_at`,
      [d.sessionId, d.moduleId, d.notes ?? null, actorId]
    );
    if (insertRes.rowCount === 0) {
      res.status(200).json({ duplicateIgnored: true, doubleCounted: false });
      return;
    }
    await recordAuditEvent(pool, actorId, "academics.topic_logged", insertRes.rows[0].id);
    res.status(201).json({ topicLog: insertRes.rows[0], duplicateIgnored: false });
  } catch (err) {
    console.error("Topic log error:", err);
    res.status(500).json({ error: "Failed to log topic progress" });
  }
});

// D2 / T14: Record external marks keeping absence strictly distinct from zero
academicOpsRouter.post("/marks", async (req, res) => {
  const parsed = recordMarksSchema.safeParse(req.body);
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
  if (d.isAbsent && d.marksObtained !== null && d.marksObtained !== undefined) {
    res.status(400).json({ error: "Absent attempt must not record numeric marks" });
    return;
  }
  if (!d.isAbsent && (d.marksObtained === null || d.marksObtained === undefined)) {
    res.status(400).json({ error: "Present attempt requires marksObtained" });
    return;
  }

  try {
    if (!(await hasAnyRole(pool, actorId, EXAM_PUBLISH_ROLES))) {
      res.status(403).json({ error: "HQ exams authority required" });
      return;
    }
    const outcome = d.isAbsent
      ? "absent"
      : (d.marksObtained as number) >= d.passMarks
        ? "pass"
        : "fail";

    const result = await pool.query(
      `INSERT INTO exam_attempts
         (exam, enrollment, attempt_no, status, marks_obtained, is_absent, is_makeup, linked_attempt_id, result_outcome)
       VALUES ($1, $2, $3, 'draft', $4, $5, $6, $7, $8)
       RETURNING id, exam, enrollment, attempt_no, status, marks_obtained, is_absent, is_makeup, linked_attempt_id, result_outcome`,
      [
        d.examId,
        d.enrollmentId,
        d.attemptNo,
        d.isAbsent ? null : d.marksObtained,
        d.isAbsent,
        d.isMakeup,
        d.linkedAttemptId ?? null,
        outcome,
      ]
    );
    await recordAuditEvent(pool, actorId, "academics.marks.recorded", result.rows[0].id, {
      isAbsent: d.isAbsent,
      outcome,
      isMakeup: d.isMakeup,
    });
    res.status(201).json({ attempt: result.rows[0] });
  } catch (err) {
    console.error("Record marks error:", err);
    res.status(500).json({ error: "Failed to record marks" });
  }
});

// D2 / T01 & T15: Strictly HQ exams publishes results; pass queues one review & outbox notice
academicOpsRouter.post("/results/:id/publish", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid attempt id" });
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
    // T01: Technical/developer roles cannot publish results
    if (!(await hasAnyRole(client, actorId, EXAM_PUBLISH_ROLES))) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "HQ exams authority required to publish results" });
      return;
    }

    const updated = await client.query<{ id: string; enrollment: string; result_outcome: string; status: string }>(
      `UPDATE exam_attempts
       SET status = 'published'
       WHERE id = $1
       RETURNING id, enrollment, result_outcome, status`,
      [idParsed.data]
    );
    if (updated.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Exam attempt not found" });
      return;
    }

    const row = updated.rows[0];
    let reviewQueued = false;
    if (row.result_outcome === "pass") {
      await client.query(
        `INSERT INTO outbox (kind, enrollment)
         VALUES ('result.published.pass', $1)`,
        [row.enrollment]
      );
      await client.query(
        `INSERT INTO credential_jobs (enrollment_id, award_type, status, requested_by)
         VALUES ($1, 'Completion', 'queued', $2)`,
        [row.enrollment, actorId]
      );
      reviewQueued = true;
    }

    await recordAuditEvent(client, actorId, "academics.result.published", row.id, {
      outcome: row.result_outcome,
      reviewQueued,
    });
    await client.query("COMMIT");
    res.json({ result: row, noticeSent: row.result_outcome === "pass", credentialReviewQueued: reviewQueued });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Publish result error:", err);
    res.status(500).json({ error: "Failed to publish result" });
  } finally {
    client.release();
  }
});

// D2 / T16: Open & resolve re-evaluation reviews
academicOpsRouter.post("/reviews", async (req, res) => {
  const parsed = createReviewSchema.safeParse(req.body);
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
    const result = await pool.query(
      `INSERT INTO result_reviews (exam_attempt_id, requested_by, reason, status)
       VALUES ($1, $2, $3, 'open')
       RETURNING id, exam_attempt_id, reason, status, created_at`,
      [parsed.data.examAttemptId, actorId, parsed.data.reason]
    );
    await recordAuditEvent(pool, actorId, "academics.review.opened", result.rows[0].id, {
      examAttemptId: parsed.data.examAttemptId,
    });
    res.status(201).json({ review: result.rows[0] });
  } catch (err) {
    console.error("Open review error:", err);
    res.status(500).json({ error: "Failed to open result review" });
  }
});

academicOpsRouter.post("/reviews/:id/resolve", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid review id" });
    return;
  }
  const parsed = resolveReviewSchema.safeParse(req.body);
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
    if (!(await hasAnyRole(pool, actorId, EXAM_PUBLISH_ROLES))) {
      res.status(403).json({ error: "HQ exams authority required" });
      return;
    }
    const result = await pool.query(
      `UPDATE result_reviews
       SET status = $1, resolution_notes = $2, resolved_by = $3, resolved_at = now()
       WHERE id = $4
       RETURNING id, exam_attempt_id, status, resolution_notes, resolved_at`,
      [parsed.data.status, parsed.data.resolutionNotes, actorId, idParsed.data]
    );
    if (result.rowCount === 0) {
      res.status(404).json({ error: "Review not found" });
      return;
    }
    await recordAuditEvent(pool, actorId, "academics.review.resolved", idParsed.data, {
      status: parsed.data.status,
    });
    res.json({ review: result.rows[0] });
  } catch (err) {
    console.error("Resolve review error:", err);
    res.status(500).json({ error: "Failed to resolve review" });
  }
});

// D3 / T16: Open re-evaluation blocks credential issuance even after a job is queued
academicOpsRouter.post("/credentials/issue", async (req, res) => {
  const parsed = issueCredentialSchema.safeParse(req.body);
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
    if (!(await hasAnyRole(client, actorId, CREDENTIAL_ROLES))) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "HQ credentials authority required" });
      return;
    }

    const openReviews = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM result_reviews rr
       JOIN exam_attempts ea ON ea.id = rr.exam_attempt_id
       WHERE ea.enrollment = $1 AND rr.status = 'open'`,
      [parsed.data.enrollmentId]
    );
    if (Number(openReviews.rows[0]?.count ?? 0) > 0) {
      if (parsed.data.jobId) {
        await client.query(
          `UPDATE credential_jobs SET status = 'blocked_review', updated_at = now() WHERE id = $1`,
          [parsed.data.jobId]
        );
      }
      await recordAuditEvent(client, actorId, "credentials.issuance.blocked_review", parsed.data.enrollmentId);
      await client.query("COMMIT");
      res.status(409).json({
        error: "Open re-evaluation review blocks certificate issuance",
        blockedByReview: true,
      });
      return;
    }

    const verificationCode = `KSDF-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
    const digest = crypto
      .createHash("sha256")
      .update(`${parsed.data.enrollmentId}:${parsed.data.awardType}:${verificationCode}`)
      .digest("hex");

    const certRes = await client.query(
      `INSERT INTO certificates (enrollment, award_type, verification_code, status, digest, issued_by)
       VALUES ($1, $2, $3, 'valid', $4, $5)
       RETURNING id, enrollment, award_type, verification_code, status, digest, issued_at`,
      [parsed.data.enrollmentId, parsed.data.awardType, verificationCode, digest, actorId]
    );
    if (parsed.data.jobId) {
      await client.query(
        `UPDATE credential_jobs SET status = 'issued', certificate_id = $1, updated_at = now() WHERE id = $2`,
        [certRes.rows[0].id, parsed.data.jobId]
      );
    }
    await recordAuditEvent(client, actorId, "credentials.issued", certRes.rows[0].id, {
      verificationCode,
      digest,
    });
    await client.query("COMMIT");
    res.status(201).json({ certificate: certRes.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    const pgErr = err as { code?: string };
    if (pgErr.code === "23505") {
      res.status(409).json({ error: "A valid certificate already exists for this enrollment and award type" });
      return;
    }
    console.error("Guarded credential issuance error:", err);
    res.status(500).json({ error: "Failed to issue certificate" });
  } finally {
    client.release();
  }
});

