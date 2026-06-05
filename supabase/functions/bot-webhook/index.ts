import { FEED_CONFIG, RATE_LIMIT_CONFIG } from "../_shared/config.ts";
import { t } from "../_shared/i18n.ts";
import { getEnvOrVaultSecret } from "../_shared/secrets.ts";
import type { SqlClient } from "../_shared/db.ts";
import {
  answerCallbackQuery,
  editMessageReplyMarkup,
  editMessageText,
  sendMessage,
} from "../_shared/telegram.ts";
import type { Locale, WindowType } from "../_shared/types.ts";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const WINDOW_SET: ReadonlySet<string> = new Set(["tomorrow", "week", "month"]);
const VALID_LOCALES: ReadonlySet<string> = new Set(["en", "ro", "ru"]);

// ─── Telegram types ───────────────────────────────────────────────────────────

interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
  my_chat_member?: TelegramChatMemberUpdate;
}

interface TelegramMessage {
  message_id: number;
  chat: { id: number };
  text?: string;
  from?: {
    id: number;
    username?: string;
    first_name?: string;
    language_code?: string;
  };
}

interface TelegramCallbackQuery {
  id: string;
  from: { id: number };
  message?: { message_id: number; chat: { id: number } };
  data?: string;
}

interface TelegramChatMemberUpdate {
  chat: { id: number };
  new_chat_member: { status: string };
}

// ─── Domain types ─────────────────────────────────────────────────────────────

interface SubscriberPrefs {
  id: string;
  all_categories: boolean;
  filter_date_window: string;
  locale: string;
  is_active: boolean;
  command_count: number;
  command_window_start: string;
  rate_limited_until: string | null;
}

interface CategoryTaxonomyRow {
  id: number;
  slug: string;
  emoji: string;
  label_en: string;
  label_ro: string;
  label_ru: string;
}

interface EventRow {
  id: string;
  title: string;
  event_date: string | null;
  venue: string | null;
  price_label: string | null;
  url: string;
  canonical_ids: number[];
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function toUtcDateOnly(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * MS_PER_DAY);
}

function computeDateRange(
  windowType: string,
  today: Date = new Date(),
): { date_from: string; date_to: string } {
  const base = toUtcDateOnly(today);
  if (windowType === "tomorrow") {
    const t = addDays(base, 1);
    return { date_from: toIsoDate(t), date_to: toIsoDate(t) };
  }
  if (windowType === "week") {
    return { date_from: toIsoDate(base), date_to: toIsoDate(addDays(base, 7)) };
  }
  if (windowType === "month") {
    return {
      date_from: toIsoDate(base),
      date_to: toIsoDate(addDays(base, 30)),
    };
  }
  throw new Error(`Unsupported window_type: ${windowType}`);
}

function isWindowType(value: string): value is WindowType {
  return WINDOW_SET.has(value);
}

function toLocale(raw: string): Locale {
  return VALID_LOCALES.has(raw) ? (raw as Locale) : "ro";
}

function seedLocaleFromLangCode(languageCode: string | undefined): Locale {
  if (languageCode === "ru") return "ru";
  if (languageCode === "ro" || languageCode === "md") return "ro";
  return "en";
}

