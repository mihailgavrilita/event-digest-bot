import { assertEquals, assertExists } from "@std/assert";
import {
  buildEventUrl,
  buildQueryVariables,
  extractEventDate,
  extractImageUrl,
  extractPriceLabel,
  extractStatus,
  getTodayTimestampChisinau,
} from "./index.ts";
import { AFISHA_CONFIG } from "../_shared/config.ts";

// ─── extractEventDate ─────────────────────────────────────────────────────────

Deno.test("extractEventDate returns YYYY-MM-DD for ISO 8601 at midnight UTC", () => {
  const sessions = [
    {
      id: "s",
      dates: [{ dates: [{ date: "2026-06-13T00:00:00Z" }] }],
      place: null,
    },
  ];
  assertEquals(extractEventDate(sessions), "2026-06-13");
});

Deno.test("extractEventDate returns YYYY-MM-DD when time is non-zero UTC", () => {
  const sessions = [
    {
      id: "s",
      dates: [{ dates: [{ date: "2026-06-13T11:00:00Z" }] }],
      place: null,
    },
  ];
  assertEquals(extractEventDate(sessions), "2026-06-13");
});

Deno.test("extractEventDate uses only first date of first session for multi-date events", () => {
  const sessions = [
    {
      id: "s",
      dates: [
        {
          dates: [
            { date: "2026-06-15T11:00:00Z" },
            { date: "2026-06-16T11:00:00Z" },
          ],
        },
      ],
      place: null,
    },
  ];
  assertEquals(extractEventDate(sessions), "2026-06-15");
});

Deno.test("extractEventDate returns null for empty sessions", () => {
  assertEquals(extractEventDate([]), null);
});

Deno.test("extractEventDate returns null when dates array is empty", () => {
  const sessions = [{ id: "s", dates: [{ dates: [] }], place: null }];
  assertEquals(extractEventDate(sessions), null);
});

// ─── extractStatus ────────────────────────────────────────────────────────────

Deno.test("extractStatus returns active for PUBLIC + ACTIVE salesSettings", () => {
  assertEquals(
    extractStatus("PUBLIC", null, [{ id: "1", state: "ACTIVE", type: "T" }]),
    "active",
  );
});

Deno.test("extractStatus returns active for empty labels + ACTIVE", () => {
  assertEquals(
    extractStatus("PUBLIC", [], [{ id: "1", state: "ACTIVE", type: "T" }]),
    "active",
  );
});

Deno.test("extractStatus returns canceled when label Anulat present", () => {
  assertEquals(
    extractStatus(
      "PUBLIC",
      [{ id: "l1", name: "Anulat", icon: null, state: "ACTIVE" }],
      [{ id: "1", state: "STOPPED", type: "T" }],
    ),
    "canceled",
  );
});

Deno.test("extractStatus returns canceled for STOPPED salesSettings without label", () => {
  assertEquals(
    extractStatus("PUBLIC", null, [{ id: "1", state: "STOPPED", type: "T" }]),
    "canceled",
  );
});

Deno.test("extractStatus returns sold_out for SOLD_OUT salesSettings", () => {
  assertEquals(
    extractStatus("PUBLIC", null, [{ id: "1", state: "SOLD_OUT", type: "T" }]),
    "sold_out",
  );
});

Deno.test("extractStatus returns active when salesSettings is empty", () => {
  assertEquals(extractStatus("PUBLIC", null, []), "active");
});

// ─── extractPriceLabel ────────────────────────────────────────────────────────

Deno.test("extractPriceLabel returns value for PRICE_RANGE field", () => {
  assertEquals(
    extractPriceLabel([
      { type: "PRICE_RANGE", value: "800 - 1400 MDL", link: null },
    ]),
    "800 - 1400 MDL",
  );
});

