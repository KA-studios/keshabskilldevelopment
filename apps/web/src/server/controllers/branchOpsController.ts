import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { QueryTypes } from "sequelize";
import { z } from "zod";
import { writeAuditEvent } from "@/server/auth/hqGuard";
import { getAuthUser } from "@/server/auth/session";
import { getSequelize } from "@/server/db/sequelize";

const uuidSchema = z.string().uuid();

const createBatchSchema = z.object({
  branchId: z.string().uuid(),
  courseId: z.string().uuid(),
  capacity: z.number().int().min(1).max(200),
});

const attendanceEntrySchema = z.object({
  placementId: z.string().uuid(),
  status: z.enum(["present", "absent", "late", "excused"]),
  correctionReason: z.string().trim().max(300).optional(),
});

const saveAttendanceSchema = z.object({
  batchId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD."),
  startTime: z.string().trim().max(16).optional(),
  endTime: z.string().trim().max(16).optional(),
  room: z.string().trim().max(80).optional(),
  sessionStatus: z
    .enum(["scheduled", "rescheduled", "cancelled", "completed"])
    .optional()
    .default("completed"),
  statusNote: z.string().trim().max(300).optional(),
  records: z.array(attendanceEntrySchema).max(300).default([]),
});

const updateRegistrationSchema = z.object({
  status: z.enum(["pending", "waitlisted", "approved", "rejected"]),
  remarks: z.string().trim().max(500).optional(),
});

const BRANCH_MANAGE_ROLES = new Set([
  "branch_admin",
  "branch_manager",
  "coordinator",
  "hq_admin",
  "admin",
]);
const CLASSROOM_ROLES = new Set([
  "branch_admin",
  "branch_manager",
  "coordinator",
  "teacher",
  "instructor",
  "hq_admin",
  "admin",
]);
const ADMISSIONS_ROLES = new Set([
  "branch_admin",
  "branch_manager",
  "counselor",
  "hq_admin",
  "admin",
]);

async function getScopedBranchAccess(
  req: Request,
  allowedRoles: Set<string>
): Promise<
  | {
      ok: true;
      userId: string;
      isGlobal: boolean;
      branchIds: string[];
    }
  | { ok: false; response: NextResponse }
> {
  const user = await getAuthUser(req);
  if (!user) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  const sequelize = getSequelize();
  const rows = await sequelize.query<{ role: string; branch_id: string | null }>(
    `SELECT role, branch_id
     FROM memberships
     WHERE account_id = $1
       AND active = true
       AND (valid_from IS NULL OR valid_from <= now())
       AND (valid_until IS NULL OR valid_until >= now())`,
    { bind: [user.id], type: QueryTypes.SELECT }
  );

  const scopedRows = user.branchId
    ? rows.filter((r) => r.branch_id === user.branchId)
    : rows;
  const matching = scopedRows.filter((r) => allowedRoles.has(r.role));
  if (matching.length === 0) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    };
  }

  const isGlobal =
    !user.branchId &&
    matching.some((r) => ["hq_admin", "admin"].includes(r.role));
  const branchIds = matching
    .map((r) => r.branch_id)
    .filter((id): id is string => Boolean(id));

  return { ok: true, userId: user.id, isGlobal, branchIds };
}

function canAccessBranch(
  access: { isGlobal: boolean; branchIds: string[] },
  branchId: string
): boolean {
  return access.isGlobal || access.branchIds.includes(branchId);
}

export async function createBranchBatch(req: Request) {
  const access = await getScopedBranchAccess(req, BRANCH_MANAGE_ROLES);
  if (!access.ok) return access.response;

  const body = await req.json().catch(() => null);
  const parsed = createBatchSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Provide valid branch, course, and capacity (1-200)." },
      { status: 400 }
    );
  }

  const { branchId, courseId, capacity } = parsed.data;
  if (!canAccessBranch(access, branchId)) {
    return NextResponse.json(
      { error: "Forbidden: branch access denied." },
      { status: 403 }
    );
  }

  const sequelize = getSequelize();
  try {
    const courseRows = await sequelize.query<{ id: string }>(
      `SELECT id FROM courses WHERE id = $1 AND published = true LIMIT 1`,
      { bind: [courseId], type: QueryTypes.SELECT }
    );
    if (courseRows.length === 0) {
      return NextResponse.json(
        { error: "Course not found or not published." },
        { status: 404 }
      );
    }

    const branchRows = await sequelize.query<{ id: string }>(
      `SELECT id FROM branches WHERE id = $1 AND active = true LIMIT 1`,
      { bind: [branchId], type: QueryTypes.SELECT }
    );
    if (branchRows.length === 0) {
      return NextResponse.json(
        { error: "Branch not found or inactive." },
        { status: 404 }
      );
    }

    const [batch] = await sequelize.query<{
      id: string;
      branch_id: string;
      course_id: string;
      capacity: number;
      active: boolean;
      created_at: string;
    }>(
      `INSERT INTO batches (branch_id, course_id, capacity, active)
       VALUES ($1, $2, $3, true)
       RETURNING id, branch_id, course_id, capacity, active, created_at`,
      { bind: [branchId, courseId, capacity], type: QueryTypes.SELECT }
    );

    await writeAuditEvent({
      actor: access.userId,
      action: "branch.batch.created",
      target: batch.id,
      metadata: { branchId, courseId, capacity },
    });

    return NextResponse.json({ batch }, { status: 201 });
  } catch (err) {
    console.error("Create branch batch error:", err);
    return NextResponse.json(
      { error: "Unable to create batch right now." },
      { status: 500 }
    );
  }
}

