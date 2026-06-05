import {
  logRun,
  type SqlClient,
  upsertEventCategories,
  upsertEvents,
} from "../_shared/db.ts";
import { getEnvOrVaultSecret } from "../_shared/secrets.ts";
import { sendMessage } from "../_shared/telegram.ts";
import type { ScrapedEvent } from "../_shared/types.ts";
import { AFISHA_CONFIG } from "../_shared/config.ts";

// ─── GraphQL types ────────────────────────────────────────────────────────────

interface Label {
  id: string;
  name: string;
  icon: string | null;
  state: string;
}

interface Place {
  id: string;
  title: string;
}

interface SalesSetting {
  id: string;
  state: string;
  type: string;
}

interface Category {
  id: string;
  url: string;
  title: string;
}

interface DateEntry {
  date: string;
}

interface DateGroup {
  dates: DateEntry[];
}

interface Session {
  id: string;
  dates: DateGroup[];
  place: Place | null;
}

interface AdditionalField {
  type: string;
  value: string | null;
  link: string | null;
}

interface Media {
  cover: string | null;
  banner: string | null;
  logo: string | null;
  seoImage: string | null;
}

interface AfishaEvent {
  id: string;
  title: string;
  url: string;
  type: string;
  state: string;
  rating: number | string | null;
  media: Media;
  labels: Label[] | null;
  places: Place[] | null;
  salesSettings: SalesSetting[];
  categories: Category[];
  sessions: Session[];
  additionalFields: AdditionalField[] | null;
}

interface GraphQLResponse {
  data?: {
    events?: {
      totalCount: number;
      events: AfishaEvent[];
    };
  };
  errors?: { message: string }[];
}

export interface QueryVariables {
  input: {
    filters: {
      projectId: string;
      date: { from: number };
      state: ["PUBLIC"];
    };
    pagination: { skip: number; take: number };
    sort: { field: "closestDate"; direction: "ASC" };
  };
  lang: "RO";
  dateFormatInput: { format: string; timezone: string };
}

// ─── Constants ────────────────────────────────────────────────────────────────

const SOURCE = "afisha";

const GQL_QUERY = `
query GetEventsClient($input: EventsInput!, $lang: Lang!, $dateFormatInput: DateFormatInput) {
  events(input: $input) {
    totalCount
    events {
      ...EventListFields
      labels { id name(lang: $lang) icon state __typename }
      places { id title(lang: $lang) contacts { city __typename } __typename }
      salesSettings { id state type __typename }
      categories { id url title(lang: $lang) __typename }
      sessions {
        id
        dates { dates { date(input: $dateFormatInput) schedule { time __typename } __typename } __typename }
        place { id title(lang: $lang) contacts { city __typename } __typename }
        __typename
      }
      source { project { id name __typename } __typename }
      additionalFields { type value(lang: $lang) link __typename }
      __typename
    }
    __typename
  }
}

fragment EventListFields on Event {
  id title(lang: $lang) url type state rating
  dateCreated(input: $dateFormatInput)
  urlSettings { short __typename }
  media { ...MediaFields __typename }
  owner { id login __typename }
  __typename
}

fragment MediaFields on Media {
  cover(lang: $lang) banner logo seoImage(lang: $lang)
  gallery { url type preview __typename }
  __typename
}
`;

// ─── Date helpers ─────────────────────────────────────────────────────────────

function getChisinauOffsetMinutes(date: Date): number {
  const utcStr = date.toLocaleString("en-US", { timeZone: "UTC" });
  const chiStr = date.toLocaleString("en-US", {
    timeZone: "Europe/Chisinau",
  });
  return (new Date(chiStr).getTime() - new Date(utcStr).getTime()) / 60000;
}

export function getTodayTimestampChisinau(): number {
  const now = new Date();
  const chisinauDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Chisinau",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const utcMidnight = new Date(chisinauDate + "T00:00:00Z");
  const chisinauOffset = getChisinauOffsetMinutes(utcMidnight);
  return Math.floor(
    (utcMidnight.getTime() - chisinauOffset * 60 * 1000) / 1000,
  );
}

