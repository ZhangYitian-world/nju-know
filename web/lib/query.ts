import { ACTIVITY_CATEGORIES } from "./classify";
import type { Item } from "./dedupe";
import { parseDateExpressions, validIsoDate } from "./event-dates";

export type RequestCriteria = {
  date: string;
  dateEnd: string;
  category: string;
  weekday: number | null;
  afterTime: string;
  campus: string;
  keywords: string[];
  count: number;
};

const WEEKDAY_EXPRESSION = /(?:([本这下])(?:个)?\s*)?(?:星期|周|礼拜)([一二三四五六日天])(?:\s*[-~–—至到]\s*(?:([本这下])(?:个)?\s*)?(?:星期|周|礼拜)([一二三四五六日天]))?/;

function mondayOffset(day: string) {
  return "一二三四五六日".indexOf(day === "天" ? "日" : day);
}

function dateInWeek(shanghaiDay: string, offset: number) {
  const target = new Date(shanghaiDay);
  target.setUTCDate(target.getUTCDate() - (target.getUTCDay() + 6) % 7 + offset);
  return target.toISOString().slice(0, 10);
}

export function parseRequest(input: string, now = new Date()): RequestCriteria {
  let rest = input.normalize("NFKC");
  const shanghaiDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const explicit = parseDateExpressions(rest, Number(shanghaiDay.slice(0, 4))).find((entry) => entry.date);
  let date = explicit?.date ?? "";
  let dateEnd = explicit?.dateEnd ?? "";
  if (explicit) rest = rest.replace(explicit.quote, " ");
  const week = rest.match(WEEKDAY_EXPRESSION);
  if (week) {
    rest = rest.replace(week[0], " ");
    if (!date) {
      const [, startWeek, startDay, endWeek, endDay] = week;
      const first = mondayOffset(startDay) + (startWeek === "下" ? 7 : 0);
      date = dateInWeek(shanghaiDay, first);
      if (endDay) {
        let last = mondayOffset(endDay) + ((endWeek ?? startWeek) === "下" ? 7 : 0);
        if (!endWeek && last < first) last += 7;
        if (last >= first) dateEnd = dateInWeek(shanghaiDay, last);
      }
    }
  }
  let afterTime = "";
  const timeMatch = rest.match(/(?:下午|午后|傍晚)?[\s，,]*(\d{1,2})(?::(\d{2})|点(?:半|(\d{1,2})分?)?)[\s，,]*(?:以后|之后|往后|后|以后都可以)/);
  if (timeMatch) {
    let hour = Number(timeMatch[1]);
    const minute = Number(timeMatch[2] ?? (timeMatch[3] === "半" ? 30 : timeMatch[3] || 0));
    if (/(下午|午后|傍晚)/.test(timeMatch[0]) && hour < 12) hour += 12;
    afterTime = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    rest = rest.replace(timeMatch[0], " ");
  } else {
    const afterHour = rest.match(/(?:下午|午后|傍晚)\s*(\d{1,2})\s*点(?:钟)?\s*(?:之后|以后|后)/);
    if (afterHour) {
      const hour = Number(afterHour[1]) < 12 ? Number(afterHour[1]) + 12 : Number(afterHour[1]);
      afterTime = `${String(hour).padStart(2, "0")}:00`;
      rest = rest.replace(afterHour[0], " ");
    }
  }

  const campusMatch = rest.match(/(鼓楼|仙林|苏州|浦口)\s*(?:校区)?/);
  const campus = campusMatch?.[1] ?? "";
  if (campusMatch) rest = rest.replace(campusMatch[0], " ");

  const category = ACTIVITY_CATEGORIES.find((label) => rest.includes(label)) ?? "";
  if (category) rest = rest.replace(category, " ");
  rest = rest.replace(/(?:下午|午后|傍晚|上午|晚上)?\s*\d{1,2}(?::\d{2}|点(?:半|\d{1,2}分?)?)\s*(?:才下课|之后|以后|往后|后|以后都可以)/g, " ");
  rest = rest.replace(/想听|听个|才下课|下课早?|本周|这周|下周|最近|之后|以后|下午|上午|晚上|傍晚|活动|找一下|帮我|最好|想要|想参加|想找个|不用报名|有什么|有没有|可以|的|在|校区|才|个|点/g, " ");
  const keywords = rest.split(/[\s，,。.!！?？、]+/).map((word) => word.trim()).filter((word) => word.length > 1);
  const weekday = date && !dateEnd ? new Date(date).getUTCDay() : null;
  return { date, dateEnd, category, weekday, afterTime, campus, keywords, count: countConditions(date, afterTime, campus, category) };
}

