import { Router } from "express";
import { z } from "zod";
import { pool } from "../db.js";
import {
  getActiveMemberships,
  hasAnyRole,
  recordAuditEvent,
} from "../lib/rbac.js";
import { requireAuth } from "../middleware/auth.js";

export const networkRouter = Router();
networkRouter.use(requireAuth);

const PARTNER_REVIEW_ROLES = [
  "admin",
  "hq_admin",
  "hq_operations",
  "hq_partner_reviewer",
] as const;

const FLAG_READ_ROLES = [
  "admin",
  "hq_admin",
  "hq_operations",
  "hq_auditor",
] as const;

const createApplicationSchema = z.object({
  leadId: z.string().uuid(),
  location: z.string().trim().min(2).max(200),
});

const reviewApplicationSchema = z.object({
  decision: z.enum(["approved", "rejected", "returned"]),
  notes: z.string().trim().max(1000).optional(),
  branchCode: z.string().trim().min(2).max(40).optional(),
  branchName: z.string().trim().min(2).max(160).optional(),
  expectedVersion: z.number().int().min(1).optional(),
});

const createAgreementSchema = z.object({
  franchiseApplicationId: z.string().uuid().optional().nullable(),
  branchId: z.string().uuid().optional().nullable(),
  agreementNo: z.string().trim().min(3).max(80),
  status: z.enum(["draft", "signed", "active", "expired", "terminated"]).default("draft"),
  signedAt: z.string().datetime().optional().nullable(),
  expiresAt: z.string().datetime().optional().nullable(),
  documentKey: z.string().trim().max(300).optional().nullable(),
});

const readinessCheckSchema = z.object({
  checklistItem: z.string().trim().min(2).max(160),
  status: z.enum(["pending", "passed", "failed"]),
  notes: z.string().trim().max(1000).optional(),
});

const activateBranchSchema = z.object({
  admissionEnabled: z.boolean().default(false),
});

const createFlagSchema = z.object({
  branchId: z.string().uuid(),
  severity: z.enum(["info", "warning", "critical"]).default("warning"),
  category: z.string().trim().min(2).max(80),
  summary: z.string().trim().min(4).max(1000),
});

const createLicenseSchema = z.object({
  branchId: z.string().uuid(),
  licenseNo: z.string().trim().min(2).max(80),
  issuer: z.string().trim().min(2).max(160),
  expiresAt: z.string().datetime(),
  notes: z.string().trim().max(1000).optional(),
});

const closeBranchSchema = z.object({
  notes: z.string().trim().min(2).max(1000).optional(),
});

const uuidSchema = z.string().uuid();

// --- B1: Partner applications ---
networkRouter.get("/partners/applications", async (req, res) => {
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
    if (!(await hasAnyRole(pool, actorId, PARTNER_REVIEW_ROLES))) {
      res.status(403).json({ error: "Partner review access required" });
      return;
    }
    const result = await pool.query(
      `SELECT fa.id, fa.lead, fa.location, fa.status, fa.version, fa.branch_id,
              fa.reviewed_by, fa.reviewed_at, fa.review_notes, fa.created_at,
              c.name AS contact_name, c.email AS contact_email, c.phone AS contact_phone
       FROM franchise_applications fa
       JOIN crm_leads l ON l.id = fa.lead
       JOIN crm_contacts c ON c.id = l.contact
       ORDER BY fa.created_at DESC`
    );
    res.json({ applications: result.rows });
  } catch (err) {
    console.error("List partner applications error:", err);
    res.status(500).json({ error: "Failed to list partner applications" });
  }
});

networkRouter.post("/partners/applications", async (req, res) => {
  const parsed = createApplicationSchema.safeParse(req.body);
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
    if (!(await hasAnyRole(pool, actorId, PARTNER_REVIEW_ROLES))) {
      res.status(403).json({ error: "Partner review access required" });
      return;
    }
    const result = await pool.query(
      `INSERT INTO franchise_applications (lead, location, status)
       VALUES ($1, $2, 'submitted')
       RETURNING id, lead, location, status, version, branch_id, created_at`,
      [parsed.data.leadId, parsed.data.location]
    );
    const appRow = result.rows[0];
    await recordAuditEvent(pool, actorId, "network.partner_application.created", appRow.id);
    res.status(201).json({ application: appRow });
  } catch (err) {
    console.error("Create partner application error:", err);
    res.status(500).json({ error: "Failed to create partner application" });
  }
});

