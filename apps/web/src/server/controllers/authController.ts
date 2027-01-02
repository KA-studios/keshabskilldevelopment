import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { QueryTypes } from "sequelize";
import { z } from "zod";
import { sendPasswordResetEmail } from "@/server/auth/email";
import {
  checkAuthRateLimit,
  clearAuthRateLimit,
  getClientIp,
} from "@/server/auth/rateLimit";
import {
  HQ_COOKIE_NAME,
  PORTAL_COOKIE_NAME,
  createPortalSession,
  getAuthUser,
  getHqAuthUser,
  getHqOrPortalAuthUser,
  getPortalRefreshToken,
  hashPassword,
  hashToken,
  revokeAllAccountSessions,
  revokePortalSessionByJti,
  signAccessToken,
  signHqAccessToken,
  verifyPassword,
} from "@/server/auth/session";
import { initModels } from "@/server/db/models";
import { getSequelize } from "@/server/db/sequelize";

const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(200),
});

const registerSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(8).max(200),
  fullName: z.string().trim().min(2).max(160).optional(),
  phone: z.string().trim().max(24).optional(),
});

const forgotPasswordSchema = z.object({
  email: z.string().email().max(254),
});

const resetPasswordSchema = z.object({
  token: z.string().min(20).max(256),
  password: z.string().min(8).max(200),
});

const hqLoginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(200),
});

const ACCESS_TTL_SEC = 15 * 60;
const REFRESH_TTL_SEC = 30 * 24 * 60 * 60;
const HQ_ACCESS_TTL_SEC = 30 * 60;
const RESET_TTL_MINUTES = 30;

function attachSessionCookie(res: NextResponse, accessToken: string) {
  res.cookies.set(PORTAL_COOKIE_NAME, accessToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ACCESS_TTL_SEC,
  });
}

function attachRefreshCookie(res: NextResponse, refreshToken: string) {
  res.cookies.set("ksdf_refresh_token", refreshToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/v1/auth/refresh",
    maxAge: REFRESH_TTL_SEC,
  });
}

async function ensureEnvHqAdmin(email: string, password: string) {
  const envEmail = (
    process.env.HQ_ADMIN_EMAIL ??
    process.env.SUPERADMIN_EMAIL ??
    ""
  )
    .toLowerCase()
    .trim();
  const envPassword =
    process.env.HQ_ADMIN_PASSWORD ?? process.env.SUPERADMIN_PASSWORD ?? "";

  if (!envEmail || !envPassword || email !== envEmail) {
    return null;
  }
  if (password !== envPassword) {
    return null;
  }

  const { Account, Membership } = initModels();
  let account = await Account.findOne({ where: { email: envEmail } });
  if (!account) {
    account = await Account.create({
      email: envEmail,
      password_hash: hashPassword(envPassword),
      status: "active",
    });
  }

  const existingGrant = await Membership.findOne({
    where: { account_id: account.id, role: "hq_admin" },
  });
  if (!existingGrant) {
    await Membership.create({
      account_id: account.id,
      role: "hq_admin",
      branch_id: null,
      active: true,
    });
  } else if (!existingGrant.active) {
    return null;
  }

  return account;
}

