import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { QueryTypes, Transaction } from "sequelize";
import { z } from "zod";
import { getAuthUser } from "@/server/auth/session";
import { getSequelize } from "@/server/db/sequelize";

const admitSchema = z
  .object({
    registrationId: z.string().uuid(),
    batchId: z.string().uuid().optional(),
    awaitingBatch: z.boolean().optional(),
    requestKey: z.string().min(1).max(200),
  })
  .refine((d) => Boolean(d.batchId) || d.awaitingBatch === true, {
    message: "Either batchId or awaitingBatch=true is required",
  });

export async function admitStudent(req: Request) {
  const user = await getAuthUser(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json().catch(() => null);
  const parsed = admitSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid input", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { registrationId, batchId, awaitingBatch, requestKey } = parsed.data;
  const payloadHash = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        registrationId,
        batchId: batchId ?? null,
        awaitingBatch: Boolean(awaitingBatch),
      })
    )
    .digest("hex");

  const sequelize = getSequelize();

  return sequelize.transaction(async (t: Transaction) => {
    await sequelize.query(
      `SELECT pg_advisory_xact_lock(hashtext($1))`,
      { bind: [`admission:${requestKey}`], transaction: t }
    );

    const memberships = await sequelize.query<{
      role: string;
      branch_id: string | null;
    }>(
      `SELECT role, branch_id
       FROM memberships
       WHERE account_id = $1
         AND active = true
         AND (valid_from IS NULL OR valid_from <= now())
         AND (valid_until IS NULL OR valid_until >= now())`,
      { bind: [user.id], type: QueryTypes.SELECT, transaction: t }
    );
    const scopedMemberships = user.branchId
      ? memberships.filter((membership) => membership.branch_id === user.branchId)
      : memberships;

    const hasAnyAdmitRole = scopedMemberships.some(
      (m) =>
        m.role === "hq_admin" ||
        m.role === "admin" ||
        (["branch_admin", "branch_manager", "counselor"].includes(m.role) &&
          Boolean(m.branch_id))
    );
    if (!hasAnyAdmitRole) {
      return NextResponse.json(
        { error: "Forbidden: insufficient branch or role grant" },
        { status: 403 }
      );
    }

    const hasBranchGrant = (branchId: string) =>
      scopedMemberships.some(
        (m) =>
          (!user.branchId && (m.role === "hq_admin" || m.role === "admin")) ||
          (["branch_admin", "branch_manager", "counselor"].includes(m.role) &&
            m.branch_id === branchId)
      );

    const existing = await sequelize.query<{
      id: string;
      enrollment_id: string;
      batch_id: string | null;
      payload_hash: string | null;
      created_at: string;
      branch_id: string;
    }>(
      `SELECT al.id, al.enrollment_id, al.batch_id, al.payload_hash,
              al.created_at, r.branch_id
       FROM admission_log al
       JOIN registrations r ON r.id = al.registration_id
       WHERE al.request_key = $1
       LIMIT 1`,
      { bind: [requestKey], type: QueryTypes.SELECT, transaction: t }
    );

    if (existing.length > 0) {
      const row = existing[0];
      if (!hasBranchGrant(row.branch_id)) {
        return NextResponse.json(
          { error: "Forbidden: insufficient branch or role grant" },
          { status: 403 }
        );
      }
      if (row.payload_hash && row.payload_hash !== payloadHash) {
        return NextResponse.json(
          { error: "Conflict: requestKey already used with a different payload." },
          { status: 409 }
        );
      }
      return NextResponse.json({
        enrollmentId: row.enrollment_id,
        placementId: null,
        status: row.batch_id ? "placed" : "awaiting_batch",
        logId: row.id,
        createdAt: row.created_at,
        idempotentReplay: true,
      });
    }

    const regs = await sequelize.query<{
      id: string;
      account_id: string;
      branch_id: string;
      course_id: string;
      status: string;
      course_title: string;
      branch_name: string;
    }>(
      `SELECT r.id, r.account_id, r.branch_id, r.course_id, r.status,
              c.title AS course_title, b.name AS branch_name
       FROM registrations r
       JOIN courses c ON c.id = r.course_id
       JOIN branches b ON b.id = r.branch_id
       WHERE r.id = $1
       FOR UPDATE`,
      { bind: [registrationId], type: QueryTypes.SELECT, transaction: t }
    );

    if (regs.length === 0) {
      return NextResponse.json(
        { error: "Registration not found" },
        { status: 404 }
      );
    }
    const reg = regs[0];
    if (!hasBranchGrant(reg.branch_id)) {
      return NextResponse.json(
        { error: "Forbidden: insufficient branch or role grant" },
        { status: 403 }
      );
    }
    if (["withdrawn", "rejected"].includes(reg.status.toLowerCase())) {
      return NextResponse.json(
        { error: `Cannot admit a ${reg.status} registration.` },
        { status: 409 }
      );
    }

    // Issue permanent student number once per account if missing
    const studentNum = `KSDF-${new Date().getUTCFullYear()}-${crypto
      .randomBytes(3)
      .toString("hex")
      .toUpperCase()}`;
    await sequelize.query(
      `UPDATE accounts
       SET student_number = COALESCE(student_number, $1), updated_at = now()
       WHERE id = $2`,
      { bind: [studentNum, reg.account_id], transaction: t }
    );

    if (awaitingBatch && !batchId) {
      const [enr] = await sequelize.query<{ id: string }>(
        `INSERT INTO enrollments (registration_id, branch_id, course_id)
         VALUES ($1, $2, $3)
         RETURNING id`,
        {
          bind: [registrationId, reg.branch_id, reg.course_id],
          type: QueryTypes.SELECT,
          transaction: t,
        }
      );

      const [log] = await sequelize.query<{ id: string; created_at: string }>(
        `INSERT INTO admission_log (actor, request_key, registration_id, batch_id, enrollment_id, payload_hash)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, created_at`,
        {
          bind: [user.id, requestKey, registrationId, null, enr.id, payloadHash],
          type: QueryTypes.SELECT,
          transaction: t,
        }
      );

      await sequelize.query(
        `UPDATE registrations SET status = 'admitted', updated_at = now() WHERE id = $1`,
        { bind: [registrationId], transaction: t }
      );

      await sequelize.query(
        `INSERT INTO notifications (account_id, category, title, body, link_tab)
         VALUES ($1, 'application', $2, $3, 'learning')`,
        {
          bind: [
            reg.account_id,
            `Admission Confirmed: ${reg.course_title}`,
            `Your enrollment at ${reg.branch_name} is confirmed (batch assignment pending).`,
          ],
          transaction: t,
        }
      );

      return NextResponse.json(
        {
          enrollmentId: enr.id,
          placementId: null,
          status: "awaiting_batch",
          logId: log.id,
          createdAt: log.created_at,
        },
        { status: 201 }
      );
    }

    const batches = await sequelize.query<{
      capacity: number;
      active: boolean;
      branch_id: string;
      course_id: string;
    }>(
      `SELECT capacity, active, branch_id, course_id
       FROM batches
       WHERE id = $1
       FOR UPDATE`,
      { bind: [batchId], type: QueryTypes.SELECT, transaction: t }
    );

    if (batches.length === 0) {
      return NextResponse.json({ error: "Batch not found" }, { status: 404 });
    }
    const batch = batches[0];
    if (!batch.active) {
      return NextResponse.json({ error: "Batch is not active" }, { status: 409 });
    }
    if (!hasBranchGrant(batch.branch_id)) {
      return NextResponse.json(
        { error: "Forbidden: insufficient branch or role grant" },
        { status: 403 }
      );
    }
    if (
      batch.branch_id !== reg.branch_id ||
      batch.course_id !== reg.course_id
    ) {
      return NextResponse.json(
        {
          error:
            "Selected batch does not match the registration's course and branch.",
        },
        { status: 409 }
      );
    }

    const [countRow] = await sequelize.query<{ occupied: number }>(
      `SELECT (
         (SELECT COUNT(*)::int FROM placements WHERE batch_id = $1 AND active = true)
         + (SELECT COUNT(*)::int FROM seat_holds WHERE batch_id = $1 AND status = 'active' AND expires_at > now() AND registration_id <> $2)
       ) AS occupied`,
      { bind: [batchId, registrationId], type: QueryTypes.SELECT, transaction: t }
    );
    if ((countRow?.occupied ?? 0) >= batch.capacity) {
      return NextResponse.json({ error: "Batch is full" }, { status: 409 });
    }

    const [enr] = await sequelize.query<{ id: string }>(
      `INSERT INTO enrollments (registration_id, branch_id, course_id)
       VALUES ($1, $2, $3)
       RETURNING id`,
      {
        bind: [registrationId, batch.branch_id, batch.course_id],
        type: QueryTypes.SELECT,
        transaction: t,
      }
    );

    const [plc] = await sequelize.query<{ id: string }>(
      `INSERT INTO placements (enrollment_id, batch_id, active)
       VALUES ($1, $2, true)
       RETURNING id`,
      { bind: [enr.id, batchId], type: QueryTypes.SELECT, transaction: t }
    );

    const [log] = await sequelize.query<{ id: string; created_at: string }>(
      `INSERT INTO admission_log (actor, request_key, registration_id, batch_id, enrollment_id, payload_hash)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, created_at`,
      {
        bind: [user.id, requestKey, registrationId, batchId, enr.id, payloadHash],
        type: QueryTypes.SELECT,
        transaction: t,
      }
    );

    await sequelize.query(
      `UPDATE seat_holds SET status = 'converted' WHERE registration_id = $1 AND status = 'active'`,
      { bind: [registrationId], transaction: t }
    );

    await sequelize.query(
      `UPDATE registrations SET status = 'admitted', updated_at = now() WHERE id = $1`,
      { bind: [registrationId], transaction: t }
    );

    await sequelize.query(
      `INSERT INTO notifications (account_id, category, title, body, link_tab)
       VALUES ($1, 'application', $2, $3, 'learning')`,
      {
        bind: [
          reg.account_id,
          `Seat Confirmed: ${reg.course_title}`,
          `You have been admitted to ${reg.branch_name} (Batch ${(batchId as string).slice(0, 8).toUpperCase()}).`,
        ],
        transaction: t,
      }
    );

    return NextResponse.json(
      {
        enrollmentId: enr.id,
        placementId: plc.id,
        status: "placed",
        logId: log.id,
        createdAt: log.created_at,
      },
      { status: 201 }
    );
  });
}