function getTodayChisinau(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Chisinau",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

// ─── Field extractors ─────────────────────────────────────────────────────────

export function extractEventDate(sessions: Session[]): string | null {
  const dateStr = sessions?.[0]?.dates?.[0]?.dates?.[0]?.date;
  if (!dateStr) return null;
  const d = new Date(dateStr);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Chisinau",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

export function extractStatus(
  _eventState: string,
  labels: Label[] | null,
  salesSettings: SalesSetting[],
): "active" | "canceled" | "sold_out" {
  if (labels?.some((l) => l.name === "Anulat")) return "canceled";
  if (salesSettings?.[0]?.state === "STOPPED") return "canceled";
  if (salesSettings?.[0]?.state === "SOLD_OUT") return "sold_out";
  return "active";
}

export function extractPriceLabel(
  additionalFields: AdditionalField[] | null | undefined,
): string | null {
  return (
    additionalFields?.find((f) => f.type === "PRICE_RANGE")?.value ?? null
  );
}

export function extractImageUrl(
  media: Media | null | undefined,
): string | null {
  const filename = media?.cover || media?.banner || null;
  if (!filename) return null;
  if (filename.startsWith("http")) return filename;
  return AFISHA_CONFIG.IMAGE_CDN_BASE + filename;
}

export function buildEventUrl(
  id: string,
  urlSlug: string,
  categories: Category[],
): string {
  const primaryCategory = categories[0]?.url;
  if (primaryCategory) {
    return `https://afisha.md/events/${primaryCategory}/${id}/${urlSlug}`;
  }
  return `https://afisha.md/events/${id}/${urlSlug}`;
}

export function buildQueryVariables(
  skip: number,
  dateFrom: number,
): QueryVariables {
  return {
    input: {
      filters: {
        projectId: AFISHA_CONFIG.PROJECT_ID,
        date: { from: dateFrom },
        state: ["PUBLIC"],
      },
      pagination: { skip, take: AFISHA_CONFIG.PAGE_SIZE },
      sort: { field: "closestDate", direction: "ASC" },
    },
    lang: "RO",
    dateFormatInput: { format: "02.01.2006", timezone: "Europe/Chisinau" },
  };
}

// ─── HTTP helpers ─────────────────────────────────────────────────────────────

function graphqlHeaders(): HeadersInit {
  return {
    "Content-Type": "application/json",
    "User-Agent":
      "Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0",
    "Accept": "*/*",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": "https://afisha.md/events",
    "Origin": "https://afisha.md",
    "Cookie": "simpalsid.lang=ro; theme=light",
    "authorization": "",
  };
}

async function fetchPage(
  skip: number,
  dateFrom: number,
): Promise<GraphQLResponse> {
  const variables = buildQueryVariables(skip, dateFrom);
  const response = await fetch(AFISHA_CONFIG.GRAPHQL_URL, {
    method: "POST",
    headers: graphqlHeaders(),
    body: JSON.stringify({
      operationName: "GetEventsClient",
      query: GQL_QUERY,
      variables,
    }),
  });

  if (!response.ok) {
    throw new Error(`GraphQL request failed: HTTP ${response.status}`);
  }

  return (await response.json()) as GraphQLResponse;
}

// ─── Scraper core ─────────────────────────────────────────────────────────────

type ScrapeStatus = "ok" | "error" | "partial";

interface ScrapeStats {
  events_found: number;
  upcoming_events: number;
  new_events: number;
  updated_events: number;
  pages_fetched: number;
  hit_page_cap: boolean;
  unknown_labels: string[];
}

interface ScrapeRequestBody {
  dry_run?: boolean;
}

function toEvent(node: AfishaEvent, pageIndex: number): ScrapedEvent {
  const rawCategoryUrls = node.categories.map((c) => c.url);
  return {
    slug: node.id,
    title: node.title.trim(),
    event_date: extractEventDate(node.sessions),
    venue: node.sessions?.[0]?.place?.title?.trim() ?? null,
    raw_categories: rawCategoryUrls,
    price_label: extractPriceLabel(node.additionalFields),
    status: extractStatus(node.state, node.labels, node.salesSettings),
    url: buildEventUrl(node.id, node.url, node.categories),
    image_url: extractImageUrl(node.media),
    external_id: node.id,
    raw_data: {
      scraped_at: new Date().toISOString(),
      page_index: pageIndex,
      afisha_id: node.id,
      raw_title: node.title,
      raw_iso_date: node.sessions?.[0]?.dates?.[0]?.dates?.[0]?.date ?? null,
      raw_category_urls: rawCategoryUrls,
      raw_category_titles: node.categories.map((c) => c.title),
      raw_state: node.state,
      raw_sales_state: node.salesSettings?.[0]?.state ?? null,
      raw_labels: node.labels?.map((l) => l.name) ?? [],
      raw_price_field: extractPriceLabel(node.additionalFields),
      session_count: node.sessions?.length ?? 0,
      date_count: node.sessions?.[0]?.dates?.[0]?.dates?.length ?? 0,
    },
  };
}

async function runScraper(
  dryRun: boolean,
): Promise<{ stats: ScrapeStats; partialError?: string }> {
  const today = getTodayChisinau();
  const dateFrom = getTodayTimestampChisinau();

  let skip = 0;
  let hitPageCap = false;
  let partialError: string | undefined;
  const allEvents: ScrapedEvent[] = [];
  let eventsFound = 0;

  outer: while (true) {
    const gql = await fetchPage(skip, dateFrom);

    if (gql.errors?.length) {
      partialError = gql.errors.map((e) => e.message).join("; ");
    }

    const eventsData = gql.data?.events;
    if (!eventsData) {
      throw new Error(
        partialError
          ? `GraphQL error: ${partialError}`
          : "Missing data.events in GraphQL response",
      );
    }

    const nodes = eventsData.events;
    eventsFound += nodes.length;

    for (const node of nodes) {
      const eventDate = extractEventDate(node.sessions);
      // Multi-date events may have their first date in the past; skip them
      // individually rather than breaking the loop, since later events on the
      // same page can still be upcoming (API sorts by closestDate, not first date).
      if (eventDate !== null && eventDate < today) continue;
      allEvents.push(toEvent(node, skip / AFISHA_CONFIG.PAGE_SIZE));
    }

    if (nodes.length < AFISHA_CONFIG.PAGE_SIZE) break;

    skip += AFISHA_CONFIG.PAGE_SIZE;
    await new Promise((resolve) =>
      setTimeout(resolve, AFISHA_CONFIG.PAGE_DELAY_MS)
    );
    if (skip >= AFISHA_CONFIG.MAX_PAGES * AFISHA_CONFIG.PAGE_SIZE) {
      hitPageCap = true;
      break outer;
    }
  }

  // Safety filter — discard any past-dated events that slipped through.
  const upcoming = allEvents.filter(
    (e) => !e.event_date || e.event_date >= today,
  );

  const pagesFetched = Math.ceil(
    (skip + AFISHA_CONFIG.PAGE_SIZE) /
      AFISHA_CONFIG.PAGE_SIZE,
  );

  let newEvents = 0;
  let updatedEvents = 0;
  const unknownLabels = new Set<string>();

  if (!dryRun) {
    const categoryMap = new Map(
      upcoming.map((e) => [e.slug, e.raw_categories]),
    );

    await withVaultClient(async (vaultClient) => {
      const dbUrl = await resolveDatabaseUrl(vaultClient);
      await withDbConnection(dbUrl, async (sqlClient) => {
        const rows = await upsertEvents(sqlClient, SOURCE, upcoming);
        newEvents = rows.filter((r) => r.is_new).length;
        updatedEvents = rows.filter((r) => !r.is_new).length;

        for (const row of rows) {
          const rawLabels = (categoryMap.get(row.slug) ?? []).filter(
            (slug) => !AFISHA_CONFIG.IGNORED_CATEGORY_SLUGS.has(slug),
          );
          const unknowns = await upsertEventCategories(
            sqlClient,
            row.id,
            rawLabels,
            SOURCE,
          );
          for (const label of unknowns) unknownLabels.add(label);
        }
      });
    });
  }

  return {
    stats: {
      events_found: eventsFound,
      upcoming_events: upcoming.length,
      new_events: newEvents,
      updated_events: updatedEvents,
      pages_fetched: pagesFetched,
      hit_page_cap: hitPageCap,
      unknown_labels: [...unknownLabels],
    },
    partialError,
  };
}

// ─── DB helpers (mirrors scrape-iticket pattern) ──────────────────────────────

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

function parseDatabaseUrlFromSupabaseUrl(supabaseUrl: string): string {
  const parsed = new URL(supabaseUrl);
  const host = parsed.hostname;
  if (host === "localhost" || host === "127.0.0.1") {
    return "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
  }
  throw new Error(
    "DB connection URL for remote environment is not configured. Use SUPABASE_DB_URL.",
  );
}

async function resolveDatabaseUrl(client: SqlClient): Promise<string> {
  const explicit = Deno.env.get("SUPABASE_DB_URL");
  if (explicit && explicit.length > 0) return explicit;
  const supabaseUrl = await getEnvOrVaultSecret(
    client,
    "SUPABASE_URL",
    "project_url",
  );
  return parseDatabaseUrlFromSupabaseUrl(supabaseUrl);
}

async function withVaultClient<T>(
  fn: (client: SqlClient) => Promise<T>,
): Promise<T> {
  const dbUrlFromEnv = Deno.env.get("SUPABASE_DB_URL") ??
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
  return await withDbConnection(dbUrlFromEnv, fn);
}

async function persistScrapeRun(
  status: ScrapeStatus,
  stats: ScrapeStats,
  error?: string,
  durationMs?: number,
) {
  try {
    await withVaultClient(async (vaultClient) => {
      const dbUrl = await resolveDatabaseUrl(vaultClient);
      await withDbConnection(dbUrl, async (sqlClient) => {
        await logRun(sqlClient, "scrape_runs", {
          source: SOURCE,
          duration_ms: durationMs,
          events_found: stats.events_found,
          upcoming_events: stats.upcoming_events,
          new_events: stats.new_events,
          updated_events: stats.updated_events,
          pages_fetched: stats.pages_fetched,
          hit_page_cap: stats.hit_page_cap,
          status,
          error_message: error,
          unknown_labels: stats.unknown_labels,
        });
      });
    });
  } catch (logError) {
    console.error("Failed to persist scrape run", logError);
  }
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

function parseRequestBodySafely(raw: string): ScrapeRequestBody {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw) as ScrapeRequestBody;
  } catch {
    return {};
  }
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

function nowMs(): number {
  return Date.now();
}

export async function handleScrapeRequest(request: Request): Promise<Response> {
  const startedAt = nowMs();
  if (request.method !== "POST") {
    return toJsonResponse({ error: "Method not allowed" }, 405);
  }

  let status: ScrapeStatus = "ok";
  let errorMessage: string | undefined;
  let stats: ScrapeStats = {
    events_found: 0,
    upcoming_events: 0,
    new_events: 0,
    updated_events: 0,
    pages_fetched: 0,
    hit_page_cap: false,
    unknown_labels: [],
  };

  try {
    const body = parseRequestBodySafely(await request.text());
    const dryRun = body.dry_run === true;
    const result = await runScraper(dryRun);
    stats = result.stats;

    if (result.partialError) {
      status = "partial";
      errorMessage = result.partialError;
    }

    return toJsonResponse({ source: SOURCE, dry_run: dryRun, ...stats });
  } catch (error) {
    status = "error";
    errorMessage = error instanceof Error
      ? error.message
      : "Unknown scraper error";
    return toJsonResponse(
      { error: errorMessage, source: SOURCE, ...stats },
      500,
    );
  } finally {
    const durationMs = nowMs() - startedAt;
    await persistScrapeRun(status, stats, errorMessage, durationMs);

    if (status === "error" || stats.events_found === 0) {
      const alertText = [
        `⚠️ scrape-afisha ${status}`,
        `Events found: ${stats.events_found}`,
        errorMessage ??
          "0 events received — check GraphQL query or projectId",
      ].join("\n");
      await sendOperatorAlert(alertText);
    }
  }
}

if (import.meta.main) {
  Deno.serve(handleScrapeRequest);
}