export async function login(req: Request) {
  const body = await req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Please enter a valid email and password." },
      { status: 400 }
    );
  }

  const email = parsed.data.email.toLowerCase().trim();
  const ip = getClientIp(req);
  const rateKey = `auth:login:${ip}:${email}`;
  const rate = await checkAuthRateLimit({
    key: rateKey,
    maxAttempts: 10,
    windowSec: 15 * 60,
    lockSec: 15 * 60,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many login attempts. Please try again later." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSec) },
      }
    );
  }

  const { Account } = initModels();
  const account = await Account.findOne({ where: { email } });

  if (!account) {
    return NextResponse.json(
      { error: "Invalid email or password." },
      { status: 401 }
    );
  }
  if (account.status !== "active") {
    return NextResponse.json(
      { error: "Your account is not active. Please contact your KSDF center." },
      { status: 403 }
    );
  }

  const valid = verifyPassword(account.password_hash, parsed.data.password);
  if (!valid) {
    return NextResponse.json(
      { error: "Invalid email or password." },
      { status: 401 }
    );
  }

  const sequelize = getSequelize();
  const memberships = await sequelize.query<{
    role: string;
    branch_id: string | null;
  }>(
    `SELECT role, branch_id
     FROM memberships
     WHERE account_id = :accountId
       AND active = true
       AND (valid_from IS NULL OR valid_from <= now())
       AND (valid_until IS NULL OR valid_until >= now())
     ORDER BY branch_id NULLS LAST, role`,
    { type: QueryTypes.SELECT, replacements: { accountId: account.id } }
  );

  const roles = memberships.map((m) => m.role);
  const branchRoles = new Set([
    "branch_admin",
    "branch_manager",
    "counselor",
    "coordinator",
    "teacher",
    "instructor",
  ]);
  const branchId =
    memberships.find((m) => branchRoles.has(m.role) && m.branch_id)
      ?.branch_id ?? null;
  await clearAuthRateLimit(rateKey);

  const jti = crypto.randomUUID();
  const refreshToken = await createPortalSession(
    account.id,
    jti,
    REFRESH_TTL_SEC,
    branchId
  );
  const accessToken = await signAccessToken(
    { id: account.id, email: account.email },
    jti
  );

  // Never expose raw access tokens in browser JSON responses (cookie-only session)
  const res = NextResponse.json({
    user: {
      id: account.id,
      email: account.email,
      status: account.status,
      roles,
    },
  });
  attachSessionCookie(res, accessToken);
  attachRefreshCookie(res, refreshToken);
  return res;
}

export async function refreshPortalSession(req: Request) {
  const refreshToken = getPortalRefreshToken(req);
  if (!refreshToken) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sequelize = getSequelize();
  const sessions = await sequelize.query<{
    account_id: string;
    email: string;
    jti: string;
    branch_id: string | null;
  }>(
    `SELECT s.account_id, a.email, s.jti, s.branch_id
     FROM auth_sessions s
     JOIN accounts a ON a.id = s.account_id
     WHERE s.refresh_hash = :refreshHash
       AND s.jti IS NOT NULL
       AND s.revoked_at IS NULL
       AND s.expires_at > now()
       AND a.status = 'active'
     LIMIT 1`,
    {
      type: QueryTypes.SELECT,
      replacements: { refreshHash: hashToken(refreshToken) },
    }
  );
  const session = sessions[0];
  if (!session) {
    const res = NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    res.cookies.set("ksdf_refresh_token", "", {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/api/v1/auth/refresh",
      maxAge: 0,
    });
    return res;
  }

  const accessToken = await signAccessToken(
    { id: session.account_id, email: session.email },
    session.jti
  );
  const res = NextResponse.json({ ok: true });
  attachSessionCookie(res, accessToken);
  attachRefreshCookie(res, refreshToken);
  return res;
}

/**
 * Public student self-registration is disabled per KSDF policy.
 * Only authorized HQ/Branch staff may provision accounts via this endpoint.
 */
