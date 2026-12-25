// 中控 /dashboard 与 复盘 /review：数据来自采集数据的 AI 每天写进 stats/ 的文件（服务端 server/stats.ts 汇总进 data.stats）
import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { Snapshot, StatItem, DeliveryDoc, ProjectDoc } from "../shared/schema";
import { api, enc, useAction } from "./workflow-ui";
import "./review.css";

export const platformName: Record<string, string> = { douyin: "抖音", xiaohongshu: "小红书" };
const stepNames = ["粗剪", "分镜", "样片", "制作", "声音", "质检", "交付"];
const openings = ["先给结果", "先抛问题"];
const DAY = 86400000;
const today = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const addDays = (date: string, n: number) =>
  new Date(Date.parse(date + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DAY);
const md = (date: string) => date.slice(5).replace("-", "-");
const has = (n?: number | null): n is number => typeof n === "number" && Number.isFinite(n);
const pct = (n?: number | null) => (has(n) ? (n < 1 && n > 0 ? n.toFixed(2) : n.toFixed(1)) + "%" : "—");
const int = (n?: number | null) => (has(n) ? Math.round(n).toLocaleString("zh-CN") : "—");
const secs = (n?: number | null) => (has(n) ? (n >= 10 ? Math.round(n) : n.toFixed(1)) + " 秒" : "—");
function median(list: (number | null | undefined)[]) {
  const v = list.filter(has).sort((a, b) => a - b);
  if (!v.length) return undefined;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
const FEW = 1000;
// 从标题里读「第 N 期」（支持 第4期 / 第四期 / 第十二期），读不到返回 undefined
const cnDigit: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function episodeNo(title: string) {
  const m = title.match(/第\s*([0-9]+|[零一二两三四五六七八九十百]+)\s*期/);
  if (!m) return undefined;
  if (/^[0-9]+$/.test(m[1])) return Number(m[1]);
  let n = 0,
    cur = 0;
  for (const ch of m[1]) {
    if (ch === "百" || ch === "十") {
      n += (cur || 1) * (ch === "百" ? 100 : 10);
      cur = 0;
    } else cur = cnDigit[ch] ?? 0;
  }
  return n + cur;
}
// 平均播放占比：平台没给时用 平均观看秒数 ÷ 视频时长 补算
const ratioOf = (it: StatItem) =>
  has(it.avgPlayRatio)
    ? it.avgPlayRatio
    : has(it.avgPlaySec) && has(it.durationSec) && it.durationSec > 0
      ? Math.min(100, (it.avgPlaySec / it.durationSec) * 100)
      : undefined;
const fieldName: Record<string, string> = {
  exposures: "曝光数",
  plays: "播放",
  completionRate: "完播率",
  bounce2s: "2 秒跳出",
  finish5s: "5 秒完播",
  coverCtr: "封面点击率",
  avgPlayRatio: "平均播放占比",
  avgPlaySec: "平均播放时长",
  newFollowers: "涨粉",
  durationSec: "视频时长",
}; // 播放不到这个数，比例只作参考
const publicUrl = (p: string, it: StatItem) =>
  p === "douyin"
    ? "https://www.douyin.com/video/" + it.id
    : it.url && /^https?:\/\/www\.xiaohongshu\.com\//.test(it.url)
      ? it.url
      : "https://www.xiaohongshu.com/explore/" + it.id;

// ---------- 把采集到的作品数据对到每一期（按发布记录里的链接包含作品 ID） ----------
type Episode = {
  d: DeliveryDoc;
  project?: ProjectDoc;
  items: Record<string, StatItem | undefined>;
  gone: Record<string, StatItem[]>; // 这期在该平台删掉的旧版（只留涨粉）
  date?: string; // 最早一次发布
};
export function useEpisodes(data: Snapshot) {
  const plats = data.stats.platforms;
  const used = new Set<string>();
  // 删掉的作品不参与对期数、不进表格和图表
  const live = (s: (typeof plats)[string]) => s.items.filter((it) => !it.deleted);
  const found = data.deliveries.map(() => ({}) as Episode["items"]);
  // 1) 发布记录里的链接包含作品 ID
  data.deliveries.forEach((d, i) => {
    for (const [p, s] of Object.entries(plats)) {
      const hit = live(s).find((it) => d.publishes.some((x) => x.url && x.url.includes(it.id)));
      if (hit) {
        found[i][p] = hit;
        used.add(p + "/" + hit.id);
      }
    }
  });
  // 2) 没填链接：同一平台、发布日期相差不超过 1 天、只有一条对得上
  data.deliveries.forEach((d, i) => {
    for (const [p, s] of Object.entries(plats)) {
      if (found[i][p]) continue;
      for (const x of d.publishes.filter((x) => !x.url && x.platform === platformName[p])) {
        const near = live(s).filter(
          (it) => !used.has(p + "/" + it.id) && it.publishedAt && Math.abs(daysBetween(x.date, it.publishedAt.slice(0, 10))) <= 1,
        );
        if (near.length === 1) {
          found[i][p] = near[0];
          used.add(p + "/" + near[0].id);
          break;
        }
      }
    }
  });
  const episodes: Episode[] = data.deliveries.map((d, i) => {
    const items = found[i];
    const dates = [
      ...d.publishes.map((x) => x.date),
      ...Object.values(items).map((it) => it?.publishedAt?.slice(0, 10) || ""),
    ].filter(Boolean);
    const gone: Episode["gone"] = {};
    for (const [p, s] of Object.entries(plats)) {
      const list = s.items.filter(
        (it) =>
          it.deleted &&
          d.publishes.some(
            (x) =>
              (x.url && x.url.includes(it.id)) ||
              (!x.url && x.platform === platformName[p] && !!it.publishedAt && Math.abs(daysBetween(x.date, it.publishedAt.slice(0, 10))) <= 1),
          ),
      );
      if (list.length) gone[p] = list;
    }
    return {
      d,
      project: d.source === "project" ? data.projects.find((p) => p.slug === d.id) : undefined,
      items,
      gone,
      date: dates.sort()[0],
    };
  });
  const unmatched: Record<string, StatItem[]> = {};
  for (const [p, s] of Object.entries(plats))
    // 没对上期数、最近一次采集里也没有的（那期在工作台删了、平台上也删了）不再列出来
    unmatched[p] = live(s).filter((it) => !used.has(p + "/" + it.id) && !it.stale);
  return { episodes, unmatched };
}
const projectOpening = (p?: ProjectDoc) => (p?.sources as { opening?: string } | undefined)?.opening;
const styleName = (data: Snapshot, p?: ProjectDoc) =>
  data.styles.find((s) => s.id === p?.sources.styleId)?.name;
const shortStyle = (name?: string) => (name ? name.split(" · ")[0] : undefined);

function Spark({ points, color = "var(--blue)" }: { points: { date: string; v: number }[]; color?: string }) {
  if (points.length < 2) return null;
  const w = 600,
    h = 70,
    max = Math.max(...points.map((p) => p.v)),
    min = Math.min(...points.map((p) => p.v)),
    span = max - min || 1;
  const xy = points.map((p, i) => [(i / (points.length - 1)) * (w - 16) + 8, h - 10 - ((p.v - min) / span) * (h - 24)]);
  return (
    <svg className="spark" viewBox={"0 0 " + w + " " + h} preserveAspectRatio="none">
      <polyline points={xy.map((p) => p.join(",")).join(" ")} fill="none" stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      {xy.map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r="3" fill={color} />
      ))}
    </svg>
  );
}

