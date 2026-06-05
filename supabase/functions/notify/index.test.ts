import { assertEquals, assertThrows } from "@std/assert";
import { computeDateRange, formatDigestMessage } from "./index.ts";

// ─── computeDateRange ─────────────────────────────────────────────────────────

Deno.test("computeDateRange tomorrow returns +1/+1", () => {
  const base = new Date(Date.UTC(2026, 5, 3));
  const result = computeDateRange("tomorrow", base);
  assertEquals(result, {
    date_from: "2026-06-04",
    date_to: "2026-06-04",
  });
});

Deno.test("computeDateRange week returns 0/+7", () => {
  const base = new Date(Date.UTC(2026, 5, 3));
  const result = computeDateRange("week", base);
  assertEquals(result, {
    date_from: "2026-06-03",
    date_to: "2026-06-10",
  });
});

Deno.test("computeDateRange month returns 0/+30", () => {
  const base = new Date(Date.UTC(2026, 5, 3));
  const result = computeDateRange("month", base);
  assertEquals(result, {
    date_from: "2026-06-03",
    date_to: "2026-07-03",
  });
});

Deno.test("computeDateRange rejects unknown window", () => {
  const base = new Date(Date.UTC(2026, 5, 3));
  assertThrows(
    () => computeDateRange("invalid" as never, base),
    Error,
    "Unsupported window_type",
  );
});

// ─── formatDigestMessage helpers ──────────────────────────────────────────────

type TaxonomyMap = Map<
  number,
  {
    id: number;
    slug: string;
    emoji: string;
    label_en: string;
    label_ro: string;
    label_ru: string;
  }
>;

function makeTaxonomy(
  entries: Array<{
    id: number;
    slug: string;
    label_en: string;
    label_ro: string;
    label_ru: string;
  }>,
): TaxonomyMap {
  const map: TaxonomyMap = new Map();
  for (const e of entries) {
    map.set(e.id, { ...e, emoji: "" });
  }
  return map;
}

const CONCERTS = {
  id: 1,
  slug: "concerts",
  label_en: "Concerts",
  label_ro: "Concerte",
  label_ru: "Концерты",
};
const THEATER = {
  id: 2,
  slug: "theater",
  label_en: "Theater",
  label_ro: "Teatru",
  label_ru: "Театр",
};
const TAXONOMY = makeTaxonomy([CONCERTS, THEATER]);

function makeEvent(
  overrides: Partial<{
    id: string;
    source: string;
    title: string;
    event_date: string | null;
    venue: string | null;
    price_label: string | null;
    url: string;
    canonical_ids: number[];
  }>,
) {
  return {
    id: "e1",
    source: "iticket",
    title: "Test Event",
    event_date: "2026-06-15",
    venue: "Arena Chisinau",
    price_label: "de la 150 lei",
    url: "https://iticket.md/event/test",
    canonical_ids: [1],
    ...overrides,
  };
}

// ─── formatDigestMessage — headers ────────────────────────────────────────────

Deno.test("formatDigestMessage week header in English", () => {
  const msg = formatDigestMessage("week", "en", [], TAXONOMY);
  assertEquals(msg, "📅 <b>Your weekly events digest</b>");
});

Deno.test("formatDigestMessage week header in Romanian", () => {
  const msg = formatDigestMessage("week", "ro", [], TAXONOMY);
  assertEquals(msg, "📅 <b>Digestul tău săptămânal</b>");
});

Deno.test("formatDigestMessage week header in Russian", () => {
  const msg = formatDigestMessage("week", "ru", [], TAXONOMY);
  assertEquals(msg, "📅 <b>Ваш еженедельный дайджест</b>");
});

Deno.test("formatDigestMessage tomorrow header in English", () => {
  const msg = formatDigestMessage("tomorrow", "en", [], TAXONOMY);
  assertEquals(msg, "📅 <b>Your events for tomorrow</b>");
});

Deno.test("formatDigestMessage month header in Romanian", () => {
  const msg = formatDigestMessage("month", "ro", [], TAXONOMY);
  assertEquals(msg, "📅 <b>Digestul tău lunar</b>");
});

// ─── formatDigestMessage — event lines ────────────────────────────────────────

Deno.test("formatDigestMessage renders full event line with venue and price", () => {
  const event = makeEvent({});
  const msg = formatDigestMessage("week", "en", [event], TAXONOMY);
  const lines = msg.split("\n");
  assertEquals(lines[2], "<b>Test Event</b> <i>(Concerts)</i>");
  assertEquals(lines[3], "📅 15 iun. · 📍 Arena Chisinau · 💰 de la 150 lei");
  assertEquals(lines[4], "https://iticket.md/event/test");
});

