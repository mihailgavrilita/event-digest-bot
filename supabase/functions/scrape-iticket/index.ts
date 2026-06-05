import { DOMParser } from "../_shared/vendor/deno_dom.ts";
import {
  logRun,
  type SqlClient,
  upsertEventCategories,
  upsertEvents,
} from "../_shared/db.ts";
import { getEnvOrVaultSecret } from "../_shared/secrets.ts";
import { sendMessage } from "../_shared/telegram.ts";
import type { ScrapedEvent } from "../_shared/types.ts";
import { ITICKET_CONFIG } from "../_shared/config.ts";

type DomElement = {
  textContent: string | null;
  previousElementSibling: DomElement | null;
  matches(selector: string): boolean;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): Iterable<DomElement>;
  getAttribute(name: string): string | null;
};

type DomDocument = {
  querySelectorAll(selector: string): Iterable<DomElement>;
};

type ScrapeStatus = "ok" | "error" | "partial";

interface ParsedListing {
  cards: DomElement[];
  csrfToken: string | null;
  xsrfToken: string | null;
}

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

const SOURCE = "iticket";
const EVENTS_URL = `${ITICKET_CONFIG.BASE_URL}/events`;
const LOAD_MORE_URL = `${ITICKET_CONFIG.BASE_URL}/events/load/more`;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

const MONTHS: Record<string, number> = {
  ian: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  mai: 5,
  iun: 6,
  iul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  noi: 11,
  dec: 12,
  jan: 1,
  may: 5,
  jun: 6,
  jul: 7,
  nov: 11,
};

function toUtcDateOnly(input: Date): Date {
  return new Date(Date.UTC(
    input.getUTCFullYear(),
    input.getUTCMonth(),
    input.getUTCDate(),
  ));
}

function toIsoDate(input: Date): string {
  return input.toISOString().slice(0, 10);
}

function nowMs(): number {
  return Date.now();
}

function normalizeMonthToken(raw: string): string {
  return raw.toLowerCase().replaceAll(".", "");
}

function textContent(element: DomElement | null): string {
  return element?.textContent?.trim() ?? "";
}

