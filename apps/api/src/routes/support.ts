import { Router } from "express";
import { z } from "zod";
import { pool } from "../db.js";
import {
  getActiveMemberships,
  hasAnyRole,
  recordAuditEvent,
} from "../lib/rbac.js";
import { requireAuth } from "../middleware/auth.js";

export const supportRouter = Router();
supportRouter.use(requireAuth);

const HQ_SUPPORT_ROLES = ["admin", "hq_admin", "hq_operations", "hq_support"] as const;

const createNoticeSchema = z.object({
  scope: z.enum(["global", "branch", "hq"]),
  branchId: z.string().uuid().optional().nullable(),
  title: z.string().trim().min(2).max(200),
  body: z.string().trim().min(2).max(4000),
});

const createTicketSchema = z.object({
  routing: z.enum(["hq_only", "branch"]),
  branchId: z.string().uuid().optional().nullable(),
  subject: z.string().trim().min(3).max(200),
  body: z.string().trim().min(4).max(4000),
});

const attachmentSchema = z.object({
  filename: z.string().trim().min(1).max(200),
  contentType: z.string().trim().min(3).max(120),
  objectKey: z.string().trim().min(3).max(300),
});

const uuidSchema = z.string().uuid();

// E3: Notices
supportRouter.get("/notices", async (req, res) => {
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
    const isHq = memberships.some((m) => m.role.startsWith("hq_") || m.role === "admin");
    const branchIds = memberships
      .map((m) => m.branch_id)
      .filter((id): id is string => id !== null);

    const result = await pool.query(
      `SELECT id, scope, branch_id, title, body, published_at
       FROM notices
       WHERE scope = 'global'
          OR ($1::boolean AND scope = 'hq')
          OR (scope = 'branch' AND branch_id = ANY($2::uuid[]))
       ORDER BY published_at DESC
       LIMIT 50`,
      [isHq, branchIds]
    );
    res.json({ notices: result.rows });
  } catch (err) {
    console.error("List notices error:", err);
    res.status(500).json({ error: "Failed to load notices" });
  }
});

supportRouter.post("/notices", async (req, res) => {
  const parsed = createNoticeSchema.safeParse(req.body);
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
    const d = parsed.data;
    const isHq = await hasAnyRole(pool, actorId, ["admin", "hq_admin", "hq_operations"]);
    if ((d.scope === "global" || d.scope === "hq") && !isHq) {
      res.status(403).json({ error: "HQ access required to publish global or HQ notices" });
      return;
    }
    const result = await pool.query(
      `INSERT INTO notices (scope, branch_id, title, body, published_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, scope, branch_id, title, body, published_at`,
      [d.scope, d.scope === "branch" ? d.branchId ?? null : null, d.title, d.body, actorId]
    );
    await recordAuditEvent(pool, actorId, "support.notice.published", result.rows[0].id);
    res.status(201).json({ notice: result.rows[0] });
  } catch (err) {
    console.error("Create notice error:", err);
    res.status(500).json({ error: "Failed to publish notice" });
  }
});

// E3 / T22: Create support ticket (hq_only stays private from branch staff)
supportRouter.post("/tickets", async (req, res) => {
  const parsed = createTicketSchema.safeParse(req.body);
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
    const d = parsed.data;
    const result = await pool.query(
      `INSERT INTO support_tickets (created_by, routing, branch_id, subject, body, status)
       VALUES ($1, $2, $3, $4, $5, 'open')
       RETURNING id, routing, branch_id, subject, status, created_at`,
      [actorId, d.routing, d.routing === "branch" ? d.branchId ?? null : null, d.subject, d.body]
    );
    await recordAuditEvent(pool, actorId, "support.ticket.created", result.rows[0].id, {
      routing: d.routing,
    });
    res.status(201).json({ ticket: result.rows[0] });
  } catch (err) {
    console.error("Create ticket error:", err);
    res.status(500).json({ error: "Failed to create support ticket" });
  }
});