export async function listBatchStudents(req: Request, batchId: string) {
  const access = await getScopedBranchAccess(req, CLASSROOM_ROLES);
  if (!access.ok) return access.response;

  if (!uuidSchema.safeParse(batchId).success) {
    return NextResponse.json({ error: "Invalid batch ID." }, { status: 400 });
  }

  const sequelize = getSequelize();
  try {
    const batches = await sequelize.query<{ id: string; branch_id: string }>(
      `SELECT id, branch_id FROM batches WHERE id = $1 LIMIT 1`,
      { bind: [batchId], type: QueryTypes.SELECT }
    );
    if (batches.length === 0) {
      return NextResponse.json({ error: "Batch not found." }, { status: 404 });
    }
    if (!canAccessBranch(access, batches[0].branch_id)) {
      return NextResponse.json(
        { error: "Forbidden: branch access denied." },
        { status: 403 }
      );
    }

    const students = await sequelize.query(
      `SELECT p.id AS placement_id,
              e.id AS enrollment_id,
              a.id AS account_id,
              a.student_number,
              a.full_name,
              a.email
       FROM placements p
       JOIN enrollments e ON e.id = p.enrollment_id
       JOIN registrations r ON r.id = e.registration_id
       JOIN accounts a ON a.id = r.account_id
       WHERE p.batch_id = $1
         AND p.active = true
       ORDER BY COALESCE(a.full_name, a.email) ASC`,
      { bind: [batchId], type: QueryTypes.SELECT }
    );

    return NextResponse.json({ students });
  } catch (err) {
    console.error("List batch students error:", err);
    return NextResponse.json(
      { error: "Unable to load batch students right now." },
      { status: 500 }
    );
  }
}

