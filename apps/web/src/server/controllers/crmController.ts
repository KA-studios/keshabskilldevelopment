import { NextResponse } from "next/server";
import { QueryTypes } from "sequelize";
import { z } from "zod";
import { getHqAuthUser, getHqOrPortalAuthUser } from "@/server/auth/session";
import { initModels } from "@/server/db/models";
import { getSequelize } from "@/server/db/sequelize";

const inquirySchema = z.object({
  enquiryType: z.enum(["Student", "Partner"]).default("Student"),
  fullName: z.string().min(2).max(120),
  phone: z.string().min(10).max(20),
  email: z.string().email().max(254).optional().or(z.literal("")),
  qualification: z.string().max(120).optional(),
  district: z.enum(["Jajpur", "Cuttack", "Bhubaneswar"]).default("Jajpur"),
  interest: z.string().min(2).max(160),
  message: z.string().max(1000).optional(),
});

const BRANCH_CODE_BY_DISTRICT: Record<string, string> = {
  Jajpur: "JJP-01",
  Cuttack: "CTC-01",
  Bhubaneswar: "BBS-01",
};

const branchParamSchema = z.string().uuid().optional();
const uuidSchema = z.string().uuid();

const patchLeadSchema = z.object({
  branchId: z.string().uuid().nullable(),
});

const transitionSchema = z.object({
  stage: z.enum([
    "new",
    "contacted",
    "counseling",
    "applied",
    "enrolled",
    "closed",
  ]),
  expectedVersion: z.number().int().min(1),
});

export async function createInquiry(req: Request) {
  const body = await req.json().catch(() => null);
  const parsed = inquirySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Please check your enquiry details.",
        details: parsed.error.flatten(),
      },
      { status: 400 }
    );
  }

  const { enquiryType, fullName, phone, email, district, interest, message } =
    parsed.data;
  const cleanPhone = phone.trim();
  const cleanEmail = email?.trim().toLowerCase() || null;
  const pipeline = enquiryType === "Partner" ? "partner" : "student";
  const branchCode = BRANCH_CODE_BY_DISTRICT[district];

  const sequelize = getSequelize();

  try {
    const result = await sequelize.transaction(async (t) => {
      const identityKeys = [`phone:${cleanPhone}`];
      if (cleanEmail) identityKeys.push(`email:${cleanEmail}`);
      for (const identity of identityKeys.sort()) {
        await sequelize.query(
          `SELECT pg_advisory_xact_lock(hashtext(:identity))`,
          { replacements: { identity }, transaction: t }
        );
      }

      const branchRows = await sequelize.query<{ id: string }>(
        `SELECT id FROM branches WHERE code = :code LIMIT 1`,
        {
          type: QueryTypes.SELECT,
          replacements: { code: branchCode },
          transaction: t,
        }
      );
      const branchId = branchRows[0]?.id ?? null;

      const existingContacts = await sequelize.query<{ id: string }>(
        `SELECT id FROM crm_contacts
         WHERE phone = :phone OR (:email IS NOT NULL AND lower(email) = :email)
         LIMIT 1
         FOR UPDATE`,
        {
          type: QueryTypes.SELECT,
          replacements: { phone: cleanPhone, email: cleanEmail },
          transaction: t,
        }
      );

      let contactId: string;
      if (existingContacts.length > 0) {
        contactId = existingContacts[0].id;
      } else {
        const inserted = await sequelize.query<{ id: string }>(
          `INSERT INTO crm_contacts (name, phone, email)
           VALUES (:name, :phone, :email)
           RETURNING id`,
          {
            type: QueryTypes.SELECT,
            replacements: {
              name: fullName.trim(),
              phone: cleanPhone,
              email: cleanEmail,
            },
            transaction: t,
          }
        );
        contactId = inserted[0].id;
      }

      const existingLeads = await sequelize.query<{ id: string }>(
        `SELECT id
         FROM crm_leads
         WHERE contact = :contactId AND pipeline = :pipeline
         ORDER BY created_at ASC
         LIMIT 1
         FOR UPDATE`,
        {
          type: QueryTypes.SELECT,
          replacements: {
            contactId,
            pipeline,
          },
          transaction: t,
        }
      );
      const leadRows =
        existingLeads.length > 0
          ? existingLeads
          : await sequelize.query<{ id: string }>(
              `INSERT INTO crm_leads (contact, pipeline, stage, branch, source, version)
               VALUES (:contactId, :pipeline, 'new', :branchId, :source, 1)
               RETURNING id`,
              {
                type: QueryTypes.SELECT,
                replacements: {
                  contactId,
                  pipeline,
                  branchId,
                  source: `web:${interest}${message ? ` | ${message.slice(0, 120)}` : ""}`,
                },
                transaction: t,
              }
            );
      const leadId = leadRows[0].id;

      if (pipeline === "partner") {
        const existingApplications = await sequelize.query<{ id: string }>(
          `SELECT id FROM franchise_applications WHERE lead = :leadId LIMIT 1`,
          {
            type: QueryTypes.SELECT,
            replacements: { leadId },
            transaction: t,
          }
        );
        if (existingApplications.length === 0) {
          await sequelize.query(
            `INSERT INTO franchise_applications (lead, location, status, version)
             VALUES (:leadId, :location, 'submitted', 1)`,
            {
              replacements: { leadId, location: district },
              transaction: t,
            }
          );
        }
      }

      return { leadId, branchId };
    });

    return NextResponse.json(
      { ok: true, leadId: result.leadId, pipeline },
      { status: 201 }
    );
  } catch (err) {
    console.error("Inquiry submission failed:", err);
    return NextResponse.json(
      { error: "Unable to record enquiry right now. Please try again." },
      { status: 500 }
    );
  }
}