// E3 / T22: Ticket listing strictly excludes hq_only from branch accounts
supportRouter.get("/tickets", async (req, res) => {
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
    const isHqSupport = memberships.some((m) =>
      (HQ_SUPPORT_ROLES as readonly string[]).includes(m.role)
    );
    const branchIds = memberships
      .map((m) => m.branch_id)
      .filter((id): id is string => id !== null);

    if (isHqSupport) {
      const result = await pool.query(
        `SELECT id, created_by, routing, branch_id, subject, body, status, created_at
         FROM support_tickets
         ORDER BY created_at DESC
         LIMIT 100`
      );
      res.json({ tickets: result.rows });
      return;
    }

    // Branch staff or ticket owner: NEVER expose other users' hq_only tickets
    const result = await pool.query(
      `SELECT id, created_by, routing, branch_id, subject, body, status, created_at
       FROM support_tickets
       WHERE created_by = $1
          OR (routing = 'branch' AND branch_id = ANY($2::uuid[]))
       ORDER BY created_at DESC
       LIMIT 100`,
      [actorId, branchIds]
    );
    res.json({ tickets: result.rows });
  } catch (err) {
    console.error("List tickets error:", err);
    res.status(500).json({ error: "Failed to load tickets" });
  }
});

// E3 / T22: Attachment access strictly mirrors ticket hq_only scope
supportRouter.get("/tickets/:id/attachments", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid ticket id" });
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
    const ticketRes = await pool.query<{
      id: string;
      created_by: string;
      routing: string;
      branch_id: string | null;
    }>(
      `SELECT id, created_by, routing, branch_id FROM support_tickets WHERE id = $1`,
      [idParsed.data]
    );
    if (ticketRes.rowCount === 0) {
      res.status(404).json({ error: "Ticket not found" });
      return;
    }
    const ticket = ticketRes.rows[0];
    const memberships = await getActiveMemberships(pool, actorId);
    const isHqSupport = memberships.some((m) =>
      (HQ_SUPPORT_ROLES as readonly string[]).includes(m.role)
    );
    const isOwner = ticket.created_by === actorId;
    const isBranchStaff =
      ticket.routing === "branch" &&
      ticket.branch_id !== null &&
      memberships.some((m) => m.branch_id === ticket.branch_id);

    if (!isHqSupport && !isOwner && !isBranchStaff) {
      res.status(403).json({
        error: "Forbidden: HQ-only ticket attachments are private from branch accounts",
      });
      return;
    }
    const attRes = await pool.query(
      `SELECT id, ticket_id, filename, content_type, object_key, created_at
       FROM ticket_attachments
       WHERE ticket_id = $1
       ORDER BY created_at ASC`,
      [ticket.id]
    );
    res.json({ attachments: attRes.rows });
  } catch (err) {
    console.error("Ticket attachments error:", err);
    res.status(500).json({ error: "Failed to load ticket attachments" });
  }
});

supportRouter.post("/tickets/:id/attachments", async (req, res) => {
  const idParsed = uuidSchema.safeParse(req.params.id);
  if (!idParsed.success) {
    res.status(400).json({ error: "Invalid ticket id" });
    return;
  }
  const parsed = attachmentSchema.safeParse(req.body);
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
    const ticketRes = await pool.query<{ id: string; created_by: string; routing: string }>(
      `SELECT id, created_by, routing FROM support_tickets WHERE id = $1`,
      [idParsed.data]
    );
    if (ticketRes.rowCount === 0) {
      res.status(404).json({ error: "Ticket not found" });
      return;
    }
    const isHqSupport = await hasAnyRole(pool, actorId, HQ_SUPPORT_ROLES);
    if (ticketRes.rows[0].created_by !== actorId && !isHqSupport) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    const result = await pool.query(
      `INSERT INTO ticket_attachments (ticket_id, filename, content_type, object_key, uploaded_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, ticket_id, filename, content_type, object_key, created_at`,
      [
        idParsed.data,
        parsed.data.filename,
        parsed.data.contentType,
        parsed.data.objectKey,
        actorId,
      ]
    );
    await recordAuditEvent(pool, actorId, "support.attachment.added", result.rows[0].id);
    res.status(201).json({ attachment: result.rows[0] });
  } catch (err) {
    console.error("Add attachment error:", err);
    res.status(500).json({ error: "Failed to add attachment" });
  }
});

