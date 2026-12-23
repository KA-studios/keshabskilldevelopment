import express from "express";
import request from "supertest";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { signAccessToken } from "../src/middleware/auth.js";

const { mockQuery, mockRelease, mockConnect } = vi.hoisted(() => {
  const mockQuery = vi.fn();
  const mockRelease = vi.fn();
  const mockConnect = vi.fn(async () => ({
    query: mockQuery,
    release: mockRelease,
  }));
  return { mockQuery, mockRelease, mockConnect };
});

vi.mock("../src/db.js", () => ({
  pool: {
    query: mockQuery,
    connect: mockConnect,
  },
}));

import { intakeRouter } from "../src/routes/intake.js";

const BRANCH_A = "11111111-1111-4111-8111-111111111111";
const COURSE_1 = "55555555-5555-4555-8555-555555555555";
const ENR_1 = "66666666-6666-4666-8666-666666666666";
const BATCH_SRC = "77777777-7777-4777-8777-777777777777";
const BATCH_DST = "88888888-8888-4888-8888-888888888888";
const LEAD_1 = "99999999-9999-4999-8999-999999999999";

describe("C1 & C3 · Intake, deduplication, fee history, scheduling & transfers", () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/intake", intakeRouter);

  beforeAll(() => {
    process.env.JWT_SECRET = "test-secret-key-at-least-32-characters-long";
  });

  beforeEach(() => {
    mockQuery.mockReset();
    mockRelease.mockReset();
    mockConnect.mockClear();
  });

  it("T08: rejected lead transfer retains prior owner", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM memberships")) {
        return { rows: [{ id: "m1", role: "counselor", branch_id: BRANCH_A, active: true, status: "active" }], rowCount: 1 };
      }
      if (sql.includes("SELECT id, owner_id")) {
        return { rows: [{ id: LEAD_1, owner_id: "u-owner-1", pending_transfer_to: "u-owner-2" }], rowCount: 1 };
      }
      if (sql.includes("UPDATE crm_leads")) {
        return { rows: [{ id: LEAD_1, owner_id: "u-owner-1", pending_transfer_to: null, version: 2 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const token = await signAccessToken({ id: "u-c", email: "c@ksdf.org" });
    const res = await request(app)
      .post(`/api/v1/intake/leads/${LEAD_1}/transfer-decision`)
      .set("Authorization", `Bearer ${token}`)
      .send({ decision: "reject" });

    expect(res.status).toBe(200);
    expect(res.body.ownerRetained).toBe(true);
    expect(res.body.lead.owner_id).toBe("u-owner-1");
  });

  it("T09: blocks duplicate active course registration across branches (409)", async () => {
    mockQuery.mockRejectedValueOnce({ code: "23505" });
    const token = await signAccessToken({ id: "u-stu", email: "stu@ksdf.org" });
    const res = await request(app)
      .post("/api/v1/intake/applications")
      .set("Authorization", `Bearer ${token}`)
      .send({ courseId: COURSE_1, branchId: BRANCH_A, consentGiven: true });

    expect(res.status).toBe(409);
  });

  it("T11: fee status correction appends history without mutating prior rows", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM enrollments")) {
        return { rows: [{ branch_id: BRANCH_A }], rowCount: 1 };
      }
      if (sql.includes("FROM memberships")) {
        return { rows: [{ id: "m1", role: "branch_finance", branch_id: BRANCH_A, active: true, status: "active" }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO fee_status_history")) {
        return { rows: [{ id: "fh-2", enrollment_id: ENR_1, status: "paid" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const token = await signAccessToken({ id: "u-fin", email: "fin@ksdf.org" });
    const res = await request(app)
      .post(`/api/v1/intake/enrollments/${ENR_1}/fee-status`)
      .set("Authorization", `Bearer ${token}`)
      .send({ status: "paid", note: "Corrected from partial" });

    expect(res.status).toBe(201);
    expect(res.body.preservedPriorHistory).toBe(true);
    expect(mockQuery.mock.calls.some(([s]) => String(s).includes("UPDATE fee_status_history"))).toBe(false);
  });

  it("T12: conflicting schedule returns 409 leaving published schedule intact", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
      if (sql.includes("FROM batches")) return { rows: [{ branch_id: BRANCH_A }], rowCount: 1 };
      if (sql.includes("FROM memberships")) {
        return { rows: [{ id: "m1", role: "coordinator", branch_id: BRANCH_A, active: true, status: "active" }], rowCount: 1 };
      }
      if (sql.includes("FROM batch_schedules")) return { rows: [{ id: "sched-existing" }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });

    const token = await signAccessToken({ id: "u-coord", email: "coord@ksdf.org" });
    const res = await request(app)
      .post("/api/v1/intake/schedules")
      .set("Authorization", `Bearer ${token}`)
      .send({
        batchId: BATCH_DST,
        room: "Lab-1",
        dayOfWeek: 1,
        startTime: "10:00",
        endTime: "12:00",
      });

    expect(res.status).toBe(409);
    expect(mockQuery.mock.calls.some(([s]) => String(s).includes("INSERT INTO batch_schedules"))).toBe(false);
  });

  it("T17: failed transfer to full target batch retains source placement", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
      if (sql.includes("FROM enrollments")) return { rows: [{ id: ENR_1, branch_id: BRANCH_A, course_id: COURSE_1 }], rowCount: 1 };
      if (sql.includes("FROM memberships")) {
        return { rows: [{ id: "m1", role: "branch_manager", branch_id: BRANCH_A, active: true, status: "active" }], rowCount: 1 };
      }
      if (sql.includes("FROM placements WHERE enrollment_id")) return { rows: [{ id: "plc-old", batch_id: BATCH_SRC }], rowCount: 1 };
      if (sql.includes("FROM batches")) {
        return { rows: [{ id: BATCH_DST, branch_id: BRANCH_A, course_id: COURSE_1, capacity: 10, active: true }], rowCount: 1 };
      }
      if (sql.includes("SELECT COUNT")) return { rows: [{ count: "10" }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    });

    const token = await signAccessToken({ id: "u-mgr", email: "mgr@ksdf.org" });
    const res = await request(app)
      .post("/api/v1/intake/transfers")
      .set("Authorization", `Bearer ${token}`)
      .send({ enrollmentId: ENR_1, targetBatchId: BATCH_DST });

    expect(res.status).toBe(409);
    expect(res.body.sourcePlacementRetained).toBe(true);
    expect(mockQuery.mock.calls.some(([s]) => String(s).includes("UPDATE placements SET active = false"))).toBe(false);
  });
});

