import crypto from "node:crypto";
import pg from "pg";

const databaseUrl = process.env.DATABASE_URL;
const configuredPassword = process.env.DEMO_PASSWORD;
const defaultPassword = "KsdfLocalDev2026!";

if (process.env.NODE_ENV === "production") {
  console.error("Error: demo login seeding is disabled in production.");
  process.exit(1);
}
if (!databaseUrl) {
  console.error("Error: DATABASE_URL environment variable is required.");
  process.exit(1);
}
if (configuredPassword !== undefined && configuredPassword.length < 8) {
  console.error("Error: DEMO_PASSWORD must be at least 8 characters.");
  process.exit(1);
}

const password = configuredPassword ?? defaultPassword;
const demoAccounts = [
  "student@ksdf.demo",
  "branch@ksdf.demo",
  "hq@ksdf.demo",
];

function hashPassword(value) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(value, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

const useSsl =
  databaseUrl.includes("neon.tech") || databaseUrl.includes("sslmode=require");
const pool = new pg.Pool({
  connectionString: databaseUrl,
  ssl: useSsl ? { require: true, rejectUnauthorized: false } : undefined,
});

async function seedDemoLogins() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    for (const email of demoAccounts) {
      const result = await client.query(
        `UPDATE accounts
         SET password_hash = $1, status = 'active'
         WHERE email = $2`,
        [hashPassword(password), email]
      );
      if (result.rowCount !== 1) {
        throw new Error(`Expected one seeded account for ${email}; found ${result.rowCount}.`);
      }
    }

    await client.query(
      `INSERT INTO memberships (account_id, role, branch_id, active)
       SELECT id, 'student', NULL, true
       FROM accounts a
       WHERE a.email = 'student@ksdf.demo'
         AND NOT EXISTS (
           SELECT 1 FROM memberships m
           WHERE m.account_id = a.id AND m.role = 'student' AND m.active = true
         )`
    );

    await client.query("COMMIT");
    console.log(
      `Updated ${demoAccounts.length} seeded demo login hashes using scrypt.`
    );
    if (configuredPassword === undefined) {
      console.log("Using the local-only default DEMO_PASSWORD.");
    }
  } catch (error) {
    await client.query("ROLLBACK");
    console.error("Failed to seed demo logins:", error);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

await seedDemoLogins();
