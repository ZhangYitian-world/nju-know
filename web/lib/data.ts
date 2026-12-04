import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { ACTIVITY_CATEGORIES, NOTICE_CATEGORIES, classify, requiresNotice, type Category, type Kind } from "./classify";
import { cleanSummary, mergeStories, type Item } from "./dedupe";
import { dateFromAnnouncement } from "./event-dates";
import type { WechatHealth } from "./wechat-health";
export type { Item } from "./dedupe";

// 直接读取上级目录里 Python 爬虫产出的 JSON（构建时执行）
const DATA_DIR = process.env.NJU_DATA_DIR || path.join(process.cwd(), "..", "data");
const FILES = ["notices.json", "wechat.json"];
// enrich_llm.py 产出的大模型分类结果，按 url 索引；没有这个文件时退回关键词规则
const LLM_FILE = "llm.json";

type RawNotice = {
  title: string;
  source: string;
  organizer: string;
  type: string;
  date: string;
  time?: string;
  cover?: string;
  deadline: string;
  url: string;
  summary?: string;
  event_schedule?: Item["schedule"];
};

type LlmResult = {
  schedule?: Item["schedule"];
  kind: Kind;
  category: Category;
  signup: boolean;
  summary: string;
  confidence: number;
  input_hash: string;
  schema_version: number;
  status: string;
};

export type OfficialSource = {
  name: string;
  pages: string[];
  status: "ok" | "partial" | "unavailable";
  checked_at: string;
  last_success: string;
  latest_date: string;
  item_count: number;
};

export function loadOfficialSources(): OfficialSource[] {
  return readJson<OfficialSource[]>("source_status.json", []);
}

export type WechatSource = {
  name: string;
  status: "ok" | "unavailable" | "pending";
  checked_at: string;
  latest_date: string;
  item_count: number;
  error_reason?: string;
  last_success?: string;
};

export function loadWechatHealth(): WechatHealth | null {
  const health = readJson<WechatHealth | null>("wechat_run_status.json", null);
  const sources = loadWechatSources();
  if (!health || !sources.length) return health;

  const successes = new Map<string, string>();
  for (const source of sources) {
    const last = source.last_success || (source.status === "ok" ? source.checked_at : "");
    const time = Date.parse(last);
    const previous = successes.get(source.name);
    if (Number.isFinite(time) && (!previous || time > Date.parse(previous))) {
      successes.set(source.name, last);
    }
  }
  return { ...health, source_last_success_at: [...successes.values()] };
}

export function loadWechatSources(): WechatSource[] {
  return readJson<WechatSource[]>("wechat_source_status.json", []);
}

const SIGNUP = /报名|申报|招募|招新|纳新|预约/;

function readJson<T>(file: string, fallback: T): T {
  const full = path.join(DATA_DIR, file);
  return fs.existsSync(full) ? JSON.parse(fs.readFileSync(full, "utf8")) : fallback;
}

function validLlm(r: LlmResult | undefined, notice: RawNotice): r is LlmResult {
  if (!r || r.status !== "accepted" || ![3, 4].includes(r.schema_version) || r.confidence < 0.8 || !Number.isFinite(r.confidence)) return false;
  if (r.kind !== "活动" && r.kind !== "通知") return false;
  const input = [notice.title.trim(), notice.organizer || notice.source, notice.date, [...(notice.summary || "").replace(/\s+/g, " ").trim()].slice(0, 500).join("")].join("\n");
  if (r.input_hash !== createHash("sha256").update(input).digest("hex")) return false;
  if (typeof r.signup !== "boolean" || typeof r.summary !== "string") return false;
  const cats: readonly string[] = r.kind === "活动" ? ACTIVITY_CATEGORIES : NOTICE_CATEGORIES;
  return cats.includes(r.category);
}

export function loadItems(): Item[] {
  const llm = readJson<Record<string, LlmResult>>(LLM_FILE, {});
  const items: Item[] = [];
  for (const file of FILES) {
    for (const r of readJson<RawNotice[]>(file, [])) {
      const ai = llm[r.url];
      const useAi = validLlm(ai, r) && !(ai.kind === "活动" && requiresNotice(r.title, r.summary));
      const channel = r.source === "公众号" ? "公众号" : "官网";
      const organizer = r.organizer || r.source;
      const classification = useAi ? { kind: ai.kind, category: ai.category } : classify(r.title, organizer, r.type, r.summary);
      const aiSchedule = useAi && ai.kind === "活动" ? ai.schedule : undefined;
      const schedule = classification.kind === "活动" && r.event_schedule
        ? { ...aiSchedule, ...r.event_schedule }
        : aiSchedule;
      const announcementDate = classification.kind === "活动" && !schedule?.date
        ? dateFromAnnouncement(r.title, r.summary || "", r.date)
        : undefined;
      items.push({
        id: `${file}-${items.length}`,
        title: r.title.trim(),
        organizer: r.organizer || r.source,
        channel,
        channels: [channel],
        origins: [{ title: r.title.trim(), organizer, channel, url: r.url, date: r.date }],
        ...classification,
        schedule: announcementDate ? { ...schedule, date: announcementDate } : schedule,
        date: r.date,
        time: r.time ?? "",
        cover: r.cover ?? "",
        deadline: r.deadline,
        needsSignup: useAi ? ai.signup : SIGNUP.test(r.title),
        summary: cleanSummary((useAi && ai.summary) || r.summary || ""),
        url: r.url,
      });
    }
  }
  return mergeStories(items);
}
