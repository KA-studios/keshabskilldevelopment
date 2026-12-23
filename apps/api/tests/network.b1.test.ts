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

import { networkRouter } from "../src/routes/network.js";

const APP_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BRANCH_1 = "11111111-1111-4111-8111-111111111111";
const BRANCH_2 = "22222222-2222-4222-8222-222222222222";

describe("B1 / E2 · Network approval, branch session lock, flags & closure", () => {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/network", networkRouter);

  beforeAll(() => {
    process.env.JWT_SECRET = "test-secret-key-at-least-32-characters-long";
  });

  beforeEach(() => {
    mockQuery.mockReset();
    mockRelease.mockReset();
    mockConnect.mockClear();
  });

  it("T03: approving a partner application never auto-activates the branch", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("FROM memberships")) {
        return {
          rows: [{ id: "m1", role: "hq_partner_reviewer", branch_id: null, active: true, status: "active" }],
          rowCount: 1,
        };
      }
      if (sql.includes("FROM franchise_applications")) {
        return {
          rows: [{ id: APP_ID, status: "submitted", version: 1, location: "Puri", branch_id: null }],
          rowCount: 1,
        };
      }
      if (sql.includes("INSERT INTO branches")) {
        return { rows: [{ id: BRANCH_2 }], rowCount: 1 };
      }
      if (sql.includes("UPDATE franchise_applications")) {
        return {
          rows: [{ id: APP_ID, status: "approved", version: 2, branch_id: BRANCH_2 }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const token = await signAccessToken({ id: "u-rev", email: "rev@ksdf.org" });
    const res = await request(app)
      .post(`/api/v1/network/partners/applications/${APP_ID}/review`)
      .set("Authorization", `Bearer ${token}`)
      .send({ decision: "approved", branchName: "Puri Center", branchCode: "PUR-01" });

    expect(res.status).toBe(200);
    expect(res.body.autoActivated).toBe(false);
    const branchInsert = mockQuery.mock.calls.find(([s]) => String(s).includes("INSERT INTO branches"));
    expect(String(branchInsert?.[0])).toContain("false, false");
  });

  it("T04: owner with two branches cannot switch centers inside one branch session", async () => {
    mockQuery.mockResolvedValueOnce({
      rows: [
        { id: "m1", role: "branch_manager", branch_id: BRANCH_1, active: true, status: "active" },
        { id: "m2", role: "branch_manager", branch_id: BRANCH_2, active: true, status: "active" },
      ],
      rowCount: 2,
    });
    const token = await signAccessToken({ id: "u-owner", email: "owner@ksdf.org" });
    const res = await request(app)
      .post("/api/v1/network/session/select-branch")
      .set("Authorization", `Bearer ${token}`)
      .send({ activeBranchId: BRANCH_1, requestedBranchId: BRANCH_2 });

    expect(res.status).toBe(403);
  });

  it("T19: creating a network flag never suspends branch operations", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM memberships")) {
        return {
          rows: [{ id: "m1", role: "hq_operations", branch_id: null, active: true, status: "active" }],
          rowCount: 1,
        };
      }
      if (sql.includes("INSERT INTO network_flags")) {
        return {
          rows: [{ id: "f1", branch_id: BRANCH_1, severity: "critical", category: "compliance", status: "open" }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });

    const token = await signAccessToken({ id: "u-ops", email: "ops@ksdf.org" });
    const res = await request(app)
      .post("/api/v1/network/flags")
      .set("Authorization", `Bearer ${token}`)
      .send({
        branchId: BRANCH_1,
        severity: "critical",
        category: "compliance",
        summary: "Missing signage photo",
      });

    expect(res.status).toBe(201);
    expect(res.body.operationsSuspended).toBe(false);
    expect(mockQuery.mock.calls.some(([s]) => String(s).includes("UPDATE branches"))).toBe(false);
  });

  it("T19: auditor flag export omits summary field", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM memberships")) {
        return {
          rows: [{ id: "m1", role: "hq_auditor", branch_id: null, active: true, status: "active" }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });
    const token = await signAccessToken({ id: "u-aud", email: "aud@ksdf.org" });
    const res = await request(app)
      .get("/api/v1/network/flags/export")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.exportedFields).not.toContain("summary");
  });

  it("T20: closing a branch preserves academic history", async () => {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("FROM memberships")) {
        return {
          rows: [{ id: "m1", role: "hq_operations", branch_id: null, active: true, status: "active" }],
          rowCount: 1,
        };
      }
      if (sql.includes("UPDATE branches")) {
        return { rows: [{ id: BRANCH_1, active: false, admission_enabled: false }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    const token = await signAccessToken({ id: "u-ops", email: "ops@ksdf.org" });
    const res = await request(app)
      .post(`/api/v1/network/branches/${BRANCH_1}/close`)
      .set("Authorization", `Bearer ${token}`)
      .send({ notes: "Site relocation" });

    expect(res.status).toBe(200);
    expect(res.body.academicHistoryPreserved).toBe(true);
    expect(mockQuery.mock.calls.some(([s]) => String(s).includes("DELETE FROM enrollments"))).toBe(false);
  });
});

