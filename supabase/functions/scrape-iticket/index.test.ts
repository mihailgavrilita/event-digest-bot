import { assertEquals, assertExists } from "@std/assert";
import { DOMParser } from "../_shared/vendor/deno_dom.ts";
import { parseCard, parseDate } from "./index.ts";

Deno.test("parseDate parses standard Romanian date", () => {
  const today = new Date(Date.UTC(2026, 5, 10));
  assertEquals(parseDate("15 iun", today), "2026-06-15");
});

Deno.test("parseDate rolls January date to next year in December", () => {
  const today = new Date(Date.UTC(2026, 11, 15));
  assertEquals(parseDate("3 ian", today), "2027-01-03");
});

Deno.test("parseDate keeps January date in same year when in January", () => {
  const today = new Date(Date.UTC(2026, 0, 2));
  assertEquals(parseDate("3 ian", today), "2026-01-03");
});

Deno.test("parseDate rolls forward when date is exactly 7 days in past", () => {
  const today = new Date(Date.UTC(2026, 5, 10));
  assertEquals(parseDate("3 iun", today), "2027-06-03");
});

Deno.test("parseDate rolls forward when date is 8 days in past", () => {
  const today = new Date(Date.UTC(2026, 5, 10));
  assertEquals(parseDate("2 iun", today), "2027-06-02");
});

Deno.test("parseDate returns null for unknown month", () => {
  const today = new Date(Date.UTC(2026, 5, 10));
  assertEquals(parseDate("15 foo", today), null);
});

Deno.test("parseCard extracts expected fields from fixture cards", () => {
  const fixturePath = new URL("./fixtures/cards.html", import.meta.url);
  const html = Deno.readTextFileSync(fixturePath);
  const document = new DOMParser().parseFromString(html, "text/html");
  assertExists(document);

  const cards = Array.from(document.querySelectorAll(".card"));
  assertEquals(cards.length, 5);

  const today = new Date(Date.UTC(2026, 5, 1));
  const [
    singleCategoryCard,
    multiCategoryCard,
    canceledCard,
    soldOutCard,
    noPriceCard,
  ] = cards.map((card) => parseCard(card, today));

  assertExists(singleCategoryCard);
  assertEquals(singleCategoryCard.title, "Vivaldi meets Rock");
  assertEquals(singleCategoryCard.raw_categories, ["Concerte"]);
  assertEquals(singleCategoryCard.status, "active");
  assertEquals(singleCategoryCard.price_label, "de la 200 lei");
  assertEquals(singleCategoryCard.event_date, "2026-06-03");

  assertExists(multiCategoryCard);
  assertEquals(multiCategoryCard.raw_categories, ["Diverse", "Training"]);

  assertExists(canceledCard);
  assertEquals(canceledCard.status, "canceled");

  assertExists(soldOutCard);
  assertEquals(soldOutCard.status, "sold_out");

  assertExists(noPriceCard);
  assertEquals(noPriceCard.price_label, null);
});
