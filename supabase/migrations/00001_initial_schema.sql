-- ─── Extensions ──────────────────────────────────────────────────────────────

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "pg_cron";
CREATE EXTENSION IF NOT EXISTS "pg_net";

-- ─── events ──────────────────────────────────────────────────────────────────

CREATE TABLE events (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),

  source          text        NOT NULL,
  slug            text        NOT NULL,
  UNIQUE (source, slug),

  title           text        NOT NULL,
  event_date      date,
  venue           text,
  price_label     text,
  status          text        NOT NULL DEFAULT 'active'
                              CHECK (status IN ('active', 'canceled', 'sold_out')),
  url             text        NOT NULL,
  image_url       text,
  external_id     text,
  raw_data        jsonb,

  first_seen_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at    timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE  events           IS 'All scraped events across all sources.';
COMMENT ON COLUMN events.source    IS 'Scraper identifier: ''iticket'' or ''afisha''.';
COMMENT ON COLUMN events.slug      IS 'URL slug from the source site. Unique within a source.';
COMMENT ON COLUMN events.raw_data  IS 'Full original scraped data for debugging and reprocessing.';

-- ─── category_taxonomy ───────────────────────────────────────────────────────

CREATE TABLE category_taxonomy (
  id        serial  PRIMARY KEY,
  slug      text    NOT NULL UNIQUE,
  emoji     text    NOT NULL,
  label_en  text    NOT NULL,
  label_ro  text    NOT NULL,
  label_ru  text    NOT NULL
);

COMMENT ON TABLE  category_taxonomy       IS 'Canonical category list shared across all scraper sources.';
COMMENT ON COLUMN category_taxonomy.slug  IS 'Machine-readable key used in subscription matching.';

INSERT INTO category_taxonomy (slug, emoji, label_en, label_ro, label_ru) VALUES
  ('concerts',  '🎵', 'Concerts',    'Concerte',       'Концерты'),
  ('theater',   '🎭', 'Theater',     'Teatru',          'Театр'),
  ('standup',   '🎤', 'Stand-Up',    'Stand-Up',        'Стендап'),
  ('festivals', '🎪', 'Festivals',   'Festivaluri',     'Фестивали'),
  ('kids',      '👶', 'For Kids',    'Pentru copii',    'Для детей'),
  ('parties',   '🎉', 'Parties',     'Petreceri',       'Вечеринки'),
  ('sport',     '🏟', 'Sport',       'Sport',           'Спорт'),
  ('training',  '🎓', 'Trainings',   'Traininguri',     'Тренинги'),
  ('cinema',    '🎬', 'Cinema',      'Filme',           'Кино'),
  ('other',     '🎟', 'Other',       'Diverse',         'Другое');

-- ─── category_mappings ───────────────────────────────────────────────────────

CREATE TABLE category_mappings (
  source        text  NOT NULL,
  raw_label     text  NOT NULL,
  canonical_id  int   NOT NULL REFERENCES category_taxonomy(id),
  PRIMARY KEY (source, raw_label)
);

COMMENT ON TABLE category_mappings IS 'Maps raw scraper category labels to canonical taxonomy entries.';

-- iticket mappings (raw_label = display text from HTML)
INSERT INTO category_mappings (source, raw_label, canonical_id)
SELECT 'iticket', raw_label, ct.id
FROM (VALUES
  ('Concerte',    'concerts'),
  ('Teatre',      'theater'),
  ('Stand-Up',    'standup'),
  ('Festivaluri', 'festivals'),
  ('Diverse',     'other')
) AS m(raw_label, slug)
JOIN category_taxonomy ct ON ct.slug = m.slug;

-- afisha mappings (raw_label = categories[].url slug from GraphQL response)
INSERT INTO category_mappings (source, raw_label, canonical_id)
SELECT 'afisha', raw_label, ct.id
FROM (VALUES
  ('concerte',     'concerts'),
  ('teatru',       'theater'),
  ('performance',  'theater'),
  ('party',        'parties'),
  ('sport-events', 'sport'),
  ('trainings',    'training'),
  ('other',        'other')
) AS m(raw_label, slug)
JOIN category_taxonomy ct ON ct.slug = m.slug;

