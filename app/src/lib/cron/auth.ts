import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

/**
 * Guards the cron routes. Fails CLOSED: if CRON_SECRET is not configured the
 * route refuses to run (503) instead of being open to anyone. A wrong or
 * missing bearer token returns 401. Returns null when the caller is allowed.
 *
 * Vercel Cron sends `Authorization: Bearer $CRON_SECRET` automatically when
 * CRON_SECRET is set. Any other scheduler (Railway cron, Cloudflare, etc.)
 * must send the same header.
 */
export function rejectUnauthorizedCron(request: Request): NextResponse | null {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: "CRON_SECRET is not configured." }, { status: 503 });
  }

  const wanted = Buffer.from(`Bearer ${secret}`);
  const received = Buffer.from(request.headers.get("authorization") ?? "");
  if (received.length !== wanted.length || !timingSafeEqual(received, wanted)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}