Deno.test("extractPriceLabel returns null for non-price field", () => {
  assertEquals(
    extractPriceLabel([
      { type: "CONTACT_INFO", value: "+373 22 896 499", link: null },
    ]),
    null,
  );
});

Deno.test("extractPriceLabel returns null for empty array", () => {
  assertEquals(extractPriceLabel([]), null);
});

Deno.test("extractPriceLabel returns null for null/undefined input", () => {
  assertEquals(extractPriceLabel(null), null);
  assertEquals(extractPriceLabel(undefined), null);
});

// ─── extractImageUrl ──────────────────────────────────────────────────────────

const CDN = AFISHA_CONFIG.IMAGE_CDN_BASE;

Deno.test("extractImageUrl prepends CDN base to cover filename", () => {
  assertEquals(
    extractImageUrl({
      cover: "abc123.webp",
      banner: null,
      logo: null,
      seoImage: null,
    }),
    `${CDN}abc123.webp`,
  );
});

Deno.test("extractImageUrl falls back to banner when cover is empty", () => {
  assertEquals(
    extractImageUrl({
      cover: "",
      banner: "def456.webp",
      logo: null,
      seoImage: null,
    }),
    `${CDN}def456.webp`,
  );
});

Deno.test("extractImageUrl returns null when both cover and banner are empty", () => {
  assertEquals(
    extractImageUrl({ cover: "", banner: "", logo: null, seoImage: null }),
    null,
  );
});

Deno.test("extractImageUrl returns absolute URL as-is", () => {
  const absolute =
    "https://i.simpalsmedia.com/afisha.md/events/300x450/abc.webp";
  assertEquals(
    extractImageUrl({
      cover: absolute,
      banner: null,
      logo: null,
      seoImage: null,
    }),
    absolute,
  );
});

Deno.test("extractImageUrl returns null for null media", () => {
  assertEquals(extractImageUrl(null), null);
});

// ─── buildEventUrl ────────────────────────────────────────────────────────────

Deno.test("buildEventUrl uses first category as path prefix", () => {
  assertEquals(
    buildEventUrl("100183", "coco-chanel-oglinzi", [
      { id: "c1", url: "afisha-recomanda", title: "Afisha Recomandă" },
      { id: "c2", url: "teatru", title: "Teatru" },
    ]),
    "https://afisha.md/events/afisha-recomanda/100183/coco-chanel-oglinzi",
  );
});

Deno.test("buildEventUrl falls back gracefully when categories is empty", () => {
  assertEquals(
    buildEventUrl("100183", "coco-chanel-oglinzi", []),
    "https://afisha.md/events/100183/coco-chanel-oglinzi",
  );
});

// ─── getTodayTimestampChisinau ────────────────────────────────────────────────

Deno.test("getTodayTimestampChisinau returns a positive integer seconds timestamp", () => {
  const ts = getTodayTimestampChisinau();
  assertEquals(typeof ts, "number");
  assertEquals(Number.isInteger(ts), true);
  // Must be after 2026-01-01T00:00:00Z
  assertEquals(ts > 1767225600, true);
});

Deno.test("getTodayTimestampChisinau returns midnight in Chisinau (divisible by 3600)", () => {
  const ts = getTodayTimestampChisinau();
  // Chisinau is UTC+2 or UTC+3; midnight is at 21:00 or 22:00 UTC.
  assertEquals(ts % 3600, 0);
});

// ─── buildQueryVariables ──────────────────────────────────────────────────────

Deno.test("buildQueryVariables sets correct pagination skip/take", () => {
  const vars = buildQueryVariables(18, 1748736000);
  assertEquals(vars.input.pagination.skip, 18);
  assertEquals(vars.input.pagination.take, AFISHA_CONFIG.PAGE_SIZE);
});

Deno.test("buildQueryVariables sets correct date.from", () => {
  const vars = buildQueryVariables(0, 1748736000);
  assertEquals(vars.input.filters.date.from, 1748736000);
});