-- ─── event_categories ────────────────────────────────────────────────────────

CREATE TABLE event_categories (
  event_id      uuid  NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  canonical_id  int   NOT NULL REFERENCES category_taxonomy(id),
  raw_label     text  NOT NULL,
  PRIMARY KEY (event_id, canonical_id)
);

COMMENT ON TABLE  event_categories             IS 'Links events to canonical category taxonomy. One row per event+category.';
COMMENT ON COLUMN event_categories.raw_label   IS 'Original scraper label before canonical mapping; preserved for debugging.';

-- ─── scrape_runs ─────────────────────────────────────────────────────────────

CREATE TABLE scrape_runs (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  source          text        NOT NULL,
  ran_at          timestamptz NOT NULL DEFAULT now(),
  duration_ms     int,

  events_found    int,
  upcoming_events int,
  new_events      int,
  updated_events  int,
  pages_fetched   int,
  hit_page_cap    boolean     DEFAULT false,

  status          text        NOT NULL CHECK (status IN ('ok', 'error', 'partial')),
  error_message   text,
  unknown_labels  text[]
);

COMMENT ON TABLE  scrape_runs                IS 'Execution log for every scraper run. Written in finally block.';
COMMENT ON COLUMN scrape_runs.unknown_labels IS 'Category labels encountered with no category_mappings entry. Operator should add mappings for these.';
COMMENT ON COLUMN scrape_runs.hit_page_cap   IS 'True if MAX_PAGES was reached without hitting the past-event boundary.';

-- ─── notify_runs ─────────────────────────────────────────────────────────────

CREATE TABLE notify_runs (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  ran_at               timestamptz NOT NULL DEFAULT now(),
  duration_ms          int,
  window_type          text        NOT NULL,
  events_processed     int,
  subscribers_notified int,
  messages_sent        int,
  status               text        NOT NULL CHECK (status IN ('ok', 'error', 'partial')),
  error_message        text
);

COMMENT ON TABLE notify_runs IS 'Execution log for every notify run. Written in finally block.';

-- ─── subscribers ─────────────────────────────────────────────────────────────

CREATE TABLE subscribers (
  id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  telegram_chat_id      bigint      NOT NULL UNIQUE,
  username              text,
  first_name            text,
  language_code         text,

  locale                text        NOT NULL DEFAULT 'ro'
                                    CHECK (locale IN ('en', 'ro', 'ru')),

  all_categories        boolean     NOT NULL DEFAULT false,

  filter_date_window    text        NOT NULL DEFAULT 'week'
                                    CHECK (filter_date_window IN ('tomorrow', 'week', 'month')),

  rate_limited_until    timestamptz,
  command_count         int         NOT NULL DEFAULT 0,
  command_window_start  timestamptz NOT NULL DEFAULT now(),

  is_active             boolean     NOT NULL DEFAULT true,
  subscribed_at         timestamptz NOT NULL DEFAULT now(),
  unsubscribed_at       timestamptz
);

COMMENT ON COLUMN subscribers.locale               IS 'User-selected UI language: ''en'', ''ro'', or ''ru''. Seeded from language_code on first /start; confirmed by user via language picker.';
COMMENT ON COLUMN subscribers.all_categories       IS 'True = include all events regardless of category subscriptions.';
COMMENT ON COLUMN subscribers.filter_date_window   IS 'Governs on-demand feed date range and digest cadence. Valid values: ''tomorrow'' | ''week'' | ''month''.';
COMMENT ON COLUMN subscribers.rate_limited_until   IS 'If now() < rate_limited_until, bot silently ignores commands from this subscriber.';
COMMENT ON COLUMN subscribers.command_count        IS 'Rolling per-minute command counter for rate limiting.';
COMMENT ON COLUMN subscribers.command_window_start IS 'Start of current 60-second rate-limit window.';

-- ─── subscriptions ───────────────────────────────────────────────────────────