// T03: Approving a partner application NEVER auto-activates a branch.
networkRouter.post("/partners/applications/:id/review", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid application id" });
    return;
  }
  const parsed = reviewApplicationSchema.safeParse(req.body);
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
    if (!(await hasAnyRole(client, actorId, PARTNER_REVIEW_ROLES))) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "Partner review access required" });
      return;
    }

    const appRes = await client.query<{
      id: string;
      status: string;
      version: number;
      location: string;
      branch_id: string | null;
    }>(
      `SELECT id, status, version, location, branch_id
       FROM franchise_applications
       WHERE id = $1
       FOR UPDATE`,
      [idParsed.data]
    );
    if (appRes.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Partner application not found" });
      return;
    }

    const current = appRes.rows[0];
    if (
      parsed.data.expectedVersion !== undefined &&
      current.version !== parsed.data.expectedVersion
    ) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "Application version conflict" });
      return;
    }

    let createdBranchId = current.branch_id;
    let branchAutoActivated = false;

    if (parsed.data.decision === "approved" && !createdBranchId && parsed.data.branchName) {
      // Strictly inactive & admission disabled until agreement + readiness + explicit HQ activation (T03)
      const branchRes = await client.query<{ id: string }>(
        `INSERT INTO branches (code, name, active, admission_enabled)
         VALUES ($1, $2, false, false)
         RETURNING id`,
        [parsed.data.branchCode ?? null, parsed.data.branchName]
      );
      createdBranchId = branchRes.rows[0].id;
      branchAutoActivated = false;
    }

    const updatedRes = await client.query(
      `UPDATE franchise_applications
       SET status = $1,
           branch_id = $2,
           reviewed_by = $3,
           reviewed_at = now(),
           review_notes = $4,
           version = version + 1
       WHERE id = $5
       RETURNING id, lead, location, status, version, branch_id, reviewed_by, reviewed_at, review_notes`,
      [
        parsed.data.decision,
        createdBranchId,
        actorId,
        parsed.data.notes ?? null,
        idParsed.data,
      ]
    );

    await recordAuditEvent(
      client,
      actorId,
      `network.partner_application.${parsed.data.decision}`,
      idParsed.data,
      { branchId: createdBranchId, autoActivated: branchAutoActivated }
    );

    await client.query("COMMIT");
    res.json({
      application: updatedRes.rows[0],
      autoActivated: false,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    const pgErr = err as { code?: string };
    if (pgErr.code === "23505") {
      res.status(409).json({ error: "Branch code already exists" });
      return;
    }
    console.error("Review partner application error:", err);
    res.status(500).json({ error: "Failed to review partner application" });
  } finally {
    client.release();
  }
});

// --- B1: Partner agreements ---
networkRouter.get("/agreements", async (req, res) => {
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
    if (!(await hasAnyRole(pool, actorId, PARTNER_REVIEW_ROLES))) {
      res.status(403).json({ error: "Partner agreement access required" });
      return;
    }
    const result = await pool.query(
      `SELECT pa.id, pa.franchise_application_id, pa.branch_id, b.name AS branch_name,
              pa.agreement_no, pa.status, pa.signed_at, pa.expires_at,
              pa.document_key, pa.approved_by, pa.created_at
       FROM partner_agreements pa
       LEFT JOIN branches b ON b.id = pa.branch_id
       ORDER BY pa.created_at DESC`
    );
    res.json({ agreements: result.rows });
  } catch (err) {
    console.error("List agreements error:", err);
    res.status(500).json({ error: "Failed to list agreements" });
  }
});

