import { Client } from "pg";
import type { ConnectorAdapter } from "../types";
import { assertSingleReadOnlyStatement, resolvePublicHost } from "./postgresGuards";

/** Runs one query inside a READ ONLY transaction, always rolled back. */
async function runReadOnly(client: Client, sql: string) {
  await client.query("BEGIN READ ONLY");
  try {
    return await client.query(sql);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
  }
}

async function withClient<T>(config: Record<string, unknown>, fn: (client: Client) => Promise<T>): Promise<T> {
  const host = String(config.host ?? "");
  const address = await resolvePublicHost(host);
  const useSsl = String(config.ssl ?? "true") === "true";
  const client = new Client({
    host: address,
    port: Number(config.port ?? 5432),
    database: String(config.database ?? ""),
    user: String(config.username ?? ""),
    password: String(config.password ?? ""),
    // Connect to the address we validated, but keep the real host name for SNI
    // (managed Postgres such as Neon routes on it).
    ssl: useSsl ? { rejectUnauthorized: false, servername: host } : undefined,
    connectionTimeoutMillis: 8000,
  });

  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/**
 * Postgres connector. Only SELECT / WITH queries are allowed — this is an
 * extraction source, not a general SQL runner. MySQL / SQL Server are
 * declared in the registry but not yet implemented; add sibling adapters
 * (e.g. `mysql2`, `mssql`) and wire them up in `../index.ts` to support them.
 */
export const postgresAdapter: ConnectorAdapter = {
  async testConnection(config) {
    const engine = String(config.engine ?? "postgres");
    if (engine !== "postgres") {
      return { ok: false, message: `${engine} support is coming soon — PostgreSQL is available today.` };
    }
    const query = String(config.query ?? "");

    try {
      if (query) {
        const safeQuery = assertSingleReadOnlyStatement(query);
        const result = await withClient(config, (client) => runReadOnly(client, `${safeQuery}\nLIMIT 1`));
        return { ok: true, message: "Connected successfully.", fieldsDetected: result.fields.map((f) => f.name) };
      }

      await withClient(config, (client) => client.query("select 1"));
      return { ok: true, message: "Connected successfully." };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : "Connection failed." };
    }
  },

  async extract(config) {
    const query = assertSingleReadOnlyStatement(String(config.query ?? ""));
    const result = await withClient(config, (client) => runReadOnly(client, query));
    return { records: result.rows, truncated: false };
  },

  async load(config, records) {
    const table = String(config.load_table ?? "").trim();
    if (!table) throw new Error("Set a destination table for this data source first.");
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)?$/.test(table)) {
      throw new Error("Destination table must look like `table` or `schema.table`.");
    }
    if (records.length === 0) return { loaded: 0, failed: 0 };

    const columns = Array.from(new Set(records.flatMap((r) => Object.keys(r))));
    if (columns.length === 0) return { loaded: 0, failed: 0 };

    const identifier = (name: string) => `"${name.replace(/"/g, '""')}"`;
    const columnList = columns.map(identifier).join(", ");
    let loaded = 0;
    let failed = 0;
    let firstError: string | undefined;

    await withClient(config, async (client) => {
      for (const record of records) {
        const values = columns.map((c) => record[c] ?? null);
        const placeholders = columns.map((_, i) => `$${i + 1}`).join(", ");
        try {
          await client.query(`insert into ${table} (${columnList}) values (${placeholders})`, values);
          loaded += 1;
        } catch (err) {
          failed += 1;
          // Every failed row usually fails for the same reason (a bad
          // column, a type mismatch) — surface the first one instead of
          // leaving "N failed" with no way to tell why.
          firstError ??= err instanceof Error ? err.message : "Insert failed.";
        }
      }
    });

    return { loaded, failed, error: firstError };
  },

  async unload(config, records) {
    const table = String(config.load_table ?? "").trim();
    if (!table) throw new Error("Set a destination table for this data source first.");
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)?$/.test(table)) {
      throw new Error("Destination table must look like `table` or `schema.table`.");
    }
    if (records.length === 0) return { deleted: 0, failed: 0 };

    const identifier = (name: string) => `"${name.replace(/"/g, '""')}"`;
    let deleted = 0;
    let failed = 0;
    let firstError: string | undefined;

    await withClient(config, async (client) => {
      for (const record of records) {
        const columns = Object.keys(record);
        if (columns.length === 0) {
          failed += 1;
          continue;
        }
        const conditions = columns.map((c, i) => `${identifier(c)} is not distinct from $${i + 1}`).join(" and ");
        const values = columns.map((c) => record[c] ?? null);
        try {
          // Deletes at most one matching row per record (rather than every
          // row with these values) via a ctid subquery, since plain DELETE
          // has no LIMIT clause in Postgres.
          const result = await client.query(
            `delete from ${table} where ctid = (select ctid from ${table} where ${conditions} limit 1)`,
            values
          );
          if (result.rowCount && result.rowCount > 0) {
            deleted += 1;
          } else {
            failed += 1;
          }
        } catch (err) {
          failed += 1;
          firstError ??= err instanceof Error ? err.message : "Delete failed.";
        }
      }
    });

    return { deleted, failed, error: firstError };
  },
};
