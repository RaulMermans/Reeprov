/**
 * Postgres client singleton for production persistence.
 *
 * - Production (DATABASE_URL set): uses postgres.js with SSL.
 * - Development/test (no DATABASE_URL): caller decides — use file stores.
 * - Production without DATABASE_URL: throws a clear startup error.
 *
 * The client is lazily created and reused across serverless invocations
 * (one pool per container lifetime).
 */

import postgres from "postgres";

type Sql = ReturnType<typeof postgres>;

let _sql: Sql | null = null;

/**
 * Returns true if a DATABASE_URL environment variable is configured.
 * Used by store selectors to decide between pg and file-backed stores.
 */
export function hasDatabaseUrl(): boolean {
  return Boolean(process.env["DATABASE_URL"]);
}

/**
 * An explicit `sslmode` in the URL wins, so a Postgres container on a private
 * network works with `?sslmode=disable`. Without one, loopback hosts use no SSL
 * and every other host requires it.
 */
export function sslModeFor(url: string): false | "require" | "verify-full" | "prefer" {
  let host = "";
  let mode: string | null = null;
  try {
    const parsed = new URL(url);
    host = parsed.hostname.replace(/^\[|\]$/g, "");
    mode = parsed.searchParams.get("sslmode");
  } catch {
    return "require";
  }
  if (mode === "disable") return false;
  if (mode === "verify-full" || mode === "verify-ca") return "verify-full";
  if (mode === "prefer" || mode === "allow") return "prefer";
  if (mode === "require") return "require";
  return host === "localhost" || host === "127.0.0.1" || host === "::1" ? false : "require";
}

/**
 * Returns the shared postgres.js client.
 * Throws if DATABASE_URL is not configured.
 *
 * SSL handling: see sslModeFor.
 */
export function getDb(): Sql {
  if (_sql) return _sql;

  const url = process.env["DATABASE_URL"];
  if (!url) {
    throw new Error(
      "[Reeprov] DATABASE_URL is not set. " +
        "Production deployments require a Postgres connection string. " +
        "For local development without a database, leave DATABASE_URL unset and file-backed stores will be used instead.",
    );
  }

  _sql = postgres(url, {
    ssl: sslModeFor(url),
    max: 5,
    idle_timeout: 20,
    max_lifetime: 60 * 30,
    connect_timeout: 10,
    // Silence connection-closed warnings in serverless environments.
    onnotice: () => {},
  });

  return _sql;
}

/** For testing: reset the cached client. */
export function _resetDbClient(): void {
  _sql = null;
}

/** For testing: inject a mock database client. */
export function _setDbClient(client: Sql | null): void {
  _sql = client;
}

/** Close the cached client, primarily for one-shot scripts and tests. */
export async function closeDb(): Promise<void> {
  if (!_sql) return;
  const sql = _sql;
  _sql = null;
  await sql.end({ timeout: 5 });
}
