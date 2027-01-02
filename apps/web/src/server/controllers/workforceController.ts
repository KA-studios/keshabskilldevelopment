import { NextResponse } from "next/server";
import { QueryTypes } from "sequelize";
import { z } from "zod";
import {
  getHqAuthUser,
  getHqOrPortalAuthUser,
  hashPassword,
} from "@/server/auth/session";
import { initModels } from "@/server/db/models";
import { getSequelize } from "@/server/db/sequelize";

const uuidSchema = z.string().uuid();

const createEmployeeSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(8).max(200).optional(),
  role: z.enum([
    "hq_admin",
    "hq_academic",
    "hq_academics",
    "hq_exams",
    "hq_credentials",
    "hq_operations",
    "hq_hr",
    "hq_workforce",
    "hq_cms",
    "hq_auditor",
    "branch_admin",
    "branch_manager",
    "counselor",
    "coordinator",
    "teacher",
    "instructor",
  ]),
  branchId: z.string().uuid().optional().nullable(),
});

export async function listEmployees(req: Request) {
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
      ["hq_admin", "hq_workforce", "hq_hr", "hq_auditor", "admin"].includes(
        m.role
      )
    );
  const scopedBranchIds = scopedMemberships
    .filter(
      (m) =>
        ["branch_admin", "branch_manager", "coordinator"].includes(m.role) &&
        m.branch_id
    )
    .map((m) => m.branch_id as string);

  if (!isGlobal && scopedBranchIds.length === 0) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const sequelize = getSequelize();
  try {
    const whereClause = isGlobal
      ? ""
      : "WHERE m.branch_id = ANY(:branchIds::uuid[])";

    const employees = await sequelize.query(
      `SELECT m.id, a.email, m.role, m.branch_id,
              CASE WHEN m.active THEN 'active' ELSE 'suspended' END AS membership_status,
              NULL::text AS valid_until
       FROM memberships m
       JOIN accounts a ON a.id = m.account_id
       ${whereClause}
       ORDER BY m.created_at DESC
       LIMIT 200`,
      {
        type: QueryTypes.SELECT,
        replacements: { branchIds: scopedBranchIds },
      }
    );

    return NextResponse.json({ employees });
  } catch {
    return NextResponse.json(
      { error: "Unable to load employee directory" },
      { status: 500 }
    );
  }
}

export async function createEmployee(req: Request) {
  const user = await getHqAuthUser(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { Membership, Account } = initModels();
  const actorMemberships = await Membership.findAll({
    where: { account_id: user.id, active: true },
    attributes: ["role"],
    raw: true,
  });

  const canManage = actorMemberships.some((m) =>
    ["hq_admin", "hq_workforce", "hq_hr", "admin"].includes(m.role)
  );
  if (!canManage) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json().catch(() => null);
  const parsed = createEmployeeSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid assignment payload", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const email = parsed.data.email.toLowerCase().trim();
  let targetAccount = await Account.findOne({ where: { email } });

  if (!targetAccount) {
    if (!parsed.data.password) {
      return NextResponse.json(
        {
          error:
            "Provide an initial password (8+ chars) to create this new HQ/staff user.",
        },
        { status: 400 }
      );
    }
    targetAccount = await Account.create({
      email,
      password_hash: hashPassword(parsed.data.password),
      status: "active",
    });
  } else if (parsed.data.password) {
    await targetAccount.update({
      password_hash: hashPassword(parsed.data.password),
    });
  }

  const existingGrant = await Membership.findOne({
    where: {
      account_id: targetAccount.id,
      role: parsed.data.role,
      branch_id: parsed.data.branchId ?? null,
    },
  });

  const membership = existingGrant
    ? await existingGrant.update({ active: true })
    : await Membership.create({
        account_id: targetAccount.id,
        role: parsed.data.role,
        branch_id: parsed.data.branchId ?? null,
        active: true,
      });

  const sequelize = getSequelize();
  await sequelize
    .query(
      `INSERT INTO audit_events (actor, action, target)
       VALUES (:actor, 'workforce.assign', :target)`,
      { replacements: { actor: user.id, target: targetAccount.id } }
    )
    .catch(() => {});

  return NextResponse.json({ membership }, { status: 201 });
}

export async function suspendEmployee(req: Request, id: string) {
  const user = await getHqAuthUser(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!uuidSchema.safeParse(id).success) {
    return NextResponse.json(
      { error: "Invalid membership ID" },
      { status: 400 }
    );
  }

  const { Membership } = initModels();
  const actorMemberships = await Membership.findAll({
    where: { account_id: user.id, active: true },
    attributes: ["role"],
    raw: true,
  });

  const canSuspend = actorMemberships.some((m) =>
    ["hq_admin", "hq_workforce", "admin"].includes(m.role)
  );
  if (!canSuspend) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const sequelize = getSequelize();
  const suspended = await sequelize.transaction(async (transaction) => {
    const membership = await Membership.findByPk(id, { transaction });
    if (!membership) return false;

    await membership.update({ active: false }, { transaction });
    await sequelize.query(
      `UPDATE auth_sessions
       SET revoked_at = now()
       WHERE account_id = :accountId AND revoked_at IS NULL`,
      { replacements: { accountId: membership.account_id }, transaction }
    );
    await sequelize.query(
      `INSERT INTO audit_events (actor, action, target)
       VALUES (:actor, 'workforce.suspend', :target)`,
      { replacements: { actor: user.id, target: id }, transaction }
    );
    return true;
  });
  if (!suspended) {
    return NextResponse.json(
      { error: "Membership not found" },
      { status: 404 }
    );
  }

  return NextResponse.json({ ok: true, id, membership_status: "suspended" });
}
