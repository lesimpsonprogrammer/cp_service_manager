import { afterEach, describe, expect, it } from "vitest";
import { rejectUnauthorizedCron } from "@/lib/cron/auth";

const req = (auth?: string) => new Request("https://x.test/api/cron/a", { headers: auth ? { authorization: auth } : {} });

describe("rejectUnauthorizedCron", () => {
  const original = process.env.CRON_SECRET;
  afterEach(() => {
    if (original === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = original;
  });

  it("fails closed when CRON_SECRET is not set", () => {
    delete process.env.CRON_SECRET;
    expect(rejectUnauthorizedCron(req())?.status).toBe(503);
    expect(rejectUnauthorizedCron(req("Bearer undefined"))?.status).toBe(503);
  });

  it("rejects missing or wrong tokens", () => {
    process.env.CRON_SECRET = "s3cret";
    expect(rejectUnauthorizedCron(req())?.status).toBe(401);
    expect(rejectUnauthorizedCron(req("Bearer nope"))?.status).toBe(401);
    expect(rejectUnauthorizedCron(req("s3cret"))?.status).toBe(401);
  });

  it("allows the correct bearer token", () => {
    process.env.CRON_SECRET = "s3cret";
    expect(rejectUnauthorizedCron(req("Bearer s3cret"))).toBeNull();
  });
});