networkRouter.post("/agreements", async (req, res) => {
  const parsed = createAgreementSchema.safeParse(req.body);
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
    if (!(await hasAnyRole(pool, actorId, PARTNER_REVIEW_ROLES))) {
      res.status(403).json({ error: "Partner agreement access required" });
      return;
    }
    const d = parsed.data;
    const result = await pool.query(
      `INSERT INTO partner_agreements
         (franchise_application_id, branch_id, agreement_no, status, signed_at, expires_at, document_key, approved_by)
       VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7, $8)
       RETURNING id, franchise_application_id, branch_id, agreement_no, status, signed_at, expires_at, document_key, approved_by, created_at`,
      [
        d.franchiseApplicationId ?? null,
        d.branchId ?? null,
        d.agreementNo,
        d.status,
        d.signedAt ?? null,
        d.expiresAt ?? null,
        d.documentKey ?? null,
        actorId,
      ]
    );
    await recordAuditEvent(pool, actorId, "network.agreement.created", result.rows[0].id, {
      agreementNo: d.agreementNo,
      status: d.status,
    });
    res.status(201).json({ agreement: result.rows[0] });
  } catch (err) {
    const pgErr = err as { code?: string };
    if (pgErr.code === "23505") {
      res.status(409).json({ error: "Agreement number already exists" });
      return;
    }
    console.error("Create agreement error:", err);
    res.status(500).json({ error: "Failed to create agreement" });
  }
});

// --- B1: Site readiness checks ---
networkRouter.get("/branches/:id/readiness", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid branch id" });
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
    if (!(await hasAnyRole(pool, actorId, PARTNER_REVIEW_ROLES))) {
      res.status(403).json({ error: "HQ operations access required" });
      return;
    }
    const result = await pool.query(
      `SELECT id, branch_id, checklist_item, status, notes, checked_by, checked_at, created_at
       FROM site_readiness_checks
       WHERE branch_id = $1
       ORDER BY checklist_item ASC`,
      [idParsed.data]
    );
    res.json({ checks: result.rows });
  } catch (err) {
    console.error("List readiness checks error:", err);
    res.status(500).json({ error: "Failed to load readiness checks" });
  }
});

networkRouter.post("/branches/:id/readiness", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid branch id" });
    return;
  }
  const parsed = readinessCheckSchema.safeParse(req.body);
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
    if (!(await hasAnyRole(pool, actorId, PARTNER_REVIEW_ROLES))) {
      res.status(403).json({ error: "HQ operations access required" });
      return;
    }
    const result = await pool.query(
      `INSERT INTO site_readiness_checks (branch_id, checklist_item, status, notes, checked_by, checked_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (branch_id, checklist_item)
       DO UPDATE SET status = EXCLUDED.status,
                     notes = EXCLUDED.notes,
                     checked_by = EXCLUDED.checked_by,
                     checked_at = now()
       RETURNING id, branch_id, checklist_item, status, notes, checked_by, checked_at`,
      [
        idParsed.data,
        parsed.data.checklistItem,
        parsed.data.status,
        parsed.data.notes ?? null,
        actorId,
      ]
    );
    await recordAuditEvent(pool, actorId, "network.readiness.updated", idParsed.data, {
      item: parsed.data.checklistItem,
      status: parsed.data.status,
    });
    res.status(201).json({ check: result.rows[0] });
  } catch (err) {
    console.error("Update readiness check error:", err);
    res.status(500).json({ error: "Failed to save readiness check" });
  }
});

// Explicit HQ activation requires active/signed agreement + at least one passed readiness check and zero failed/pending
networkRouter.post("/branches/:id/activate", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid branch id" });
    return;
  }
  const parsed = activateBranchSchema.safeParse(req.body ?? {});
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
    if (!(await hasAnyRole(client, actorId, ["admin", "hq_admin", "hq_operations"]))) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "HQ operations authority required" });
      return;
    }

    const agreementRes = await client.query(
      `SELECT 1 FROM partner_agreements
       WHERE branch_id = $1 AND status IN ('signed', 'active')
       LIMIT 1`,
      [idParsed.data]
    );
    if (agreementRes.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(409).json({
        error: "Branch cannot be activated without a signed or active partner agreement",
      });
      return;
    }

    const checksRes = await client.query<{ total: string; not_passed: string }>(
      `SELECT COUNT(*)::text AS total,
              COUNT(*) FILTER (WHERE status <> 'passed')::text AS not_passed
       FROM site_readiness_checks
       WHERE branch_id = $1`,
      [idParsed.data]
    );
    const total = Number(checksRes.rows[0]?.total ?? 0);
    const notPassed = Number(checksRes.rows[0]?.not_passed ?? 0);
    if (total === 0 || notPassed > 0) {
      await client.query("ROLLBACK");
      res.status(409).json({
        error: "All site readiness checks must pass before branch activation",
      });
      return;
    }

    const branchRes = await client.query(
      `UPDATE branches
       SET active = true, admission_enabled = $2
       WHERE id = $1
       RETURNING id, code, name, active, admission_enabled`,
      [idParsed.data, parsed.data.admissionEnabled]
    );
    if (branchRes.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Branch not found" });
      return;
    }

    await recordAuditEvent(client, actorId, "network.branch.activated", idParsed.data, {
      admissionEnabled: parsed.data.admissionEnabled,
    });

    await client.query("COMMIT");
    res.json({ branch: branchRes.rows[0] });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Activate branch error:", err);
    res.status(500).json({ error: "Failed to activate branch" });
  } finally {
    client.release();
  }
});

