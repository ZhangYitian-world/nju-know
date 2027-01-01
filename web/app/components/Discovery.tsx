"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUp, ArrowUpRight, CalendarDays, Check, Clock3, MapPin, Search, Sparkles } from "lucide-react";
import type { Item } from "@/lib/data";
import { inspectActivity, mergeAiCriteria, parseRequest } from "@/lib/query";
import type { RequestCriteria } from "@/lib/query";
import { isActivityCandidate, semanticSupplement, type Candidate } from "@/lib/semantic-candidates";

const PARSE_API = "https://nju-know-search.zhangyitian-garden.workers.dev/parse";

const EXAMPLES = ["本周五下午3点之后，鼓楼校区", "最近的讲座，最好在仙林", "还可以报名的志愿活动"];

export default function Discovery({ items }: { items: Item[] }) {
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const [aiCriteria, setAiCriteria] = useState<RequestCriteria | null>(null);
  const requestId = useRef(0);
  const [parsedQuery, setParsedQuery] = useState("");
  const [semantic, setSemantic] = useState<{ key: string; matches: Candidate[]; status: "loading" | "done" | "unavailable" } | null>(null);
  const [manualSemantic, setManualSemantic] = useState("");
  const criteria = useMemo(() => aiCriteria ?? parseRequest(query), [query, aiCriteria]);
  useEffect(() => {
    if (!query.trim()) return;
    const id = ++requestId.current;
    const controller = new AbortController();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      timeout = setTimeout(() => controller.abort(), 8000);
      fetch(PARSE_API, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ query }), signal: controller.signal })
        .then((response) => (response.ok ? response.json() : null))
        .then((ai) => {
          if (!ai || typeof ai !== "object" || controller.signal.aborted || id !== requestId.current) return;
          setAiCriteria(mergeAiCriteria(parseRequest(query), ai));
        })
        .catch(() => { /* The local criteria already drive the search. */ })
        .finally(() => {
          clearTimeout(timeout);
          if (id === requestId.current) setParsedQuery(query);
        });
    }, 150);
    return () => {
      clearTimeout(timer);
      clearTimeout(timeout);
      controller.abort();
    };
  }, [query]);
  const exactCandidates: Candidate[] = useMemo(() => {
    if (!query.trim()) return [];
    const ranked = items
      .filter(isActivityCandidate)
      .map((item) => ({ item, fit: inspectActivity(item, criteria) }))
      .filter(({ fit }) => !fit.conflicts.length)
      .sort((a, b) => Number(b.fit.confirmed) - Number(a.fit.confirmed)
        || Number(b.item.needsSignup) - Number(a.item.needsSignup)
        || (criteria.date ? (a.item.schedule?.date?.value || "9999").localeCompare(b.item.schedule?.date?.value || "9999") : 0)
        || b.item.date.localeCompare(a.item.date));
    if (!criteria.date) return ranked.slice(0, 8);
    const dated = ranked.filter(({ item }) => item.schedule?.date);
    const undated = ranked.filter(({ item }) => !item.schedule?.date);
    return [...dated, ...undated.slice(0, 8)];
  }, [items, query, criteria]);

  const semanticKey = JSON.stringify([query, criteria]);
  const canSupplement = query.trim() && parsedQuery === query && criteria.keywords.length > 0 && exactCandidates.length < 8;
  // A first lookup may download a model. Automatically try when exact search has no results;
  // if useful exact matches exist, allow the reader to request semantic expansion without delay.
  const shouldSupplement = canSupplement && (exactCandidates.length === 0 || manualSemantic === semanticKey);
  useEffect(() => {
    if (!shouldSupplement) return;
    let active = true;
    setSemantic({ key: semanticKey, matches: [], status: "loading" });
    import("@/lib/semantic-embedding")
      .then(({ embedSearchKeywords }) => embedSearchKeywords(criteria.keywords))
      .then(({ rows, vector }) => {
        if (active) setSemantic({ key: semanticKey, matches: semanticSupplement(items, criteria, exactCandidates, rows, vector), status: "done" });
      })
      .catch((error) => { console.warn("Semantic supplement unavailable:", error); if (active) setSemantic({ key: semanticKey, matches: [], status: "unavailable" }); });
    return () => { active = false; };
  }, [shouldSupplement, semanticKey, criteria, exactCandidates, items]);
  const currentSemantic = semantic?.key === semanticKey ? semantic : null;
  const candidates = [...exactCandidates, ...(currentSemantic?.matches ?? [])];

  function search(value = draft) {
    const clean = value.trim();
    if (!clean) return;
    if (clean !== query) {
      requestId.current++;
      setAiCriteria(null);
      setParsedQuery("");
      setManualSemantic("");
      setSemantic(null);
    }
    setDraft(clean);
    setQuery(clean);
    setTimeout(() => {
      document.querySelector(".results-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 100);
  }

  return (
    <div className="discovery-page">
      <section className="discovery-hero" aria-labelledby="discovery-title">
        <div className="hero-map" aria-hidden="true" />
        <div className="hero-content">

          <h1 id="discovery-title">这周，想参加<em>什么活动？</em></h1>
          <p className="hero-copy">写下空闲时间、校区或兴趣，从南大的校园消息里找活动。</p>

          <form className="search-composer" onSubmit={(event) => { event.preventDefault(); search(); }}>
            <label className="sr-only" htmlFor="activity-query">描述你想找的活动</label>
            <textarea
              id="activity-query"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); search(); } }}
              placeholder="比如：本周五下午3点之后，鼓楼校区的活动……"
              rows={2}
            />
            <div className="composer-bottom">
              <span className="composer-hint"><Sparkles className="h-4 w-4" />用日常说法描述条件</span>
              <button className="search-submit" type="submit" aria-label="查找活动"><ArrowUp className="h-5 w-5" /><span>找活动</span></button>
            </div>
          </form>

          <div className="example-prompts" aria-label="试试这些搜索">
            <span>试试：</span>
            {EXAMPLES.map((example) => <button key={example} onClick={() => search(example)}>{example}</button>)}
          </div>
        </div>

      </section>

      {query && (
        <section className="results-section" aria-live="polite">
          <div className="results-heading">
            <div><h2>候选活动 <small>{candidates.length} 条</small></h2></div>
            <button className="edit-query" onClick={() => { setDraft(query); document.getElementById("activity-query")?.focus(); }}>修改条件</button>
          </div>
          <div className="criteria-row">
            {criteria.date && <span><CalendarDays />{criteria.date}{criteria.dateEnd ? ` 至 ${criteria.dateEnd}` : criteria.weekday !== null && ` · 星期${["日", "一", "二", "三", "四", "五", "六"][criteria.weekday]}`}</span>}
            {criteria.afterTime && <span><Clock3 />{criteria.afterTime} 之后</span>}
            {criteria.campus && <span><MapPin />{criteria.campus}校区</span>}
            {criteria.category && <span><Search />{criteria.category}</span>}
            {criteria.keywords.map((word) => <span key={word}><Search />{word}</span>)}
            {criteria.count === 0 && <span><Search />按活动内容匹配</span>}
            <span className="criteria-source">{aiCriteria ? "由 AI 理解" : "按本地规则解析"}</span>
          </div>

          <div className="data-note"><Sparkles className="h-4 w-4 shrink-0" />
            {criteria.date && !candidates.some(({ item }) => item.schedule?.date)
              ? "收录的信息里暂时找不到能确认符合日期条件的活动。下方如有待核对的候选，可以打开原文查看举办时间。"
              : "时间和校区按收录的活动安排核对。标有“待核对”的候选，请打开原文确认。"}
          </div>

          {canSupplement && !shouldSupplement && <button className="edit-query" onClick={() => setManualSemantic(semanticKey)}>补充语义相关活动</button>}
          {currentSemantic?.status === "loading" && <p className="data-note">正在补查语义相关活动（首次加载可能较慢），原检索结果仍可使用。</p>}
          {currentSemantic?.status === "unavailable" && <p className="data-note">语义补查暂不可用，仍可使用原来的检索。</p>}
          {candidates.length ? <div className="candidate-list">
            {candidates.map(({ item, fit, semantic }) => <article className="candidate" key={item.id}>
              <div className="candidate-main">
                <div className="candidate-tags"><span className="activity-tag">{item.category}</span>{item.needsSignup && <span className="signup-tag">报名相关</span>}{semantic && <span className="activity-tag">语义相关</span>}</div>
                <h3>{item.title}</h3>
                <p className="candidate-summary">{item.summary || "打开原文查看活动安排和参与方式。"}</p>
                <div className="candidate-meta"><span>{item.organizer}</span><span>信息发布于 {item.date}</span></div>
                {item.schedule?.venue && <p className="candidate-meta">举办地点：{item.schedule.venue.value}</p>}
                <ul className="match-facts">
                  {fit.facts.map((fact) => <li className={fact.state} key={fact.label}>{fact.state === "yes" ? <Check /> : fact.state === "no" ? <MapPin /> : <Clock3 />}{fact.label}</li>)}
                </ul>
              </div>
              <a className="source-link" href={item.url} target="_blank" rel="noreferrer">查看原文 <ArrowUpRight /></a>
            </article>)}
          </div> : <div className="empty-results"><div className="empty-mark"><Search /></div><h3>暂时没有找到合适的活动</h3><p>可以换个说法，或者到信息流里看看最近收录的内容。</p><a href="/feed/">浏览信息流 <ArrowUpRight /></a></div>}
        </section>
      )}


    </div>
  );
}
