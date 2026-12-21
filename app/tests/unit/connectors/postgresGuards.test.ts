import { afterEach, describe, expect, it } from "vitest";
import { assertSingleReadOnlyStatement, resolvePublicHost } from "@/lib/connectors/adapters/postgresGuards";

describe("assertSingleReadOnlyStatement", () => {
  it("accepts plain select / with and strips a trailing semicolon", () => {
    expect(assertSingleReadOnlyStatement("select * from t;")).toBe("select * from t");
    expect(assertSingleReadOnlyStatement("  WITH a AS (select 1) select * from a ; -- done\n")).toBe(
      "WITH a AS (select 1) select * from a"
    );
  });

  it("allows semicolons inside strings, identifiers and comments", () => {
    expect(() => assertSingleReadOnlyStatement("select 'a;b' as \"x;y\" -- c;d\nfrom t")).not.toThrow();
    expect(() => assertSingleReadOnlyStatement("select 1 /* ; drop table t */")).not.toThrow();
    expect(() => assertSingleReadOnlyStatement("select 'it''s; fine'")).not.toThrow();
  });

  it("rejects non-select statements", () => {
    expect(() => assertSingleReadOnlyStatement("delete from t")).toThrow(/Only SELECT/);
    expect(() => assertSingleReadOnlyStatement("selectx 1")).toThrow(/Only SELECT/);
    expect(() => assertSingleReadOnlyStatement("")).toThrow(/Only SELECT/);
  });

  it("rejects stacked statements", () => {
    expect(() => assertSingleReadOnlyStatement("select 1; delete from t")).toThrow(/single/);
    expect(() => assertSingleReadOnlyStatement("select 1;\n/* x */ drop table t;")).toThrow(/single/);
    expect(() => assertSingleReadOnlyStatement("select 1; select 2")).toThrow(/single/);
  });

  it("rejects constructs the scanner cannot parse safely", () => {
    expect(() => assertSingleReadOnlyStatement("select $$;$$")).toThrow(/Dollar/);
    expect(() => assertSingleReadOnlyStatement("select E'\\'; drop table t; --'")).toThrow(/escape/);
    expect(() => assertSingleReadOnlyStatement("select 'open")).toThrow(/Unterminated/);
    expect(() => assertSingleReadOnlyStatement("select 1 /* open")).toThrow(/Unterminated/);
  });
});

describe("resolvePublicHost", () => {
  const original = process.env.CPSM_ALLOW_PRIVATE_DB_HOSTS;
  afterEach(() => {
    if (original === undefined) delete process.env.CPSM_ALLOW_PRIVATE_DB_HOSTS;
    else process.env.CPSM_ALLOW_PRIVATE_DB_HOSTS = original;
  });

  it("blocks loopback, private, metadata and mapped addresses", async () => {
    for (const host of ["127.0.0.1", "10.1.2.3", "172.20.0.5", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "::ffff:127.0.0.1", "0.0.0.0"]) {
      await expect(resolvePublicHost(host)).rejects.toThrow(/private or internal/);
    }
  });

  it("allows a public address and returns it", async () => {
    await expect(resolvePublicHost("8.8.8.8")).resolves.toBe("8.8.8.8");
  });

  it("requires a host", async () => {
    await expect(resolvePublicHost("  ")).rejects.toThrow(/Set a host/);
  });

  it("can be relaxed for local development", async () => {
    process.env.CPSM_ALLOW_PRIVATE_DB_HOSTS = "true";
    await expect(resolvePublicHost("127.0.0.1")).resolves.toBe("127.0.0.1");
  });
});
