import type {
  NotifyRunLog,
  ScrapedEvent,
  ScrapeRunLog,
  UpsertEventRow,
} from "./types.ts";

export interface SqlClient {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

// ─── upsertEvents ─────────────────────────────────────────────────────────────

export async function upsertEvents(
  client: SqlClient,
  source: string,
  events: ScrapedEvent[],
): Promise<UpsertEventRow[]> {
  if (events.length === 0) return [];

  const payload = events.map((event) => ({
    slug: event.slug,
    title: event.title,
    event_date: event.event_date ?? null,
    venue: event.venue ?? null,
    price_label: event.price_label ?? null,
    status: event.status,
    url: event.url,
    image_url: event.image_url ?? null,
    external_id: event.external_id ?? null,
    raw_data: event.raw_data ?? null,
  }));

  const { rows } = await client.query<
    { id: string; slug: string; is_new: boolean }
  >(
    `
    WITH input_rows AS (
      SELECT *
      FROM jsonb_to_recordset($2::jsonb) AS x(
        slug        text,
        title       text,
        event_date  date,
        venue       text,
        price_label text,
        status      text,
        url         text,
        image_url   text,
        external_id text,
        raw_data    jsonb
      )
    )
    INSERT INTO events (
      source, slug, title, event_date, venue,
      price_label, status, url, image_url, external_id, raw_data
    )
    SELECT
      $1, i.slug, i.title, i.event_date, i.venue,
      i.price_label, i.status, i.url, i.image_url, i.external_id, i.raw_data
    FROM input_rows i
    ON CONFLICT (source, slug) DO UPDATE SET
      last_seen_at  = now(),
      title         = EXCLUDED.title,
      event_date    = EXCLUDED.event_date,
      venue         = EXCLUDED.venue,
      status        = EXCLUDED.status,
      price_label   = EXCLUDED.price_label,
      image_url     = EXCLUDED.image_url,
      raw_data      = EXCLUDED.raw_data
    RETURNING id::text, slug, (xmax = 0) AS is_new
    `,
    [source, JSON.stringify(payload)],
  );

  return rows;
}

// ─── upsertEventCategories ────────────────────────────────────────────────────

export async function upsertEventCategories(
  client: SqlClient,
  eventId: string,
  rawLabels: string[],
  source: string,
): Promise<string[]> {
  // 1. Resolve raw labels to canonical_ids via category_mappings.
  const { rows: resolved } = await client.query<
    { raw_label: string; canonical_id: number }
  >(
    `SELECT raw_label, canonical_id
     FROM category_mappings
     WHERE source = $1 AND raw_label = ANY($2::text[])`,
    [source, rawLabels],
  );

  // 2. Insert resolved categories; skip duplicates.
  if (resolved.length > 0) {
    const insertPayload = resolved.map((r) => ({
      event_id: eventId,
      canonical_id: r.canonical_id,
      raw_label: r.raw_label,
    }));

    await client.query(
      `
      INSERT INTO event_categories (event_id, canonical_id, raw_label)
      SELECT x.event_id, x.canonical_id, x.raw_label
      FROM jsonb_to_recordset($1::jsonb) AS x(
        event_id   uuid,
        canonical_id int,
        raw_label  text
      )
      ON CONFLICT DO NOTHING
      `,
      [JSON.stringify(insertPayload)],
    );
  }

  // 3. Remove stale associations — categories no longer on this event.
  if (rawLabels.length > 0) {
    await client.query(
      `DELETE FROM event_categories
       WHERE event_id = $1 AND NOT (raw_label = ANY($2::text[]))`,
      [eventId, rawLabels],
    );
  } else {
    await client.query(
      `DELETE FROM event_categories WHERE event_id = $1`,
      [eventId],
    );
  }

  // 4. Return labels with no mapping entry (caller decides how to log them).
  const resolvedLabels = new Set(resolved.map((r) => r.raw_label));
  return rawLabels.filter((l) => !resolvedLabels.has(l));
}

// ─── logRun ───────────────────────────────────────────────────────────────────

export async function logRun(
  client: SqlClient,
  table: "scrape_runs",
  data: ScrapeRunLog,
): Promise<void>;
export async function logRun(
  client: SqlClient,
  table: "notify_runs",
  data: NotifyRunLog,
): Promise<void>;
export async function logRun(
  client: SqlClient,
  table: "scrape_runs" | "notify_runs",
  data: ScrapeRunLog | NotifyRunLog,
): Promise<void> {
  if (table === "scrape_runs") {
    const p = data as ScrapeRunLog;
    await client.query(
      `INSERT INTO scrape_runs (
         source, duration_ms, events_found, upcoming_events,
         new_events, updated_events, pages_fetched, hit_page_cap,
         status, error_message, unknown_labels
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        p.source,
        p.duration_ms ?? null,
        p.events_found ?? null,
        p.upcoming_events ?? null,
        p.new_events ?? null,
        p.updated_events ?? null,
        p.pages_fetched ?? null,
        p.hit_page_cap ?? false,
        p.status,
        p.error_message ?? null,
        p.unknown_labels && p.unknown_labels.length > 0
          ? p.unknown_labels
          : null,
      ],
    );
    return;
  }

  const p = data as NotifyRunLog;
  await client.query(
    `INSERT INTO notify_runs (
       duration_ms, window_type, events_processed,
       subscribers_notified, messages_sent, status, error_message
     ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      p.duration_ms ?? null,
      p.window_type,
      p.events_processed ?? null,
      p.subscribers_notified ?? null,
      p.messages_sent ?? null,
      p.status,
      p.error_message ?? null,
    ],
  );
}
