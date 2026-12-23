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

import { academicOpsRouter } from "../src/routes/academicOps.js";

const SESSION_1 = "11111111-1111-4111-8111-111111111111";
const PLC_1 = "22222222-2222-4222-8222-222222222222";
const MODULE_1 = "33333333-3333-4333-8333-333333333333";
const EXAM_1 = "44444444-4444-4444-8444-444444444444";
const ENR_1 = "55555555-5555-4555-8555-555555555555";
const ATTEMPT_1 = "66666666-6666-4666-8666-666666666666";

describe("D1–D3 · Teaching, external marks, governance & credential review gate", () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/academic-ops", academicOpsRouter);

  beforeAll(() => {
    process.env.JWT_SECRET = "test-secret-key-at-least-32-characters-long";
  });

  beforeEach(() => {
    mockQuery.mockReset();
    mockRelease.mockReset();
    mockConnect.mockClear();
  });

  it("T01: developer role cannot publish exam results (403)", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
      if (sql.includes("FROM memberships")) {
        return { rows: [{ id: "m1", role: "developer", branch_id: null, active: true, status: "active" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const token = await signAccessToken({ id: "u-dev", email: "dev@ksdf.org" });
    const res = await request(app)
      .post(`/api/v1/academic-ops/results/${ATTEMPT_1}/publish`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(403);
  });

  it("T13: replayed attendance with same idempotencyKey counts once", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM memberships")) {
        return { rows: [{ id: "m1", role: "instructor", branch_id: SESSION_1, active: true, status: "active" }], rowCount: 1 };
      }
      if (sql.includes("FROM attendance")) {
        return { rows: [{ session: SESSION_1, placement: PLC_1, status: "present", idempotency_key: "att-key-1" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const token = await signAccessToken({ id: "u-tch", email: "t@ksdf.org" });
    const res = await request(app)
      .post("/api/v1/academic-ops/attendance")
      .set("Authorization", `Bearer ${token}`)
      .send({ sessionId: SESSION_1, placementId: PLC_1, status: "present", idempotencyKey: "att-key-1" });

    expect(res.status).toBe(200);
    expect(res.body.replayed).toBe(true);
    expect(mockQuery.mock.calls.some(([s]) => String(s).includes("INSERT INTO attendance"))).toBe(false);
  });

  it("T13: repeated topic log does not double-count progress", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM memberships")) {
        return { rows: [{ id: "m1", role: "instructor", branch_id: SESSION_1, active: true, status: "active" }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO topic_logs")) {
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 0 };
    });

    const token = await signAccessToken({ id: "u-tch", email: "t@ksdf.org" });
    const res = await request(app)
      .post("/api/v1/academic-ops/progress")
      .set("Authorization", `Bearer ${token}`)
      .send({ sessionId: SESSION_1, moduleId: MODULE_1 });

    expect(res.status).toBe(200);
    expect(res.body.doubleCounted).toBe(false);
  });

  it("T14: absence stays distinct from numeric zero", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM memberships")) {
        return { rows: [{ id: "m1", role: "hq_exams", branch_id: null, active: true, status: "active" }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO exam_attempts")) {
        return { rows: [{ id: ATTEMPT_1, is_absent: true, marks_obtained: null, result_outcome: "absent" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const token = await signAccessToken({ id: "u-ex", email: "ex@ksdf.org" });
    const res = await request(app)
      .post("/api/v1/academic-ops/marks")
      .set("Authorization", `Bearer ${token}`)
      .send({ examId: EXAM_1, enrollmentId: ENR_1, attemptNo: 1, isAbsent: true });

    expect(res.status).toBe(201);
    expect(res.body.attempt.result_outcome).toBe("absent");
    expect(res.body.attempt.marks_obtained).toBeNull();
  });

  it("T16: open re-evaluation review blocks certificate issuance (409)", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
      if (sql.includes("FROM memberships")) {
        return { rows: [{ id: "m1", role: "hq_credentials", branch_id: null, active: true, status: "active" }], rowCount: 1 };
      }
      if (sql.includes("FROM result_reviews")) {
        return { rows: [{ count: "1" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const token = await signAccessToken({ id: "u-cred", email: "cred@ksdf.org" });
    const res = await request(app)
      .post("/api/v1/academic-ops/credentials/issue")
      .set("Authorization", `Bearer ${token}`)
      .send({ enrollmentId: ENR_1, awardType: "Completion" });

    expect(res.status).toBe(409);
    expect(res.body.blockedByReview).toBe(true);
    expect(mockQuery.mock.calls.some(([s]) => String(s).includes("INSERT INTO certificates"))).toBe(false);
  });
});

