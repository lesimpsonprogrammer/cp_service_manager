import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

/**
 * Validates that `query` is exactly one SELECT / WITH statement and returns it
 * with any trailing semicolon removed. Throws otherwise.
 *
 * The old check only looked at how the text started, so `select 1; delete ...`
 * passed. This scanner walks the text, skipping quoted strings, quoted
 * identifiers and comments, and rejects any statement separator that is
 * followed by more SQL. Constructs that make scanning ambiguous (dollar
 * quoting, E'' escape strings) are rejected rather than guessed at.
 *
 * This is one layer. The caller must ALSO run the query inside a READ ONLY
 * transaction so a data-changing CTE is refused by the database itself.
 */
export function assertSingleReadOnlyStatement(query: string): string {
  const text = query.trim();
  if (!/^(select|with)\b/i.test(text)) {
    throw new Error("Only SELECT / WITH queries are allowed for data extraction.");
  }

  let i = 0;
  let end = -1; // index of the statement-ending semicolon, if any
  const n = text.length;

  while (i < n) {
    const c = text[i]!;
    const next = text[i + 1];

    if (c === "-" && next === "-") {
      const nl = text.indexOf("\n", i);
      i = nl === -1 ? n : nl + 1;
      continue;
    }
    if (c === "/" && next === "*") {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (text[i] === "/" && text[i + 1] === "*") {
          depth += 1;
          i += 2;
        } else if (text[i] === "*" && text[i + 1] === "/") {
          depth -= 1;
          i += 2;
        } else {
          i += 1;
        }
      }
      if (depth > 0) throw new Error("Unterminated comment in query.");
      continue;
    }

    if (end !== -1) {
      // Only whitespace and comments may follow the ending semicolon.
      if (!/\s/.test(c)) throw new Error("Only a single SELECT / WITH statement is allowed.");
      i += 1;
      continue;
    }

    if (c === "'") {
      const prev = text[i - 1];
      if (prev && /[eE]/.test(prev) && (i < 2 || !/[A-Za-z0-9_]/.test(text[i - 2]!))) {
        throw new Error("E'' escape strings are not supported in extraction queries.");
      }
      i += 1;
      for (;;) {
        if (i >= n) throw new Error("Unterminated string in query.");
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (c === '"') {
      i += 1;
      for (;;) {
        if (i >= n) throw new Error("Unterminated quoted identifier in query.");
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (c === "$") {
      throw new Error("Dollar-quoted strings and parameters are not supported in extraction queries.");
    }
    if (c === ";") {
      end = i;
      i += 1;
      continue;
    }
    i += 1;
  }

  return end === -1 ? text : text.slice(0, end).trimEnd();
}

const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as const) {
  blocked.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  blocked.addSubnet(net, prefix, "ipv6");
}

function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked.check(address, "ipv4");
  if (family === 6) {
    const mapped = address.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return blocked.check(mapped[1]!, "ipv4");
    return blocked.check(address, "ipv6");
  }
  return true;
}

/**
 * Resolves `host` and refuses loopback, private, link-local (cloud metadata)
 * and other internal addresses, so a user-supplied connector host cannot be
 * used to reach this server's own network. Returns the address to connect to,
 * so the connection is pinned to what was checked (no second DNS lookup).
 *
 * Set CPSM_ALLOW_PRIVATE_DB_HOSTS=true to skip the check (local development).
 */
export async function resolvePublicHost(host: string): Promise<string> {
  const name = host.trim();
  if (!name) throw new Error("Set a host for this data source first.");
  if (process.env.CPSM_ALLOW_PRIVATE_DB_HOSTS === "true") return name;

  const addresses = isIP(name) ? [{ address: name }] : await lookup(name, { all: true });
  if (addresses.length === 0) throw new Error(`Could not resolve host ${name}.`);
  if (addresses.some((a) => isBlockedAddress(a.address))) {
    throw new Error("That host resolves to a private or internal address, which is not allowed.");
  }
  return addresses[0]!.address;
}
