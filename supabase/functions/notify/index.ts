import { logRun, type SqlClient } from "../_shared/db.ts";
import { t } from "../_shared/i18n.ts";
import { NOTIFY_CONFIG } from "../_shared/config.ts";
import { getEnvOrVaultSecret } from "../_shared/secrets.ts";
import { sendMessage } from "../_shared/telegram.ts";
import type { Locale, WindowType } from "../_shared/types.ts";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

type NotifyStatus = "ok" | "error" | "partial";

interface NotifyEvent {
  id: string;
  source: string;
  title: string;
  event_date: string | null;
  venue: string | null;
  price_label: string | null;
  url: string;
  canonical_ids: number[];
}

interface CategoryTaxonomyRow {
  id: number;
  slug: string;
  emoji: string;
  label_en: string;
  label_ro: string;
  label_ru: string;
}

interface EligibleSubscriber {
  id: string;
  telegram_chat_id: string | number;
  locale: string;
}

interface NotifyStats {
  events_processed: number;
  subscribers_notified: number;
  messages_sent: number;
}

interface NotifyRequestBody {
  window_type?: string;
}

interface NotifyDeps {
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  send: typeof sendMessage;
}

const DEFAULT_DEPS: NotifyDeps = {
  now: () => new Date(),
  sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
  send: sendMessage,
};

const WINDOW_SET: ReadonlySet<string> = new Set(["tomorrow", "week", "month"]);

function isWindowType(value: string): value is WindowType {
  return WINDOW_SET.has(value);
}

function toUtcDateOnly(date: Date): Date {
  return new Date(Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
  ));
}

function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + (days * MS_PER_DAY));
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

function parseRequestBodySafely(raw: string): NotifyRequestBody {
  if (!raw.trim()) {
    return {};
  }
  try {
    return JSON.parse(raw) as NotifyRequestBody;
  } catch {
    return {};
  }
}

