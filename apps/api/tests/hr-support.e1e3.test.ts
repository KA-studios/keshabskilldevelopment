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

import { hrRouter } from "../src/routes/hr.js";
import { supportRouter } from "../src/routes/support.js";

const BRANCH_A = "11111111-1111-4111-8111-111111111111";
const EMP_1 = "22222222-2222-4222-8222-222222222222";
const TICKET_HQ = "33333333-3333-4333-8333-333333333333";

describe("E1 & E3 · Payroll boundaries, staff exit & T22 HQ-only tickets", () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/hr", hrRouter);
  app.use("/api/v1/support", supportRouter);

  beforeAll(() => {
    process.env.JWT_SECRET = "test-secret-key-at-least-32-characters-long";
  });

  beforeEach(() => {
    mockQuery.mockReset();
    mockRelease.mockReset();
    mockConnect.mockClear();
  });

  it("T02: employee with two duties sees both and only their own payslip", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM memberships")) {
        return {
          rows: [
            { id: "m1", role: "hq_hr", branch_id: null, active: true, status: "active" },
            { id: "m2", role: "hq_academics", branch_id: null, active: true, status: "active" },
          ],
          rowCount: 2,
        };
      }
      if (sql.includes("FROM payslips")) {
        return { rows: [{ id: "p1", period_month: "2026-11", net_amount: "42000" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const token = await signAccessToken({ id: EMP_1, email: "emp@ksdf.org" });
    const res = await request(app)
      .get("/api/v1/hr/payslips/me")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.duties).toHaveLength(2);
    const psQuery = mockQuery.mock.calls.find(([s]) => String(s).includes("FROM payslips"));
    expect(String(psQuery?.[0])).toContain("WHERE account_id = $1");
  });

  it("T05: HQ admin cannot view branch payroll (403)", async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [{ id: "m1", role: "hq_admin", branch_id: null, active: true, status: "active" }],
      rowCount: 1,
    });
    const token = await signAccessToken({ id: "u-hq", email: "hq@ksdf.org" });
    const res = await request(app)
      .get(`/api/v1/hr/payslips/branch/${BRANCH_A}`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(403);
  });

  it("T18: employee exit revokes active sessions immediately despite handover notes", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
      if (sql.includes("FROM memberships")) {
        return { rows: [{ id: "m1", role: "hq_hr", branch_id: null, active: true, status: "active" }], rowCount: 1 };
      }
      if (sql.includes("UPDATE memberships")) {
        return { rows: [{ id: "m-emp", role: "hq_academics", status: "exited" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const token = await signAccessToken({ id: "u-hr", email: "hr@ksdf.org" });
    const res = await request(app)
      .post(`/api/v1/hr/employees/${EMP_1}/exit`)
      .set("Authorization", `Bearer ${token}`)
      .send({ employerType: "hq", handoverNotes: "Pending laptop handover" });

    expect(res.status).toBe(200);
    expect(res.body.loginRevokedImmediately).toBe(true);
    expect(mockQuery.mock.calls.some(([s]) => String(s).includes("UPDATE auth_sessions SET revoked_at"))).toBe(true);
  });

  it("T22: branch staff denied attachments on HQ-only complaint (403)", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM support_tickets")) {
        return { rows: [{ id: TICKET_HQ, created_by: "u-student", routing: "hq_only", branch_id: null }], rowCount: 1 };
      }
      if (sql.includes("FROM memberships")) {
        return { rows: [{ id: "m1", role: "branch_manager", branch_id: BRANCH_A, active: true, status: "active" }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });

    const token = await signAccessToken({ id: "u-mgr", email: "mgr@ksdf.org" });
    const res = await request(app)
      .get(`/api/v1/support/tickets/${TICKET_HQ}/attachments`)
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(403);
  });
});