export async function saveBranchAttendance(req: Request) {
  const access = await getScopedBranchAccess(req, CLASSROOM_ROLES);
  if (!access.ok) return access.response;

  const body = await req.json().catch(() => null);
  const parsed = saveAttendanceSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Provide a valid batch, date, and attendance records." },
      { status: 400 }
    );
  }

  const {
    batchId,
    date,
    startTime,
    endTime,
    room,
    sessionStatus,
    statusNote,
    records,
  } = parsed.data;

  const sequelize = getSequelize();
  try {
    const outcome = await sequelize.transaction(async (t) => {
      const batches = await sequelize.query<{
        id: string;
        branch_id: string;
        course_title: string;
      }>(
        `SELECT b.id, b.branch_id, c.title AS course_title
         FROM batches b
         JOIN courses c ON c.id = b.course_id
         WHERE b.id = $1
         LIMIT 1`,
        { bind: [batchId], type: QueryTypes.SELECT, transaction: t }
      );
      if (batches.length === 0) return { kind: "not_found" as const };
      if (!canAccessBranch(access, batches[0].branch_id)) {
        return { kind: "forbidden" as const };
      }

      // Reuse existing session for (batch_id, session_date) if present so updates/corrections stay authoritative
      const existingSessions = await sequelize.query<{ id: string }>(
        `SELECT id
         FROM class_sessions
         WHERE batch_id = $1 AND session_date = $2::date
         ORDER BY created_at DESC
         LIMIT 1`,
        { bind: [batchId, date], type: QueryTypes.SELECT, transaction: t }
      );

      let sessionId: string;
      if (existingSessions.length > 0) {
        sessionId = existingSessions[0].id;
        await sequelize.query(
          `UPDATE class_sessions
           SET status = $1,
               start_time = COALESCE($2, start_time),
               end_time = COALESCE($3, end_time),
               room = COALESCE($4, room),
               status_note = COALESCE($5, status_note),
               trainer_id = $6,
               version = version + 1
           WHERE id = $7`,
          {
            bind: [
              sessionStatus,
              startTime || null,
              endTime || null,
              room || null,
              statusNote || null,
              access.userId,
              sessionId,
            ],
            transaction: t,
          }
        );
      } else {
        const [inserted] = await sequelize.query<{ id: string }>(
          `INSERT INTO class_sessions (slot, batch_id, session_date, start_time, end_time, room, trainer_id, status, status_note)
           VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9)
           RETURNING id`,
          {
            bind: [
              crypto.randomUUID(),
              batchId,
              date,
              startTime || null,
              endTime || null,
              room || null,
              access.userId,
              sessionStatus,
              statusNote || null,
            ],
            type: QueryTypes.SELECT,
            transaction: t,
          }
        );
        sessionId = inserted.id;
      }

      let recordedCount = 0;
      if (sessionStatus !== "cancelled" && records.length > 0) {
        // Verify every placement belongs to this batch before saving
        const placementIds = records.map((r) => r.placementId);
        const validPlacements = await sequelize.query<{ id: string }>(
          `SELECT id FROM placements
           WHERE batch_id = $1 AND active = true AND id = ANY($2::uuid[])`,
          {
            bind: [batchId, placementIds],
            type: QueryTypes.SELECT,
            transaction: t,
          }
        );
        const validSet = new Set(validPlacements.map((p) => p.id));

        for (const rec of records) {
          if (!validSet.has(rec.placementId)) continue;
          await sequelize.query(
            `INSERT INTO attendance (session, placement, status, correction_reason, recorded_by, recorded_at)
             VALUES ($1, $2, $3, $4, $5, now())
             ON CONFLICT (session, placement)
             DO UPDATE SET
               status = EXCLUDED.status,
               correction_reason = COALESCE(EXCLUDED.correction_reason, attendance.correction_reason),
               recorded_by = EXCLUDED.recorded_by,
               recorded_at = now()`,
            {
              bind: [
                sessionId,
                rec.placementId,
                rec.status,
                rec.correctionReason || null,
                access.userId,
              ],
              transaction: t,
            }
          );
          recordedCount += 1;
        }
      }

      if (sessionStatus === "cancelled" || sessionStatus === "rescheduled") {
        await sequelize.query(
          `INSERT INTO notifications (batch_id, category, title, body, link_tab)
           VALUES ($1, 'schedule', $2, $3, 'schedule')`,
          {
            bind: [
              batchId,
              `Class ${sessionStatus}: ${batches[0].course_title} (${date})`,
              statusNote || `Your ${date} session has been marked ${sessionStatus}.`,
            ],
            transaction: t,
          }
        );
      }

      await writeAuditEvent({
        actor: access.userId,
        action: "branch.attendance.saved",
        target: sessionId,
        metadata: { batchId, date, sessionStatus, recordedCount },
        transaction: t,
      });

      return { kind: "ok" as const, sessionId, recordedCount, sessionStatus };
    });

    if (outcome.kind === "not_found") {
      return NextResponse.json({ error: "Batch not found." }, { status: 404 });
    }
    if (outcome.kind === "forbidden") {
      return NextResponse.json(
        { error: "Forbidden: branch access denied." },
        { status: 403 }
      );
    }

    return NextResponse.json({
      ok: true,
      sessionId: outcome.sessionId,
      sessionStatus: outcome.sessionStatus,
      recordedCount: outcome.recordedCount,
    });
  } catch (err) {
    console.error("Save branch attendance error:", err);
    return NextResponse.json(
      { error: "Unable to save attendance right now." },
      { status: 500 }
    );
  }
}