export async function listCrmLeads(req: Request) {
  const auth = await getHqOrPortalAuthUser(req);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { Membership } = initModels();
  const memberships = await Membership.findAll({
    where: { account_id: auth.user.id, active: true },
    attributes: ["role", "branch_id"],
    raw: true,
  });
  const scopedMemberships =
    !auth.isHqSession && auth.user.branchId
      ? memberships.filter((membership) => membership.branch_id === auth.user.branchId)
      : memberships;

  const isGlobal =
    auth.isHqSession &&
    scopedMemberships.some((m) =>
      ["hq_admin", "hq_operations", "hq_auditor", "admin"].includes(m.role)
    );
  const branchRoles = new Set([
    "branch_admin",
    "branch_manager",
    "counselor",
    "coordinator",
  ]);
  const scopedBranchIds = scopedMemberships
    .filter((m) => branchRoles.has(m.role) && m.branch_id)
    .map((m) => m.branch_id as string);

  if (!isGlobal && scopedBranchIds.length === 0) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const url = new URL(req.url);
  const rawBranch = url.searchParams.get("branch") ?? undefined;
  const parsed = branchParamSchema.safeParse(rawBranch);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid branch ID" }, { status: 400 });
  }

  const requestedBranch = parsed.data;
  if (
    requestedBranch &&
    !isGlobal &&
    !scopedBranchIds.includes(requestedBranch)
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const sequelize = getSequelize();
  try {
    const whereClause = requestedBranch
      ? "WHERE l.branch = :branchId"
      : isGlobal
        ? ""
        : "WHERE l.branch = ANY(:branchIds::uuid[])";

    const leads = await sequelize.query(
      `SELECT l.id, c.name AS contact_name, c.phone AS contact_phone,
              l.pipeline, l.stage, l.version, l.branch AS branch_id
       FROM crm_leads l
       JOIN crm_contacts c ON c.id = l.contact
       ${whereClause}
       ORDER BY l.created_at DESC
       LIMIT 100`,
      {
        type: QueryTypes.SELECT,
        replacements: {
          branchId: requestedBranch ?? null,
          branchIds: scopedBranchIds,
        },
      }
    );

    return NextResponse.json({ leads });
  } catch (err) {
    const code = (err as { original?: { code?: string } })?.original?.code;
    if (code === "42P01") {
      return NextResponse.json({ leads: [] });
    }
    return NextResponse.json(
      { error: "Unable to load CRM leads" },
      { status: 500 }
    );
  }
}

