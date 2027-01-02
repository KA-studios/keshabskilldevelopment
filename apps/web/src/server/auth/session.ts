import crypto from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import { NextResponse } from "next/server";
import { QueryTypes } from "sequelize";
import { getSequelize } from "@/server/db/sequelize";

export interface AuthUser {
  id: string;
  email: string;
  jti?: string;
  branchId?: string | null;
}

export const PORTAL_COOKIE_NAME = "ksdf_access_token";
export const HQ_COOKIE_NAME = "ksdf_hq_token";

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(storedHash: string, password: string): boolean {
  if (!storedHash.startsWith("scrypt:")) return false;
  const [, salt, hex] = storedHash.split(":");
  if (!salt || !hex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hex, "hex");
  return (
    derived.length === expected.length &&
    crypto.timingSafeEqual(derived, expected)
  );
}

export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("JWT_SECRET must be set and at least 32 characters long");
  }
  return new TextEncoder().encode(secret);
}

export async function signAccessToken(
  user: AuthUser,
  jti?: string
): Promise<string> {
  const jwt = new SignJWT({ email: user.email, type: "access", scope: "portal" })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience("ksdf-portal")
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime("15m");
  if (jti) jwt.setJti(jti);
  return jwt.sign(getJwtSecret());
}

export async function signHqAccessToken(user: AuthUser): Promise<string> {
  return new SignJWT({ email: user.email, type: "access", scope: "hq" })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience("ksdf-hq")
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime("30m")
    .sign(getJwtSecret());
}

export async function createPortalSession(
  accountId: string,
  jti: string,
  ttlSeconds: number,
  branchId: string | null = null
): Promise<string> {
  const sequelize = getSequelize();
  const refreshToken = crypto.randomBytes(32).toString("hex");
  const refreshHash = hashToken(refreshToken);
  await sequelize.query(
    `INSERT INTO auth_sessions (account_id, jti, refresh_hash, expires_at, branch_id)
     VALUES (:accountId, :jti, :refreshHash, now() + (:ttl || ' seconds')::interval, :branchId)`,
    {
      replacements: {
        accountId,
        jti,
        refreshHash,
        ttl: String(ttlSeconds),
        branchId,
      },
    }
  );
  return refreshToken;
}

export function getPortalRefreshToken(req: Request): string | undefined {
  return extractCookie(req.headers.get("cookie"), "ksdf_refresh_token");
}

export async function revokePortalSessionByJti(jti: string): Promise<void> {
  const sequelize = getSequelize();
  await sequelize
    .query(
      `UPDATE auth_sessions
       SET revoked_at = now()
       WHERE jti = :jti AND revoked_at IS NULL`,
      { replacements: { jti } }
    )
    .catch(() => {});
}

export async function revokeAllAccountSessions(
  accountId: string
): Promise<void> {
  const sequelize = getSequelize();
  await sequelize
    .query(
      `UPDATE auth_sessions
       SET revoked_at = now()
       WHERE account_id = :accountId AND revoked_at IS NULL`,
      { replacements: { accountId } }
    )
    .catch(() => {});
}

function extractCookie(
  cookieHeader: string | null,
  name: string
): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) {
      return decodeURIComponent(rest.join("="));
    }
  }
  return undefined;
}

export async function getAuthUser(req: Request): Promise<AuthUser | null> {
  const authHeader = req.headers.get("authorization");
  let token: string | undefined;

  if (authHeader && authHeader.startsWith("Bearer ")) {
    token = authHeader.slice(7);
  } else {
    token = extractCookie(req.headers.get("cookie"), PORTAL_COOKIE_NAME);
  }

  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, getJwtSecret(), {
      algorithms: ["HS256"],
      audience: "ksdf-portal",
    });
    if (
      payload.type !== "access" ||
      payload.scope !== "portal" ||
      typeof payload.sub !== "string" ||
      typeof payload.email !== "string"
    ) {
      return null;
    }

    const jti = typeof payload.jti === "string" ? payload.jti : undefined;
    const sequelize = getSequelize();

    // Verify account is still active and session (if tracked via jti) is not revoked
    const rows = await sequelize.query<{
      status: string;
      revoked_at: string | null;
      branch_id: string | null;
    }>(
      `SELECT a.status, s.revoked_at, s.branch_id
       FROM accounts a
       LEFT JOIN auth_sessions s ON s.jti = :jti AND s.account_id = a.id
       WHERE a.id = :accountId
       LIMIT 1`,
      {
        type: QueryTypes.SELECT,
        replacements: {
          accountId: payload.sub,
          jti: jti ?? null,
        },
      }
    );

    if (rows.length === 0 || rows[0].status !== "active") {
      return null;
    }
    if (jti && rows[0].revoked_at !== null) {
      return null;
    }
    if (jti) {
      // Ensure tracked session exists and hasn't been revoked
      const sessRows = await sequelize.query<{ id: string }>(
        `SELECT id FROM auth_sessions
         WHERE jti = :jti AND account_id = :accountId AND revoked_at IS NULL AND expires_at > now()
         LIMIT 1`,
        {
          type: QueryTypes.SELECT,
          replacements: { jti, accountId: payload.sub },
        }
      );
      if (sessRows.length === 0) return null;
    }

    return {
      id: payload.sub,
      email: payload.email,
      jti,
      branchId: rows[0].branch_id,
    };
  } catch {
    return null;
  }
}

export async function requireStudentRole(
  req: Request
): Promise<
  | { ok: true; user: AuthUser; roles: string[] }
  | { ok: false; response: NextResponse }
> {
  const user = await getAuthUser(req);
  if (!user) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    };
  }

  const sequelize = getSequelize();
  const rows = await sequelize.query<{ role: string }>(
    `SELECT role
     FROM memberships
     WHERE account_id = :accountId
       AND active = true
       AND (valid_from IS NULL OR valid_from <= now())
       AND (valid_until IS NULL OR valid_until >= now())`,
    { type: QueryTypes.SELECT, replacements: { accountId: user.id } }
  );

  const roles = rows.map((r) => r.role);
  if (!roles.includes("student")) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Forbidden: student access required." },
        { status: 403 }
      ),
    };
  }

  return { ok: true, user, roles };
}

export async function getHqAuthUser(req: Request): Promise<AuthUser | null> {
  const authHeader = req.headers.get("authorization");
  let token: string | undefined;

  if (authHeader && authHeader.startsWith("Bearer ")) {
    token = authHeader.slice(7);
  } else {
    token = extractCookie(req.headers.get("cookie"), HQ_COOKIE_NAME);
  }

  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, getJwtSecret(), {
      algorithms: ["HS256"],
      audience: "ksdf-hq",
    });
    if (
      payload.type !== "access" ||
      payload.scope !== "hq" ||
      typeof payload.sub !== "string" ||
      typeof payload.email !== "string"
    ) {
      return null;
    }
    return { id: payload.sub, email: payload.email };
  } catch {
    return null;
  }
}

export async function getHqOrPortalAuthUser(
  req: Request
): Promise<{ user: AuthUser; isHqSession: boolean } | null> {
  const hqUser = await getHqAuthUser(req);
  if (hqUser) return { user: hqUser, isHqSession: true };
  const portalUser = await getAuthUser(req);
  if (portalUser) return { user: portalUser, isHqSession: false };
  return null;
}
