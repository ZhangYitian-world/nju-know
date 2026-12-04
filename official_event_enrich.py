"""Extract evidenced event details from public NJU lecture pages and posters."""

import json
import re
import shutil
import subprocess
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from scraper import DATA_FILE, HEADERS, write_json
from source_parsers import BEIJING, NoticeListParser

LECTURE = re.compile(r"讲座|讲坛|学术报告|报告会|论坛|分享会|研讨会|讲堂")
NON_EVENT = re.compile(r"回顾|回放|纪实|总结|汇总|一览|速览|取消|延期|已结束|成功举办|圆满")
BODY = re.compile(r"(?:^|\s)(?:wp_articlecontent|vsb_content(?:_\d+)?|v_news_content|article[-_]?content|article-body|articleBody|read)(?:\s|$)")
DATE = r"(?:(?P<year>20\d{2})[年./-])?(?P<month>\d{1,2})[月./-](?P<day>\d{1,2})[日号]?"
CLOCK = re.compile(r"(?P<period>上午|下午|晚上|中午|早上)?(?P<hour>\d{1,2})(?::(?P<minute>\d{2})|点(?:(?P<half>半)|(?P<point_minutes>\d{1,2})分?)?)(?!\d)")
TIME_LABEL = re.compile(r"(?<![表定示])(?P<label>(?:活动|讲座|报告|讲坛|论坛|会议|开讲|举办|开场)?(?:时间|日期))[:：]?(?:为)?")
VENUE = re.compile(r"^(?:活动|讲座|报告|论坛|举办)?(?:地点|地址|会场)[:：]?(?P<venue>.{2,64})$")
MAX_ARTICLES = 20
MAX_IMAGES = 2


def public_nju_url(url):
    try:
        value = urlsplit(url)
        return (value.scheme == "https" and bool(value.hostname)
                and value.hostname.endswith(".nju.edu.cn") and value.port in (None, 443)
                and value.username is None and value.password is None)
    except ValueError:
        return False


class NjuRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not public_nju_url(newurl):
            raise ValueError("redirect leaves the public NJU domains")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch_public(url, image=False):
    if not public_nju_url(url):
        raise ValueError("expected a public NJU HTTPS URL")
    limit = 6_000_000 if image else 1_500_000
    opener = build_opener(NjuRedirects())
    with opener.open(Request(url, headers=HEADERS), timeout=8) as response:
        if image and response.headers.get_content_type() not in ("image/png", "image/jpeg", "image/webp"):
            raise ValueError("expected a PNG, JPEG or WebP poster")
        data = response.read(limit + 1)
        charset = response.headers.get_content_charset() or "utf-8"
        if len(data) > limit:
            raise ValueError("public article or poster exceeds size limit")
        return (data if image else data.decode(charset, errors="replace")), response.geturl()


def article_parts(html, url):
    parser = NoticeListParser(url)
    parser.feed(html)
    bodies = [n for n in parser.root.nodes() if BODY.search(n.attrs.get("class", "") + " " + n.attrs.get("id", ""))]
    if not bodies:
        bodies = [n for n in parser.root.nodes() if n.tag == "article"]
    if not bodies:
        return "", []
    body = bodies[-1]
    # Keep paragraph boundaries so a date cannot attach to an unrelated label.
    blocks = [n for n in body.nodes() if n.tag in ("p", "li", "tr") and n.text().strip()]
    text = "\n".join(n.text() for n in blocks) if blocks else body.text()
    images = []
    for n in body.nodes():
        if n.tag != "img":
            continue
        value = n.attrs.get("data-src") or n.attrs.get("src") or n.attrs.get("original-src")
        if value:
            candidate = urljoin(url, value.strip())
            if candidate not in images and public_nju_url(candidate):
                images.append(candidate)
    return text, images[:MAX_IMAGES]


def normalize_line(value):
    value = unicodedata.normalize("NFKC", value).translate(str.maketrans("時間地點報講號", "时间地点报讲号"))
    return re.sub(r"\s+", "", value.strip())


def lines_with_labels(text):
    lines = [normalize_line(line) for line in text.splitlines() if line.strip()]
    for index, line in enumerate(lines):
        if (TIME_LABEL.fullmatch(line) or re.fullmatch(r"(?:活动|讲座|报告|举办)?(?:地点|地址|会场):?", line)) and index + 1 < len(lines):
            line += lines[index + 1]
        yield line


def dated_event(match, published):
    year = int(match["year"]) if match["year"] else published.year
    month, day = int(match["month"]), int(match["day"])
    if not match["year"] and published.month == 12 and month == 1:
        year += 1
    try:
        value = date(year, month, day)
    except ValueError:
        return None
    if not match["year"] and not -1 <= (value - published).days <= 120:
        return None
    return value.isoformat()


def start_time(clock):
    hour = int(clock["hour"])
    minute = int(clock["minute"] or clock["point_minutes"] or (30 if clock["half"] else 0))
    if clock["period"] in ("下午", "晚上", "中午") and 1 <= hour < 12:
        hour += 12
    if 0 <= hour <= 23 and 0 <= minute <= 59:
        return f"{hour:02d}:{minute:02d}"
    return ""