export async function register(req: Request) {
  const auth = await getHqOrPortalAuthUser(req);
  if (!auth) {
    return NextResponse.json(
      {
        error:
          "Public self-registration is disabled. Student accounts are created by authorized KSDF staff.",
      },
      { status: 403 }
    );
  }

  const { Account, Membership } = initModels();
  const callerRoles = await Membership.findAll({
    where: { account_id: auth.user.id, active: true },
    attributes: ["role"],
    raw: true,
  });
  const canProvision = callerRoles.some((m) =>
    ["hq_admin", "admin", "branch_admin", "branch_manager", "counselor"].includes(
      m.role
    )
  );
  if (!canProvision) {
    return NextResponse.json(
      { error: "Forbidden: insufficient role to create student accounts." },
      { status: 403 }
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = registerSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid account details.", details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const email = parsed.data.email.toLowerCase().trim();
  const sequelize = getSequelize();

  try {
    const existing = await Account.findOne({ where: { email } });
    if (existing) {
      return NextResponse.json(
        { error: "An account with this email already exists." },
        { status: 409 }
      );
    }

    const passwordHash = hashPassword(parsed.data.password);
    const created = await sequelize.transaction(async (t) => {
      const studentNum = `KSDF-${new Date().getUTCFullYear()}-${crypto
        .randomBytes(3)
        .toString("hex")
        .toUpperCase()}`;

      const [account] = await sequelize.query<{
        id: string;
        email: string;
        status: string;
        student_number: string;
      }>(
        `INSERT INTO accounts (email, password_hash, status, student_number, full_name, phone)
         VALUES (:email, :passwordHash, 'active', :studentNum, :fullName, :phone)
         RETURNING id, email, status, student_number`,
        {
          type: QueryTypes.SELECT,
          replacements: {
            email,
            passwordHash,
            studentNum,
            fullName: parsed.data.fullName ?? null,
            phone: parsed.data.phone ?? null,
          },
          transaction: t,
        }
      );

      await Membership.create(
        {
          account_id: account.id,
          role: "student",
          active: true,
        },
        { transaction: t }
      );

      return account;
    });

    return NextResponse.json({ user: created }, { status: 201 });
  } catch (err) {
    console.error("Account provisioning error:", err);
    return NextResponse.json(
      { error: "Unable to create account right now." },
      { status: 500 }
    );
  }
}

export async function logout(req: Request) {
  const user = await getAuthUser(req);
  if (user?.jti) {
    await revokePortalSessionByJti(user.jti);
  }

  const res = NextResponse.json({ ok: true });
  res.cookies.set(PORTAL_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  res.cookies.set("ksdf_refresh_token", "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/api/v1/auth/refresh",
    maxAge: 0,
  });
  return res;
}

export async function forgotPassword(req: Request) {
  const body = await req.json().catch(() => null);
  const parsed = forgotPasswordSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Please enter a valid registered email address." },
      { status: 400 }
    );
  }

  const email = parsed.data.email.toLowerCase().trim();
  const ip = getClientIp(req);
  const rate = await checkAuthRateLimit({
    key: `auth:forgot:${ip}:${email}`,
    maxAttempts: 5,
    windowSec: 15 * 60,
    lockSec: 15 * 60,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many recovery requests. Please try again later." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSec) },
      }
    );
  }

  const genericOk = NextResponse.json({
    ok: true,
    message:
      "If an active account matches that email, password reset instructions have been prepared.",
  });

  try {
    const sequelize = getSequelize();
    const accounts = await sequelize.query<{
      id: string;
      email: string;
      full_name: string | null;
      status: string;
    }>(
      `SELECT id, email, full_name, status
       FROM accounts
       WHERE lower(email) = :email AND status = 'active'
       LIMIT 1`,
      { type: QueryTypes.SELECT, replacements: { email } }
    );

    if (accounts.length === 0) {
      return genericOk;
    }

    const account = accounts[0];
    const rawToken = crypto.randomBytes(32).toString("hex");
    const tokenHash = hashToken(rawToken);

    await sequelize.transaction(async (t) => {
      // Invalidate any prior unused reset tokens for this account
      await sequelize.query(
        `UPDATE password_reset_tokens
         SET used_at = now()
         WHERE account_id = :accountId AND used_at IS NULL`,
        { replacements: { accountId: account.id }, transaction: t }
      );

      await sequelize.query(
        `INSERT INTO password_reset_tokens (account_id, token_hash, expires_at)
         VALUES (:accountId, :tokenHash, now() + (:mins || ' minutes')::interval)`,
        {
          replacements: {
            accountId: account.id,
            tokenHash,
            mins: String(RESET_TTL_MINUTES),
          },
          transaction: t,
        }
      );
    });

    const siteUrl =
      process.env.NEXT_PUBLIC_SITE_URL ??
      new URL(req.url).origin ??
      "http://localhost:3000";
    const resetUrl = `${siteUrl.replace(/\/$/, "")}/reset-password?token=${encodeURIComponent(
      rawToken
    )}`;
    await sendPasswordResetEmail({
      to: account.email,
      resetUrl,
      fullName: account.full_name,
    });

    return genericOk;
  } catch (err) {
    console.error("Forgot password error:", err);
    return NextResponse.json(
      { error: "Unable to process recovery request right now." },
      { status: 500 }
    );
  }
}

