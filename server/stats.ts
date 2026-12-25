// 中控 / 复盘：读采集数据的 AI 每天写进 stats/<平台>/<日期>.json 的数据
// - 每日文件只保留 keepDays 天（默认 90），过期的先把每条作品的最终数字和粉丝数并进 stats/summary.json，再移到 Mac 废纸篓
// - 目标（几天一更）和保留天数存在 stats/settings.json
import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import express from "express";
import { z } from "zod";
import { filename, Project, type StatsDoc, type StatItem } from "../shared/schema";
import { safe, json, writeJson } from "./storage";

const run = promisify(execFile);
export const platforms = ["douyin", "xiaohongshu"] as const;
const num = z.number().nullable().optional();
const Item = z
  .object({
    id: z.coerce.string().min(1).max(80),
    url: z.string().max(500).nullable().optional(),
    title: z.string().max(300).nullable().optional(),
    publishedAt: z.string().max(40).nullable().optional(),
    durationSec: num,
    exposures: num,
    plays: num,
    likes: num,
    comments: num,
    shares: num,
    favorites: num,
    completionRate: num,
    bounce2s: num,
    finish5s: num,
    coverCtr: num,
    avgPlayRatio: num,
    avgPlaySec: num,
    newFollowers: num,
    missing: z.record(z.string(), z.string()).nullable().optional(),
  });
const Daily = z
  .object({
    platform: z.string(),
    account: z.string().nullable().optional(),
    collectedAt: z.string(),
    status: z.string().nullable().optional(),
    error: z.string().nullable().optional(),
    followers: num,
    items: z.array(z.unknown()).default([]),
  })
  .passthrough();
const Settings = z.object({
  goalDays: z.number().int().min(1).max(60).default(3),
  keepDays: z.union([z.literal(30), z.literal(60), z.literal(90)]).default(90),
});
// miss = 连续几次采集都没见到这条作品（见 trackMissing）
type Kept = StatItem & { miss?: number };
type Summary = Record<
  string,
  { account?: string; followers: Record<string, number>; items: Record<string, Kept> }
>;
const SummaryFile = z.record(
  z.string(),
  z
    .object({
      followers: z.record(z.string(), z.number()),
      items: z.record(z.string(), z.object({ id: z.string() }).passthrough()),
    })
    .passthrough(),
);
const dateFile = /^(\d{4}-\d{2}-\d{2})\.json$/;
const day = (d = new Date()) =>
  new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

export function statsSettings() {
  const f = safe("stats", "settings.json");
  try {
    return Settings.parse(fs.existsSync(f) ? json(f) : {});
  } catch {
    return Settings.parse({});
  }
}
// 读不了就报错，不能当成空的：否则下次清理会用空表盖掉旧历史
function readSummary(): Summary {
  const f = safe("stats", "summary.json");
  if (!fs.existsSync(f)) return {};
  try {
    return SummaryFile.parse(json(f)) as unknown as Summary;
  } catch {
    throw Error("stats/summary.json 读不了");
  }
}
// 判断作品是不是删了。采集时每次都要写全近 30 天发布的作品，按日期从早到晚逐份文件调用：
// - 该出现却没出现，记一次；连续 2 次才算已删除（只漏抓一次不算），再次出现就清零
// - 发布超过 27 天的不再计数、原来的结论保留（留 2 天余量，免得和采集的 30 天边界对不齐时误判）
// - 一份文件有 10 条以上时可能只写了最新的一批，比其中最早一条还早的不计数
const MISS_LIMIT = 2;
function trackMissing(items: Record<string, Kept>, seen: Map<string, StatItem>, date: string) {
  const since = day(new Date(Date.parse(date + "T12:00:00Z") - 27 * 86400000));
  const dates = [...seen.values()].map((it) => it.publishedAt?.slice(0, 10) || "").filter(Boolean).sort();
  const from = seen.size >= 10 && dates[0] > since ? dates[0] : since;
  for (const it of Object.values(items)) {
    if (seen.has(it.id)) it.miss = 0;
    else if (it.publishedAt && it.publishedAt.slice(0, 10) >= from) it.miss = (it.miss || 0) + 1;
  }
}
// 把一份每日文件并进作品表；返回这份文件里的作品
function mergeDaily(items: Record<string, Kept>, d: z.infer<typeof Daily>, date: string) {
  const seen = new Map<string, StatItem>();
  for (const raw of d.items) {
    const it = cleanItem(raw, d.collectedAt, date);
    if (!it) continue;
    seen.set(it.id, it);
    const old = items[it.id];
    if (!old || (old.collectedAt || "") <= it.collectedAt) items[it.id] = it;
  }
  if (d.status !== "failed" && seen.size) trackMissing(items, seen, date);
  return seen;
}
function cleanItem(raw: unknown, collectedAt: string, date: string): StatItem | undefined {
  const r = Item.safeParse(raw);
  if (!r.success) return undefined;
  const { missing, ...rest } = r.data;
  return { ...rest, missing: missing || undefined, collectedAt, date };
}
function dailyFiles(platform: string) {
  const dir = safe("stats", platform);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((n) => ({ n, m: n.match(dateFile) }))
    .filter((x) => x.m)
    .map((x) => ({ name: x.n, date: x.m![1] }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function loadStats(): StatsDoc {
  const warnings: string[] = [];
  let summary: Summary = {};
  try {
    summary = readSummary();
  } catch (e) {
    warnings.push((e as Error).message + "，更早的历史暂时没显示；已停止清理旧数据，不会覆盖它");
  }
  const out: StatsDoc["platforms"] = {};
  for (const p of platforms) {
    const s = summary[p];
    const followers: Record<string, number> = { ...(s?.followers || {}) };
    const latest: Record<string, Kept> = { ...(s?.items || {}) };
    const series: Record<string, { date: string; plays: number }[]> = {};
    let account = s?.account,
      last: StatsDoc["platforms"][string]["last"],
      lastGood = ""; // 最近一份采集成功的文件日期

    for (const f of dailyFiles(p)) {
      try {
        const d = Daily.parse(json("stats", p, f.name));
        account = d.account || account;
        if (typeof d.followers === "number") followers[f.date] = d.followers;
        last = { date: f.date, collectedAt: d.collectedAt, status: d.status || "ok", error: d.error || undefined };
        const seen = mergeDaily(latest, d, f.date);
        if (d.status !== "failed" && seen.size) lastGood = f.date;
        for (const it of seen.values())
          if (typeof it.plays === "number") (series[it.id] ||= []).push({ date: f.date, plays: it.plays });
      } catch {
        warnings.push("stats/" + p + "/" + f.name + " 格式不对，已跳过");
      }
    }
    if (!last && !Object.keys(latest).length) continue;
    out[p] = {
      account,
      last,
      followers: Object.entries(followers)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, n]) => ({ date, n })),
      items: Object.values(latest)
        .map(({ miss, ...it }) => ({
          ...it,
          series: series[it.id] || [],
          stale: it.date < lastGood || undefined,
          deleted: (miss || 0) >= MISS_LIMIT || undefined,
        }))
        .sort((a, b) => (b.publishedAt || "").localeCompare(a.publishedAt || "")),
    };
  }
  return { platforms: out, settings: statsSettings(), handoffs: handoffs(), warnings };
}

