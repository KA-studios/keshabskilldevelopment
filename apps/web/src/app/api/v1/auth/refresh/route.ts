import { refreshPortalSession } from "@/server/controllers/authController";

export async function POST(req: Request) {
  return refreshPortalSession(req);
}