Deno.test("buildQueryVariables has correct fixed fields", () => {
  const vars = buildQueryVariables(0, 0);
  assertEquals(vars.lang, "RO");
  assertEquals(vars.input.filters.state, ["PUBLIC"]);
  assertEquals(vars.input.sort.field, "closestDate");
  assertEquals(vars.input.sort.direction, "ASC");
  assertEquals(vars.input.filters.projectId, AFISHA_CONFIG.PROJECT_ID);
});

// ─── Fixture-based integration tests (real API data) ─────────────────────────

function loadFixture() {
  const fixturePath = new URL("./fixtures/events.json", import.meta.url);
  return JSON.parse(Deno.readTextFileSync(fixturePath));
}

Deno.test("fixture: Animal Jazz (100123) — concerte category, price, active status", () => {
  const events = loadFixture();
  const e = events.find((x: { id: string }) => x.id === "100123");
  assertExists(e);

  const rawCategories = e.categories.map((c: { url: string }) => c.url);
  assertEquals(rawCategories.includes("concerte"), true);
  assertEquals(extractPriceLabel(e.additionalFields), "800 - 1400 MDL");
  assertEquals(extractEventDate(e.sessions), "2026-06-13");
  assertEquals(extractStatus(e.state, e.labels, e.salesSettings), "active");
  assertEquals(
    buildEventUrl(e.id, e.url, e.categories),
    "https://afisha.md/events/concerte/100123/animal-jazz",
  );
});

Deno.test("fixture: Luminair (100157) — canceled via Anulat label + STOPPED", () => {
  const events = loadFixture();
  const e = events.find((x: { id: string }) => x.id === "100157");
  assertExists(e);

  assertEquals(extractStatus(e.state, e.labels, e.salesSettings), "canceled");
  assertEquals(extractPriceLabel(e.additionalFields), "600 - 800 MDL");
  assertEquals(
    buildEventUrl(e.id, e.url, e.categories),
    "https://afisha.md/events/afisha-recomanda/100157/luminair-tribut-candlelight-la-coldplay-and-adele",
  );
});

Deno.test("fixture: Eu sunt Edichka (100255) — multi-date uses first date; no price", () => {
  const events = loadFixture();
  const e = events.find((x: { id: string }) => x.id === "100255");
  assertExists(e);

  assertEquals(extractEventDate(e.sessions), "2026-06-13");
  assertEquals(extractPriceLabel(e.additionalFields), null);
  assertEquals(extractStatus(e.state, e.labels, e.salesSettings), "active");
});

Deno.test("fixture: AMEN events — same url slug but different ids; one canceled, one active", () => {
  const events = loadFixture();
  const amenEvents = events.filter((e: { url: string }) => e.url === "amen");
  assertEquals(amenEvents.length, 2);

  const ids = amenEvents.map((e: { id: string }) => e.id);
  assertEquals(new Set(ids).size, 2);

  const amen23 = amenEvents.find((e: { id: string }) => e.id === "100192");
  const amen24 = amenEvents.find((e: { id: string }) => e.id === "100193");
  assertExists(amen23);
  assertExists(amen24);

  // AMEN 23.06 is STOPPED (no Anulat label, but STOPPED salesSettings → canceled)
  assertEquals(
    extractStatus(amen23.state, amen23.labels, amen23.salesSettings),
    "canceled",
  );
  // AMEN 24.06 is ACTIVE
  assertEquals(
    extractStatus(amen24.state, amen24.labels, amen24.salesSettings),
    "active",
  );
  // URLs are different despite same url slug, because id is different
  assertEquals(
    buildEventUrl(amen23.id, amen23.url, amen23.categories),
    "https://afisha.md/events/afisha-recomanda/100192/amen",
  );
  assertEquals(
    buildEventUrl(amen24.id, amen24.url, amen24.categories),
    "https://afisha.md/events/afisha-recomanda/100193/amen",
  );
});