// ================= 中控 =================
export function Dashboard({ data }: { data: Snapshot }) {
  const { episodes, unmatched } = useEpisodes(data);
  const { settings, platforms, handoffs } = data.stats;
  const { message, busy, act } = useAction();
  const now = today();
  // 当前推进：交付还没做完、最近动过的那期
  const current = [...data.projects]
    .filter((p) => p.stages[6].status !== "done")
    .sort((a, b) => (data.projectTimes[b.slug] || 0) - (data.projectTimes[a.slug] || 0))[0];
  // 更新频率：按期算
  const dates = episodes.map((e) => e.date).filter((d): d is string => !!d).sort();
  const start = addDays(now, -29);
  const recent = dates.filter((d) => d >= start && d <= now);
  const goal = Math.ceil(30 / settings.goalDays);
  const gaps = dates.slice(1).map((d, i) => daysBetween(dates[i], d));
  const last = dates[dates.length - 1];
  const since = last ? daysBetween(last, now) : undefined;
  const next = last ? addDays(last, settings.goalDays) : now;
  const nextText = next <= now ? (next === now ? "今天" : "已超 " + daysBetween(next, now) + " 天") : next === addDays(now, 1) ? "明天" : md(next);
  const unlinked = Object.values(unmatched).reduce((n, l) => n + l.length, 0);
  const fans = Object.entries(platforms).map(([p, s]) => {
    const f = s.followers;
    const n = f[f.length - 1]?.n;
    const prev = f[f.length - 2]?.n;
    const won = s.items
      .filter((it) => (it.publishedAt || "") >= start)
      .reduce((sum, it) => sum + (has(it.newFollowers) ? it.newFollowers : 0), 0);
    return { p, n, delta: has(n) && has(prev) ? n - prev : undefined, won, series: f.map((x) => ({ date: x.date, v: x.n })) };
  });
  const total = fans.reduce((s, f) => s + (f.n || 0), 0);
  // 两个平台合计的粉丝曲线（某天没采到就沿用前一天）
  const allDates = [...new Set(fans.flatMap((f) => f.series.map((x) => x.date)))].sort();
  const totalSeries = allDates.map((date) => ({
    date,
    v: fans.reduce((s, f) => s + ([...f.series].reverse().find((x) => x.date <= date)?.v || 0), 0),
  }));
  const shown = [...episodes].filter((e) => e.date).sort((a, b) => (b.date || "").localeCompare(a.date || "")).slice(0, 4);
  return (
    <main className="dash">
      <header className="reviewHead">
        <div>
          <h1 className="pageTitle">中控</h1>
          <small className="muted">
            {now.replace(/^(\d+)-(\d+)-(\d+)$/, (_, y, m, d) => y + " 年 " + Number(m) + " 月 " + Number(d) + " 日")}
            {Object.values(platforms)[0]?.last && " · 数据最近一次采集 " + fmtTime(Object.values(platforms)[0].last!.collectedAt)}
          </small>
        </div>
        <label className="keepSel">
          目标
          <select
            value={settings.goalDays}
            disabled={busy}
            onChange={(e) => void act(() => api("/stats/settings", { goalDays: Number(e.target.value) }, "PUT"))}
          >
            {[1, 2, 3, 4, 5, 7].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? "每天一更" : n === 7 ? "每周一更" : "每 " + n + " 天一更"}
              </option>
            ))}
          </select>
        </label>
      </header>
      {message && <p role="alert">{message}</p>}
      {!data.setup.done && <SetupHint />}
      <div className="dashGrid">
        <div className="dashCol">
          <section className="panel rcard cur">
            <div className="ct">
              <h2>当前推进</h2>
              <span>一次推进一期</span>
            </div>
            {current ? <Current data={data} p={current} handoff={handoffs[current.slug]} /> : <p className="muted">现在没有在做的项目。点右上角「新建项目」开始下一期。</p>}
          </section>
          <section className="panel rcard">
            <div className="ct">
              <h2>粉丝</h2>
              <span>AI 每天采集{totalSeries.length < 2 ? " · 满 2 天后显示每日涨跌和曲线" : ""}</span>
            </div>
            {fans.length ? (
              <>
                <div className="fans">
                  <div>
                    <small>{fans.length > 1 ? "两个平台合计" : "粉丝"}</small>
                    <b>{int(total)}</b>
                    <span>{allDates[0] ? "从 " + md(allDates[0]) + " 开始记录" : ""}</span>
                  </div>
                  {fans.map((f) => (
                    <div key={f.p}>
                      <small>{platformName[f.p] || f.p}</small>
                      <b>
                        {int(f.n)}
                        {has(f.delta) && <em className={f.delta >= 0 ? "up" : "down"}>{(f.delta >= 0 ? "+" : "") + f.delta}</em>}
                      </b>
                      <span>作品带来 {f.won >= 0 ? "+" + f.won : f.won}（近 30 天）</span>
                    </div>
                  ))}
                </div>
                {totalSeries.length >= 2 ? <Spark points={totalSeries} color="var(--green)" /> : <div className="sparkEmpty">数据积累中</div>}
              </>
            ) : (
              <NoData />
            )}
          </section>
        </div>
        <div className="dashCol">
          <section className="panel rcard">
            <div className="ct">
              <h2>更新频率</h2>
              <span>按期数算，一期发多个平台算一次</span>
            </div>
            <div className="big">
              {recent.length}
              <small>/ {goal} 期 · 近 30 天</small>
            </div>
            <div className="prog">
              <b style={{ width: Math.min(100, (recent.length / goal) * 100) + "%" }} />
            </div>
            <small className="muted">
              目标{settings.goalDays === 1 ? "每天一更" : "每 " + settings.goalDays + " 天一更"}，30 天应发 {goal} 期
              {recent.length < goal ? "，还差 " + (goal - recent.length) + " 期" : "，已达标"}
            </small>
            <div className="cal">
              {Array.from({ length: 30 }, (_, i) => {
                const d = addDays(start, i);
                return <i key={d} title={d} className={(recent.includes(d) ? "p " : "") + (d === now ? "t" : "")} />;
              })}
            </div>
            <div className="legend">
              <span>
                <i className="lp" />
                发布日
              </span>
              <span>
                <i className="lt" />
                今天
              </span>
              <span>
                {md(start)} → {md(now)}
              </span>
            </div>
            <div className="mini">
              <div>
                <small>平均间隔</small>
                <b>{gaps.length ? (gaps.reduce((a, b) => a + b, 0) / gaps.length).toFixed(1) + " 天" : "—"}</b>
              </div>
              <div>
                <small>距上次发布</small>
                <b>{has(since) ? since + " 天" : "—"}</b>
              </div>
              <div>
                <small>按目标下次</small>
                <b className={next <= now ? "late" : "next"}>{nextText}</b>
              </div>
            </div>
            {unlinked > 0 && (
              <p className="hint">
                有 {unlinked} 条作品还没对到期数，没算进来。<Link to="/review">去复盘关联 ›</Link>
              </p>
            )}
          </section>
          <section className="panel rcard">
            <div className="ct">
              <h2>最近发布</h2>
              <Link to="/review">去复盘 ›</Link>
            </div>
            {shown.length ? (
              <div className="pubs">
                <div className="pub h">
                  <span />
                  <span>播放</span>
                  <span>2 秒跳出</span>
                  <span>5 秒完播</span>
                </div>
                {shown.map((e) => {
                  const it = e.items.douyin || Object.values(e.items).find(Boolean);
                  const plats = Object.keys(e.items).filter((p) => e.items[p]);
                  return (
                    <div className="pub" key={e.d.source + e.d.id}>
                      <span className="tt">
                        {e.d.title}
                        <small>
                          {e.date && md(e.date)}
                          {plats.length ? " · " + plats.map((p) => platformName[p]).join(" / ") : " · 还没对到数据"}
                        </small>
                      </span>
                      <span>{int(it?.plays)}</span>
                      <span className="red">{pct(it?.bounce2s)}</span>
                      <span className="blue">{pct(it?.finish5s)}</span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="muted">还没有发布记录。发布后在「发布」页加一条发布记录。</p>
            )}
          </section>
          <Collection data={data} />
        </div>
      </div>
    </main>
  );
}
const fmtTime = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0") + " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
};
function NoData() {
  return (
    <p className="muted">
      还没有数据。去<Link to="/review">复盘页</Link>复制「采集提示词」，发给能操作浏览器的 AI，它把数据写进工作台后，这里会自动出现。
    </p>
  );
}
// 复制采集提示词：把 {{工作区}} 换成本机的实际路径
function CopyPrompt({ data }: { data: Snapshot }) {
  const { message, setMessage, busy, act } = useAction();
  const text = data.guides.collect.replaceAll("{{工作区}}", data.workspace);
  return (
    <>
      <button
        disabled={busy || !text.trim()}
        title="存在 guides/数据采集提示词.md，可以自己改"
        onClick={() =>
          void act(async () => {
            await navigator.clipboard.writeText(text);
            setMessage("已复制，发给能操作浏览器的 AI");
          })
        }
      >
        复制采集提示词
      </button>
      {message && <small role="status">{message}</small>}
    </>
  );
}
// 第一次使用：提醒填剪辑设定问卷
function SetupHint() {
  const navigate = useNavigate();
  const { message, busy, act } = useAction();
  return (
    <section className="panel rcard setupHint">
      <div>
        <h2>先填一份剪辑设定</h2>
        <p className="muted">AI 怎么分工、画面有什么固定要求，都由你定。填好后跟 AI 说「按问卷生成我的剪辑设定」。</p>
        {message && <p role="alert">{message}</p>}
      </div>
      <div className="actions">
        <button disabled={busy} onClick={() => void act(() => api("/setup/skip", {}))}>
          先用默认设置
        </button>
        <button className="primary" onClick={() => navigate("/projects?guide=survey")}>
          去填写
        </button>
      </div>
    </section>
  );
}
function Collection({ data }: { data: Snapshot }) {
  const entries = Object.entries(data.stats.platforms);
  const now = today();
  return (
    <section className="panel rcard">
      <div className="ct">
        <h2>数据采集</h2>
        <span>AI 每天写入 · 保留 {data.stats.settings.keepDays} 天</span>
      </div>
      {entries.length ? (
        entries.map(([p, s]) => {
          const stale = s.last ? daysBetween(s.last.date, now) >= 2 : true;
          const cls = !s.last || s.last.status === "failed" || stale ? "bad" : s.last.status === "partial" ? "warn" : "ok";
          const text = !s.last
            ? "没有数据"
            : stale
              ? "超过 " + daysBetween(s.last.date, now) + " 天没采到"
              : s.last.status === "failed"
                ? "采集失败" + (s.last.error ? "：" + s.last.error : "")
                : s.last.status === "partial"
                  ? "部分指标没有"
                  : "正常";
          return (
            <div className="src" key={p} title={s.last?.error}>
              <span>
                <i className={"dot " + cls} />
                {platformName[p] || p} · {text}
              </span>
              <span>{s.last ? fmtTime(s.last.collectedAt) : ""}</span>
            </div>
          );
        })
      ) : (
        <NoData />
      )}
      {data.stats.warnings.map((w) => (
        <p role="alert" key={w}>
          {w}
        </p>
      ))}
    </section>
  );
}
function Current({ data, p, handoff }: { data: Snapshot; p: ProjectDoc; handoff?: string }) {
  const { message, act } = useAction();
  const idx = p.stages.findIndex((s) => s.status !== "done");
  const st = p.stages[idx];
  const running = data.tasks.find((t) => t.status === "running" && t.target?.projectSlug === p.slug);
  const waiting = p.stages.map((s, i) => (s.status === "review" ? stepNames[i] : "")).filter(Boolean);
  const label = stepNames[idx] || "交付";
  const now = running
    ? running.claimedBy + " 在做「" + (stepNames[(running.target?.stage || idx + 1) - 1] || label) + "」"
    : st?.status === "review"
      ? "「" + label + "」做好了，等你在项目页确认"
      : st?.status === "doing"
        ? "「" + label + "」进行中，叫 AI 接着做就行"
        : "下一步是「" + label + "」";
  const qaBy = data.setup.roles.qa || "AI";
  const nextSteps = [
    "你确认删减清单 → AI 剪粗剪 → 导入最终 SRT（或让 AI 出字幕）",
    "AI 先跟你对思路（含 2 个开场方案）→ 做分镜 → 出样片",
    "你看样片、确认 → AI 做制作和声音",
    "制作和声音做完 → 出 720p 整片预览 → 叫 " + qaBy + " 质检",
    "声音做完 → 出 720p 整片预览 → 叫 " + qaBy + " 质检",
    "你看质检报告、确认 → 出高清成片，封面按你的要求",
    "出高清成片，封面按你的要求 → 发布后在「发布」页加发布记录",
  ];
  const pip = data.presets.find((x) => x.id === p.sources.pip) || data.presets.find((x) => x.kind === "人像小窗" && x.isDefault);
  return (
    <>
      <div className="curName">{p.title}</div>
      <div className="chips">
        {styleName(data, p) && <span className="tag">风格 · {shortStyle(styleName(data, p))}</span>}
        <span className={"tag" + (projectOpening(p) ? " o" : "")}>开场 · {projectOpening(p) || "还没定"}</span>
        {pip && <span className="tag">小窗 · {pip.name.split(" · ")[0]}</span>}
      </div>
      <div className="steps">
        {p.stages.map((s, i) => (
          <div key={i} className={"st " + (s.status === "done" ? "done" : i === idx ? (s.status === "review" ? "review" : "doing") : "")}>
            {s.status === "done" ? "✓ " : ""}
            {stepNames[i]}
            {i === idx && s.status === "review" ? " · 等你" : i === idx && s.status === "doing" ? "中" : ""}
          </div>
        ))}
      </div>
      <div className="groups">
        <span>粗剪</span>
        <span>精剪</span>
        <span>交付</span>
      </div>
      <dl className="rows">
        <dt>现在</dt>
        <dd>{now}</dd>
        <dt>下一步</dt>
        <dd>{nextSteps[idx] || "已全部完成"}</dd>
        <dt>等你处理</dt>
        <dd className={waiting.length ? "warnText" : "okText"}>{waiting.length ? waiting.join("、") : "没有"}</dd>
        <dt>最近交接</dt>
        <dd className="muted">{handoff || "还没有交接记录"}</dd>
      </dl>
      <div className="acts">
        <Link className="btnLink primary" to={"/projects/" + enc(p.slug)}>
          打开项目
        </Link>
        {p.folder && <button onClick={() => void act(() => api("/projects/" + enc(p.slug) + "/open-folder", {}))}>打开素材文件夹</button>}
        {message && <small role="alert">{message}</small>}
      </div>
    </>
  );
}

// ================= 复盘 =================
type Row = { key: string; e?: Episode; it?: StatItem; project?: ProjectDoc; title: string; sub: string };
export function Review({ data }: { data: Snapshot }) {
  const { episodes, unmatched } = useEpisodes(data);
  const plats = Object.keys(data.stats.platforms);
  const [plat, setPlat] = useState(plats.includes("douyin") ? "douyin" : plats[0] || "douyin");
  const [selected, select] = useState("");
  const [editing, setEditing] = useState(""); // 正在原地改名的那一行
  const [draft, setDraft] = useState("");
  const { message, busy, act } = useAction();
  const s = data.stats.platforms[plat];
  const now = today();
  const start = addDays(now, -29);
  const rows: Row[] = [
    ...episodes
      .filter((e) => e.items[plat])
      .map((e) => ({
        key: "e:" + e.d.source + e.d.id,
        e,
        it: e.items[plat],
        project: e.project,
        title: e.d.title,
        sub: (e.items[plat]?.title || "") + (e.items[plat]?.publishedAt ? " · " + md(e.items[plat]!.publishedAt!.slice(0, 10)) : ""),
      })),
    ...(unmatched[plat] || []).map((it) => ({
      key: "i:" + it.id,
      it,
      title: it.title || it.id,
      sub: (it.publishedAt ? md(it.publishedAt.slice(0, 10)) + " · " : "") + "还没对到期数",
    })),
  ].sort((a: Row, b: Row) => {
    if (!a.e !== !b.e) return a.e ? 1 : -1;
    const na = episodeNo(a.title),
      nb = episodeNo(b.title);
    if (na !== undefined && nb !== undefined && na !== nb) return nb - na;
    if ((na === undefined) !== (nb === undefined)) return na === undefined ? 1 : -1;
    return (b.it?.publishedAt || "").localeCompare(a.it?.publishedAt || "");
  });
  const doing = data.projects.filter((p) => p.stages[6].status !== "done");
  const all = s?.items || [];
  const items = rows.flatMap((r) => (r.it ? [r.it] : []));
  const recent = items.filter((it) => (it.publishedAt || "") >= start);
  const recentAll = all.filter((it) => (it.publishedAt || "") >= start); // 涨粉连删掉的作品一起算
  const goneOnly = episodes.filter((e) => !e.items[plat] && e.gone[plat]?.length);
  const cur = rows.find((r) => r.key === selected) || rows[0];
  const fan = s?.followers[s.followers.length - 1]?.n;
  const fanPrev = s?.followers[s.followers.length - 2]?.n;
  const bMed = median(rows.map((r) => r.it?.bounce2s));
  const fMed = median(rows.map((r) => r.it?.finish5s));
  // 改名：项目改 project.json 的标题，外部导入的改成品自己的标题
  function rename(d: DeliveryDoc, old: string, next: string) {
    setEditing("");
    const title = next.trim();
    if (!title || title === old) return;
    void act(() =>
      d.source === "project"
        ? api("/projects/" + enc(d.id) + "/title", { title })
        : api("/deliveries/import/" + enc(d.id), { title }, "PATCH"),
    );
  }
  // 关联：在那期的发布记录里加一条（平台、日期、公开链接）
  const linkable = data.deliveries.filter((d) => !episodes.find((e) => e.d === d)?.items[plat]);
  function link(it: StatItem, key: string) {
    const d = data.deliveries.find((x) => x.source + "/" + x.id === key);
    if (!d) return;
    void act(() =>
      api(
        "/deliveries/" + d.source + "/" + enc(d.id),
        {
          publishes: [
            ...d.publishes,
            { platform: platformName[plat] || plat, date: (it.publishedAt || now).slice(0, 10), url: publicUrl(plat, it) },
          ],
        },
        "PATCH",
      ),
    );
  }
  return (
    <main className="reviewPage">
      <header className="reviewHead">
        <div>
          <h1 className="pageTitle">复盘</h1>
          <small className="muted">
            数据由 AI 每天采集
            {Object.entries(data.stats.platforms).map(([p, x]) => (
              <span key={p}>
                {" · " + (platformName[p] || p) + " "}
                <span className={x.last?.status === "ok" ? "okText" : "warnText"}>●</span>
                {x.last ? " " + fmtTime(x.last.collectedAt) : " 没有数据"}
              </span>
            ))}
          </small>
        </div>
        <div className="headr">
          <CopyPrompt data={data} />
          <div className="seg">
            {["douyin", "xiaohongshu"].map((p) => (
              <button key={p} className={p === plat ? "on" : ""} onClick={() => (setPlat(p), select(""))}>
                {platformName[p]}
              </button>
            ))}
          </div>
          <label className="keepSel">
            每日数据保留
            <select
              value={data.stats.settings.keepDays}
              disabled={busy}
              onChange={(e) => void act(() => api("/stats/settings", { keepDays: Number(e.target.value) }, "PUT"))}
            >
              {[30, 60, 90].map((n) => (
                <option key={n} value={n}>
                  {n} 天
                </option>
              ))}
            </select>
          </label>
        </div>
      </header>
      {message && <p role="alert">{message}</p>}
      {!s ? (
        <section className="panel rcard">
          <NoData />
        </section>
      ) : (
        <>
          <div className="kpis">
            <Kpi l="粉丝" v={int(fan)} n={has(fan) && has(fanPrev) ? "比前一天 " + (fan - fanPrev >= 0 ? "+" : "") + (fan - fanPrev) : "数据满 2 天后显示涨跌"} />
            <Kpi
              l={"近 30 天" + (plat === "xiaohongshu" ? "观看" : "播放") + "（" + recent.length + " 条）"}
              v={int(recent.reduce((a, it) => a + (has(it.plays) ? it.plays : 0), 0))}
              n={"单条中位 " + int(median(recent.map((it) => it.plays)))}
            />
            <Kpi l="2 秒跳出（中位）" v={pct(bMed)} c="red" n={has(bMed) ? "约 " + Math.round(bMed) + "% 的人前 2 秒就划走" : "没有数据"} />
            <Kpi l="5 秒完播（中位）" v={pct(fMed)} c="blue" n="越高说明开场越留人" />
            <Kpi l="平均播放时长（中位）" v={secs(median(items.map((it) => it.avgPlaySec)))} n={"占全片 " + pct(median(items.map(ratioOf)))} />
            <Kpi l="作品带来涨粉（近 30 天）" v={"+" + recentAll.reduce((a, it) => a + (has(it.newFollowers) ? it.newFollowers : 0), 0)} c="green" n={recentAll.length + " 条合计" + (recentAll.length > recent.length ? "（含已删除的）" : "")} />
          </div>
          <div className="reviewGrid">
            <div>
              <section className="panel rcard">
                <div className="ct">
                  <h2>每期复盘</h2>
                  <span>按「发布」页的发布记录对到每一期 · 点一行看右侧详情</span>
                </div>
                <table className="rtable">
                  <thead>
                    <tr>
                      <th>期数</th>
                      <th>开场方案</th>
                      <th>风格</th>
                      <th className="r">{plat === "xiaohongshu" ? "观看" : "播放"}</th>
                      <th>2 秒跳出</th>
                      <th>5 秒完播</th>
                      <th className="r">完播率</th>
                      <th className="r">封面点击</th>
                      <th className="r">均播</th>
                      <th className="r">涨粉</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const it = r.it!;
                      const few = has(it.plays) && it.plays < FEW;
                      return (
                        <tr key={r.key} className={r === cur ? "sel" : ""} onClick={() => select(r.key)}>
                          <td className="ep">
                            {editing === r.key && r.e ? (
                              <input
                                className="renameInput"
                                autoFocus
                                value={draft}
                                aria-label="这一期的名字"
                                onClick={(ev) => ev.stopPropagation()}
                                onFocus={(ev) => ev.currentTarget.select()}
                                onChange={(ev) => setDraft(ev.target.value)}
                                onBlur={() => rename(r.e!.d, r.title, draft)}
                                onKeyDown={(ev) => {
                                  if (ev.key === "Enter") ev.currentTarget.blur();
                                  if (ev.key === "Escape") setEditing("");
                                }}
                              />
                            ) : (
                              <>
                                {r.title}
                                {r.e && (
                                  <button
                                    className="rename"
                                    title="改这一期的名字（不影响数据对应）"
                                    aria-label="改名"
                                    disabled={busy}
                                    onClick={(ev) => {
                                      ev.stopPropagation();
                                      setDraft(r.title);
                                      setEditing(r.key);
                                    }}
                                  >
                                    ✎
                                  </button>
                                )}
                              </>
                            )}
                            <small>{r.sub}</small>
                            {!r.e && (
                              <select
                                className="linkSel"
                                value=""
                                disabled={busy}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => link(it, e.target.value)}
                              >
                                <option value="">关联到哪一期…</option>
                                {linkable.map((d) => (
                                  <option key={d.source + d.id} value={d.source + "/" + d.id}>
                                    {d.title}
                                  </option>
                                ))}
                              </select>
                            )}
                          </td>
                          <td>{projectOpening(r.project) ? <span className="tag o">{projectOpening(r.project)}</span> : <span className="muted">—</span>}</td>
                          <td>{styleName(data, r.project) ? <span className="tag">{shortStyle(styleName(data, r.project))}</span> : <span className="muted">—</span>}</td>
                          <td className="r">
                            {int(it.plays)}
                            {few && <span className="tag few">样本少</span>}
                          </td>
                          <td>
                            <Bar v={it.bounce2s} c="red" />
                          </td>
                          <td>
                            <Bar v={it.finish5s} c="blue" />
                          </td>
                          <td className="r">{pct(it.completionRate)}</td>
                          <td className="r" title={it.missing?.coverCtr}>
                            {has(it.coverCtr) ? pct(it.coverCtr) : <span className="muted">没采到</span>}
                          </td>
                          <td className="r">{secs(it.avgPlaySec)}</td>
                          <td className="r">{has(it.newFollowers) ? "+" + it.newFollowers : "—"}</td>
                        </tr>
                      );
                    })}
                    {goneOnly.map((e) => {
                      const g = e.gone[plat];
                      const won = g.reduce((a, it) => a + (has(it.newFollowers) ? it.newFollowers : 0), 0);
                      return (
                        <tr key={"g:" + e.d.source + e.d.id} className="todoRow">
                          <td className="ep">
                            {e.d.title}
                            <small>{platformName[plat]}这一版已删除</small>
                          </td>
                          <td>{projectOpening(e.project) ? <span className="tag o">{projectOpening(e.project)}</span> : <span className="muted">—</span>}</td>
                          <td>{styleName(data, e.project) ? <span className="tag">{shortStyle(styleName(data, e.project))}</span> : <span className="muted">—</span>}</td>
                          <td colSpan={6} className="muted">
                            已删除的作品不显示数据；重发后在「发布」页加一条新的发布记录，下次采集后自动对上
                          </td>
                          <td className="r">{won ? "+" + won : "—"}</td>
                        </tr>
                      );
                    })}
                    {doing.map((p) => (
                      <tr key={"p:" + p.slug} className="todoRow">
                        <td className="ep">
                          {p.title}
                          <small>还没发布</small>
                        </td>
                        <td>{projectOpening(p) ? <span className="tag o">{projectOpening(p)}</span> : <span className="muted">—</span>}</td>
                        <td>{styleName(data, p) ? <span className="tag">{shortStyle(styleName(data, p))}</span> : <span className="muted">—</span>}</td>
                        <td colSpan={7} className="muted">
                          发布后在「发布」页加一条{platformName[plat]}发布记录，下次采集后自动出数据
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
              <Compare rows={rows} bMed={bMed} fMed={fMed} data={data} />
            </div>
            {cur ? <Detail data={data} r={cur} plat={plat} /> : <section className="panel rcard"><p className="muted">{platformName[plat]}还没有作品数据。</p></section>}
          </div>
        </>
      )}
    </main>
  );
}
function Kpi({ l, v, n, c }: { l: string; v: string; n: string; c?: string }) {
  return (
    <div className="panel kpi">
      <small>{l}</small>
      <b className={c}>{v}</b>
      <span>{n}</span>
    </div>
  );
}
function Bar({ v, c }: { v?: number | null; c: string }) {
  return (
    <div className="bar">
      <i>
        <b className={c} style={{ width: (has(v) ? Math.min(100, v) : 0) + "%" }} />
      </i>
      {pct(v)}
    </div>
  );
}
function Compare({ rows, bMed, fMed, data }: { rows: Row[]; bMed?: number; fMed?: number; data: Snapshot }) {
  const list = [...rows].reverse().filter((r) => has(r.it?.bounce2s) || has(r.it?.finish5s));
  if (!list.length) return null;
  const top = Math.max(60, ...list.flatMap((r) => [r.it?.bounce2s || 0, r.it?.finish5s || 0])) * 1.1;
  const H = 150,
    W = 1000,
    left = 40,
    step = (W - left) / list.length,
    bw = Math.min(56, step / 3);
  const y = (v: number) => 10 + H - (v / top) * H;
  return (
    <section className="panel rcard compare">
      <div className="ct">
        <h2>开场留人对比</h2>
        <div className="legend">
          <span>
            <i className="lr" />2 秒跳出（越低越好）
          </span>
          <span>
            <i className="lb" />5 秒完播（越高越好）
          </span>
          <span>
            <i className="lm" />
            中位线
          </span>
        </div>
      </div>
      <svg viewBox={"0 0 " + W + " " + (H + 46)} className="cmp">
        {[0, 20, 40, 60].filter((v) => v <= top).map((v) => (
          <g key={v}>
            <line x1={left} x2={W} y1={y(v)} y2={y(v)} stroke="var(--border)" />
            <text x="0" y={y(v) + 4} className="ax">
              {v}%
            </text>
          </g>
        ))}
        {has(bMed) && <line x1={left} x2={W} y1={y(bMed)} y2={y(bMed)} stroke="var(--red)" strokeDasharray="5 5" opacity=".5" />}
        {has(fMed) && <line x1={left} x2={W} y1={y(fMed)} y2={y(fMed)} stroke="var(--blue)" strokeDasharray="5 5" opacity=".5" />}
        {list.map((r, i) => {
          const cx = left + step * i + step / 2;
          const b = r.it?.bounce2s,
            f = r.it?.finish5s;
          const op = projectOpening(r.project);
          return (
            <g key={r.key}>
              {has(b) && (
                <>
                  <rect x={cx - bw - 4} y={y(b)} width={bw} height={y(0) - y(b)} rx="6" fill="var(--red)" opacity=".85" />
                  <text x={cx - bw / 2 - 4} y={y(b) - 6} className="val">
                    {pct(b)}
                  </text>
                </>
              )}
              {has(f) && (
                <>
                  <rect x={cx + 4} y={y(f)} width={bw} height={y(0) - y(f)} rx="6" fill="var(--blue)" />
                  <text x={cx + bw / 2 + 4} y={y(f) - 6} className="val">
                    {pct(f)}
                  </text>
                </>
              )}
              <text x={cx} y={H + 34} className="lab">
                {(r.title.length > 14 ? r.title.slice(0, 14) + "…" : r.title) + " · " + (op || (r.project || r.e ? "开场未记录" : "未关联"))}
              </text>
            </g>
          );
        })}
      </svg>
      {!data.projects.some((p) => projectOpening(p)) && (
        <p className="hint">每期精剪对思路时选定的开场方案会记在项目里，几期下来就能看出哪种开场更留人。</p>
      )}
    </section>
  );
}
function Detail({ data, r, plat }: { data: Snapshot; r: Row; plat: string }) {
  const it = r.it!;
  const { message, busy, act } = useAction();
  const op = projectOpening(r.project);
  const stay2 = has(it.bounce2s) ? 100 - it.bounce2s : undefined;
  const funnel: [string, number | undefined, string][] = [
    ["开始播放", 100, "100 人"],
    ["看过 2 秒", stay2, has(stay2) ? Math.round(stay2) + " 人" : "—"],
    ["看过 5 秒", it.finish5s ?? undefined, has(it.finish5s) ? Math.round(it.finish5s) + " 人" : "—"],
    ["平均看到", ratioOf(it), secs(it.avgPlaySec)],
    ["看完", it.completionRate ?? undefined, has(it.completionRate) ? (it.completionRate < 1 ? it.completionRate.toFixed(1) : Math.round(it.completionRate)) + " 人" : "—"],
  ];
  const few = has(it.plays) && it.plays < FEW;
  const dur = has(it.durationSec) ? Math.floor(it.durationSec / 60) + ":" + String(Math.round(it.durationSec % 60)).padStart(2, "0") : "";
  return (
    <section className="panel rcard det">
      <div className="detT">{r.title}</div>
      <div className="detM">
        {platformName[plat]}
        {it.publishedAt && " · " + md(it.publishedAt.slice(0, 10)) + " 发布"}
        {dur && " · 时长 " + dur} · 数据截至 {fmtTime(it.collectedAt)}
      </div>
      <div className="ct">
        <h3>观众流失</h3>
        <span>每 100 个开始看的人</span>
      </div>
      <div className="fun">
        {funnel.map(([l, v, t]) => (
          <div className="fr" key={l}>
            <span>{l}</span>
            <span className="tr">
              <b style={{ width: (has(v) ? Math.max(0.6, Math.min(100, v)) : 0) + "%" }} />
            </span>
            <span className="vv">{t}</span>
          </div>
        ))}
      </div>
      <div className="ct">
        <h3>每天的{plat === "xiaohongshu" ? "观看" : "播放"}</h3>
        <span>{(it.series?.length || 0) < 2 ? "满 2 天后显示曲线" : "累计数"}</span>
      </div>
      {(it.series?.length || 0) >= 2 ? (
        <Spark points={it.series!.map((x) => ({ date: x.date, v: x.plays }))} />
      ) : (
        <div className="sparkEmpty">{it.series?.[0] ? md(it.series[0].date) + " · " + int(it.series[0].plays) : "数据积累中"}</div>
      )}
      <dl className="rows used">
        <dt>开场</dt>
        <dd>
          {r.project ? (
            <select
              value={op && !openings.includes(op) ? "__other" : op || ""}
              disabled={busy}
              onChange={(e) => {
                const v = e.target.value === "__other" ? prompt("这期的开场方案叫什么？（一句话）", op || "") : e.target.value;
                if (v === null) return;
                void act(() => api("/projects/" + enc(r.project!.slug) + "/opening", { opening: v }));
              }}
            >
              <option value="">未记录</option>
              {openings.map((o) => (
                <option key={o}>{o}</option>
              ))}
              <option value="__other">{op && !openings.includes(op) ? op : "其他…"}</option>
            </select>
          ) : (
            <span className="muted">先在左边关联到期数</span>
          )}
        </dd>
        <dt>风格</dt>
        <dd>{styleName(data, r.project) || "—"}</dd>
        {r.project && (
          <>
            <dt>项目</dt>
            <dd>
              <Link to={"/projects/" + enc(r.project.slug)}>打开项目 ›</Link>
            </dd>
          </>
        )}
        <dt>互动</dt>
        <dd>
          赞 {int(it.likes)} · 评 {int(it.comments)} · 转 {int(it.shares)} · 藏 {int(it.favorites)}
          {has(it.exposures) && " · 曝光 " + int(it.exposures)}
        </dd>
      </dl>
      {message && <p role="alert">{message}</p>}
      {Object.keys(it.missing || {}).length > 0 && (
        (() => {
          const lack = Object.entries(it.missing!)
            .filter(([k]) => !(k === "avgPlayRatio" && has(ratioOf(it))))
            .map(([k, v]) => (fieldName[k] || k) + "（" + v + "）");
          const calc = !has(it.avgPlayRatio) && has(ratioOf(it));
          return (
            <p className="muted small">
              {lack.length > 0 && "平台没提供：" + lack.join("；") + (calc ? "。" : "")}
              {calc && "平均播放占比由平均观看秒数 ÷ 视频时长算出"}
            </p>
          );
        })()
      )}
      {r.e?.gone[plat]?.map((g) => (
        <p className="muted small" key={g.id}>
          之前发过一版，已删除（{g.publishedAt ? md(g.publishedAt.slice(0, 10)) + " 发布，" : ""}带来涨粉 {has(g.newFollowers) ? "+" + g.newFollowers : "—"}），数据不计入复盘。
        </p>
      ))}
      {few && <div className="note">播放不到 {FEW} 的作品，比例数据只作参考（比如封面点击 0% / 100%），不拿来下结论。</div>}
    </section>
  );
}