// 每期交接记录的最后一行（中控「最近交接」）
function handoffs() {
  const out: Record<string, string> = {};
  if (!fs.existsSync(safe("projects"))) return out;
  for (const e of fs.readdirSync(safe("projects"), { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    const f = safe("projects", e.name, "交接记录.md");
    if (!fs.existsSync(f)) continue;
    const lines = fs
      .readFileSync(f, "utf8")
      .split("\n")
      .map((l) => l.replace(/^[-*]\s*/, "").trim())
      .filter((l) => l && !l.startsWith("#") && !l.startsWith(">"));
    if (lines.length) out[e.name] = lines[lines.length - 1].slice(0, 200);
  }
  return out;
}

// 过期的每日文件：先并进总表，再移到 Mac 废纸篓
const toTrash = (files: string[]) => run("/usr/bin/trash", files);
export async function pruneStats(discard: (files: string[]) => Promise<unknown> = toTrash) {
  const { keepDays } = statsSettings();
  const cutoff = day(new Date(Date.now() - keepDays * 86400000));
  const summary = readSummary();
  const old: string[] = [];
  for (const p of platforms) {
    for (const f of dailyFiles(p).filter((f) => f.date < cutoff)) {
      try {
        const d = Daily.parse(json("stats", p, f.name));
        const s = (summary[p] ||= { followers: {}, items: {} });
        s.account = d.account || s.account;
        if (typeof d.followers === "number") s.followers[f.date] = d.followers;
        mergeDaily(s.items, d, f.date);
        old.push(safe("stats", p, f.name));
      } catch {
        // 读不了的文件不动，留给用户看
      }
    }
  }
  if (!old.length) return 0;
  writeJson(safe("stats", "summary.json"), summary);
  await discard(old);
  return old.length;
}

export function statsRoutes(onChange: () => void) {
  fs.mkdirSync(safe("stats"), { recursive: true });
  const tick = () =>
    pruneStats()
      .then((n) => n && (console.log("复盘数据：已清理 " + n + " 个过期的每日文件"), onChange()))
      .catch((e) => console.error("复盘数据清理失败", e));
  void tick();
  setInterval(tick, 6 * 3600 * 1000).unref();
  const r = express.Router();
  const body = express.json();
  r.put("/stats/settings", body, async (req, res) => {
    const next = Settings.parse({ ...statsSettings(), ...req.body });
    writeJson(safe("stats", "settings.json"), next);
    await tick();
    onChange();
    res.json(next);
  });
  // 复盘页改这一期的名字（项目的标题；外部导入的成品走 PATCH /deliveries）
  r.post("/projects/:slug/title", body, (req, res) => {
    const slug = filename.parse(req.params.slug);
    const title = z.string().trim().min(1).max(200).parse(req.body.title);
    const file = safe("projects", slug, "project.json");
    const p = Project.parse(json(file));
    writeJson(file, { ...p, title });
    onChange();
    res.json({ ok: true });
  });
  // 记录这期选的开场方案（精剪对思路时定下来的）
  r.post("/projects/:slug/opening", body, (req, res) => {
    const slug = filename.parse(req.params.slug);
    const opening = z.string().trim().max(40).parse(req.body.opening ?? "");
    const file = safe("projects", slug, "project.json");
    const p = Project.parse(json(file));
    const sources = { ...p.sources } as Record<string, unknown>;
    if (opening) sources.opening = opening;
    else delete sources.opening;
    writeJson(file, { ...p, sources });
    onChange();
    res.json({ ok: true });
  });
  return r;
}
