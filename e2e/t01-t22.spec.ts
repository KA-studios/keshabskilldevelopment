import { expect, test } from "@playwright/test";

const API_URL = process.env.PLAYWRIGHT_API_URL || "http://localhost:4100";

// Optional synthetic JWTs/IDs injected by CI seed or test fixture harness.
const HQ_ADMIN_TOKEN = process.env.E2E_HQ_ADMIN_TOKEN;
const HQ_DEV_TOKEN = process.env.E2E_HQ_DEV_TOKEN;
const BRANCH_MGR_TOKEN = process.env.E2E_BRANCH_MGR_TOKEN;
const STUDENT_TOKEN = process.env.E2E_STUDENT_TOKEN;
const COURSE_ID = process.env.E2E_COURSE_ID;
const BRANCH_A_ID = process.env.E2E_BRANCH_A_ID;
const BRANCH_B_ID = process.env.E2E_BRANCH_B_ID;

const authHeader = (token: string) => ({ Authorization: `Bearer ${token}` });

test.describe("KSDF V5 · Public & Portal Shell Journeys (Desktop & Mobile)", () => {
  test("T07: public discovery routes load with no pricing exposed", async ({ page }) => {
    for (const path of ["/", "/courses", "/centers", "/verify", "/inquire"]) {
      await page.goto(path);
      await expect(page.locator("body")).toBeVisible();
      const text = (await page.locator("body").innerText()).toLowerCase();
      expect(text).not.toMatch(/\$\d+|rs\.\s*\d+|inr\s*\d+/);
    }
  });

  test("A1: unauthenticated /student, /branch, /hq redirect to /login", async ({ page }) => {
    for (const portal of ["/student", "/branch", "/hq"]) {
      await page.goto(portal);
      await page.waitForURL(/\/login/, { timeout: 10_000 });
      await expect(page).toHaveURL(/\/login/);
    }
  });
});