function parseSlug(url: string): string | null {
  const match = url.match(/\/event\/([^/?#]+)/i);
  return match?.[1]?.trim() || null;
}

function parseStatus(raw: string): ScrapedEvent["status"] {
  const normalized = raw.toLowerCase();
  if (normalized.includes("anulat") || normalized.includes("canceled")) {
    return "canceled";
  }

  if (normalized.includes("sold out")) {
    return "sold_out";
  }

  return "active";
}

function parseCategories(raw: string): string[] | null {
  if (!raw) {
    return null;
  }

  const values = raw.split(",").map((item) => item.trim()).filter(Boolean);
  return values.length > 0 ? values : null;
}

function isPastDate(isoDate: string, today: Date): boolean {
  const dayStart = toUtcDateOnly(today).getTime();
  const eventDate = new Date(`${isoDate}T00:00:00.000Z`).getTime();
  return eventDate < dayStart;
}

function parseCardsFromDocument(document: DomDocument): DomElement[] {
  const scoped = Array.from(document.querySelectorAll(".cards-list .card"));
  if (scoped.length > 0) {
    return scoped as unknown as DomElement[];
  }

  return Array.from(
    document.querySelectorAll(".card"),
  ) as unknown as DomElement[];
}

function extractCsrfToken(html: string): string | null {
  const match = html.match(/<meta name="csrf-token" content="([^"]+)"/i);
  return match?.[1] ?? null;
}

function extractSetCookie(headers: Headers): string {
  const getSetCookie = (headers as unknown as { getSetCookie?: () => string[] })
    .getSetCookie;
  const setCookies = getSetCookie ? getSetCookie.call(headers) : [];

  if (setCookies.length > 0) {
    const pairs = setCookies.map((value) => value.split(";", 1)[0]).filter(
      Boolean,
    );
    return pairs.join("; ");
  }

  const fallback = headers.get("set-cookie") ?? "";
  return fallback
    .split(",")
    .map((chunk) => chunk.trim().split(";", 1)[0])
    .filter((chunk) => chunk.includes("="))
    .join("; ");
}

function extractCookieValue(cookieHeader: string, name: string): string | null {
  const pattern = new RegExp(`(?:^|; )${name}=([^;]+)`);
  const match = cookieHeader.match(pattern);
  return match?.[1] ?? null;
}

function parseHtmlToDocument(html: string): DomDocument {
  const document = new DOMParser().parseFromString(html, "text/html");
  if (!document) {
    throw new Error("Failed to parse HTML response.");
  }

  return document;
}

function decodeLoadMoreHtml(bodyText: string): string {
  const trimmed = bodyText.trim();
  if (!trimmed.startsWith("{")) {
    return bodyText;
  }

  try {
    const parsed = JSON.parse(trimmed) as { html?: unknown };
    if (typeof parsed.html === "string") {
      return parsed.html;
    }
  } catch {
    return bodyText;
  }

  return bodyText;
}

function baseHeaders(): HeadersInit {
  return {
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "ro,en-US;q=0.9,en;q=0.8",
    "User-Agent":
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
  };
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

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchInitialPage(): Promise<
  ParsedListing & { cookieHeader: string }
> {
  const response = await fetch(EVENTS_URL, {
    method: "GET",
    headers: baseHeaders(),
  });

  if (!response.ok) {
    throw new Error(`Initial events request failed: HTTP ${response.status}`);
  }

  const html = await response.text();
  const document = parseHtmlToDocument(html);
  const cards = parseCardsFromDocument(document);
  const csrfToken = extractCsrfToken(html);
  const cookieHeader = extractSetCookie(response.headers);

  return {
    cards,
    csrfToken,
    cookieHeader,
    xsrfToken: extractCookieValue(cookieHeader, "XSRF-TOKEN"),
  };
}

async function fetchLoadMorePage(
  page: number,
  csrfToken: string,
  cookieHeader: string,
  xsrfToken: string | null,
): Promise<DomElement[]> {
  const decodedXsrfToken = xsrfToken ? decodeURIComponent(xsrfToken) : null;
  const response = await fetch(LOAD_MORE_URL, {
    method: "POST",
    headers: {
      ...baseHeaders(),
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest",
      "X-CSRF-TOKEN": csrfToken,
      ...(decodedXsrfToken ? { "X-XSRF-TOKEN": decodedXsrfToken } : {}),
      "Referer": EVENTS_URL,
      ...(cookieHeader ? { "Cookie": cookieHeader } : {}),
    },
    body: new URLSearchParams({ page: String(page), _token: csrfToken })
      .toString(),
  });

  if (!response.ok) {
    throw new Error(`Load-more page ${page} failed: HTTP ${response.status}`);
  }

  const raw = await response.text();
  const html = decodeLoadMoreHtml(raw);
  const document = parseHtmlToDocument(html);
  return parseCardsFromDocument(document);
}

function toRawData(
  pageNumber: number,
  card: DomElement,
  statusText: string,
): Record<string, unknown> {
  const title = textContent(card.querySelector("h4"));
  const day = textContent(card.querySelector(".time .day"));
  const month = textContent(card.querySelector(".time .month"));

  return {
    scraped_at: new Date().toISOString(),
    page_number: pageNumber,
    source_html: (card as unknown as { outerHTML?: string }).outerHTML,
    raw_title: title || null,
    raw_date: day && month ? `${day} ${month}` : null,
    raw_categories: textContent(card.querySelector(".card-category")) || null,
    raw_price: textContent(card.querySelector(".price")) || null,
    raw_status: statusText || null,
    raw_venue: textContent(card.querySelector(".location")) || null,
  };
}

export function parseDate(
  rawDate: string,
  today: Date = new Date(),
): string | null {
  const match = rawDate.match(/(\d{1,2})\s+([a-zA-Zăâîșşțţ.]+)/u);
  if (!match) {
    return null;
  }

  const day = Number(match[1]);
  const monthToken = normalizeMonthToken(match[2]);
  const month = MONTHS[monthToken];
  if (!month || Number.isNaN(day)) {
    return null;
  }

  const todayDate = toUtcDateOnly(today);
  const year = todayDate.getUTCFullYear();
  const candidate = new Date(Date.UTC(year, month - 1, day));

  if (
    candidate.getUTCDate() !== day ||
    candidate.getUTCMonth() !== month - 1
  ) {
    return null;
  }

  const daysInPast = Math.floor(
    (todayDate.getTime() - candidate.getTime()) / MS_PER_DAY,
  );
  const resolved = daysInPast >= 7
    ? new Date(Date.UTC(year + 1, month - 1, day))
    : candidate;

  return toIsoDate(resolved);
}

export function parseCard(
  element: DomElement,
  today: Date = new Date(),
  pageNumber = 1,
): ScrapedEvent | null {
  const linkElement = element.matches("a")
    ? element
    : element.querySelector("a[href*='/event/']");

  if (!linkElement) {
    return null;
  }

  const href = linkElement.getAttribute("href")?.trim() ?? "";
  const slug = parseSlug(href);
  if (!slug) {
    return null;
  }

  const title = textContent(linkElement.querySelector("h4"));
  if (!title) {
    return null;
  }

  const categoryElement = element.matches("a")
    ? element.previousElementSibling
    : element.querySelector(".card-category");
  const categories = parseCategories(textContent(categoryElement));

  const day = textContent(linkElement.querySelector(".time .day"));
  const month = textContent(linkElement.querySelector(".time .month"));
  const eventDate = day && month ? parseDate(`${day} ${month}`, today) : null;

  const statusText = textContent(
    linkElement.querySelector(".event-status-tag"),
  );
  const status = parseStatus(statusText);

  const location = textContent(linkElement.querySelector(".location"));
  const price = textContent(linkElement.querySelector(".price"));
  const imageUrl =
    linkElement.querySelector("img")?.getAttribute("src")?.trim() ||
    null;

  const url = href.startsWith("http") ? href : `https://iticket.md${href}`;

  return {
    slug,
    title,
    event_date: eventDate,
    venue: location || null,
    raw_categories: categories ?? [],
    price_label: price || null,
    status,
    url,
    image_url: imageUrl,
    raw_data: toRawData(pageNumber, element, statusText),
  };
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

function parseRequestBodySafely(raw: string): ScrapeRequestBody {
  if (!raw.trim()) {
    return {};
  }

  try {
    return JSON.parse(raw) as ScrapeRequestBody;
  } catch {
    return {};
  }
}

function parseDatabaseUrlFromSupabaseUrl(supabaseUrl: string): string {
  const parsed = new URL(supabaseUrl);
  const host = parsed.hostname;
  const localDbHost = host === "localhost" || host === "127.0.0.1";
  if (localDbHost) {
    return "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
  }

  throw new Error(
    "DB connection URL for remote environment is not configured. Use SUPABASE_DB_URL.",
  );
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

async function withVaultClient<T>(
  fn: (client: SqlClient) => Promise<T>,
): Promise<T> {
  const dbUrlFromEnv = Deno.env.get("SUPABASE_DB_URL") ??
    "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
  return await withDbConnection(dbUrlFromEnv, async (client) => {
    return await fn(client);
  });
}

async function runScraper(
  dryRun: boolean,
): Promise<{ stats: ScrapeStats; error?: string }> {
  const now = new Date();
  const allParsed: ScrapedEvent[] = [];
  let pagesFetched = 0;
  let hitPageCap = false;
  let eventsFound = 0;
  let stopOnPastBoundary = false;

  const initial = await fetchInitialPage();
  pagesFetched += 1;

  if (initial.cards.length === 0) {
    throw new Error(
      "Selector parse health failed: zero cards found on initial page.",
    );
  }

  for (const card of initial.cards) {
    eventsFound += 1;
    const parsed = parseCard(card, now, 1);
    if (!parsed || !parsed.event_date) {
      continue;
    }

    if (isPastDate(parsed.event_date, now)) {
      stopOnPastBoundary = true;
      break;
    }

    allParsed.push(parsed);
  }

  if (!initial.csrfToken) {
    throw new Error("CSRF token not found on initial events page.");
  }

  let page = 2;
  while (!stopOnPastBoundary && page <= ITICKET_CONFIG.MAX_PAGES) {
    const cards = await fetchLoadMorePage(
      page,
      initial.csrfToken,
      initial.cookieHeader,
      initial.xsrfToken,
    );
    pagesFetched += 1;

    if (cards.length === 0) {
      break;
    }

    for (const card of cards) {
      eventsFound += 1;
      const parsed = parseCard(card, now, page);
      if (!parsed || !parsed.event_date) {
        continue;
      }

      if (isPastDate(parsed.event_date, now)) {
        stopOnPastBoundary = true;
        break;
      }

      allParsed.push(parsed);
    }

    if (!stopOnPastBoundary) {
      await delay(ITICKET_CONFIG.PAGE_DELAY_MS);
    }

    page += 1;
  }

  if (!stopOnPastBoundary && page > ITICKET_CONFIG.MAX_PAGES) {
    hitPageCap = true;
  }

  const upcoming = allParsed.filter((event) => {
    if (!event.event_date) {
      return false;
    }
    return !isPastDate(event.event_date, now);
  });

  let newEvents = 0;
  let updatedEvents = 0;
  const unknownLabels = new Set<string>();

  if (!dryRun) {
    // Build a lookup from slug → raw_categories for category resolution.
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
          const rawLabels = categoryMap.get(row.slug) ?? [];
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
  };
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

async function sendOperatorAlert(
  text: string,
): Promise<void> {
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

    return toJsonResponse({
      source: SOURCE,
      dry_run: dryRun,
      ...stats,
    });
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
        `⚠️ scrape-iticket ${status}`,
        `Events found: ${stats.events_found}`,
        errorMessage ?? "0 events parsed — selector may have broken",
      ].join("\n");
      await sendOperatorAlert(alertText);
    }
  }
}

if (import.meta.main) {
  Deno.serve(handleScrapeRequest);
}
