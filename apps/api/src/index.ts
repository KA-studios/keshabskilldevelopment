import "dotenv/config";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import { z } from "zod";
import { checkDatabase } from "./db.js";
import { academicsRouter } from "./routes/academics.js";
import { academicOpsRouter } from "./routes/academicOps.js";
import { admissionsRouter } from "./routes/admissions.js";
import { authRouter } from "./routes/auth.js";
import { branchRouter } from "./routes/branch.js";
import { cmsRouter } from "./routes/cms.js";
import { credentialsRouter } from "./routes/credentials.js";
import { crmRouter } from "./routes/crm.js";
import { hqRouter } from "./routes/hq.js";
import { hrRouter } from "./routes/hr.js";
import { inquiriesRouter } from "./routes/inquiries.js";
import { intakeRouter } from "./routes/intake.js";
import { networkRouter } from "./routes/network.js";
import { publicRouter } from "./routes/public.js";
import { studentRouter } from "./routes/student.js";
import { supportRouter } from "./routes/support.js";
import { workforceRouter } from "./routes/workforce.js";

const envSchema = z.object({
  API_PORT: z.coerce.number().int().positive().default(4100),
  CORS_ORIGIN: z.string().default("http://localhost:3000"),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
});

const env = envSchema.parse(process.env);
const app = express();

app.use(helmet());
app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }));
app.use(express.json({ limit: "100kb" }));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many authentication requests, please try again later." },
});

const inquiryLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many inquiry requests, please try again later." },
});

app.use("/api/v1/auth", authLimiter, authRouter);
app.use("/api/v1/inquiries", inquiryLimiter, inquiriesRouter);
app.use("/api/v1/intake", intakeRouter);
app.use("/api/v1/admissions", admissionsRouter);
app.use("/api/v1/student", studentRouter);
app.use("/api/v1/branch", branchRouter);
app.use("/api/v1/hq", hqRouter);
app.use("/api/v1/public", publicRouter);
app.use("/api/v1/credentials", credentialsRouter);
app.use("/api/v1/crm", crmRouter);
app.use("/api/v1/cms", cmsRouter);
app.use("/api/v1/workforce", workforceRouter);
app.use("/api/v1/hr", hrRouter);
app.use("/api/v1/support", supportRouter);
app.use("/api/v1/network", networkRouter);
app.use("/api/v1/academics", academicsRouter);
app.use("/api/v1/academic-ops", academicOpsRouter);

app.get("/ready", async (_req, res) => {
  const db = await checkDatabase();
  if (!db.ok) {
    console.error("Readiness check failed:", db.error);
    res.status(503).json({ status: "degraded" });
    return;
  }
  res.json({ status: "ok", db: "connected" });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error("Unhandled API error:", err);
  res.status(500).json({ error: "Internal server error" });
});

app.listen(env.API_PORT, () => {
  console.log(`KSDF API listening on http://localhost:${env.API_PORT}`);
});
