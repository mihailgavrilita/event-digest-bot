export type EventStatus = "active" | "canceled" | "sold_out";
export type RunStatus = "ok" | "error" | "partial";
export type WindowType = "tomorrow" | "week" | "month";
export type Locale = "en" | "ro" | "ru";

export interface ScrapedEvent {
  slug: string;
  title: string;
  event_date?: string | null;
  venue?: string | null;
  // Raw labels from the source site — used for category_mappings resolution.
  // Not written to the events table; written to event_categories via upsertEventCategories().
  raw_categories: string[];
  price_label?: string | null;
  status: EventStatus;
  url: string;
  image_url?: string | null;
  external_id?: string | null;
  raw_data?: Record<string, unknown>;
}

export interface UpsertEventRow {
  id: string;
  slug: string;
  is_new: boolean;
}

export interface UpsertEventsResult {
  new_events: number;
  updated_events: number;
}

export interface BaseRunLog {
  duration_ms?: number;
  status: RunStatus;
  error_message?: string;
}

export interface ScrapeRunLog extends BaseRunLog {
  source: string;
  events_found?: number;
  upcoming_events?: number;
  new_events?: number;
  updated_events?: number;
  pages_fetched?: number;
  hit_page_cap?: boolean;
  unknown_labels?: string[];
}

export interface NotifyRunLog extends BaseRunLog {
  window_type: WindowType;
  events_processed?: number;
  subscribers_notified?: number;
  messages_sent?: number;
}