function countConditions(...values: string[]) {
  return values.filter(Boolean).length;
}

export function mergeAiCriteria(base: RequestCriteria, ai: Record<string, unknown>): RequestCriteria {
  const aiDate = validIsoDate(ai.date) ? ai.date : "";
  const aiDateEnd = validIsoDate(ai.dateEnd) && aiDate && ai.dateEnd >= aiDate ? ai.dateEnd : "";
  const date = base.date || aiDate;
  const dateEnd = base.date ? base.dateEnd : aiDateEnd;
  const weekday = date && !dateEnd ? new Date(date).getUTCDay() : null;
  const afterTime = typeof ai.afterTime === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(ai.afterTime) ? ai.afterTime : base.afterTime;
  const campus = typeof ai.campus === "string" && ["鼓楼", "仙林", "苏州", "浦口"].includes(ai.campus) ? ai.campus : base.campus;
  const category = ACTIVITY_CATEGORIES.find((label) => label === ai.category) ?? base.category;
  const aiKeywords = Array.isArray(ai.keywords) ? ai.keywords
    .filter((word): word is string => typeof word === "string" && !!word.trim() && word.length <= 32)
    .map((word) => word.trim()).filter((word) => /\p{L}/u.test(word) && !/^[\d年月日周星期礼拜时分点下午上午晚上\s.。/：:~至到–—-]+$/.test(word) && word !== category)
    : [];
  const aiResolvedDate = !base.date && !!aiDate;
  const keywords = aiKeywords.length || (aiResolvedDate && Array.isArray(ai.keywords) && !ai.keywords.length)
    ? [...new Set(aiKeywords)].slice(0, 5)
    : base.keywords;
  return { date, dateEnd, weekday, afterTime, campus, category, keywords, count: countConditions(date, afterTime, campus, category) };
}

type Fact = { label: string; state: "yes" | "unknown" | "no" };
export function inspectActivity(item: Item, criteria: RequestCriteria): { confirmed: boolean; conflicts: string[]; facts: Fact[] } {
  const facts: Fact[] = [];
  const conflicts: string[] = [];
  if (criteria.category && item.category !== criteria.category) conflicts.push("category");
  const conditions = [
    { key: "date", label: "举办日期", wanted: criteria.date },
    { key: "start", label: "开始时间", wanted: criteria.afterTime },
    { key: "campus", label: "举办校区", wanted: criteria.campus },
  ] as const;
  for (const { key, label, wanted } of conditions) {
    if (!wanted) continue;
    const field = item.schedule?.[key];
    if (!field) {
      facts.push({ label: `${label}待核对`, state: "unknown" });
    } else if (
      key === "date" ? field.value >= wanted && field.value <= (criteria.dateEnd || wanted)
        : key === "start" ? field.value >= wanted : field.value === wanted
    ) {
      facts.push({ label: `${label} ${field.value}（${field.source ?? "原文"}：${field.quote}）`, state: "yes" });
    } else {
      conflicts.push(key);
    }
  }
  const searchText = `${item.title} ${item.summary} ${item.organizer}`.toLocaleLowerCase();
  for (const keyword of criteria.keywords) {
    if (!searchText.includes(keyword.toLocaleLowerCase())) conflicts.push(keyword);
  }

  return { confirmed: facts.length > 0 && facts.every((fact) => fact.state === "yes"), conflicts, facts };
}
