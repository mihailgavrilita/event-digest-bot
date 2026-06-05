// ─── Cron schedules (documentation — must match migration SQL) ────────────────
export const CRON = {
  SCRAPE_ITICKET: "*/30 * * * *", // every 30 min at :00 and :30
  SCRAPE_AFISHA: "5,35 * * * *", // every 30 min at :05 and :35
  NOTIFY_TOMORROW: "0 8 * * *", // daily at 08:00 UTC
  NOTIFY_WEEK: "0 8 * * 1", // every Monday at 08:00 UTC
  NOTIFY_MONTH: "0 8 1 * *", // 1st of each month at 08:00 UTC
  WATCHDOG: "0 */2 * * *", // every 2 hours
  CLEANUP: "0 3 * * *", // daily at 03:00 UTC
};

// ─── Scraper — iticket ────────────────────────────────────────────────────────
export const ITICKET_CONFIG = {
  MAX_PAGES: 20,
  BASE_URL: "https://iticket.md",
  PAGE_DELAY_MS: 200,
};

// ─── Scraper — afisha ─────────────────────────────────────────────────────────
export const AFISHA_CONFIG = {
  PAGE_SIZE: 18,
  MAX_PAGES: 20,
  PAGE_DELAY_MS: 200,
  GRAPHQL_URL: "https://afisha.md/graphql",
  PROJECT_ID: "75638b23-4652-46d4-a2d4-f097f278fd84",
  IMAGE_CDN_BASE: "https://i.simpalsmedia.com/afisha.md/events/300x450/",
  // Silently skipped during category upsert — not logged as unknown labels.
  // These are editorial/venue tags, not user-facing content categories.
  IGNORED_CATEGORY_SLUGS: new Set([
    "top-10",
    "afisha-recomanda",
    "chisinau-arena",
    "evenimente-culturale",
  ]),
};

// ─── Notify fan-out ───────────────────────────────────────────────────────────
export const NOTIFY_CONFIG = {
  SEND_DELAY_MS: 100,
  CHUNK_THRESHOLD: 150,
  CHUNK_SIZE: 100,
  MAX_EVENTS_PER_DIGEST: 20,
};

// ─── Bot rate limiting ────────────────────────────────────────────────────────
export const RATE_LIMIT_CONFIG = {
  WINDOW_MS: 60_000,
  MAX_COMMANDS: 5,
  COOLDOWN_MS: 10 * 60 * 1000,
};

// ─── Feed display ─────────────────────────────────────────────────────────────
export const FEED_CONFIG = {
  PAGE_SIZE: 20,
  MAX_PAGES: 3,
  DEFAULT_CATEGORIES: ["concerts", "theater"] as const,
  DEFAULT_DATE_WINDOW: "week" as const,
  DEFAULT_LOCALE: "ro" as const,
};

// ─── Scraper watchdog ─────────────────────────────────────────────────────────
export const WATCHDOG_CONFIG = {
  STALE_THRESHOLD_HOURS: 2,
};

// ─── Data retention ───────────────────────────────────────────────────────────
export const RETENTION_CONFIG = {
  EVENT_MAX_AGE_YEARS: 1,
};