export async function verifyResetToken(req: Request) {
  const url = new URL(req.url);
  const rawToken = url.searchParams.get("token")?.trim() ?? "";
  if (rawToken.length < 20) {
    return NextResponse.json({ valid: false }, { status: 400 });
  }

  try {
    const tokenHash = hashToken(rawToken);
    const sequelize = getSequelize();
    const rows = await sequelize.query<{ id: string }>(
      `SELECT id
       FROM password_reset_tokens
       WHERE token_hash = :tokenHash
         AND used_at IS NULL
         AND expires_at > now()
       LIMIT 1`,
      { type: QueryTypes.SELECT, replacements: { tokenHash } }
    );
    return NextResponse.json({ valid: rows.length > 0 });
  } catch (err) {
    console.error("Verify reset token error:", err);
    return NextResponse.json(
      { valid: false, error: "Unable to validate token." },
      { status: 500 }
    );
  }
}

export async function resetPassword(req: Request) {
  const body = await req.json().catch(() => null);
  const parsed = resetPasswordSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Provide a valid reset token and password (minimum 8 characters)." },
      { status: 400 }
    );
  }

  const ip = getClientIp(req);
  const rate = await checkAuthRateLimit({
    key: `auth:reset:${ip}`,
    maxAttempts: 10,
    windowSec: 15 * 60,
    lockSec: 15 * 60,
  });
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "Too many reset attempts. Please try again later." },
      {
        status: 429,
        headers: { "Retry-After": String(rate.retryAfterSec) },
      }
    );
  }

  const tokenHash = hashToken(parsed.data.token.trim());
  const sequelize = getSequelize();

  try {
    const outcome = await sequelize.transaction(async (t) => {
      const tokens = await sequelize.query<{
        id: string;
        account_id: string;
        used_at: string | null;
        expires_at: string;
      }>(
        `SELECT id, account_id, used_at, expires_at
         FROM password_reset_tokens
         WHERE token_hash = :tokenHash
         FOR UPDATE`,
        { type: QueryTypes.SELECT, replacements: { tokenHash }, transaction: t }
      );

      if (tokens.length === 0) {
        return { kind: "invalid" as const };
      }

      const row = tokens[0];
      if (row.used_at !== null) {
        return { kind: "used" as const };
      }
      if (new Date(row.expires_at).getTime() <= Date.now()) {
        return { kind: "expired" as const };
      }

      const newHash = hashPassword(parsed.data.password);
      await sequelize.query(
        `UPDATE accounts
         SET password_hash = :passwordHash, updated_at = now()
         WHERE id = :accountId`,
        {
          replacements: { passwordHash: newHash, accountId: row.account_id },
          transaction: t,
        }
      );

      await sequelize.query(
        `UPDATE password_reset_tokens
         SET used_at = now()
         WHERE account_id = :accountId AND used_at IS NULL`,
        { replacements: { accountId: row.account_id }, transaction: t }
      );

      await sequelize.query(
        `UPDATE auth_sessions
         SET revoked_at = now()
         WHERE account_id = :accountId AND revoked_at IS NULL`,
        { replacements: { accountId: row.account_id }, transaction: t }
      );

      await sequelize
        .query(
          `INSERT INTO audit_events (actor, action, target)
           VALUES (:accountId, 'auth.password.reset', :accountId)`,
          { replacements: { accountId: row.account_id }, transaction: t }
        )
        .catch(() => {});

      return { kind: "ok" as const };
    });

    if (outcome.kind === "invalid") {
      return NextResponse.json(
        { error: "Invalid password reset link." },
        { status: 400 }
      );
    }
    if (outcome.kind === "used") {
      return NextResponse.json(
        { error: "This reset link has already been used." },
        { status: 409 }
      );
    }
    if (outcome.kind === "expired") {
      return NextResponse.json(
        { error: "This reset link has expired. Please request a new one." },
        { status: 410 }
      );
    }

    return NextResponse.json({
      ok: true,
      message: "Password updated successfully. You may now sign in.",
    });
  } catch (err) {
    console.error("Reset password error:", err);
    return NextResponse.json(
      { error: "Unable to reset password right now." },
      { status: 500 }
    );
  }
}

