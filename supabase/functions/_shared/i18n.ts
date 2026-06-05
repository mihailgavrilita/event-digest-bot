export type Locale = "en" | "ro" | "ru";

type Translations = Record<string, Record<Locale, string>>;

export const STRINGS: Translations = {
  // ── /start ────────────────────────────────────────────────────────────────
  welcome: {
    en: "👋 Welcome to Events Bot!",
    ro: "👋 Bun venit la Events Bot!",
    ru: "👋 Добро пожаловать в Events Bot!",
  },
  choose_language: {
    en: "🌐 Choose your language:",
    ro: "🌐 Alegeți limba:",
    ru: "🌐 Выберите язык:",
  },
  no_events_found: {
    en: "No events found for your filters.",
    ro: "Nu s-au găsit evenimente.",
    ru: "События не найдены.",
  },
  default_feed_intro: {
    en: "Here are upcoming Concerts & Theater events this week:",
    ro: "Iată evenimentele Concerte & Teatru pentru această săptămână:",
    ru: "Вот предстоящие события Концерты & Театр на этой неделе:",
  },
  digest_schedule_week: {
    en: "🔔 I'll send you a digest every Monday with matching events.",
    ro:
      "🔔 Îți voi trimite un digest în fiecare luni cu evenimentele potrivite.",
    ru:
      "🔔 Каждый понедельник я буду отправлять вам дайджест с подходящими событиями.",
  },
  digest_schedule_tomorrow: {
    en: "🔔 I'll send you a daily digest with tomorrow's events.",
    ro: "🔔 Îți voi trimite zilnic un digest cu evenimentele de mâine.",
    ru: "🔔 Каждый день я буду отправлять вам дайджест с событиями на завтра.",
  },
  digest_schedule_month: {
    en:
      "🔔 I'll send you a digest on the 1st of each month with upcoming events.",
    ro:
      "🔔 Îți voi trimite un digest pe 1 ale fiecărei luni cu evenimentele viitoare.",
    ru:
      "🔔 1-го числа каждого месяца я буду отправлять вам дайджест с предстоящими событиями.",
  },
  no_events_default: {
    en:
      "No events found for Concerts & Theater in the next 7 days. Try /filter to change your preferences.",
    ro:
      "Nu s-au găsit evenimente Concerte & Teatru în următoarele 7 zile. Încearcă /filter pentru a schimba preferințele.",
    ru:
      "Событий для Концерты & Театр на ближайшие 7 дней не найдено. Используйте /filter для изменения настроек.",
  },

  // ── Digest headers ────────────────────────────────────────────────────────
  digest_weekly: {
    en: "📅 <b>Your weekly events digest</b>",
    ro: "📅 <b>Digestul tău săptămânal</b>",
    ru: "📅 <b>Ваш еженедельный дайджест</b>",
  },
  digest_tomorrow: {
    en: "📅 <b>Your events for tomorrow</b>",
    ro: "📅 <b>Evenimentele tale pentru mâine</b>",
    ru: "📅 <b>Ваши события на завтра</b>",
  },
  digest_monthly: {
    en: "📅 <b>Your monthly events digest</b>",
    ro: "📅 <b>Digestul tău lunar</b>",
    ru: "📅 <b>Ваш ежемесячный дайджест</b>",
  },
  no_events_digest: {
    en: "No matching events found for your current filters in this period.",
    ro: "Nu s-au găsit evenimente pentru filtrele tale în această perioadă.",
    ru: "Событий по вашим фильтрам в этом периоде не найдено.",
  },

  // ── /filter ───────────────────────────────────────────────────────────────
  choose_categories: {
    en: "🔍 Choose categories",
    ro: "🔍 Alegeți categoriile",
    ru: "🔍 Выберите категории",
  },
  choose_date_window: {
    en:
      "📅 Show events for how far ahead?\n(Affects your feed and digest cadence)",
    ro:
      "📅 Arată evenimente pentru cât timp?\n(Afectează feed-ul și cadența digestului)",
    ru:
      "📅 На какой период показать события?\n(Влияет на ленту и периодичность дайджеста)",
  },
  window_tomorrow: {
    en: "Tomorrow only",
    ro: "Doar mâine",
    ru: "Только завтра",
  },
  window_week: {
    en: "This week (7 days)",
    ro: "Această săptămână (7 zile)",
    ru: "На этой неделе (7 дней)",
  },
  window_month: {
    en: "This month (30 days)",
    ro: "Luna aceasta (30 zile)",
    ru: "В этом месяце (30 дней)",
  },
  save_show: {
    en: "💾 Save & show results",
    ro: "💾 Salvează și arată",
    ru: "💾 Сохранить и показать",
  },
  saved_confirmation_week: {
    en: "✅ Saved. Next digest: Monday.",
    ro: "✅ Salvat. Următorul digest: luni.",
    ru: "✅ Сохранено. Следующий дайджест: понедельник.",
  },
  saved_confirmation_tomorrow: {
    en: "✅ Saved. Next digest: tomorrow at 08:00 UTC.",
    ro: "✅ Salvat. Următorul digest: mâine la 08:00 UTC.",
    ru: "✅ Сохранено. Следующий дайджест: завтра в 08:00 UTC.",
  },
  saved_confirmation_month: {
    en: "✅ Saved. Next digest: 1st of next month.",
    ro: "✅ Salvat. Următorul digest: 1 ale lunii viitoare.",
    ru: "✅ Сохранено. Следующий дайджест: 1-е следующего месяца.",
  },
  all_categories: {
    en: "⭐ All categories",
    ro: "⭐ Toate categoriile",
    ru: "⭐ Все категории",
  },
  next_date_range: {
    en: "➡️ Next: Date range",
    ro: "➡️ Următor: Interval de date",
    ru: "➡️ Далее: Диапазон дат",
  },

  // ── /stop ─────────────────────────────────────────────────────────────────
  stopped: {
    en:
      "🔕 Done. You won't receive digest messages anymore.\nUse /start to re-enable at any time.\nYour category and date preferences are saved.",
    ro:
      "🔕 Gata. Nu vei mai primi mesaje digest.\nFolosește /start pentru a reactiva oricând.\nPreferințele tale de categorie și dată sunt salvate.",
    ru:
      "🔕 Готово. Вы больше не будете получать дайджесты.\nИспользуйте /start для повторной активации в любое время.\nВаши настройки категорий и дат сохранены.",
  },

  // ── /language ─────────────────────────────────────────────────────────────
  language_prompt: {
    en: "🌐 Choose your language:",
    ro: "🌐 Alegeți limba:",
    ru: "🌐 Выберите язык:",
  },
  // Language confirmation messages are intentionally shown in the new locale
  // regardless of the prior locale, so all three locales show the same string.
  language_set_en: {
    en: "✅ Language set to English.",
    ro: "✅ Language set to English.",
    ru: "✅ Language set to English.",
  },
  language_set_ro: {
    en: "✅ Limba setată: Română.",
    ro: "✅ Limba setată: Română.",
    ru: "✅ Limba setată: Română.",
  },
  language_set_ru: {
    en: "✅ Язык изменён: Русский.",
    ro: "✅ Язык изменён: Русский.",
    ru: "✅ Язык изменён: Русский.",
  },

  // ── Rate limiting ─────────────────────────────────────────────────────────
  rate_limited: {
    en: "⏳ Too many requests. Please wait 10 minutes.",
    ro: "⏳ Prea multe cereri. Așteptați 10 minute.",
    ru: "⏳ Слишком много запросов. Подождите 10 минут.",
  },

  // ── /help ─────────────────────────────────────────────────────────────────
  help_text: {
    en:
      "ℹ️ Events Bot — how it works\n\n/start — Show upcoming events for your saved preferences\n/filter — Change which categories and time window you see\n/refresh — Re-send your current digest right now\n/stop — Turn off automatic digest messages\n/language — Change the bot language\n\nEvents are updated every 30 minutes from iticket.md and afisha.md.\nDigests are sent automatically based on your date window preference.",
    ro:
      "ℹ️ Events Bot — cum funcționează\n\n/start — Arată evenimentele viitoare pentru preferințele salvate\n/filter — Schimbă categoriile și fereastra de timp\n/refresh — Retrimite digestul curent chiar acum\n/stop — Oprește mesajele automate de digest\n/language — Schimbă limba botului\n\nEvenimentele sunt actualizate la fiecare 30 minute de pe iticket.md și afisha.md.\nDigesturile sunt trimise automat conform preferinței ferestrei de date.",
    ru:
      "ℹ️ Events Bot — как это работает\n\n/start — Показать предстоящие события по сохранённым настройкам\n/filter — Изменить категории и временной период\n/refresh — Повторно отправить текущий дайджест прямо сейчас\n/stop — Отключить автоматические сообщения дайджеста\n/language — Изменить язык бота\n\nСобытия обновляются каждые 30 минут с iticket.md и afisha.md.\nДайджесты отправляются автоматически согласно вашим настройкам.",
  },

  // ── Unknown command ───────────────────────────────────────────────────────
  unknown_command: {
    en: "Use /filter to change preferences or /stop to unsubscribe.",
    ro: "Folosește /filter pentru preferințe sau /stop pentru dezabonare.",
    ru: "Используйте /filter для настроек или /stop для отписки.",
  },

  // ── Pagination ────────────────────────────────────────────────────────────
  next_page: {
    en: "➡️ Next 20",
    ro: "➡️ Următoarele 20",
    ru: "➡️ Следующие 20",
  },
};

/**
 * Returns the translation for the given key in the given locale.
 * Falls back to 'en' if the locale is missing, then to the key itself.
 */
export function t(key: string, locale: Locale): string {
  return STRINGS[key]?.[locale] ?? STRINGS[key]?.["en"] ?? key;
}
