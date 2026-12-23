import crypto from "node:crypto";
import express from "express";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pool } from "../src/db.js";
import { signAccessToken } from "../src/middleware/auth.js";
import { academicsRouter } from "../src/routes/academics.js";
import { cmsRouter } from "../src/routes/cms.js";
import { intakeRouter } from "../src/routes/intake.js";

const hasDatabase = Boolean(process.env.DATABASE_URL && pool);

describe.skipIf(!hasDatabase)("Live-DB concurrency & isolation suite (PG16/PG18)", () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/intake", intakeRouter);
  app.use("/api/v1/academics", academicsRouter);
  app.use("/api/v1/cms", cmsRouter);

  const suffix = crypto.randomBytes(4).toString("hex");
  let branchAId = "";
  let branchBId = "";
  let courseId = "";
  let hqAdminId = "";
  let hqToken = "";
  let student1Id = "";
  let student1Token = "";
  let student2Id = "";
  let createdAccountIds: string[] = [];

  beforeAll(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 32
        ? process.env.JWT_SECRET
        : "live-db-test-secret-key-at-least-32-chars";

    const db = pool!;
    const brA = await db.query<{ id: string }>(
      `INSERT INTO branches (code, name, active, admission_enabled)
       VALUES ($1, $2, true, true) RETURNING id`,
      [`RA-${suffix}`, `Race Branch A ${suffix}`]
    );
    const brB = await db.query<{ id: string }>(
      `INSERT INTO branches (code, name, active, admission_enabled)
       VALUES ($1, $2, true, true) RETURNING id`,
      [`RB-${suffix}`, `Race Branch B ${suffix}`]
    );
    branchAId = brA.rows[0].id;
    branchBId = brB.rows[0].id;

    const course = await db.query<{ id: string }>(
      `INSERT INTO courses (slug, title, published)
       VALUES ($1, $2, true) RETURNING id`,
      [`race-course-${suffix}`, `Race Course ${suffix}`]
    );
    courseId = course.rows[0].id;

    const mkAccount = async (label: string) => {
      const email = `${label}-${suffix}@race.ksdf.test`;
      const res = await db.query<{ id: string }>(
        `INSERT INTO accounts (email, password_hash, status)
         VALUES ($1, 'test-hash-not-for-login', 'active') RETURNING id`,
        [email]
      );
      createdAccountIds.push(res.rows[0].id);
      return { id: res.rows[0].id, email };
    };

    const hq = await mkAccount("hq");
    hqAdminId = hq.id;
    await db.query(
      `INSERT INTO memberships (account_id, role, branch_id, active, status)
       VALUES ($1, 'hq_admin', NULL, true, 'active')`,
      [hqAdminId]
    );
    hqToken = await signAccessToken(hq);

    const s1 = await mkAccount("stu1");
    student1Id = s1.id;
    student1Token = await signAccessToken(s1);

    const s2 = await mkAccount("stu2");
    student2Id = s2.id;
  });

  afterAll(async () => {
    if (!pool) return;
    await pool.query(`DELETE FROM cms_pages WHERE slug LIKE $1`, [`%${suffix}%`]);
    await pool.query(`DELETE FROM transfer_requests WHERE source_branch_id = ANY($1::uuid[])`, [[branchAId, branchBId]]);
    await pool.query(`DELETE FROM admission_log WHERE actor = ANY($1::uuid[])`, [createdAccountIds]);
    await pool.query(`DELETE FROM seat_holds WHERE held_by = ANY($1::uuid[])`, [createdAccountIds]);
    await pool.query(`DELETE FROM placements WHERE batch_id IN (SELECT id FROM batches WHERE course_id = $1)`, [courseId]);
    await pool.query(`DELETE FROM enrollments WHERE course_id = $1`, [courseId]);
    await pool.query(`DELETE FROM registrations WHERE course_id = $1`, [courseId]);
    await pool.query(`DELETE FROM batches WHERE course_id = $1`, [courseId]);
    await pool.query(`DELETE FROM curriculum_versions WHERE course = $1`, [courseId]);
    await pool.query(`DELETE FROM audit_events WHERE actor = ANY($1::uuid[])`, [createdAccountIds]);
    await pool.query(`DELETE FROM memberships WHERE account_id = ANY($1::uuid[])`, [createdAccountIds]);
    await pool.query(`DELETE FROM accounts WHERE id = ANY($1::uuid[])`, [createdAccountIds]);
    await pool.query(`DELETE FROM courses WHERE id = $1`, [courseId]);
    await pool.query(`DELETE FROM branches WHERE id = ANY($1::uuid[])`, [[branchAId, branchBId]]);
  });

  it("T09: two concurrent applications to different branches for one course leave exactly ONE active registration", async () => {
    const [r1, r2] = await Promise.all([
      request(app)
        .post("/api/v1/intake/applications")
        .set("Authorization", `Bearer ${student1Token}`)
        .send({ courseId, branchId: branchAId, consentGiven: true }),
      request(app)
        .post("/api/v1/intake/applications")
        .set("Authorization", `Bearer ${student1Token}`)
        .send({ courseId, branchId: branchBId, consentGiven: true }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const countRes = await pool!.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM registrations
       WHERE account_id = $1 AND course_id = $2 AND status IN ('pending','waitlisted','approved')`,
      [student1Id, courseId]
    );
    expect(Number(countRes.rows[0].count)).toBe(1);
  });

  it("T10: concurrent placements for 1 remaining seat allow 1 winner, replay same requestKey, and reject altered payload (409)", async () => {
    const db = pool!;
    const batch1 = (
      await db.query<{ id: string }>(
        `INSERT INTO batches (branch_id, course_id, capacity, active)
         VALUES ($1, $2, 1, true) RETURNING id`,
        [branchAId, courseId]
      )
    ).rows[0].id;
    const batch2 = (
      await db.query<{ id: string }>(
        `INSERT INTO batches (branch_id, course_id, capacity, active)
         VALUES ($1, $2, 1, true) RETURNING id`,
        [branchAId, courseId]
      )
    ).rows[0].id;

    // Create two awaiting-batch enrollments for two distinct students
    const regA = (
      await db.query<{ id: string }>(
        `INSERT INTO registrations (account_id, course_id, branch_id, status, consent_given)
         VALUES ($1, $2, $3, 'approved', true) RETURNING id`,
        [student2Id, courseId, branchAId]
      )
    ).rows[0].id;
    const stu3 = (
      await db.query<{ id: string }>(
        `INSERT INTO accounts (email, password_hash, status)
         VALUES ($1, 'test-hash', 'active') RETURNING id`,
        [`stu3-${suffix}@race.ksdf.test`]
      )
    ).rows[0].id;
    createdAccountIds.push(stu3);
    const regB = (
      await db.query<{ id: string }>(
        `INSERT INTO registrations (account_id, course_id, branch_id, status, consent_given)
         VALUES ($1, $2, $3, 'approved', true) RETURNING id`,
        [stu3, courseId, branchAId]
      )
    ).rows[0].id;

    const enrA = (
      await db.query<{ id: string }>(
        `INSERT INTO enrollments (registration_id, branch_id, course_id)
         VALUES ($1, $2, $3) RETURNING id`,
        [regA, branchAId, courseId]
      )
    ).rows[0].id;
    const enrB = (
      await db.query<{ id: string }>(
        `INSERT INTO enrollments (registration_id, branch_id, course_id)
         VALUES ($1, $2, $3) RETURNING id`,
        [regB, branchAId, courseId]
      )
    ).rows[0].id;

    const keyA = `race-key-a-${suffix}`;
    const keyB = `race-key-b-${suffix}`;

    const [p1, p2] = await Promise.all([
      request(app)
        .post(`/api/v1/intake/enrollments/${enrA}/place`)
        .set("Authorization", `Bearer ${hqToken}`)
        .send({ batchId: batch1, requestKey: keyA }),
      request(app)
        .post(`/api/v1/intake/enrollments/${enrB}/place`)
        .set("Authorization", `Bearer ${hqToken}`)
        .send({ batchId: batch1, requestKey: keyB }),
    ]);

    expect([p1.status, p2.status].sort((a, b) => a - b)).toEqual([201, 409]);

    const winnerIsA = p1.status === 201;
    const winnerEnr = winnerIsA ? enrA : enrB;
    const winnerKey = winnerIsA ? keyA : keyB;
    const winnerStudentNumber = (winnerIsA ? p1 : p2).body.studentNumber;

    // Replay same requestKey + same payload -> idempotent 200
    const replay = await request(app)
      .post(`/api/v1/intake/enrollments/${winnerEnr}/place`)
      .set("Authorization", `Bearer ${hqToken}`)
      .send({ batchId: batch1, requestKey: winnerKey });
    expect(replay.status).toBe(200);
    expect(replay.body.idempotentReplay).toBe(true);
    expect(replay.body.studentNumber).toBe(winnerStudentNumber);

    // Same requestKey + altered payload (different batch) -> 409 conflict
    const altered = await request(app)
      .post(`/api/v1/intake/enrollments/${winnerEnr}/place`)
      .set("Authorization", `Bearer ${hqToken}`)
      .send({ batchId: batch2, requestKey: winnerKey });
    expect(altered.status).toBe(409);

    const activePlacements = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM placements WHERE batch_id = $1 AND active = true`,
      [batch1]
    );
    expect(Number(activePlacements.rows[0].count)).toBe(1);
  });

  it("T17: concurrent sorted-lock transfers for 1 destination seat leave loser's source placement active", async () => {
    const db = pool!;
    const srcBatch = (
      await db.query<{ id: string }>(
        `INSERT INTO batches (branch_id, course_id, capacity, active)
         VALUES ($1, $2, 5, true) RETURNING id`,
        [branchAId, courseId]
      )
    ).rows[0].id;
    const dstBatch = (
      await db.query<{ id: string }>(
        `INSERT INTO batches (branch_id, course_id, capacity, active)
         VALUES ($1, $2, 1, true) RETURNING id`,
        [branchBId, courseId]
      )
    ).rows[0].id;

    const mkPlaced = async (label: string) => {
      const u = (
        await db.query<{ id: string }>(
          `INSERT INTO accounts (email, password_hash, status)
           VALUES ($1, 'test-hash', 'active') RETURNING id`,
          [`${label}-${suffix}@race.ksdf.test`]
        )
      ).rows[0].id;
      createdAccountIds.push(u);
      const r = (
        await db.query<{ id: string }>(
          `INSERT INTO registrations (account_id, course_id, branch_id, status, consent_given)
           VALUES ($1, $2, $3, 'approved', true) RETURNING id`,
          [u, courseId, branchAId]
        )
      ).rows[0].id;
      const e = (
        await db.query<{ id: string }>(
          `INSERT INTO enrollments (registration_id, branch_id, course_id)
           VALUES ($1, $2, $3) RETURNING id`,
          [r, branchAId, courseId]
        )
      ).rows[0].id;
      await db.query(
        `INSERT INTO placements (enrollment_id, batch_id, active) VALUES ($1, $2, true)`,
        [e, srcBatch]
      );
      return e;
    };

    const enr1 = await mkPlaced("tr1");
    const enr2 = await mkPlaced("tr2");

    const [t1, t2] = await Promise.all([
      request(app)
        .post("/api/v1/intake/transfers")
        .set("Authorization", `Bearer ${hqToken}`)
        .send({ enrollmentId: enr1, targetBatchId: dstBatch, reason: "Race test" }),
      request(app)
        .post("/api/v1/intake/transfers")
        .set("Authorization", `Bearer ${hqToken}`)
        .send({ enrollmentId: enr2, targetBatchId: dstBatch, reason: "Race test" }),
    ]);

    expect([t1.status, t2.status].sort((a, b) => a - b)).toEqual([201, 409]);

    const loserEnr = t1.status === 409 ? enr1 : enr2;
    const loserSrc = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM placements WHERE enrollment_id = $1 AND batch_id = $2 AND active = true`,
      [loserEnr, srcBatch]
    );
    expect(Number(loserSrc.rows[0].count)).toBe(1);

    const dstCount = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM placements WHERE batch_id = $1 AND active = true`,
      [dstBatch]
    );
    expect(Number(dstCount.rows[0].count)).toBe(1);
  });

  it("Seat hold expiry: active hold blocks new hold (409), expired hold frees capacity (201)", async () => {
    const db = pool!;
    const holdBatch = (
      await db.query<{ id: string }>(
        `INSERT INTO batches (branch_id, course_id, capacity, active)
         VALUES ($1, $2, 1, true) RETURNING id`,
        [branchAId, courseId]
      )
    ).rows[0].id;
    const regUser = (
      await db.query<{ id: string }>(
        `INSERT INTO accounts (email, password_hash, status)
         VALUES ($1, 'test-hash', 'active') RETURNING id`,
        [`hold-${suffix}@race.ksdf.test`]
      )
    ).rows[0].id;
    createdAccountIds.push(regUser);
    const regId = (
      await db.query<{ id: string }>(
        `INSERT INTO registrations (account_id, course_id, branch_id, status, consent_given)
         VALUES ($1, $2, $3, 'approved', true) RETURNING id`,
        [regUser, courseId, branchAId]
      )
    ).rows[0].id;

    const firstHold = await request(app)
      .post("/api/v1/intake/seat-holds")
      .set("Authorization", `Bearer ${hqToken}`)
      .send({ registrationId: regId, batchId: holdBatch, expiresInMinutes: 30 });
    expect(firstHold.status).toBe(201);

    const blockedHold = await request(app)
      .post("/api/v1/intake/seat-holds")
      .set("Authorization", `Bearer ${hqToken}`)
      .send({ registrationId: regId, batchId: holdBatch, expiresInMinutes: 30 });
    expect(blockedHold.status).toBe(409);

    // Expire the first hold in the DB
    await db.query(
      `UPDATE seat_holds SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [firstHold.body.hold.id]
    );

    const afterExpiryHold = await request(app)
      .post("/api/v1/intake/seat-holds")
      .set("Authorization", `Bearer ${hqToken}`)
      .send({ registrationId: regId, batchId: holdBatch, expiresInMinutes: 30 });
    expect(afterExpiryHold.status).toBe(201);
  });

  it("T06: publishing a new curriculum revision leaves existing edition record unchanged", async () => {
    const v1 = await request(app)
      .post(`/api/v1/academics/courses/${courseId}/versions`)
      .set("Authorization", `Bearer ${hqToken}`)
      .send({ edition: 1, publishNow: true });
    expect(v1.status).toBe(201);

    const v2 = await request(app)
      .post(`/api/v1/academics/courses/${courseId}/versions`)
      .set("Authorization", `Bearer ${hqToken}`)
      .send({ edition: 2, publishNow: false });
    expect(v2.status).toBe(201);
    expect(v2.body.version.published_at).toBeNull();

    const rows = await pool!.query<{ edition: number; published_at: string | null }>(
      `SELECT edition, published_at FROM curriculum_versions WHERE course = $1 ORDER BY edition ASC`,
      [courseId]
    );
    expect(rows.rows).toHaveLength(2);
    expect(rows.rows[0].published_at).not.toBeNull();
    expect(rows.rows[1].published_at).toBeNull();
  });

  it("T21: CMS private draft revision leaves published_revision unchanged until explicit publish", async () => {
    const pageRes = await request(app)
      .post("/api/v1/cms/pages")
      .set("Authorization", `Bearer ${hqToken}`)
      .send({ locale: "en", slug: `about-${suffix}` });
    expect(pageRes.status).toBe(201);
    const pageId = pageRes.body.page.id;

    const rev1 = await request(app)
      .post(`/api/v1/cms/pages/${pageId}/revisions`)
      .set("Authorization", `Bearer ${hqToken}`)
      .send({ sections: [{ title: "Live v1" }] });
    expect(rev1.status).toBe(201);

    const pub1 = await request(app)
      .post(`/api/v1/cms/revisions/${pageId}/decisions`)
      .set("Authorization", `Bearer ${hqToken}`)
      .send({ revision: 1, decision: "publish" });
    expect(pub1.status).toBe(200);

    // Draft revision 2 (private preview) must NOT change live published_revision
    const rev2 = await request(app)
      .post(`/api/v1/cms/pages/${pageId}/revisions`)
      .set("Authorization", `Bearer ${hqToken}`)
      .send({ sections: [{ title: "Private Draft v2" }] });
    expect(rev2.status).toBe(201);

    const checkPage = await pool!.query<{ published_revision: number }>(
      `SELECT published_revision FROM cms_pages WHERE id = $1`,
      [pageId]
    );
    expect(checkPage.rows[0].published_revision).toBe(1);
  });
});