// --- T04: Single-branch session enforcement helper endpoint ---
networkRouter.post("/session/select-branch", async (req, res) => {
  const schema = z.object({
    activeBranchId: z.string().uuid(),
    requestedBranchId: z.string().uuid(),
  });
  const parsed = schema.safeParse(req.body);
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
  const memberships = await getActiveMemberships(pool, actorId);
  const isHq = memberships.some((m) =>
    ["admin", "hq_admin", "hq_operations"].includes(m.role)
  );
  if (!isHq && parsed.data.activeBranchId !== parsed.data.requestedBranchId) {
    // T04: One owner with two sites cannot switch centers inside a branch session.
    res.status(403).json({
      error: "Switching centers inside an active branch session is not permitted. Sign in separately for the other branch.",
    });
    return;
  }
  const hasGrant =
    isHq || memberships.some((m) => m.branch_id === parsed.data.requestedBranchId);
  if (!hasGrant) {
    res.status(403).json({ error: "Forbidden for requested branch" });
    return;
  }
  res.json({ activeBranchId: parsed.data.requestedBranchId });
});

// --- E2: Network flags (T19: a flag NEVER suspends operations) ---
networkRouter.get("/flags", async (req, res) => {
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
    if (!(await hasAnyRole(pool, actorId, FLAG_READ_ROLES))) {
      res.status(403).json({ error: "HQ operations access required" });
      return;
    }
    const result = await pool.query(
      `SELECT nf.id, nf.branch_id, b.name AS branch_name, b.active AS branch_active,
              nf.severity, nf.category, nf.summary, nf.status, nf.created_by,
              nf.resolved_by, nf.created_at, nf.resolved_at
       FROM network_flags nf
       JOIN branches b ON b.id = nf.branch_id
       ORDER BY nf.created_at DESC`
    );
    res.json({ flags: result.rows });
  } catch (err) {
    console.error("List flags error:", err);
    res.status(500).json({ error: "Failed to list network flags" });
  }
});

networkRouter.post("/flags", async (req, res) => {
  const parsed = createFlagSchema.safeParse(req.body);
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
    if (!(await hasAnyRole(pool, actorId, ["admin", "hq_admin", "hq_operations"]))) {
      res.status(403).json({ error: "HQ operations access required" });
      return;
    }
    // T19: Explicitly inserts flag only; NEVER updates branches.active or branches.admission_enabled
    const result = await pool.query(
      `INSERT INTO network_flags (branch_id, severity, category, summary, status, created_by)
       VALUES ($1, $2, $3, $4, 'open', $5)
       RETURNING id, branch_id, severity, category, summary, status, created_at`,
      [
        parsed.data.branchId,
        parsed.data.severity,
        parsed.data.category,
        parsed.data.summary,
        actorId,
      ]
    );
    await recordAuditEvent(pool, actorId, "network.flag.created", result.rows[0].id, {
      branchId: parsed.data.branchId,
      severity: parsed.data.severity,
      operationsSuspended: false,
    });
    res.status(201).json({ flag: result.rows[0], operationsSuspended: false });
  } catch (err) {
    console.error("Create flag error:", err);
    res.status(500).json({ error: "Failed to create network flag" });
  }
});

// T19: Restricted export respects role field restrictions (no internal notes/PII for auditor/non-admin)
networkRouter.get("/flags/export", async (req, res) => {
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
    const memberships = await getActiveMemberships(pool, actorId);
    const isOps = memberships.some((m) =>
      ["admin", "hq_admin", "hq_operations"].includes(m.role)
    );
    const isAuditor = memberships.some((m) => m.role === "hq_auditor");
    if (!isOps && !isAuditor) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const result = await pool.query(
      `SELECT nf.id, nf.branch_id, b.code AS branch_code, nf.severity, nf.category,
              nf.status, nf.created_at
              ${isOps ? ", nf.summary" : ""}
       FROM network_flags nf
       JOIN branches b ON b.id = nf.branch_id
       ORDER BY nf.created_at DESC`
    );
    res.json({
      exportedFields: isOps
        ? ["id", "branch_id", "branch_code", "severity", "category", "status", "created_at", "summary"]
        : ["id", "branch_id", "branch_code", "severity", "category", "status", "created_at"],
      rows: result.rows,
    });
  } catch (err) {
    console.error("Export flags error:", err);
    res.status(500).json({ error: "Failed to export flags" });
  }
});