export async function listBranchCourses(req: Request) {
  const access = await getScopedBranchAccess(req, CLASSROOM_ROLES);
  if (!access.ok) return access.response;

  const url = new URL(req.url);
  const requestedBranchId = url.searchParams.get("branchId") ?? "";
  if (requestedBranchId && !uuidSchema.safeParse(requestedBranchId).success) {
    return NextResponse.json({ error: "Invalid branch ID." }, { status: 400 });
  }
  if (requestedBranchId && !canAccessBranch(access, requestedBranchId)) {
    return NextResponse.json(
      { error: "Forbidden: branch access denied." },
      { status: 403 }
    );
  }

  const targetBranchIds = requestedBranchId
    ? [requestedBranchId]
    : access.branchIds;

  const sequelize = getSequelize();
  try {
    const branchClause =
      access.isGlobal && !requestedBranchId
        ? ""
        : targetBranchIds.length > 0
          ? "AND bc.branch_id = ANY($1::uuid[])"
          : "AND false";
    const enrBranchClause =
      access.isGlobal && !requestedBranchId
        ? ""
        : targetBranchIds.length > 0
          ? "AND e.branch_id = ANY($1::uuid[])"
          : "AND false";
    const params =
      access.isGlobal && !requestedBranchId ? [] : [targetBranchIds];

    const courses = await sequelize.query(
      `SELECT c.id,
              c.slug,
              c.title,
              c.description,
              COALESCE(
                (SELECT json_agg(m.title ORDER BY m.position ASC)
                 FROM curriculum_versions cv
                 JOIN modules m ON m.edition = cv.id
                 WHERE cv.course = c.id
                   AND cv.id = (
                     SELECT id FROM curriculum_versions
                     WHERE course = c.id
                     ORDER BY published_at DESC NULLS LAST, edition DESC
                     LIMIT 1
                   )),
                '[]'::json
              ) AS modules,
              (SELECT COUNT(*)::int FROM enrollments e WHERE e.course_id = c.id ${enrBranchClause}) AS enrolled_count,
              COALESCE(
                (SELECT json_agg(COALESCE(a.full_name, a.email) ORDER BY e.created_at DESC)
                 FROM (
                   SELECT e.id, e.registration_id, e.created_at
                   FROM enrollments e
                   WHERE e.course_id = c.id ${enrBranchClause}
                   ORDER BY e.created_at DESC
                   LIMIT 20
                 ) e
                 JOIN registrations r ON r.id = e.registration_id
                 JOIN accounts a ON a.id = r.account_id),
                '[]'::json
              ) AS students
       FROM courses c
       WHERE c.published = true
         AND EXISTS (
           SELECT 1
           FROM branch_courses bc
           WHERE bc.course_id = c.id
             AND bc.active = true
             ${branchClause}
         )
       ORDER BY c.title ASC`,
      { bind: params, type: QueryTypes.SELECT }
    );

    return NextResponse.json({ courses });
  } catch (err) {
    console.error("List branch courses error:", err);
    return NextResponse.json(
      { error: "Unable to load branch courses right now." },
      { status: 500 }
    );
  }
}

export async function updateBranchRegistration(req: Request, id: string) {
  const access = await getScopedBranchAccess(req, ADMISSIONS_ROLES);
  if (!access.ok) return access.response;

  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json(
      { error: "Invalid registration ID." },
      { status: 400 }
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = updateRegistrationSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Provide a valid registration status and optional remarks." },
      { status: 400 }
    );
  }

  const sequelize = getSequelize();
  try {
    const outcome = await sequelize.transaction(async (t) => {
      const rows = await sequelize.query<{
        id: string;
        account_id: string;
        branch_id: string;
        status: string;
        reference_no: string | null;
        course_title: string;
      }>(
        `SELECT r.id, r.account_id, r.branch_id, r.status, r.reference_no, c.title AS course_title
         FROM registrations r
         JOIN courses c ON c.id = r.course_id
         WHERE r.id = $1
         FOR UPDATE`,
        { bind: [id], type: QueryTypes.SELECT, transaction: t }
      );
      if (rows.length === 0) return { kind: "not_found" as const };
      const reg = rows[0];
      if (!canAccessBranch(access, reg.branch_id)) {
        return { kind: "forbidden" as const };
      }
      if (reg.status === "admitted" || reg.status === "withdrawn") {
        return { kind: "locked" as const, status: reg.status };
      }

      await sequelize.query(
        `UPDATE registrations
         SET status = $1,
             remarks = COALESCE($2, remarks),
             updated_at = now()
         WHERE id = $3`,
        {
          bind: [parsed.data.status, parsed.data.remarks ?? null, id],
          transaction: t,
        }
      );

      await sequelize.query(
        `INSERT INTO notifications (account_id, category, title, body, link_tab)
         VALUES ($1, 'application', $2, $3, 'applications')`,
        {
          bind: [
            reg.account_id,
            `Application ${parsed.data.status}: ${reg.course_title}`,
            parsed.data.remarks
              ? `${parsed.data.remarks} (Ref: ${reg.reference_no ?? id.slice(0, 8)})`
              : `Your application status is now ${parsed.data.status}.`,
          ],
          transaction: t,
        }
      );

      await writeAuditEvent({
        actor: access.userId,
        action: "branch.registration.updated",
        target: id,
        targetRef: reg.reference_no,
        metadata: { status: parsed.data.status, previousStatus: reg.status },
        transaction: t,
      });

      return { kind: "ok" as const };
    });

    if (outcome.kind === "not_found") {
      return NextResponse.json(
        { error: "Registration not found." },
        { status: 404 }
      );
    }
    if (outcome.kind === "forbidden") {
      return NextResponse.json(
        { error: "Forbidden: branch access denied." },
        { status: 403 }
      );
    }
    if (outcome.kind === "locked") {
      return NextResponse.json(
        { error: `Cannot change status of an '${outcome.status}' application.` },
        { status: 409 }
      );
    }

    return NextResponse.json({ ok: true, id, status: parsed.data.status });
  } catch (err) {
    console.error("Update branch registration error:", err);
    return NextResponse.json(
      { error: "Unable to update application status right now." },
      { status: 500 }
    );
  }
}