export async function getMe(req: Request) {
  const user = await getAuthUser(req);
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  let memberships: Array<{ id: string; role: string; branch_id: string | null }> = [];
  let profile: {
    id: string;
    email: string;
    status: string;
    full_name: string | null;
    student_number: string | null;
  } = {
    id: user.id,
    email: user.email,
    status: "active",
    full_name: null,
    student_number: null,
  };

  try {
    const sequelize = getSequelize();
    const [accRows, memRows] = await Promise.all([
      sequelize.query<{
        id: string;
        email: string;
        status: string;
        full_name: string | null;
        student_number: string | null;
      }>(
        `SELECT id, email, status, full_name, student_number
         FROM accounts WHERE id = :id LIMIT 1`,
        { type: QueryTypes.SELECT, replacements: { id: user.id } }
      ),
      sequelize.query<{ id: string; role: string; branch_id: string | null }>(
        `SELECT id, role, branch_id
         FROM memberships
         WHERE account_id = :id
           AND active = true
           AND (valid_from IS NULL OR valid_from <= now())
           AND (valid_until IS NULL OR valid_until >= now())`,
        { type: QueryTypes.SELECT, replacements: { id: user.id } }
      ),
    ]);
    if (accRows[0]) profile = accRows[0];
    memberships = memRows;
  } catch (err) {
    console.error("Failed to load memberships in /auth/me:", err);
  }

  return NextResponse.json({
    user: { ...profile, roles: memberships.map((m) => m.role) },
    memberships,
  });
}

export async function hqLogin(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    const parsed = hqLoginSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Please enter a valid email and password." },
        { status: 400 }
      );
    }

    const email = parsed.data.email.toLowerCase().trim();
    const { Account, Membership } = initModels();
    const sequelize = getSequelize();

    let account = await Account.findOne({ where: { email } });
    if (!account) {
      account = await ensureEnvHqAdmin(email, parsed.data.password);
    }

    if (!account) {
      return NextResponse.json(
        { error: "Invalid HQ credentials." },
        { status: 401 }
      );
    }

    if (account.status !== "active") {
      return NextResponse.json(
        { error: "HQ account is not active." },
        { status: 403 }
      );
    }

    const validPassword = verifyPassword(
      account.password_hash,
      parsed.data.password
    );
    if (!validPassword) {
      await sequelize
        .query(
          `INSERT INTO audit_events (actor, action, target)
           VALUES (:actor, 'hq.login.denied', :target)`,
          { replacements: { actor: account.id, target: account.id } }
        )
        .catch(() => {});
      return NextResponse.json(
        { error: "Invalid HQ credentials." },
        { status: 401 }
      );
    }

    await ensureEnvHqAdmin(email, parsed.data.password);

    const memberships = await Membership.findAll({
      where: { account_id: account.id, active: true },
      attributes: ["role", "branch_id"],
      raw: true,
    });

    const hqRoles = memberships
      .filter((m) => m.role.startsWith("hq_") || m.role === "admin")
      .map((m) => m.role);

    if (hqRoles.length === 0) {
      await sequelize
        .query(
          `INSERT INTO audit_events (actor, action, target)
           VALUES (:actor, 'hq.login.forbidden', :target)`,
          { replacements: { actor: account.id, target: account.id } }
        )
        .catch(() => {});
      return NextResponse.json(
        { error: "This account does not have Head Office access." },
        { status: 403 }
      );
    }

    const accessToken = await signHqAccessToken({
      id: account.id,
      email: account.email,
    });

    await sequelize
      .query(
        `INSERT INTO audit_events (actor, action, target)
         VALUES (:actor, 'hq.login.success', :target)`,
        { replacements: { actor: account.id, target: account.id } }
      )
      .catch(() => {});

    const res = NextResponse.json({
      user: { id: account.id, email: account.email, roles: hqRoles },
    });
    res.cookies.set(HQ_COOKIE_NAME, accessToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: HQ_ACCESS_TTL_SEC,
    });
    return res;
  } catch (err) {
    console.error("[hq/login] error:", err);
    return NextResponse.json(
      {
        error:
          process.env.NODE_ENV === "production"
            ? "Unable to sign in right now."
            : err instanceof Error
              ? err.message
              : "Unexpected login error.",
      },
      { status: 500 }
    );
  }
}

export async function hqLogout(req: Request) {
  const user = await getHqAuthUser(req);
  if (user) {
    const sequelize = getSequelize();
    await sequelize
      .query(
        `INSERT INTO audit_events (actor, action, target)
         VALUES (:actor, 'hq.logout', :target)`,
        { replacements: { actor: user.id, target: user.id } }
      )
      .catch(() => {});
  }

  const res = NextResponse.json({ ok: true });
  res.cookies.set(HQ_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
  return res;
}

// Keep unused export check clean for external callers
export { revokeAllAccountSessions };
