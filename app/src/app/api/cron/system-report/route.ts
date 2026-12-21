import { NextResponse } from "next/server";
import { rejectUnauthorizedCron } from "@/lib/cron/auth";
import { reportJob } from "@/lib/webhooks/emit";
import { sendSystemReports } from "@/lib/reports/systemReport";

/**
 * Invoked daily by Vercel Cron (see vercel.json). Sends every org's human
 * owner/admins a digest of new clients, new logins, and invoice status —
 * signed as Jaren CP. See `sendDueContractReminders` for the same
 * CRON_SECRET check pattern this mirrors.
 */
export async function GET(request: Request) {
  const denied = rejectUnauthorizedCron(request);
  if (denied) return denied;

  const result = await reportJob("system-report", () => sendSystemReports());
  return NextResponse.json(result);
}