def extract_schedule(text, published, allow_unlabeled=False):
    dates, venues = {}, {}
    for line in lines_with_labels(text):
        for label in TIME_LABEL.finditer(line):
            if re.search(r"报名|预约|截止|登记|发布|提交|招募", line[max(0, label.start()-6):label.start()]):
                continue
            tail = line[label.end():]
            # Ignore ranges and grouped sessions until the index can represent multiple occurrences.
            day = re.match(DATE, tail)
            if day and len(list(re.finditer(DATE, tail))) == 1 and not re.match(r"[-–—至到~]\d{1,2}[日号]", tail[day.end():]):
                append_date(dates, day, tail, published)
        if allow_unlabeled:
            # Posters sometimes split the label and value into separate OCR blocks.
            day = re.match(DATE, line)
            if day and len(list(re.finditer(DATE, line))) == 1 and re.match(r"(?:\([^)]{1,5}\))?(?:上午|下午|中午|晚上|早上)?\d{1,2}(?::|点)", line[day.end():]):
                append_date(dates, day, line, published)
        venue = VENUE.fullmatch(line)
        if venue:
            location = venue["venue"].rstrip("。；")
            venues[location] = {"value": location, "quote": line}
    if len(dates) != 1:
        return {}
    item_date, times = next(iter(dates.values()))
    schedule = {"date": item_date}
    if len(times) == 1:
        schedule["start"] = next(iter(times.values()))
    if len(venues) == 1:
        location, venue = next(iter(venues.items()))
        schedule["venue"] = venue
        campuses = re.findall(r"(鼓楼|仙林|苏州|浦口)校区", location)
        if len(set(campuses)) == 1:
            schedule["campus"] = {"value": campuses[0], "quote": venue["quote"]}
    return schedule


def append_date(dates, day, tail, published):
    value = dated_event(day, published)
    if not value:
        return
    _, times = dates.setdefault(value, ({"value": value, "quote": day[0]}, {}))
    clock = CLOCK.match(re.sub(r"^\([^)]{1,5}\)", "", tail[day.end():]))
    if clock and (start := start_time(clock)):
        times[start] = {"value": start, "quote": day[0] + clock[0]}


def recognize_poster(data):
    with TemporaryDirectory(prefix="nju-event-poster-") as folder:
        poster = Path(folder) / "poster"
        poster.write_bytes(data)
        return subprocess.run(
            ["tesseract", str(poster), "stdout", "-l", "chi_sim+eng", "--psm", "11"],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=16, check=True,
        ).stdout


def enrich_notice(notice, ocr):
    try:
        published = date.fromisoformat(notice["date"])
        html, url = fetch_public(notice["url"])
        body, images = article_parts(html, url)
        if schedule := extract_schedule(body, published):
            return schedule, "官网正文"
        if ocr:
            candidates = []
            for image in images:
                try:
                    data, _ = fetch_public(image, image=True)
                    if schedule := extract_schedule(recognize_poster(data), published, allow_unlabeled=True):
                        candidates.append(schedule)
                except (OSError, ValueError, subprocess.SubprocessError):
                    continue
            if len(candidates) == 1:
                return candidates[0], "官网海报"
    except (OSError, ValueError):
        pass
    return {}, ""


def main():
    if not DATA_FILE.exists():
        return
    notices = json.loads(DATA_FILE.read_text(encoding="utf-8"))
    today = datetime.now(BEIJING).date()
    retry_before = (today - timedelta(days=3)).isoformat()
    fresh = (today - timedelta(days=30)).isoformat()
    ocr = bool(shutil.which("tesseract"))
    candidates = [
        n for n in notices
        if n.get("date", "") >= fresh and n.get("event_checked", "") <= retry_before
        and not n.get("event_schedule") and LECTURE.search(n.get("title", ""))
        and not NON_EVENT.search(n["title"]) and public_nju_url(n.get("url", ""))
    ]
    candidates.sort(key=lambda n: (n.get("event_checked", ""), -(date.fromisoformat(n["date"]).toordinal())))
    candidates = candidates[:MAX_ARTICLES]
    found = {}
    with ThreadPoolExecutor(max_workers=4) as pool:
        for notice, (schedule, source) in zip(candidates, pool.map(lambda n: enrich_notice(n, ocr), candidates)):
            notice["event_checked"] = today.isoformat()
            if schedule:
                notice["event_schedule"] = {key: {**field, "source": source} for key, field in schedule.items()}
                found[source] = found.get(source, 0) + 1
                print(f"{notice['title']} · {schedule['date']['value']} · {source}")
    if candidates:
        write_json(DATA_FILE, notices)
    print(f"官网讲座安排：检查 {len(candidates)} 条，正文 {found.get('官网正文', 0)} 条，海报 {found.get('官网海报', 0)} 条。")


if __name__ == "__main__":
    main()