export async function updateCrmLead(req: Request, id: string) {
  const user = await getHqAuthUser(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: "Invalid lead ID" }, { status: 400 });
  }

  const { Membership } = initModels();
  const memberships = await Membership.findAll({
    where: { account_id: user.id, active: true },
    attributes: ["role"],
    raw: true,
  });
  if (
    !memberships.some((m) =>
      ["hq_admin", "hq_operations", "admin"].includes(m.role)
    )
  ) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const parsed = patchLeadSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid branch assignment" },
      { status: 400 }
    );
  }

  const sequelize = getSequelize();
  const rows = await sequelize.query<{ id: string; branch: string | null }>(
    `UPDATE crm_leads SET branch = :branchId WHERE id = :id RETURNING id, branch`,
    {
      type: QueryTypes.SELECT,
      replacements: { id, branchId: parsed.data.branchId },
    }
  );
  if (!rows.length) {
    return NextResponse.json({ error: "Lead not found" }, { status: 404 });
  }

  await sequelize
    .query(
      `INSERT INTO audit_events (actor, action, target)
       VALUES (:actor, 'crm.lead.reassign', :target)`,
      { replacements: { actor: user.id, target: id } }
    )
    .catch(() => {});

  return NextResponse.json({ ok: true, lead: rows[0] });
}

export async function transitionCrmLead(req: Request, id: string) {
  const auth = await getHqOrPortalAuthUser(req);
  if (!auth) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json({ error: "Invalid lead ID" }, { status: 400 });
  }

  const body = await req.json().catch(() => null);
  const parsed = transitionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid transition payload" },
      { status: 400 }
    );
  }

  const { Membership } = initModels();
  const memberships = await Membership.findAll({
    where: { account_id: auth.user.id, active: true },
    attributes: ["role", "branch_id"],
    raw: true,
  });
  const scopedMemberships =
    !auth.isHqSession && auth.user.branchId
      ? memberships.filter((membership) => membership.branch_id === auth.user.branchId)
      : memberships;

  const isGlobal =
    auth.isHqSession &&
    scopedMemberships.some((m) => ["hq_admin", "admin"].includes(m.role));
  const scopedBranchIds = scopedMemberships
    .filter(
      (m) =>
        ["branch_admin", "branch_manager", "counselor", "coordinator"].includes(
          m.role
        ) && m.branch_id
    )
    .map((m) => m.branch_id as string);

  if (!isGlobal && scopedBranchIds.length === 0) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const sequelize = getSequelize();
  const updated = await sequelize.query<{
    id: string;
    stage: string;
    version: number;
  }>(
    `UPDATE crm_leads
     SET stage = :stage, version = version + 1
     WHERE id = :id
       AND version = :expectedVersion
       ${isGlobal ? "" : "AND branch = ANY(:branchIds::uuid[])"}
     RETURNING id, stage, version`,
    {
      type: QueryTypes.SELECT,
      replacements: {
        id,
        stage: parsed.data.stage,
        expectedVersion: parsed.data.expectedVersion,
        branchIds: scopedBranchIds,
      },
    }
  );

  if (updated.length === 0) {
    return NextResponse.json(
      { error: "Lead not found, out of scope, or version conflict." },
      { status: 409 }
    );
  }

  await sequelize
    .query(
      `INSERT INTO audit_events (actor, action, target)
       VALUES (:actor, 'crm.lead.transition', :target)`,
      { replacements: { actor: auth.user.id, target: id } }
    )
    .catch(() => {});

  return NextResponse.json({ lead: updated[0] });
}