function parseDatabaseUrlFromSupabaseUrl(supabaseUrl: string): string {
  const parsed = new URL(supabaseUrl);
  const localDbHost = parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1";
  if (localDbHost) {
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

export function computeDateRange(
  windowType: WindowType,
  today: Date = new Date(),
): { date_from: string; date_to: string } {
  const base = toUtcDateOnly(today);

  if (windowType === "tomorrow") {
    const target = addDays(base, 1);
    return { date_from: toIsoDate(target), date_to: toIsoDate(target) };
  }
  if (windowType === "week") {
    return {
      date_from: toIsoDate(base),
      date_to: toIsoDate(addDays(base, 7)),
    };
  }
  if (windowType === "month") {
    return {
      date_from: toIsoDate(base),
      date_to: toIsoDate(addDays(base, 30)),
    };
  }

  throw new Error(`Unsupported window_type: ${windowType}`);
}

function formatEventDate(isoDate: string | null): string {
  if (!isoDate) {
    return "–";
  }
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) {
    return isoDate;
  }
  // Romanian month abbreviations regardless of subscriber locale — matches source site format
  return new Intl.DateTimeFormat("ro-RO", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(date);
}

function toLocale(raw: string): Locale {
  if (raw === "en" || raw === "ro" || raw === "ru") return raw;
  return "ro";
}

function getCategoryLabel(
  canonicalIds: number[],
  taxonomy: Map<number, CategoryTaxonomyRow>,
  locale: Locale,
): string {
  for (const id of canonicalIds) {
    const cat = taxonomy.get(id);
    if (cat) {
      if (locale === "ru") return cat.label_ru;
      if (locale === "ro") return cat.label_ro;
      return cat.label_en;
    }
  }
  const fallbacks: Record<Locale, string> = {
    en: "Other",
    ro: "Diverse",
    ru: "Другое",
  };
  return fallbacks[locale];
}

function digestHeader(windowType: WindowType, locale: Locale): string {
  if (windowType === "tomorrow") return t("digest_tomorrow", locale);
  if (windowType === "week") return t("digest_weekly", locale);
  return t("digest_monthly", locale);
}

export function formatDigestMessage(
  windowType: WindowType,
  locale: Locale,
  events: NotifyEvent[],
  taxonomy: Map<number, CategoryTaxonomyRow>,
): string {
  const lines = [digestHeader(windowType, locale), ""];

  for (const event of events.slice(0, NOTIFY_CONFIG.MAX_EVENTS_PER_DIGEST)) {
    const catLabel = getCategoryLabel(event.canonical_ids, taxonomy, locale);
    const when = formatEventDate(event.event_date);

    lines.push(`<b>${event.title}</b> <i>(${catLabel})</i>`);

    let details = `📅 ${when}`;
    if (event.venue) details += ` · 📍 ${event.venue}`;
    if (event.price_label) details += ` · 💰 ${event.price_label}`;
    lines.push(details);
    lines.push(event.url);
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

async function fetchCategoryTaxonomy(
  client: SqlClient,
): Promise<Map<number, CategoryTaxonomyRow>> {
  const { rows } = await client.query<CategoryTaxonomyRow>(
    `SELECT id, slug, emoji, label_en, label_ro, label_ru FROM category_taxonomy`,
  );
  const map = new Map<number, CategoryTaxonomyRow>();
  for (const row of rows) {
    map.set(row.id, row);
  }
  return map;
}

async function fetchWindowEvents(
  client: SqlClient,
  dateFrom: string,
  dateTo: string,
): Promise<NotifyEvent[]> {
  const { rows } = await client.query<
    Omit<NotifyEvent, "canonical_ids"> & { canonical_ids: number[] | null }
  >(
    `
      SELECT
        e.id,
        e.source,
        e.title,
        e.event_date::text,
        e.venue,
        e.price_label,
        e.url,
        COALESCE(
          ARRAY_AGG(ec.canonical_id ORDER BY ec.canonical_id)
            FILTER (WHERE ec.canonical_id IS NOT NULL),
          '{}'
        ) AS canonical_ids
      FROM events e
      LEFT JOIN event_categories ec ON ec.event_id = e.id
      WHERE e.status = 'active'
        AND e.event_date >= $1::date
        AND e.event_date <= $2::date
      GROUP BY e.id
      ORDER BY e.event_date ASC
    `,
    [dateFrom, dateTo],
  );
  return rows.map((r) => ({ ...r, canonical_ids: r.canonical_ids ?? [] }));
}

async function fetchEligibleSubscribers(
  client: SqlClient,
  canonicalIds: number[],
  windowType: WindowType,
): Promise<EligibleSubscriber[]> {
  const { rows } = await client.query<EligibleSubscriber>(
    `
      SELECT DISTINCT s.id, s.telegram_chat_id, COALESCE(s.locale, 'ro') AS locale
      FROM subscribers s
      WHERE s.is_active = true
        AND s.filter_date_window = $1
        AND (
          s.all_categories = true
          OR EXISTS (
            SELECT 1 FROM subscriptions sub
            WHERE sub.subscriber_id = s.id
              AND sub.canonical_id = ANY($2::int[])
          )
        )
    `,
    [windowType, canonicalIds],
  );
  return rows;
}

async function deactivateSubscriber(
  client: SqlClient,
  subscriberId: string,
): Promise<void> {
  await client.query(
    `
      UPDATE subscribers
      SET is_active = false,
          unsubscribed_at = now()
      WHERE id = $1
    `,
    [subscriberId],
  );
}

async function loadTelegramToken(client: SqlClient): Promise<string> {
  return await getEnvOrVaultSecret(
    client,
    "TELEGRAM_BOT_TOKEN",
    "telegram_bot_token",
  );
}

async function runNotify(
  client: SqlClient,
  windowType: WindowType,
  deps: NotifyDeps,
): Promise<
  { stats: NotifyStats; status: NotifyStatus; error_message?: string }
> {
  const { date_from, date_to } = computeDateRange(windowType, deps.now());
  const taxonomy = await fetchCategoryTaxonomy(client);
  const events = await fetchWindowEvents(client, date_from, date_to);

  const eventMap = new Map<string, NotifyEvent>();
  for (const event of events) {
    eventMap.set(event.id, event);
  }

  const digestBySubscriber = new Map<
    string,
    { chatId: string | number; locale: string; events: string[] }
  >();

  for (const event of events) {
    const subscribers = await fetchEligibleSubscribers(
      client,
      event.canonical_ids,
      windowType,
    );
    for (const subscriber of subscribers) {
      const existing = digestBySubscriber.get(subscriber.id);
      if (existing) {
        existing.events.push(event.id);
      } else {
        digestBySubscriber.set(subscriber.id, {
          chatId: subscriber.telegram_chat_id,
          locale: subscriber.locale,
          events: [event.id],
        });
      }
    }
  }

  let chunkWarning: string | undefined;
  if (digestBySubscriber.size >= NOTIFY_CONFIG.CHUNK_THRESHOLD) {
    chunkWarning =
      `Fan-out: ${digestBySubscriber.size} subscribers exceeds threshold of ${NOTIFY_CONFIG.CHUNK_THRESHOLD}. Consider chunking across multiple invocations.`;
    console.warn(chunkWarning);
  }

  const telegramToken = await loadTelegramToken(client);
  let messagesSent = 0;
  let subscribersNotified = 0;
  let encounteredErrors = false;

  for (const [subscriberId, batch] of digestBySubscriber) {
    const batchEvents = batch.events
      .map((eventId) => eventMap.get(eventId))
      .filter((event): event is NotifyEvent => Boolean(event));

    if (batchEvents.length === 0) {
      continue;
    }

    const locale = toLocale(batch.locale);
    const message = formatDigestMessage(
      windowType,
      locale,
      batchEvents,
      taxonomy,
    );

    try {
      await deps.send(telegramToken, batch.chatId, message, {
        parse_mode: "HTML",
        disable_web_page_preview: true,
      });
      messagesSent += 1;
      subscribersNotified += 1;
    } catch (error) {
      const statusCode = (error as Error & { status?: number }).status;
      if (statusCode === 403) {
        await deactivateSubscriber(client, subscriberId);
      } else {
        encounteredErrors = true;
        console.error("notify send failed", {
          subscriberId,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    await deps.sleep(NOTIFY_CONFIG.SEND_DELAY_MS);
  }

  return {
    stats: {
      events_processed: events.length,
      subscribers_notified: subscribersNotified,
      messages_sent: messagesSent,
    },
    status: encounteredErrors ? "partial" : "ok",
    error_message: chunkWarning,
  };
}

async function persistNotifyRun(
  status: NotifyStatus,
  windowType: WindowType,
  stats: NotifyStats,
  durationMs: number,
  errorMessage?: string,
): Promise<void> {
  try {
    await withVaultClient(async (vaultClient) => {
      const dbUrl = await resolveDatabaseUrl(vaultClient);
      await withDbConnection(dbUrl, async (client) => {
        await logRun(client, "notify_runs", {
          duration_ms: durationMs,
          window_type: windowType,
          events_processed: stats.events_processed,
          subscribers_notified: stats.subscribers_notified,
          messages_sent: stats.messages_sent,
          status,
          error_message: errorMessage,
        });
      });
    });
  } catch (error) {
    console.error("Failed to persist notify run", error);
  }
}

export async function handleNotifyRequest(
  request: Request,
  deps: NotifyDeps = DEFAULT_DEPS,
): Promise<Response> {
  if (request.method !== "POST") {
    return toJsonResponse({ error: "Method not allowed" }, 405);
  }

  const started = Date.now();
  const body = parseRequestBodySafely(await request.text());
  const requestedWindow = body.window_type;
  if (!requestedWindow || !isWindowType(requestedWindow)) {
    return toJsonResponse({ error: "Invalid or missing window_type" }, 400);
  }

  const windowType = requestedWindow as WindowType;
  let status: NotifyStatus = "ok";
  let errorMessage: string | undefined;
  let stats: NotifyStats = {
    events_processed: 0,
    subscribers_notified: 0,
    messages_sent: 0,
  };

  try {
    await withVaultClient(async (vaultClient) => {
      const dbUrl = await resolveDatabaseUrl(vaultClient);
      await withDbConnection(dbUrl, async (client) => {
        const result = await runNotify(client, windowType, deps);
        stats = result.stats;
        status = result.status;
        errorMessage = result.error_message;
      });
    });

    return toJsonResponse({
      window_type: windowType,
      ...stats,
      status,
    });
  } catch (error) {
    status = "error";
    errorMessage = error instanceof Error
      ? error.message
      : "Unknown notify error";

    return toJsonResponse(
      {
        error: errorMessage,
        window_type: windowType,
        ...stats,
        status,
      },
      500,
    );
  } finally {
    await persistNotifyRun(
      status,
      windowType,
      stats,
      Date.now() - started,
      errorMessage,
    );
  }
}

if (import.meta.main) {
  Deno.serve((request) => handleNotifyRequest(request));
}
