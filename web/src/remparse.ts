// Turns a spoken reminder into a time and a text, e.g.
//   "sabah saat 9-da həkimə zəng etməyi xatırlat"      → tomorrow 09:00, "Həkimə zəng etmək"
//   "5 dekabr axşam saat 7-də ad günü"                  → 5 Dec 19:00, "Ad günü"
//   "remind me in 20 minutes to check the oven"          → now + 20 min, "Check the oven"
//   "напомни завтра в 8:30 позвонить маме"               → tomorrow 08:30, "Позвонить маме"
// The result is only a suggestion: the phone shows it in a form the user can fix before saving.

export type Lang = 'az' | 'en' | 'ru';

export interface Parsed {
  at: Date | null; // null when no time could be found
  text: string;
}

const MONTHS: Record<string, number> = {};
const addMonths = (names: string[]) => names.forEach((n, i) => n.split('|').forEach((x) => (MONTHS[x] = i)));
addMonths(['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avqust', 'sentyabr', 'oktyabr', 'noyabr', 'dekabr']);
addMonths(['january|jan', 'february|feb', 'march|mar', 'april|apr', 'may', 'june|jun', 'july|jul', 'august|aug', 'september|sep|sept', 'october|oct', 'november|nov', 'december|dec']);
addMonths(['январ', 'феврал', 'март', 'апрел', 'ма', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр']);

// Weekdays, longest names first so "bazar ertəsi" wins over "bazar". Value = JS getDay().
const WEEKDAYS: [string, number][] = [
  ['bazar ertəsi', 1], ['çərşənbə axşamı', 2], ['cümə axşamı', 4], ['çərşənbə', 3], ['cümə', 5], ['şənbə', 6], ['bazar', 0],
  ['monday', 1], ['tuesday', 2], ['wednesday', 3], ['thursday', 4], ['friday', 5], ['saturday', 6], ['sunday', 0],
  ['понедельник', 1], ['вторник', 2], ['среду', 3], ['среда', 3], ['четверг', 4], ['пятницу', 5], ['пятница', 5], ['субботу', 6], ['суббота', 6], ['воскресенье', 0],
];

const AZ_NUM: Record<string, number> = {
  bir: 1, iki: 2, 'üç': 3, 'dörd': 4, 'beş': 5, 'altı': 6, yeddi: 7, 'səkkiz': 8, doqquz: 9, on: 10,
  iyirmi: 20, otuz: 30, 'qırx': 40, 'əlli': 50,
};
const EN_NUM: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, an: 1, a: 1,
};
const RU_NUM: Record<string, number> = {
  'один': 1, 'одну': 1, 'два': 2, 'две': 2, 'три': 3, 'четыре': 4, 'пять': 5, 'шесть': 6, 'семь': 7, 'восемь': 8,
  'девять': 9, 'десять': 10, 'пятнадцать': 15, 'двадцать': 20, 'тридцать': 30, 'сорок': 40, 'пятьдесят': 50,
};

/** Spoken numbers → digits ("iki saat" → "2 saat", "on beş dəqiqə" → "15 dəqiqə"). */
function digitize(s: string, lang: Lang): string {
  const table = lang === 'az' ? AZ_NUM : lang === 'ru' ? RU_NUM : EN_NUM;
  const words = Object.keys(table).sort((a, b) => b.length - a.length).join('|');
  // Two words that add up: "on beş", "iyirmi beş", "twenty five", "двадцать пять".
  const pair = new RegExp(`(^|[\\s,])(${words})\\s+(${words})(?=$|[\\s,.-])`, 'giu');
  s = s.replace(pair, (m, pre, a, b) => {
    const x = table[a.toLowerCase()];
    const y = table[b.toLowerCase()];
    return x >= 10 && x % 10 === 0 && y < 10 ? `${pre}${x + y}` : m;
  });
  // English "a"/"an" only count before a unit ("in an hour").
  const single = new RegExp(`(^|[\\s,])(${words})(?=\\s+(dəqiqə|deqiqe|saat|gün|həftə|minutes?|mins?|hours?|days?|weeks?|минут|минуты|минуту|час|часа|часов|день|дня|дней|недел))`, 'giu');
  return s.replace(single, (_m, pre, w) => `${pre}${table[w.toLowerCase()]}`);
}

interface Found {
  day: Date | null; // midnight of the chosen day
  hour: number | null;
  minute: number;
  rel: number | null; // ms from now
  part: '' | 'am' | 'pm' | 'night' | 'noon';
}

export function parseReminder(input: string, now = new Date(), lang: Lang = 'az'): Parsed {
  let s = ' ' + digitize(input.replace(/\s+/g, ' ').trim(), lang) + ' ';
  const f: Found = { day: null, hour: null, minute: 0, rel: null, part: '' };
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const take = (re: RegExp, fn: (m: RegExpExecArray) => void) => {
    const m = re.exec(s);
    if (!m) return false;
    fn(m);
    s = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length);
    return true;
  };

  // ---- relative: "10 dəqiqədən sonra", "2 saat sonra", "in 20 minutes", "через 2 часа"
  const unitMs = (u: string) =>
    /^(dəq|deq|min|мин)/i.test(u) ? 60_000 : /^(saat|hour|hr|час)/i.test(u) ? 3_600_000 : /^(həftə|week|недел)/i.test(u) ? 604_800_000 : 86_400_000;
  take(/\s(yarım)\s+saat\S*\s+sonra\s/iu, () => (f.rel = 1_800_000)) ||
    take(/\s(\d+(?:[.,]5)?)\s*(dəqiqə|deqiqe|saat|gün|həftə)\S*\s+(?:sonra|keçmiş)\s/iu, (m) => (f.rel = parseFloat(m[1].replace(',', '.')) * unitMs(m[2]))) ||
    take(/\sin\s+(\d+(?:\.5)?|half an?)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?)\s/iu, (m) => (f.rel = (/half/i.test(m[1]) ? 0.5 : parseFloat(m[1])) * unitMs(m[2]))) ||
    take(/\sчерез\s+(\d+|полчаса)?\s*(минут\S*|час\S*|день|дня|дней|недел\S*)?\s/iu, (m) => {
      if (/полчаса/i.test(m[1] ?? '')) f.rel = 1_800_000;
      else f.rel = (parseFloat(m[1] ?? '1') || 1) * unitMs(m[2] ?? 'час');
    });

  // ---- day
  const today = midnight(now);
  const plusDays = (n: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + n);
  if (f.rel == null) {
    take(/\s(birisi gün|o biri gün|day after tomorrow|послезавтра)\s/iu, () => (f.day = plusDays(2))) ||
      take(/\s(sabah|tomorrow|завтра)\s/iu, () => (f.day = plusDays(1))) ||
      take(/\s(bu ?gün|today|tonight|сегодня)\s/iu, (m) => {
        f.day = today;
        if (/tonight/i.test(m[1])) f.part = 'pm';
      });

    // "5 dekabr", "dekabrın 5-i", "5 декабря", "december 5", "dec 5th"
    const monthRe = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');
    const setDate = (d: number, mon: number, y?: number) => {
      let date = new Date(y ?? now.getFullYear(), mon, d);
      if (!y && date < today) date = new Date(now.getFullYear() + 1, mon, d);
      f.day = date;
    };
    f.day ??= null;
    if (!f.day) {
      take(new RegExp(`\\s(\\d{1,2})(?:-?(?:i|ı|u|ü|ci|cı|cu|cü|st|nd|rd|th))?\\s+(${monthRe})\\S*(?:\\s+(\\d{4}))?\\s`, 'iu'), (m) =>
        setDate(+m[1], MONTHS[m[2].toLowerCase()], m[3] ? +m[3] : undefined),
      ) ||
        take(new RegExp(`\\s(${monthRe})\\S*\\s+(\\d{1,2})(?:-?(?:i|ı|u|ü|st|nd|rd|th))?(?:,?\\s+(\\d{4}))?\\s`, 'iu'), (m) =>
          setDate(+m[2], MONTHS[m[1].toLowerCase()], m[3] ? +m[3] : undefined),
        ) ||
        take(/\s(\d{4})-(\d{2})-(\d{2})\s/u, (m) => setDate(+m[3], +m[2] - 1, +m[1])) ||
        take(/\s(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?\s/u, (m) => {
          const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : undefined;
          setDate(+m[1], +m[2] - 1, y);
        });
    }
    if (!f.day) {
      for (const [name, wd] of WEEKDAYS) {
        if (take(new RegExp(`\\s(?:on\\s+|в\\s+|во\\s+)?${name}\\S*(?:\\s+günü)?\\s`, 'iu'), () => {
          const diff = (wd - now.getDay() + 7) % 7 || 7;
          f.day = plusDays(diff);
        }))
          break;
      }
    }

    // ---- part of day
    take(/\s(səhər|morning|утром|утра)\s/iu, () => (f.part = 'am')) ||
      take(/\s(axşam|evening|tonight|вечером|вечера)\s/iu, () => (f.part = 'pm')) ||
      take(/\s(günorta|günortadan sonra|afternoon|днём|днем|дня)\s/iu, () => (f.part = 'noon')) ||
      take(/\s(gecə|night|ночью|ночи)\s/iu, () => (f.part = 'night'));

    // ---- time: "saat 9-da", "saat 9:30", "9 yarımda", "at 9 pm", "в 8:30", "18:45-də"
    const ampm = (m: string | undefined) => {
      if (/p\.?m/i.test(m ?? '')) f.part = 'pm';
      else if (/a\.?m/i.test(m ?? '')) f.part = 'am';
    };
    take(/\s(?:saat|at|в|во)\s+(\d{1,2})(?:[:.](\d{2})|\s+(\d{2})(?=\D))?(?:\s*(yarım\S*))?\s*(a\.?m\.?|p\.?m\.?)?(?:-?(?:da|də|a|ə|ta|tə|dа))?\s/iu, (m) => {
      f.hour = +m[1];
      f.minute = m[2] ? +m[2] : m[3] ? +m[3] : m[4] ? 30 : 0;
      ampm(m[5]);
    }) ||
      take(/\s(\d{1,2})[:.](\d{2})\s*(a\.?m\.?|p\.?m\.?)?(?:-?(?:da|də|a|ə|ta|tə))?\s/iu, (m) => {
        f.hour = +m[1];
        f.minute = +m[2];
        ampm(m[3]);
      }) ||
      take(/\s(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)\s/iu, (m) => {
        f.hour = +m[1];
        ampm(m[2]);
      }) ||
      take(/\s(\d{1,2})\s+(yarım\S*)\s/iu, (m) => {
        f.hour = +m[1];
        f.minute = 30;
      });
  }

  // ---- put it together
  let at: Date | null = null;
  if (f.rel != null) {
    at = new Date(now.getTime() + f.rel);
  } else if (f.hour != null || f.day) {
    let h = f.hour ?? (f.part === 'pm' ? 19 : f.part === 'noon' ? 13 : f.part === 'night' ? 22 : 9);
    if (f.hour != null && h < 12) {
      if (f.part === 'pm' || f.part === 'noon') h += h < 6 || f.part === 'pm' ? 12 : 0;
      else if (f.part === 'night' && h >= 7) h += 12;
    }
    if (f.hour != null && f.hour === 12 && f.part === 'am') h = 0;
    const base = f.day ?? today;
    at = new Date(base.getFullYear(), base.getMonth(), base.getDate(), Math.min(23, h), Math.min(59, f.minute));
    // A time without a day that has already passed today means tomorrow.
    if (!f.day && at <= now) at = new Date(at.getTime() + 86_400_000);
  }

  return { at, text: cleanText(s, lang) };
}

/** Remove the "remind me" words and tidy up what's left. */
function cleanText(s: string, lang: Lang): string {
  let t = ' ' + s + ' ';
  const fillers = [
    /\s(mənə|menə|mene)\s/giu,
    /\s(xatırlat|xatirlat|yadıma sal|yadima sal|xatırlatma|xatırla)\S*/giu,
    /\s(remind me( to| about| that)?|reminder( to)?|remind)\s/giu,
    /\s(напомни(те)?( мне)?|напоминание)\s/giu,
    /\s(ki|that)\s/giu,
  ];
  for (const re of fillers) t = t.replace(re, ' ');
  t = t.replace(/\s+/g, ' ').replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '').trim();
  // "zəng etməyi" → "zəng etmək" reads better as a title; keep it simple and safe.
  t = t.replace(/(m[əa])(y[iı])$/u, (_m, a) => (a === 'mə' ? 'mək' : 'maq'));
  // In Azerbaijani the capital of i is İ.
  return t ? t[0].toLocaleUpperCase(lang) + t.slice(1) : '';
}
