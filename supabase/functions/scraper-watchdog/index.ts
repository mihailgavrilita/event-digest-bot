import { WATCHDOG_CONFIG } from "../_shared/config.ts";
import { getEnvOrVaultSecret } from "../_shared/secrets.ts";
import { sendMessage } from "../_shared/telegram.ts";
import type { SqlClient } from "../_shared/db.ts";

interface StaleSource {
  source: string;
  last_ok_at: string | null;
}

interface ErrorSource {
  source: string;
  last_error_at: string;
  error_message: string | null;
}

function toJsonResponse(
  payload: Record<string, unknown>,
  status = 200,
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function parseDatabaseUrlFromSupabaseUrl(supabaseUrl: string): string {
  const parsed = new URL(supabaseUrl);
  const isLocal = parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1";
  if (isLocal) {
    return "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
  }
  throw new Error(
    "DB connection URL for remote environment is not configured. Use SUPABASE_DB_URL.",
  );
}

async function withDbConnection<T>(
  databaseUrl: string,
  fn: (client: SqlClient) => Promise<T>,
): Promise<T> {
  const { Client } = await import("pg");
  const pgClient = new Client({ connectionString: databaseUrl });
  await pgClient.connect();

  const client: SqlClient = {
    async query<U = Record<string, unknown>>(
      sql: string,
      params: unknown[] = [],
    ): Promise<{ rows: U[] }> {
      const result = await pgClient.query(sql, params);
      return { rows: result.rows as U[] };
    },
  };

  try {
    return await fn(client);
  } finally {
    await pgClient.end();
  }
}

async function withVaultClient<T>(
  fn: (client: SqlClient) => Promise<T>,
): Promise<T> {
  const dbUrlFromEnv = Deno.env.get("SUPABASE_DB_URL") ??
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
  return await withDbConnection(dbUrlFromEnv, fn);
}

async function resolveDatabaseUrl(client: SqlClient): Promise<string> {
  const explicit = Deno.env.get("SUPABASE_DB_URL");
  if (explicit && explicit.length > 0) {
    return explicit;
  }
  const supabaseUrl = await getEnvOrVaultSecret(
    client,
    "SUPABASE_URL",
    "project_url",
  );
  return parseDatabaseUrlFromSupabaseUrl(supabaseUrl);
}

async function fetchStaleSources(client: SqlClient): Promise<StaleSource[]> {
  // Sources that have never had a successful run, or whose last ok run is older
  // than STALE_THRESHOLD_HOURS. Sources with no ok run at all are also returned.
  const { rows } = await client.query<StaleSource>(
    `
      SELECT source, MAX(ran_at)::text AS last_ok_at
      FROM scrape_runs
      WHERE status = 'ok'
      GROUP BY source
      HAVING MAX(ran_at) < now() - ($1 || ' hours')::interval

      UNION

      -- Sources that appear in scrape_runs but have never had a successful run
      SELECT DISTINCT source, NULL AS last_ok_at
      FROM scrape_runs
      WHERE source NOT IN (
        SELECT DISTINCT source FROM scrape_runs WHERE status = 'ok'
      )
    `,
    [String(WATCHDOG_CONFIG.STALE_THRESHOLD_HOURS)],
  );
  return rows;
}

async function fetchRecentErrors(client: SqlClient): Promise<ErrorSource[]> {
  // Sources whose most recent run (of any status) ended in error,
  // within the staleness window.
  const { rows } = await client.query<ErrorSource>(
    `
      SELECT DISTINCT ON (source)
        source,
        ran_at::text AS last_error_at,
        error_message
      FROM scrape_runs
      WHERE status = 'error'
        AND ran_at > now() - ($1 || ' hours')::interval
      ORDER BY source, ran_at DESC
    `,
    [String(WATCHDOG_CONFIG.STALE_THRESHOLD_HOURS)],
  );
  return rows;
}

function formatStaleAlert(source: string, lastOkAt: string | null): string {
  const when = lastOkAt
    ? `Last successful run: ${lastOkAt}`
    : "No successful run on record";
  return `⚠️ Scraper stale: <b>${source}</b>\n${when}`;
}

function formatErrorAlert(
  source: string,
  lastErrorAt: string,
  errorMessage: string | null,
): string {
  const detail = errorMessage ? `\n${errorMessage}` : "";
  return `🚨 Scraper error: <b>${source}</b>\nFailed at: ${lastErrorAt}${detail}`;
}

async function sendOperatorAlert(text: string): Promise<void> {
  try {
    await withVaultClient(async (vaultClient) => {
      const token = await getEnvOrVaultSecret(
        vaultClient,
        "TELEGRAM_BOT_TOKEN",
        "telegram_bot_token",
      );
      const operatorChatId = await getEnvOrVaultSecret(
        vaultClient,
        "OPERATOR_CHAT_ID",
        "operator_chat_id",
      );
      await sendMessage(token, operatorChatId, text);
    });
  } catch (alertError) {
    console.error("Failed to send operator alert", alertError);
  }
}

export async function handleWatchdogRequest(
  request: Request,
): Promise<Response> {
  if (request.method !== "POST") {
    return toJsonResponse({ error: "Method not allowed" }, 405);
  }

  const alertsSent: string[] = [];
  let errorMessage: string | undefined;

  try {
    await withVaultClient(async (vaultClient) => {
      const dbUrl = await resolveDatabaseUrl(vaultClient);
      await withDbConnection(dbUrl, async (client) => {
        const [staleSources, recentErrors] = await Promise.all([
          fetchStaleSources(client),
          fetchRecentErrors(client),
        ]);

        // Send one alert per stale source
        for (const { source, last_ok_at } of staleSources) {
          const text = formatStaleAlert(source, last_ok_at);
          await sendOperatorAlert(text);
          alertsSent.push(`stale:${source}`);
        }

        // Deduplicate: skip error alert if we already alerted for staleness
        const staleSourceNames = new Set(staleSources.map((s) => s.source));
        for (const { source, last_error_at, error_message } of recentErrors) {
          if (staleSourceNames.has(source)) continue;
          const text = formatErrorAlert(source, last_error_at, error_message);
          await sendOperatorAlert(text);
          alertsSent.push(`error:${source}`);
        }
      });
    });

    return toJsonResponse({ alerts_sent: alertsSent, status: "ok" });
  } catch (error) {
    errorMessage = error instanceof Error ? error.message : String(error);
    console.error("Watchdog run failed", errorMessage);
    return toJsonResponse({ error: errorMessage, status: "error" }, 500);
  }
}

if (import.meta.main) {
  Deno.serve((request) => handleWatchdogRequest(request));
}