CREATE TABLE subscriptions (
  id             uuid  PRIMARY KEY DEFAULT gen_random_uuid(),
  subscriber_id  uuid  NOT NULL REFERENCES subscribers(id) ON DELETE CASCADE,
  canonical_id   int   NOT NULL REFERENCES category_taxonomy(id),
  subscribed_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (subscriber_id, canonical_id)
);

COMMENT ON TABLE subscriptions IS 'Per-subscriber category preferences. canonical_id references category_taxonomy; matches events from all sources.';

-- ─── Indexes ─────────────────────────────────────────────────────────────────

CREATE INDEX idx_category_mappings_lookup
  ON category_mappings (source, raw_label);

CREATE INDEX idx_event_categories_canonical
  ON event_categories (canonical_id, event_id);

CREATE INDEX idx_subscriptions_canonical
  ON subscriptions (canonical_id, subscriber_id);

CREATE INDEX idx_subscribers_active
  ON subscribers (is_active, all_categories)
  WHERE is_active = true;

CREATE INDEX idx_events_date_active
  ON events (event_date ASC)
  WHERE event_date IS NOT NULL AND status = 'active';

CREATE INDEX idx_events_date_status
  ON events (event_date ASC, status)
  WHERE event_date IS NOT NULL AND status = 'active';

CREATE INDEX idx_scrape_runs_source
  ON scrape_runs (source, ran_at DESC);

CREATE INDEX idx_events_event_date
  ON events (event_date DESC)
  WHERE event_date IS NOT NULL;

-- ─── Cron jobs ────────────────────────────────────────────────────────────────

-- scrape-iticket: every 30 minutes at :00 and :30
SELECT cron.schedule(
  'scrape-iticket',
  '*/30 * * * *',
  $$
    SELECT net.http_post(
      url     := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url')
                 || '/functions/v1/scrape-iticket',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'anon_key')
      ),
      body := '{}'::jsonb
    ) AS request_id;
  $$
);

-- scrape-afisha: every 30 minutes at :05 and :35 (offset to avoid simultaneous load)
SELECT cron.schedule(
  'scrape-afisha',
  '5,35 * * * *',
  $$
    SELECT net.http_post(
      url     := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url')
                 || '/functions/v1/scrape-afisha',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'anon_key')
      ),
      body := '{}'::jsonb
    ) AS request_id;
  $$
);

-- notify-tomorrow: daily at 08:00 UTC
SELECT cron.schedule(
  'notify-tomorrow',
  '0 8 * * *',
  $$
    SELECT net.http_post(
      url     := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url')
                 || '/functions/v1/notify',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'anon_key')
      ),
      body := '{"window_type":"tomorrow"}'::jsonb
    ) AS request_id;
  $$
);

-- notify-week: every Monday at 08:00 UTC
SELECT cron.schedule(
  'notify-week',
  '0 8 * * 1',
  $$
    SELECT net.http_post(
      url     := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url')
                 || '/functions/v1/notify',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'anon_key')
      ),
      body := '{"window_type":"week"}'::jsonb
    ) AS request_id;
  $$
);

-- notify-month: 1st of each month at 08:00 UTC
SELECT cron.schedule(
  'notify-month',
  '0 8 1 * *',
  $$
    SELECT net.http_post(
      url     := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url')
                 || '/functions/v1/notify',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'anon_key')
      ),
      body := '{"window_type":"month"}'::jsonb
    ) AS request_id;
  $$
);

-- scraper-watchdog: every 2 hours
SELECT cron.schedule(
  'scraper-watchdog',
  '0 */2 * * *',
  $$
    SELECT net.http_post(
      url     := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url')
                 || '/functions/v1/scraper-watchdog',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'anon_key')
      ),
      body := '{}'::jsonb
    ) AS request_id;
  $$
);

-- cleanup-old-events: daily at 03:00 UTC
-- event_categories rows deleted automatically via ON DELETE CASCADE on events.
SELECT cron.schedule(
  'cleanup-old-events',
  '0 3 * * *',
  $$
    DELETE FROM events
    WHERE event_date < CURRENT_DATE - INTERVAL '1 year';
  $$
);