// --- E2: Branch licenses & closure (T20: passing expiry alone changes NO permissions; closure preserves academic access) ---
networkRouter.get("/licenses", async (req, res) => {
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
    if (!(await hasAnyRole(pool, actorId, FLAG_READ_ROLES))) {
      res.status(403).json({ error: "HQ operations access required" });
      return;
    }
    const result = await pool.query(
      `SELECT bl.id, bl.branch_id, b.name AS branch_name, bl.license_no, bl.issuer,
              bl.expires_at, bl.status, bl.closed_at, bl.notes, bl.created_at,
              (bl.expires_at < now()) AS is_past_expiry
       FROM branch_licenses bl
       JOIN branches b ON b.id = bl.branch_id
       ORDER BY bl.expires_at ASC`
    );
    res.json({ licenses: result.rows });
  } catch (err) {
    console.error("List licenses error:", err);
    res.status(500).json({ error: "Failed to list licenses" });
  }
});

networkRouter.post("/licenses", async (req, res) => {
  const parsed = createLicenseSchema.safeParse(req.body);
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
    if (!(await hasAnyRole(pool, actorId, ["admin", "hq_admin", "hq_operations"]))) {
      res.status(403).json({ error: "HQ operations access required" });
      return;
    }
    const d = parsed.data;
    const result = await pool.query(
      `INSERT INTO branch_licenses (branch_id, license_no, issuer, expires_at, status, notes)
       VALUES ($1, $2, $3, $4::timestamptz, 'active', $5)
       RETURNING id, branch_id, license_no, issuer, expires_at, status, notes, created_at`,
      [d.branchId, d.licenseNo, d.issuer, d.expiresAt, d.notes ?? null]
    );
    await recordAuditEvent(pool, actorId, "network.license.created", result.rows[0].id, {
      branchId: d.branchId,
      licenseNo: d.licenseNo,
    });
    res.status(201).json({ license: result.rows[0], permissionsChanged: false });
  } catch (err) {
    const pgErr = err as { code?: string };
    if (pgErr.code === "23505") {
      res.status(409).json({ error: "License number already exists" });
      return;
    }
    console.error("Create license error:", err);
    res.status(500).json({ error: "Failed to create license" });
  }
});

// Explicit closure disables new admissions on the branch while preserving enrollments/academic history & student access
networkRouter.post("/branches/:id/close", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid branch id" });
    return;
  }
  const parsed = closeBranchSchema.safeParse(req.body ?? {});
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
    if (!(await hasAnyRole(client, actorId, ["admin", "hq_admin", "hq_operations"]))) {
      await client.query("ROLLBACK");
      res.status(403).json({ error: "HQ operations access required" });
      return;
    }
    const branchRes = await client.query(
      `UPDATE branches
       SET active = false, admission_enabled = false
       WHERE id = $1
       RETURNING id, code, name, active, admission_enabled`,
      [idParsed.data]
    );
    if (branchRes.rowCount === 0) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Branch not found" });
      return;
    }
    await client.query(
      `UPDATE branch_licenses
       SET status = 'closed', closed_at = now(), notes = COALESCE($2, notes)
       WHERE branch_id = $1 AND status <> 'closed'`,
      [idParsed.data, parsed.data.notes ?? null]
    );
    // Explicitly does NOT delete or deactivate enrollments, attendance, results, or certificates!
    await recordAuditEvent(client, actorId, "network.branch.closed", idParsed.data, {
      notes: parsed.data.notes ?? null,
      academicHistoryPreserved: true,
    });
    await client.query("COMMIT");
    res.json({
      branch: branchRes.rows[0],
      academicHistoryPreserved: true,
    });
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Close branch error:", err);
    res.status(500).json({ error: "Failed to close branch" });
  } finally {
    client.release();
  }
});