function formatEventDate(isoDate: string | null): string {
  if (!isoDate) return "–";
  const date = new Date(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return isoDate;
  // Romanian month abbreviations regardless of locale — consistent with source sites
  return new Intl.DateTimeFormat("ro-RO", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(date);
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

function getCategoryEmoji(
  canonicalIds: number[],
  taxonomy: Map<number, CategoryTaxonomyRow>,
): string {
  for (const id of canonicalIds) {
    const cat = taxonomy.get(id);
    if (cat?.emoji) return cat.emoji;
  }
  return "🎟";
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

// ─── DB connection boilerplate ────────────────────────────────────────────────

function parseDatabaseUrlFromSupabaseUrl(supabaseUrl: string): string {
  const parsed = new URL(supabaseUrl);
  const isLocal = parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1";
  if (isLocal) return "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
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
  const dbUrl = Deno.env.get("SUPABASE_DB_URL") ??
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
  return await withDbConnection(dbUrl, fn);
}

async function withBotDb<T>(
  fn: (client: SqlClient) => Promise<T>,
): Promise<T> {
  return await withVaultClient(async (vaultClient) => {
    const explicit = Deno.env.get("SUPABASE_DB_URL");
    const dbUrl = explicit && explicit.length > 0
      ? explicit
      : parseDatabaseUrlFromSupabaseUrl(
        await getEnvOrVaultSecret(vaultClient, "SUPABASE_URL", "project_url"),
      );
    return await withDbConnection(dbUrl, fn);
  });
}

// ─── DB query functions ───────────────────────────────────────────────────────

async function fetchCategoryTaxonomy(
  client: SqlClient,
): Promise<Map<number, CategoryTaxonomyRow>> {
  const { rows } = await client.query<CategoryTaxonomyRow>(
    `SELECT id, slug, emoji, label_en, label_ro, label_ru
     FROM category_taxonomy ORDER BY id`,
  );
  const map = new Map<number, CategoryTaxonomyRow>();
  for (const row of rows) map.set(row.id, row);
  return map;
}

async function upsertSubscriber(
  client: SqlClient,
  chatId: number,
  username: string | undefined,
  firstName: string | undefined,
  languageCode: string | undefined,
): Promise<SubscriberPrefs & { is_new: boolean }> {
  const seededLocale = seedLocaleFromLangCode(languageCode);
  const { rows } = await client.query<SubscriberPrefs & { is_new: boolean }>(
    `
      INSERT INTO subscribers
        (telegram_chat_id, username, first_name, language_code, locale,
         filter_date_window, all_categories, is_active, subscribed_at, unsubscribed_at)
      VALUES ($1, $2, $3, $4, $5, 'week', false, true, now(), NULL)
      ON CONFLICT (telegram_chat_id) DO UPDATE SET
        is_active        = true,
        unsubscribed_at  = NULL,
        username         = EXCLUDED.username,
        first_name       = EXCLUDED.first_name,
        language_code    = EXCLUDED.language_code
      RETURNING
        id, all_categories, filter_date_window, locale, is_active,
        command_count, command_window_start::text, rate_limited_until::text,
        (xmax = 0) AS is_new
    `,
    [
      chatId,
      username ?? null,
      firstName ?? null,
      languageCode ?? null,
      seededLocale,
    ],
  );
  const row = rows[0];
  return { ...row, is_new: Boolean(row.is_new) };
}

async function insertDefaultSubscriptions(
  client: SqlClient,
  subscriberId: string,
): Promise<void> {
  await client.query(
    `
      INSERT INTO subscriptions (subscriber_id, canonical_id)
      SELECT $1, id FROM category_taxonomy WHERE slug IN ('concerts', 'theater')
      ON CONFLICT DO NOTHING
    `,
    [subscriberId],
  );
}

async function loadSubscriberByChatId(
  client: SqlClient,
  chatId: number,
): Promise<SubscriberPrefs | null> {
  const { rows } = await client.query<SubscriberPrefs>(
    `
      SELECT id, all_categories, filter_date_window, locale, is_active,
             command_count, command_window_start::text, rate_limited_until::text
      FROM subscribers
      WHERE telegram_chat_id = $1
    `,
    [chatId],
  );
  return rows[0] ?? null;
}

async function loadCanonicalIds(
  client: SqlClient,
  subscriberId: string,
): Promise<number[]> {
  const { rows } = await client.query<{ canonical_id: number }>(
    `SELECT canonical_id FROM subscriptions WHERE subscriber_id = $1 ORDER BY canonical_id`,
    [subscriberId],
  );
  return rows.map((r) => r.canonical_id);
}

async function saveLocale(
  client: SqlClient,
  subscriberId: string,
  locale: string,
): Promise<void> {
  await client.query(
    `UPDATE subscribers SET locale = $2 WHERE id = $1`,
    [subscriberId, locale],
  );
}

async function setAllCategories(
  client: SqlClient,
  subscriberId: string,
  enabled: boolean,
): Promise<void> {
  await client.query(
    `UPDATE subscribers SET all_categories = $2 WHERE id = $1`,
    [subscriberId, enabled],
  );
}

async function setDateWindow(
  client: SqlClient,
  subscriberId: string,
  windowType: string,
): Promise<void> {
  await client.query(
    `UPDATE subscribers SET filter_date_window = $2 WHERE id = $1`,
    [subscriberId, windowType],
  );
}

async function updateRateLimit(
  client: SqlClient,
  subscriberId: string,
  commandCount: number,
  windowStart: Date,
  rateLimitedUntil: Date | null,
): Promise<void> {
  await client.query(
    `
      UPDATE subscribers
      SET command_count        = $2,
          command_window_start = $3,
          rate_limited_until   = $4
      WHERE id = $1
    `,
    [
      subscriberId,
      commandCount,
      windowStart.toISOString(),
      rateLimitedUntil?.toISOString() ?? null,
    ],
  );
}

async function toggleCategoryBySlug(
  client: SqlClient,
  subscriberId: string,
  slug: string,
  taxonomy: Map<number, CategoryTaxonomyRow>,
): Promise<void> {
  let canonicalId: number | undefined;
  for (const [id, cat] of taxonomy) {
    if (cat.slug === slug) {
      canonicalId = id;
      break;
    }
  }
  if (canonicalId === undefined) return;

  const { rows } = await client.query<{ exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM subscriptions WHERE subscriber_id = $1 AND canonical_id = $2
     ) AS exists`,
    [subscriberId, canonicalId],
  );

  if (rows[0]?.exists) {
    await client.query(
      `DELETE FROM subscriptions WHERE subscriber_id = $1 AND canonical_id = $2`,
      [subscriberId, canonicalId],
    );
  } else {
    await client.query(
      `INSERT INTO subscriptions (subscriber_id, canonical_id) VALUES ($1, $2)
       ON CONFLICT DO NOTHING`,
      [subscriberId, canonicalId],
    );
  }
}

async function deactivateSubscriberByChatId(
  client: SqlClient,
  chatId: number,
): Promise<void> {
  await client.query(
    `UPDATE subscribers SET is_active = false, unsubscribed_at = now()
     WHERE telegram_chat_id = $1`,
    [chatId],
  );
}

async function queryFeedEvents(
  client: SqlClient,
  dateFrom: string,
  dateTo: string,
  allCategories: boolean,
  canonicalIds: number[],
  offset: number,
): Promise<EventRow[]> {
  const { rows } = await client.query<
    Omit<EventRow, "canonical_ids"> & { canonical_ids: number[] | null }
  >(
    `
      SELECT
        e.id, e.title, e.event_date::text, e.venue, e.price_label, e.url,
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
        AND (
          $3::boolean = true
          OR EXISTS (
            SELECT 1 FROM event_categories ec2
            WHERE ec2.event_id = e.id AND ec2.canonical_id = ANY($4::int[])
          )
        )
      GROUP BY e.id
      ORDER BY e.event_date ASC
      LIMIT $5 OFFSET $6
    `,
    [
      dateFrom,
      dateTo,
      allCategories,
      canonicalIds,
      FEED_CONFIG.PAGE_SIZE,
      offset,
    ],
  );
  return rows.map((r) => ({ ...r, canonical_ids: r.canonical_ids ?? [] }));
}

async function countFeedEvents(
  client: SqlClient,
  dateFrom: string,
  dateTo: string,
  allCategories: boolean,
  canonicalIds: number[],
): Promise<number> {
  const { rows } = await client.query<{ count: string }>(
    `
      SELECT COUNT(DISTINCT e.id)::text AS count
      FROM events e
      WHERE e.status = 'active'
        AND e.event_date >= $1::date
        AND e.event_date <= $2::date
        AND (
          $3::boolean = true
          OR EXISTS (
            SELECT 1 FROM event_categories ec2
            WHERE ec2.event_id = e.id AND ec2.canonical_id = ANY($4::int[])
          )
        )
    `,
    [dateFrom, dateTo, allCategories, canonicalIds],
  );
  return parseInt(rows[0]?.count ?? "0", 10);
}

// ─── Rate limiting ────────────────────────────────────────────────────────────

function isOperator(chatId: number): boolean {
  const operatorId = Deno.env.get("OPERATOR_CHAT_ID");
  return operatorId ? String(chatId) === operatorId : false;
}

// Returns true when the command should be silently dropped.
async function checkAndUpdateRateLimit(
  client: SqlClient,
  subscriber: SubscriberPrefs,
  token: string,
  chatId: number,
): Promise<boolean> {
  if (isOperator(chatId)) return false;

  const now = new Date();
  const locale = toLocale(subscriber.locale);

  if (subscriber.rate_limited_until) {
    const until = new Date(subscriber.rate_limited_until);
    if (now < until) return true;
  }

  let count = subscriber.command_count;
  let windowStart = new Date(subscriber.command_window_start);

  if (now.getTime() - windowStart.getTime() > RATE_LIMIT_CONFIG.WINDOW_MS) {
    count = 1;
    windowStart = now;
  } else {
    count += 1;
  }

  if (count > RATE_LIMIT_CONFIG.MAX_COMMANDS) {
    const rateLimitedUntil = new Date(
      now.getTime() + RATE_LIMIT_CONFIG.COOLDOWN_MS,
    );
    await updateRateLimit(
      client,
      subscriber.id,
      count,
      windowStart,
      rateLimitedUntil,
    );
    await sendMessage(token, chatId, t("rate_limited", locale), {
      parse_mode: "HTML",
    });
    return true;
  }

  await updateRateLimit(client, subscriber.id, count, windowStart, null);
  return false;
}

// ─── Secrets ──────────────────────────────────────────────────────────────────

async function validateWebhook(
  request: Request,
  client: SqlClient,
): Promise<boolean> {
  const headerToken = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
  if (!headerToken) return false;
  try {
    const expected = await getEnvOrVaultSecret(
      client,
      "TELEGRAM_WEBHOOK_SECRET",
      "telegram_webhook_secret",
    );
    return headerToken === expected;
  } catch {
    return false;
  }
}

async function resolveTelegramToken(client: SqlClient): Promise<string> {
  return await getEnvOrVaultSecret(
    client,
    "TELEGRAM_BOT_TOKEN",
    "telegram_bot_token",
  );
}

// ─── Message formatting ───────────────────────────────────────────────────────

// Feed format (on-demand browsing): leading emoji, used by /start, /refresh feed, /filter save
function formatFeedMessage(
  events: EventRow[],
  taxonomy: Map<number, CategoryTaxonomyRow>,
  locale: Locale,
  totalCount: number,
  offset: number,
): string {
  if (events.length === 0) {
    return t("no_events_found", locale);
  }

  const lines: string[] = [];
  for (const event of events) {
    const emoji = getCategoryEmoji(event.canonical_ids, taxonomy);
    const catLabel = getCategoryLabel(event.canonical_ids, taxonomy, locale);
    const when = formatEventDate(event.event_date);

    lines.push(`${emoji} <b>${event.title}</b> <i>(${catLabel})</i>`);
    let details = `📅 ${when}`;
    if (event.venue) details += ` · 📍 ${event.venue}`;
    if (event.price_label) details += ` · 💰 ${event.price_label}`;
    lines.push(details);
    lines.push(event.url);
    lines.push("");
  }

  const end = offset + events.length;
  lines.push(`${offset + 1}–${end} / ${totalCount}`);
  return lines.join("\n").trimEnd();
}

// Digest format (same as notify function): no leading emoji, used by /refresh
function formatDigestMessage(
  windowType: string,
  locale: Locale,
  events: EventRow[],
  taxonomy: Map<number, CategoryTaxonomyRow>,
): string {
  const header = windowType === "tomorrow"
    ? t("digest_tomorrow", locale)
    : windowType === "week"
    ? t("digest_weekly", locale)
    : t("digest_monthly", locale);

  if (events.length === 0) {
    return `${header}\n\n${t("no_events_digest", locale)}`;
  }

  const lines = [header, ""];
  for (const event of events) {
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

// ─── Keyboard builders ────────────────────────────────────────────────────────

// callbackPrefix is either "lang:" (/language) or "lang_start:" (new user /start)
function buildLanguageKeyboard(
  currentLocale: Locale,
  callbackPrefix: string,
): Record<string, unknown> {
  const langs: Array<{ locale: Locale; flag: string; label: string }> = [
    { locale: "en", flag: "🇬🇧", label: "English" },
    { locale: "ro", flag: "🇷🇴", label: "Română" },
    { locale: "ru", flag: "🇷🇺", label: "Русский" },
  ];
  const buttons = langs.map(({ locale, flag, label }) => ({
    text: `${locale === currentLocale ? "✅ " : ""}${flag} ${label}`,
    callback_data: `${callbackPrefix}${locale}`,
  }));
  return { inline_keyboard: [buttons] };
}

function buildCategoryKeyboard(
  taxonomy: Map<number, CategoryTaxonomyRow>,
  subscribedIds: number[],
  allCategories: boolean,
  locale: Locale,
): Record<string, unknown> {
  const cats = Array.from(taxonomy.values());
  const subscribedSet = new Set(subscribedIds);

  const rows: { text: string; callback_data: string }[][] = [];
  for (let i = 0; i < cats.length; i += 2) {
    const row = cats.slice(i, i + 2).map((cat) => {
      const isOn = allCategories || subscribedSet.has(cat.id);
      const label = locale === "ru"
        ? cat.label_ru
        : locale === "ro"
        ? cat.label_ro
        : cat.label_en;
      return {
        text: `${isOn ? "✅" : "☐"} ${cat.emoji} ${label}`,
        callback_data: `toggle:${cat.slug}`,
      };
    });
    rows.push(row);
  }

  rows.push([{
    text: `${allCategories ? "✅" : "☐"} ${t("all_categories", locale)}`,
    callback_data: "toggle:all",
  }]);
  rows.push([{
    text: t("next_date_range", locale),
    callback_data: "filter:date",
  }]);

  return { inline_keyboard: rows };
}

function buildDateKeyboard(
  currentWindow: string,
  locale: Locale,
): Record<string, unknown> {
  const windows: Array<{ key: string; tKey: string }> = [
    { key: "week", tKey: "window_week" },
    { key: "tomorrow", tKey: "window_tomorrow" },
    { key: "month", tKey: "window_month" },
  ];
  const rows = windows.map(({ key, tKey }) => [{
    text: `${key === currentWindow ? "✅" : "☐"} ${t(tKey, locale)}`,
    callback_data: `date:${key}`,
  }]);
  rows.push([{ text: t("save_show", locale), callback_data: "save_filter" }]);
  return { inline_keyboard: rows };
}

function buildFeedKeyboard(
  page: number,
  totalPages: number,
  locale: Locale,
  includeActions = false,
): Record<string, unknown> {
  const rows: { text: string; callback_data: string }[][] = [];

  if (page < totalPages) {
    rows.push([{
      text: t("next_page", locale),
      callback_data: `events:page:${page + 1}`,
    }]);
  }

  if (includeActions) {
    rows.push([
      {
        text: "🔍 " + t("choose_categories", locale),
        callback_data: "change_filters",
      },
      { text: "🌐", callback_data: "show_language" },
    ]);
  }

  return { inline_keyboard: rows };
}

// ─── Shared feed helper ───────────────────────────────────────────────────────

async function sendFeed(
  client: SqlClient,
  subscriber: SubscriberPrefs,
  chatId: number,
  token: string,
  locale: Locale,
  includeActions: boolean,
): Promise<void> {
  const taxonomy = await fetchCategoryTaxonomy(client);
  const canonicalIds = await loadCanonicalIds(client, subscriber.id);
  const { date_from, date_to } = computeDateRange(
    subscriber.filter_date_window,
  );

  const events = await queryFeedEvents(
    client,
    date_from,
    date_to,
    subscriber.all_categories,
    canonicalIds,
    0,
  );
  const totalCount = await countFeedEvents(
    client,
    date_from,
    date_to,
    subscriber.all_categories,
    canonicalIds,
  );
  const totalPages = Math.min(
    Math.ceil(totalCount / FEED_CONFIG.PAGE_SIZE),
    FEED_CONFIG.MAX_PAGES,
  );

  const message = formatFeedMessage(events, taxonomy, locale, totalCount, 0);
  const keyboard = buildFeedKeyboard(1, totalPages, locale, includeActions);

  await sendMessage(token, chatId, message, {
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: keyboard,
  });
}

// ─── Command handlers ─────────────────────────────────────────────────────────

async function handleStart(
  client: SqlClient,
  chatId: number,
  username: string | undefined,
  firstName: string | undefined,
  languageCode: string | undefined,
  token: string,
): Promise<void> {
  const subscriber = await upsertSubscriber(
    client,
    chatId,
    username,
    firstName,
    languageCode,
  );
  const locale = toLocale(subscriber.locale);

  if (subscriber.is_new) {
    await insertDefaultSubscriptions(client, subscriber.id);
    const prompt = "👋 / Bun venit! / Добро пожаловать!\n\n" +
      t("choose_language", locale);
    await sendMessage(token, chatId, prompt, {
      parse_mode: "HTML",
      reply_markup: buildLanguageKeyboard(locale, "lang_start:"),
    });
    return;
  }

  await sendFeed(client, subscriber, chatId, token, locale, true);
}

async function handleRefresh(
  client: SqlClient,
  subscriber: SubscriberPrefs,
  chatId: number,
  token: string,
): Promise<void> {
  const locale = toLocale(subscriber.locale);
  const taxonomy = await fetchCategoryTaxonomy(client);
  const canonicalIds = await loadCanonicalIds(client, subscriber.id);
  const { date_from, date_to } = computeDateRange(
    subscriber.filter_date_window,
  );

  const events = await queryFeedEvents(
    client,
    date_from,
    date_to,
    subscriber.all_categories,
    canonicalIds,
    0,
  );
  const message = formatDigestMessage(
    subscriber.filter_date_window,
    locale,
    events,
    taxonomy,
  );
  await sendMessage(token, chatId, message, {
    parse_mode: "HTML",
    disable_web_page_preview: true,
  });
}

async function handleFilter(
  client: SqlClient,
  subscriber: SubscriberPrefs,
  chatId: number,
  token: string,
): Promise<void> {
  const locale = toLocale(subscriber.locale);
  const taxonomy = await fetchCategoryTaxonomy(client);
  const canonicalIds = await loadCanonicalIds(client, subscriber.id);
  const keyboard = buildCategoryKeyboard(
    taxonomy,
    canonicalIds,
    subscriber.all_categories,
    locale,
  );
  await sendMessage(token, chatId, t("choose_categories", locale), {
    parse_mode: "HTML",
    reply_markup: keyboard,
  });
}

async function handleStop(
  client: SqlClient,
  subscriber: SubscriberPrefs,
  chatId: number,
  token: string,
): Promise<void> {
  const locale = toLocale(subscriber.locale);
  await deactivateSubscriberByChatId(client, chatId);
  await sendMessage(token, chatId, t("stopped", locale), {
    parse_mode: "HTML",
  });
}

async function handleLanguage(
  subscriber: SubscriberPrefs,
  chatId: number,
  token: string,
): Promise<void> {
  const locale = toLocale(subscriber.locale);
  await sendMessage(token, chatId, t("language_prompt", locale), {
    parse_mode: "HTML",
    reply_markup: buildLanguageKeyboard(locale, "lang:"),
  });
}

async function handleHelp(
  subscriber: SubscriberPrefs,
  chatId: number,
  token: string,
): Promise<void> {
  const locale = toLocale(subscriber.locale);
  await sendMessage(token, chatId, t("help_text", locale), {
    parse_mode: "HTML",
  });
}

// ─── Callback handlers ────────────────────────────────────────────────────────

// New user /start language picker tap → save locale, show feed
async function handleCallbackLangStart(
  client: SqlClient,
  subscriber: SubscriberPrefs,
  locale: Locale,
  chatId: number,
  messageId: number,
  callbackId: string,
  token: string,
): Promise<void> {
  await answerCallbackQuery(token, callbackId);
  await saveLocale(client, subscriber.id, locale);
  subscriber.locale = locale;
  await editMessageReplyMarkup(
    token,
    chatId,
    messageId,
    buildLanguageKeyboard(locale, "lang_start:"),
  );
  await sendFeed(client, subscriber, chatId, token, locale, true);
}

// /language command picker tap → save locale, confirm only
async function handleCallbackLang(
  client: SqlClient,
  subscriber: SubscriberPrefs,
  locale: Locale,
  chatId: number,
  messageId: number,
  callbackId: string,
  token: string,
): Promise<void> {
  await answerCallbackQuery(token, callbackId);
  await saveLocale(client, subscriber.id, locale);
  await editMessageReplyMarkup(
    token,
    chatId,
    messageId,
    buildLanguageKeyboard(locale, "lang:"),
  );
  const key = locale === "en"
    ? "language_set_en"
    : locale === "ro"
    ? "language_set_ro"
    : "language_set_ru";
  await sendMessage(token, chatId, t(key, locale), { parse_mode: "HTML" });
}

async function handleCallbackToggleCategory(
  client: SqlClient,
  subscriber: SubscriberPrefs,
  slug: string,
  taxonomy: Map<number, CategoryTaxonomyRow>,
  chatId: number,
  messageId: number,
  callbackId: string,
  token: string,
): Promise<void> {
  await answerCallbackQuery(token, callbackId);

  if (subscriber.all_categories) {
    await setAllCategories(client, subscriber.id, false);
    subscriber.all_categories = false;
  }

  await toggleCategoryBySlug(client, subscriber.id, slug, taxonomy);

  const canonicalIds = await loadCanonicalIds(client, subscriber.id);
  const locale = toLocale(subscriber.locale);
  await editMessageReplyMarkup(
    token,
    chatId,
    messageId,
    buildCategoryKeyboard(taxonomy, canonicalIds, false, locale),
  );
}

async function handleCallbackToggleAll(
  client: SqlClient,
  subscriber: SubscriberPrefs,
  taxonomy: Map<number, CategoryTaxonomyRow>,
  chatId: number,
  messageId: number,
  callbackId: string,
  token: string,
): Promise<void> {
  await answerCallbackQuery(token, callbackId);
  const newValue = !subscriber.all_categories;
  await setAllCategories(client, subscriber.id, newValue);
  subscriber.all_categories = newValue;

  const canonicalIds = await loadCanonicalIds(client, subscriber.id);
  const locale = toLocale(subscriber.locale);
  await editMessageReplyMarkup(
    token,
    chatId,
    messageId,
    buildCategoryKeyboard(taxonomy, canonicalIds, newValue, locale),
  );
}

async function handleCallbackFilterDate(
  subscriber: SubscriberPrefs,
  chatId: number,
  messageId: number,
  callbackId: string,
  token: string,
): Promise<void> {
  await answerCallbackQuery(token, callbackId);
  const locale = toLocale(subscriber.locale);
  await editMessageReplyMarkup(
    token,
    chatId,
    messageId,
    buildDateKeyboard(subscriber.filter_date_window, locale),
  );
}

async function handleCallbackDateWindow(
  client: SqlClient,
  subscriber: SubscriberPrefs,
  windowType: WindowType,
  chatId: number,
  messageId: number,
  callbackId: string,
  token: string,
): Promise<void> {
  await answerCallbackQuery(token, callbackId);
  await setDateWindow(client, subscriber.id, windowType);
  subscriber.filter_date_window = windowType;
  const locale = toLocale(subscriber.locale);
  await editMessageReplyMarkup(
    token,
    chatId,
    messageId,
    buildDateKeyboard(windowType, locale),
  );
}

async function handleCallbackSaveFilter(
  client: SqlClient,
  subscriber: SubscriberPrefs,
  chatId: number,
  messageId: number,
  callbackId: string,
  token: string,
): Promise<void> {
  await answerCallbackQuery(token, callbackId);

  const locale = toLocale(subscriber.locale);
  const taxonomy = await fetchCategoryTaxonomy(client);
  const canonicalIds = await loadCanonicalIds(client, subscriber.id);
  const { date_from, date_to } = computeDateRange(
    subscriber.filter_date_window,
  );

  const events = await queryFeedEvents(
    client,
    date_from,
    date_to,
    subscriber.all_categories,
    canonicalIds,
    0,
  );
  const totalCount = await countFeedEvents(
    client,
    date_from,
    date_to,
    subscriber.all_categories,
    canonicalIds,
  );
  const totalPages = Math.min(
    Math.ceil(totalCount / FEED_CONFIG.PAGE_SIZE),
    FEED_CONFIG.MAX_PAGES,
  );

  await editMessageText(
    token,
    chatId,
    messageId,
    formatFeedMessage(events, taxonomy, locale, totalCount, 0),
    {
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: buildFeedKeyboard(1, totalPages, locale),
    },
  );

  const confirmKey = subscriber.filter_date_window === "tomorrow"
    ? "saved_confirmation_tomorrow"
    : subscriber.filter_date_window === "month"
    ? "saved_confirmation_month"
    : "saved_confirmation_week";
  await sendMessage(token, chatId, t(confirmKey, locale), {
    parse_mode: "HTML",
  });
}

async function handleCallbackPage(
  client: SqlClient,
  subscriber: SubscriberPrefs,
  page: number,
  chatId: number,
  messageId: number,
  callbackId: string,
  token: string,
): Promise<void> {
  await answerCallbackQuery(token, callbackId);

  const locale = toLocale(subscriber.locale);
  const taxonomy = await fetchCategoryTaxonomy(client);
  const canonicalIds = await loadCanonicalIds(client, subscriber.id);
  const { date_from, date_to } = computeDateRange(
    subscriber.filter_date_window,
  );
  const offset = (page - 1) * FEED_CONFIG.PAGE_SIZE;

  const events = await queryFeedEvents(
    client,
    date_from,
    date_to,
    subscriber.all_categories,
    canonicalIds,
    offset,
  );
  const totalCount = await countFeedEvents(
    client,
    date_from,
    date_to,
    subscriber.all_categories,
    canonicalIds,
  );
  const totalPages = Math.min(
    Math.ceil(totalCount / FEED_CONFIG.PAGE_SIZE),
    FEED_CONFIG.MAX_PAGES,
  );

  await editMessageText(
    token,
    chatId,
    messageId,
    formatFeedMessage(events, taxonomy, locale, totalCount, offset),
    {
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: buildFeedKeyboard(page, totalPages, locale),
    },
  );
}

async function handleCallbackChangeFilters(
  client: SqlClient,
  subscriber: SubscriberPrefs,
  chatId: number,
  callbackId: string,
  token: string,
): Promise<void> {
  await answerCallbackQuery(token, callbackId);
  const locale = toLocale(subscriber.locale);
  const taxonomy = await fetchCategoryTaxonomy(client);
  const canonicalIds = await loadCanonicalIds(client, subscriber.id);
  await sendMessage(token, chatId, t("choose_categories", locale), {
    parse_mode: "HTML",
    reply_markup: buildCategoryKeyboard(
      taxonomy,
      canonicalIds,
      subscriber.all_categories,
      locale,
    ),
  });
}

async function handleCallbackShowLanguage(
  subscriber: SubscriberPrefs,
  chatId: number,
  callbackId: string,
  token: string,
): Promise<void> {
  await answerCallbackQuery(token, callbackId);
  const locale = toLocale(subscriber.locale);
  await sendMessage(token, chatId, t("language_prompt", locale), {
    parse_mode: "HTML",
    reply_markup: buildLanguageKeyboard(locale, "lang:"),
  });
}

// ─── Main handler ─────────────────────────────────────────────────────────────

export async function handleBotWebhook(request: Request): Promise<Response> {
  if (request.method !== "POST") {
    return toJsonResponse({ error: "Method not allowed" }, 405);
  }

  let update: TelegramUpdate;
  try {
    const raw = await request.text();
    if (!raw.trim()) return toJsonResponse({ error: "Empty body" }, 400);
    update = JSON.parse(raw) as TelegramUpdate;
  } catch {
    return toJsonResponse({ error: "Invalid JSON" }, 400);
  }

  try {
    return await withBotDb(async (client) => {
      const valid = await validateWebhook(request, client);
      if (!valid) return toJsonResponse({ error: "Unauthorized" }, 401);

      const token = await resolveTelegramToken(client);

      // ── Message commands ──────────────────────────────────────────────────
      if (update.message?.text) {
        const chatId = update.message.chat.id;
        const text = update.message.text;
        const from = update.message.from;

        if (text.startsWith("/start")) {
          await handleStart(
            client,
            chatId,
            from?.username,
            from?.first_name,
            from?.language_code,
            token,
          );
          return toJsonResponse({ ok: true });
        }

        const subscriber = await loadSubscriberByChatId(client, chatId);
        if (!subscriber) {
          await sendMessage(token, chatId, "Use /start to register.", {
            parse_mode: "HTML",
          });
          return toJsonResponse({ ok: true });
        }

        const locale = toLocale(subscriber.locale);
        const limited = await checkAndUpdateRateLimit(
          client,
          subscriber,
          token,
          chatId,
        );
        if (limited) return toJsonResponse({ ok: true });

        if (text.startsWith("/refresh")) {
          await handleRefresh(client, subscriber, chatId, token);
        } else if (text.startsWith("/filter")) {
          await handleFilter(client, subscriber, chatId, token);
        } else if (text.startsWith("/stop")) {
          await handleStop(client, subscriber, chatId, token);
        } else if (text.startsWith("/language")) {
          await handleLanguage(subscriber, chatId, token);
        } else if (text.startsWith("/help")) {
          await handleHelp(subscriber, chatId, token);
        } else {
          await sendMessage(token, chatId, t("unknown_command", locale), {
            parse_mode: "HTML",
          });
        }
        return toJsonResponse({ ok: true });
      }

      // ── Callback queries ──────────────────────────────────────────────────
      if (update.callback_query) {
        const cq = update.callback_query;
        const chatId = cq.from.id;
        const messageId = cq.message?.message_id ?? 0;
        const data = cq.data ?? "";
        const callbackId = cq.id;

        const subscriber = await loadSubscriberByChatId(client, chatId);
        if (!subscriber) {
          await answerCallbackQuery(
            token,
            callbackId,
            "Please use /start first.",
          );
          return toJsonResponse({ ok: true });
        }

        if (data.startsWith("lang_start:")) {
          const rawLocale = data.slice("lang_start:".length);
          if (VALID_LOCALES.has(rawLocale)) {
            await handleCallbackLangStart(
              client,
              subscriber,
              rawLocale as Locale,
              chatId,
              messageId,
              callbackId,
              token,
            );
          } else {
            await answerCallbackQuery(token, callbackId);
          }
          return toJsonResponse({ ok: true });
        }

        if (data.startsWith("lang:")) {
          const rawLocale = data.slice("lang:".length);
          if (VALID_LOCALES.has(rawLocale)) {
            await handleCallbackLang(
              client,
              subscriber,
              rawLocale as Locale,
              chatId,
              messageId,
              callbackId,
              token,
            );
          } else {
            await answerCallbackQuery(token, callbackId);
          }
          return toJsonResponse({ ok: true });
        }

        if (data === "filter:date") {
          await handleCallbackFilterDate(
            subscriber,
            chatId,
            messageId,
            callbackId,
            token,
          );
          return toJsonResponse({ ok: true });
        }

        if (data.startsWith("date:")) {
          const windowType = data.slice("date:".length);
          if (isWindowType(windowType)) {
            await handleCallbackDateWindow(
              client,
              subscriber,
              windowType,
              chatId,
              messageId,
              callbackId,
              token,
            );
          } else {
            await answerCallbackQuery(token, callbackId);
          }
          return toJsonResponse({ ok: true });
        }

        if (data === "save_filter") {
          await handleCallbackSaveFilter(
            client,
            subscriber,
            chatId,
            messageId,
            callbackId,
            token,
          );
          return toJsonResponse({ ok: true });
        }

        if (data.startsWith("events:page:")) {
          const page = parseInt(data.slice("events:page:".length), 10);
          if (!Number.isNaN(page) && page >= 1) {
            await handleCallbackPage(
              client,
              subscriber,
              page,
              chatId,
              messageId,
              callbackId,
              token,
            );
          } else {
            await answerCallbackQuery(token, callbackId);
          }
          return toJsonResponse({ ok: true });
        }

        // taxonomy needed for toggle callbacks
        const taxonomy = await fetchCategoryTaxonomy(client);

        if (data === "toggle:all") {
          await handleCallbackToggleAll(
            client,
            subscriber,
            taxonomy,
            chatId,
            messageId,
            callbackId,
            token,
          );
          return toJsonResponse({ ok: true });
        }

        if (data.startsWith("toggle:")) {
          const slug = data.slice("toggle:".length);
          await handleCallbackToggleCategory(
            client,
            subscriber,
            slug,
            taxonomy,
            chatId,
            messageId,
            callbackId,
            token,
          );
          return toJsonResponse({ ok: true });
        }

        if (data === "change_filters") {
          await handleCallbackChangeFilters(
            client,
            subscriber,
            chatId,
            callbackId,
            token,
          );
          return toJsonResponse({ ok: true });
        }

        if (data === "show_language") {
          await handleCallbackShowLanguage(
            subscriber,
            chatId,
            callbackId,
            token,
          );
          return toJsonResponse({ ok: true });
        }

        await answerCallbackQuery(token, callbackId);
        return toJsonResponse({ ok: true });
      }

      // ── my_chat_member ────────────────────────────────────────────────────
      if (update.my_chat_member) {
        const { chat, new_chat_member } = update.my_chat_member;
        if (new_chat_member.status === "kicked") {
          await deactivateSubscriberByChatId(client, chat.id);
        }
        return toJsonResponse({ ok: true });
      }

      return toJsonResponse({ ok: true });
    });
  } catch (error) {
    console.error("bot-webhook error", error);
    return toJsonResponse({ error: "Internal error" }, 500);
  }
}

if (import.meta.main) {
  Deno.serve((request) => handleBotWebhook(request));
}
