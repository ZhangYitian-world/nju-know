const MONTH_DAY = String.raw`(?:\d{1,2}\s*月\s*\d{1,2}(?:\s*[日号])?|\d{1,2}[.。/-]\d{1,2})`;
const DATE = String.raw`(?:\d{4}[年.。/-]\s*)?${MONTH_DAY}`;
const RANGE_END = String.raw`(?:${DATE}|\d{1,2}(?:\s*[日号])?)`;
const DATE_EXPRESSION = new RegExp(
  String.raw`(?<![\d.。/])(?<start>${DATE})(?:\s*[-~–—至到]\s*(?<end>${RANGE_END}))?(?!\d|[.。/]\d|\s*[:时点])`,
  "g",
);

export function validIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

type DateParts = { year?: number; month?: number; day: number };

function dateParts(value: string): DateParts {
  const numbers = value.match(/\d+/g)!.map(Number);
  if (numbers.length === 3) return { year: numbers[0], month: numbers[1], day: numbers[2] };
  if (numbers.length === 2) return { month: numbers[0], day: numbers[1] };
  return { day: numbers[0] };
}

function isoDate(year: number, month: number, day: number) {
  const value = [String(year).padStart(4, "0"), String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
  return validIsoDate(value) ? value : "";
}

export function parseDateExpressions(text: string, defaultYear: number) {
  return [...text.matchAll(DATE_EXPRESSION)].map((match) => {
    const start = dateParts(match.groups!.start);
    const year = start.year ?? defaultYear;
    const month = start.month!;
    const date = isoDate(year, month, start.day);
    const end = match.groups!.end ? dateParts(match.groups!.end) : null;
    const endMonth = end?.month ?? month;
    const dateEnd = end ? isoDate(end.year ?? year + Number(endMonth < month), endMonth, end.day) : "";
    return {
      date: date && (!end || dateEnd >= date) ? date : "",
      dateEnd,
      index: match.index!,
      quote: match[0].trimEnd(),
    };
  });
}

const EVENT_CUE = /(?:讲座|报告|活动|讲坛|论坛|分享会|研讨会|讲堂|会议|主讲)/;
const NON_EVENT_DATE = /(?:截止|报名|预约|登记时间|招募时间|延期|取消|汇总|速览|一览)/;
const EVENT_DATE_LABEL = /(?:活动|讲座|报告|论坛|会议|举办|开讲|开场)(?:时间|日期)\s*[:：]?\s*$/;

export function dateFromAnnouncement(title: string, summary: string, publishedAt: string) {
  const year = Number(publishedAt.slice(0, 4));
  if (!year) return undefined;
  const normalizedTitle = title.normalize("NFKC");
  const titleDates = parseDateExpressions(normalizedTitle, year);
  const titleDate = titleDates[0];
  const titleCandidate = titleDates.length === 1 && titleDate.date && !titleDate.dateEnd
    && EVENT_CUE.test(normalizedTitle) && !NON_EVENT_DATE.test(normalizedTitle)
    ? { value: titleDate.date, quote: titleDate.quote }
    : undefined;

  // In a summary, only take a date immediately after a label for the event itself.
  const normalizedSummary = summary.normalize("NFKC");
  const dates = parseDateExpressions(normalizedSummary, year).filter((entry) =>
    entry.date && !entry.dateEnd && EVENT_DATE_LABEL.test(normalizedSummary.slice(0, entry.index)),
  );
  const summaryDate = dates[0];
  if (dates.length > 1 || (summaryDate && titleCandidate && summaryDate.date !== titleCandidate.value)) return undefined;
  return summaryDate ? { value: summaryDate.date, quote: summaryDate.quote } : titleCandidate;
}