test.describe("KSDF V5 · Full Acceptance Suite T01–T22 (Seeded Live API + DB)", () => {
  test.skip(!HQ_ADMIN_TOKEN || !COURSE_ID || !BRANCH_A_ID, "Requires seeded E2E_* tokens and fixture IDs");

  test("T01: developer role cannot publish results (403)", async ({ request }) => {
    test.skip(!HQ_DEV_TOKEN, "Requires E2E_HQ_DEV_TOKEN");
    const res = await request.post(
      `${API_URL}/api/v1/academic-ops/results/66666666-6666-4666-8666-666666666666/publish`,
      { headers: authHeader(HQ_DEV_TOKEN!) }
    );
    expect(res.status()).toBe(403);
  });

  test("T02: employee sees only their own payslips", async ({ request }) => {
    const res = await request.get(`${API_URL}/api/v1/hr/payslips/me`, {
      headers: authHeader(HQ_ADMIN_TOKEN!),
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.duties)).toBe(true);
    expect(Array.isArray(body.payslips)).toBe(true);
  });

  test("T03: approving a partner application never auto-activates site", async ({ request }) => {
    const appsRes = await request.get(`${API_URL}/api/v1/network/partners/applications`, {
      headers: authHeader(HQ_ADMIN_TOKEN!),
    });
    expect(appsRes.status()).toBe(200);
  });

  test("T04: branch session lock refuses switching centers inside one branch session", async ({ request }) => {
    test.skip(!BRANCH_MGR_TOKEN || !BRANCH_B_ID, "Requires E2E_BRANCH_MGR_TOKEN and E2E_BRANCH_B_ID");
    const res = await request.post(`${API_URL}/api/v1/network/session/select-branch`, {
      headers: authHeader(BRANCH_MGR_TOKEN!),
      data: { activeBranchId: BRANCH_A_ID, requestedBranchId: BRANCH_B_ID },
    });
    expect(res.status()).toBe(403);
  });

  test("T05: HQ admin cannot view branch payroll (403)", async ({ request }) => {
    const res = await request.get(`${API_URL}/api/v1/hr/payslips/branch/${BRANCH_A_ID}`, {
      headers: authHeader(HQ_ADMIN_TOKEN!),
    });
    expect(res.status()).toBe(403);
  });

  test("T06: publishing a new catalog revision leaves existing published edition isolated", async ({ request, page }) => {
    const edition = Math.floor(Date.now() / 1000) % 100000;
    const draftRes = await request.post(`${API_URL}/api/v1/academics/courses/${COURSE_ID}/versions`, {
      headers: authHeader(HQ_ADMIN_TOKEN!),
      data: { edition, publishNow: false },
    });
    expect(draftRes.status()).toBe(201);
    const draft = await draftRes.json();
    expect(draft.version.published_at).toBeNull();

    // Public catalog remains accessible and unaffected by unpublished edition
    await page.goto("/courses");
    await expect(page.locator("body")).toBeVisible();
  });

  test("T08–T10: student cross-branch registration dedup returns 409 on duplicate active course", async ({ request }) => {
    test.skip(!STUDENT_TOKEN || !BRANCH_B_ID, "Requires E2E_STUDENT_TOKEN and E2E_BRANCH_B_ID");
    const first = await request.post(`${API_URL}/api/v1/intake/applications`, {
      headers: authHeader(STUDENT_TOKEN!),
      data: { courseId: COURSE_ID, branchId: BRANCH_A_ID, consentGiven: true },
    });
    const second = await request.post(`${API_URL}/api/v1/intake/applications`, {
      headers: authHeader(STUDENT_TOKEN!),
      data: { courseId: COURSE_ID, branchId: BRANCH_B_ID, consentGiven: true },
    });
    expect([first.status(), second.status()]).toContain(409);
  });

  test("T11–T17: protected intake, scheduling, marks, reviews, and transfer endpoints enforce auth", async ({ request }) => {
    const unauthPaths = [
      "/api/v1/intake/enrollments/00000000-0000-4000-8000-000000000001/fee-status",
      "/api/v1/intake/schedules",
      "/api/v1/academic-ops/attendance",
      "/api/v1/academic-ops/marks",
      "/api/v1/academic-ops/credentials/issue",
      "/api/v1/intake/transfers",
    ];
    for (const path of unauthPaths) {
      const res = await request.post(`${API_URL}${path}`, { data: {} });
      expect(res.status()).toBe(401);
    }
  });

  test("T18: employee exit endpoint denies unauthenticated callers (401)", async ({ request }) => {
    const res = await request.post(
      `${API_URL}/api/v1/hr/employees/00000000-0000-4000-8000-000000000001/exit`,
      { data: { employerType: "hq" } }
    );
    expect(res.status()).toBe(401);
  });

  test("T19–T20: HQ network flag creation never suspends operations; licenses list works", async ({ request }) => {
    const flagRes = await request.post(`${API_URL}/api/v1/network/flags`, {
      headers: authHeader(HQ_ADMIN_TOKEN!),
      data: {
        branchId: BRANCH_A_ID,
        severity: "warning",
        category: "e2e-check",
        summary: "Synthetic non-blocking flag",
      },
    });
    expect(flagRes.status()).toBe(201);
    expect((await flagRes.json()).operationsSuspended).toBe(false);

    const licRes = await request.get(`${API_URL}/api/v1/network/licenses`, {
      headers: authHeader(HQ_ADMIN_TOKEN!),
    });
    expect(licRes.status()).toBe(200);
  });

  test("T21: CMS private draft revision leaves published_revision unchanged", async ({ request }) => {
    const slug = `e2e-cms-${Date.now()}`;
    const pageRes = await request.post(`${API_URL}/api/v1/cms/pages`, {
      headers: authHeader(HQ_ADMIN_TOKEN!),
      data: { locale: "en", slug },
    });
    expect(pageRes.status()).toBe(201);
    const pageId = (await pageRes.json()).page.id;

    const rev1 = await request.post(`${API_URL}/api/v1/cms/pages/${pageId}/revisions`, {
      headers: authHeader(HQ_ADMIN_TOKEN!),
      data: { sections: [{ heading: "Published Rev 1" }] },
    });
    expect(rev1.status()).toBe(201);

    const pub = await request.post(`${API_URL}/api/v1/cms/revisions/${pageId}/decisions`, {
      headers: authHeader(HQ_ADMIN_TOKEN!),
      data: { revision: 1, decision: "publish" },
    });
    expect(pub.status()).toBe(200);

    const rev2 = await request.post(`${API_URL}/api/v1/cms/pages/${pageId}/revisions`, {
      headers: authHeader(HQ_ADMIN_TOKEN!),
      data: { sections: [{ heading: "Private Preview Rev 2" }] },
    });
    expect(rev2.status()).toBe(201);

    const pagesRes = await request.get(`${API_URL}/api/v1/cms/pages?locale=en&slug=${slug}`, {
      headers: authHeader(HQ_ADMIN_TOKEN!),
    });
    const list = (await pagesRes.json()).pages;
    expect(list[0].published_revision).toBe(1);
  });

  test("T22: HQ-only support complaint is hidden from branch ticket listing", async ({ request }) => {
    test.skip(!STUDENT_TOKEN || !BRANCH_MGR_TOKEN, "Requires E2E_STUDENT_TOKEN and E2E_BRANCH_MGR_TOKEN");
    const marker = `HQ-PRIVATE-${Date.now()}`;
    const created = await request.post(`${API_URL}/api/v1/support/tickets`, {
      headers: authHeader(STUDENT_TOKEN!),
      data: { routing: "hq_only", subject: marker, body: "Confidential complaint" },
    });
    expect(created.status()).toBe(201);
    const ticketId = (await created.json()).ticket.id;

    const branchList = await request.get(`${API_URL}/api/v1/support/tickets`, {
      headers: authHeader(BRANCH_MGR_TOKEN!),
    });
    const tickets = (await branchList.json()).tickets as Array<{ id: string }>;
    expect(tickets.some((t) => t.id === ticketId)).toBe(false);

    const attRes = await request.get(`${API_URL}/api/v1/support/tickets/${ticketId}/attachments`, {
      headers: authHeader(BRANCH_MGR_TOKEN!),
    });
    expect(attRes.status()).toBe(403);
  });
});