Deno.test("formatDigestMessage omits price segment when price_label is null", () => {
  const event = makeEvent({ price_label: null });
  const msg = formatDigestMessage("week", "en", [event], TAXONOMY);
  const lines = msg.split("\n");
  assertEquals(lines[3], "📅 15 iun. · 📍 Arena Chisinau");
});

Deno.test("formatDigestMessage omits venue segment when venue is null", () => {
  const event = makeEvent({ venue: null });
  const msg = formatDigestMessage("week", "en", [event], TAXONOMY);
  const lines = msg.split("\n");
  assertEquals(lines[3], "📅 15 iun. · 💰 de la 150 lei");
});

Deno.test("formatDigestMessage omits both venue and price when both null", () => {
  const event = makeEvent({ venue: null, price_label: null });
  const msg = formatDigestMessage("week", "en", [event], TAXONOMY);
  const lines = msg.split("\n");
  assertEquals(lines[3], "📅 15 iun.");
});

Deno.test("formatDigestMessage shows dash for null event_date", () => {
  const event = makeEvent({ event_date: null });
  const msg = formatDigestMessage("week", "en", [event], TAXONOMY);
  assertEquals(msg.includes("📅 –"), true);
});

// ─── formatDigestMessage — category label localization ────────────────────────

Deno.test("formatDigestMessage uses Romanian category label for ro locale", () => {
  const event = makeEvent({ canonical_ids: [1] });
  const msg = formatDigestMessage("week", "ro", [event], TAXONOMY);
  assertEquals(msg.includes("<i>(Concerte)</i>"), true);
});

Deno.test("formatDigestMessage uses Russian category label for ru locale", () => {
  const event = makeEvent({ canonical_ids: [1] });
  const msg = formatDigestMessage("week", "ru", [event], TAXONOMY);
  assertEquals(msg.includes("<i>(Концерты)</i>"), true);
});

Deno.test("formatDigestMessage falls back to first matching canonical_id", () => {
  // Event has both theater (2) and concerts (1); shows the first found in taxonomy
  const event = makeEvent({ canonical_ids: [2, 1] });
  const msg = formatDigestMessage("week", "en", [event], TAXONOMY);
  assertEquals(msg.includes("<i>(Theater)</i>"), true);
});

Deno.test("formatDigestMessage falls back to Other/Diverse/Другое for empty canonical_ids", () => {
  const event = makeEvent({ canonical_ids: [] });
  const enMsg = formatDigestMessage("week", "en", [event], TAXONOMY);
  const roMsg = formatDigestMessage("week", "ro", [event], TAXONOMY);
  const ruMsg = formatDigestMessage("week", "ru", [event], TAXONOMY);
  assertEquals(enMsg.includes("<i>(Other)</i>"), true);
  assertEquals(roMsg.includes("<i>(Diverse)</i>"), true);
  assertEquals(ruMsg.includes("<i>(Другое)</i>"), true);
});

Deno.test("formatDigestMessage falls back for unknown canonical_id not in taxonomy", () => {
  const event = makeEvent({ canonical_ids: [999] });
  const msg = formatDigestMessage("week", "en", [event], TAXONOMY);
  assertEquals(msg.includes("<i>(Other)</i>"), true);
});

// ─── formatDigestMessage — MAX_EVENTS_PER_DIGEST cap ─────────────────────────

Deno.test("formatDigestMessage caps output at 20 events", () => {
  const events = Array.from(
    { length: 25 },
    (_, i) => makeEvent({ id: `e${i}`, title: `Event ${i}` }),
  );
  const msg = formatDigestMessage("week", "en", events, TAXONOMY);
  // 20 events × "<b>Event N</b>" lines
  const eventLines = msg.split("\n").filter((l) => l.startsWith("<b>"));
  assertEquals(eventLines.length, 20);
});

// ─── formatDigestMessage — multi-event structure ──────────────────────────────

Deno.test("formatDigestMessage separates events with a blank line", () => {
  const e1 = makeEvent({ id: "e1", title: "First" });
  const e2 = makeEvent({ id: "e2", title: "Second" });
  const msg = formatDigestMessage("week", "en", [e1, e2], TAXONOMY);
  // Blank line between the two URL lines and the next event title
  assertEquals(
    msg.includes("https://iticket.md/event/test\n\n<b>Second"),
    true,
  );
});

Deno.test("formatDigestMessage trims trailing blank line", () => {
  const event = makeEvent({});
  const msg = formatDigestMessage("week", "en", [event], TAXONOMY);
  assertEquals(msg.endsWith("\n"), false);
});
