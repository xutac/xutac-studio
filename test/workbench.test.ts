// 自动测试：npm test。全部在系统临时目录里跑，不碰真实工作区，也不会往 Mac 废纸篓放东西
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import express from "express";

const ws = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "jianji-test-"));
process.env.JIANJI_WORKSPACE = ws;
const storage = await import("../server/storage");
assert.equal(storage.root, ws, "测试没有指向临时目录，停止");
const { loadStats, pruneStats, statsRoutes } = await import("../server/stats");
const { extrasRoutes, readSetup } = await import("../server/extras");
const { scanFolder } = await import("../server/workflow");

const file = (...p: string[]) => path.join(ws, ...p);
const write = (rel: string, v: unknown) => {
  fs.mkdirSync(path.dirname(file(rel)), { recursive: true });
  fs.writeFileSync(file(rel), typeof v === "string" ? v : JSON.stringify(v));
};
const read = (rel: string) => JSON.parse(fs.readFileSync(file(rel), "utf8"));
const addDays = (date: string, n: number) =>
  new Date(Date.parse(date + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);

let server: Server, base: string;
before(async () => {
  storage.initialize();
  const app = express();
  app.use("/api", statsRoutes(() => {}));
  app.use("/api", extrasRoutes(() => {}));
  server = app.listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api";
});
after(() => {
  server.close();
  fs.rmSync(ws, { recursive: true, force: true });
});
beforeEach(() => {
  fs.rmSync(file("stats"), { recursive: true, force: true });
  fs.mkdirSync(file("stats"));
});
async function call(method: string, url: string, body?: unknown) {
  const r = await fetch(base + url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal(r.status, 200, await r.clone().text());
  return r.json();
}

// ---- 复盘数据 ----
// works: 作品 id → 发布日期
function daily(date: string, works: Record<string, string>, extra: object = {}) {
  write("stats/xiaohongshu/" + date + ".json", {
    platform: "xiaohongshu",
    collectedAt: date + "T10:00:00+08:00",
    status: "partial",
    followers: 100,
    items: Object.entries(works).map(([id, publishedAt]) => ({ id, publishedAt, plays: 10, newFollowers: 3 })),
    ...extra,
  });
}
const item = (id: string) => loadStats().platforms.xiaohongshu.items.find((i) => i.id === id);
const isDeleted = (id: string) => !!item(id)?.deleted;
const A = { a: "2026-12-10" },
  B = { b: "2026-12-15" };

test("只漏抓一次不算删除，连续两次才算，再出现就恢复", () => {
  daily("2026-12-16", { ...A, ...B });
  daily("2026-12-17", A);
  assert.equal(isDeleted("b"), false);
  daily("2026-12-18", A);
  assert.equal(isDeleted("b"), true);
  assert.equal(item("b")?.newFollowers, 3, "涨粉要保留");
  daily("2026-12-19", { ...A, ...B });
  assert.equal(isDeleted("b"), false);
});

test("采集失败的那天不计数", () => {
  daily("2026-12-16", { ...A, ...B });
  daily("2026-12-17", A);
  daily("2026-12-18", {}, { status: "failed" });
  assert.equal(isDeleted("b"), false);
});

test("已删除的作品超过 30 天后不会重新出现", () => {
  daily("2026-12-16", { ...A, ...B });
  for (const d of ["2026-12-17", "2026-12-18", "2027-01-14", "2027-02-20"]) daily(d, { c: d });
  assert.equal(isDeleted("b"), true);
});

test("正常作品发布满 30 天、采集不再写它，不算删除", () => {
  // a 发布于 12-10：一直写到 01-07（第 28 天），之后不再出现
  for (let n = 6; n <= 40; n++) {
    const d = addDays("2026-12-10", n);
    daily(d, n <= 28 ? { ...A, c: d } : { c: d });
  }
  assert.equal(isDeleted("a"), false);
});

test("一份文件只写了最新 10 条时，更早的作品不算删除", () => {
  daily("2026-12-16", A);
  const ten = Object.fromEntries(Array.from({ length: 10 }, (_, i) => ["n" + i, "2026-12-17"]));
  daily("2026-12-18", ten);
  daily("2026-12-19", ten);
  assert.equal(isDeleted("a"), false);
});

test("过期文件并进汇总后，已删除的结论和涨粉还在", async () => {
  daily("2026-01-16", { x: "2026-01-10", y: "2026-01-15" });
  daily("2026-01-17", { x: "2026-01-10" });
  daily("2026-01-18", { x: "2026-01-10" });
  const moved: string[] = [];
  const n = await pruneStats(async (files) => {
    moved.push(...files);
    files.forEach((f) => fs.rmSync(f));
  });
  assert.equal(n, 3);
  assert.equal(moved.length, 3);
  assert.equal(isDeleted("y"), true);
  assert.equal(isDeleted("x"), false);
  assert.equal(item("y")?.newFollowers, 3);
  assert.equal(loadStats().platforms.xiaohongshu.followers.length, 3);
});

test("汇总文件损坏时：停止清理、不覆盖、页面给提示", async () => {
  for (const bad of ["{坏的", "[]", '{"xiaohongshu":{}}']) {
    write("stats/summary.json", bad);
    daily("2026-01-16", { x: "2026-01-10" });
    await assert.rejects(pruneStats(async () => assert.fail("不该清理")), /summary\.json/);
    assert.equal(fs.readFileSync(file("stats/summary.json"), "utf8"), bad);
    assert.ok(fs.existsSync(file("stats/xiaohongshu/2026-01-16.json")));
    assert.match(loadStats().warnings.join(), /summary\.json/);
    assert.ok(item("x"), "每日文件里的数据照常显示");
  }
});

// ---- 改名 ----
const publishes = [{ platform: "抖音", date: "2026-11-23", url: "https://example.com/1" }];

test("成品只改标题，不影响发布记录和备注", async () => {
  write("deliveries/d1/meta.json", {
    id: "d1",
    title: "旧名",
    file: "v.mp4",
    publishes,
    note: "备注",
    createdAt: "2026-11-26T00:00:00Z",
  });
  await call("PATCH", "/deliveries/import/d1", { title: "第一期" });
  const m = read("deliveries/d1/meta.json");
  assert.equal(m.title, "第一期");
  assert.deepEqual(m.publishes, publishes);
  assert.equal(m.note, "备注");
});

test("项目改名只动标题，其他内容和发布记录不变", async () => {
  const p = {
    slug: "p1",
    title: "旧名",
    createdAt: "2026-12-12T00:00:00Z",
    format: { width: 1920, height: 1080, fps: 30 },
    sources: { brollIds: [], referenceIds: [], 其他字段: "保留" },
    stages: Array.from({ length: 7 }, (_, i) => ({ n: i + 1, status: "done", files: [] })),
    qaRound: 2,
  };
  write("projects/p1/project.json", p);
  write("projects/p1/07-deliver/publish.json", { publishes });
  await call("POST", "/projects/p1/title", { title: "第三期" });
  assert.deepEqual(read("projects/p1/project.json"), { ...p, title: "第三期" });
  assert.deepEqual(read("projects/p1/07-deliver/publish.json"), { publishes });
});

// ---- 删除 ----
test("删除是进回收站，并且能放回原处", async () => {
  const { id } = await call("POST", "/styles", { name: "测试风格" });
  const [dir] = ["library/styles/", "inbox/styles/"].map((d) => d + id).filter((d) => fs.existsSync(file(d)));
  const before = read(dir + "/meta.json");
  await call("DELETE", "/styles/" + encodeURIComponent(id));
  assert.equal(fs.existsSync(file(dir)), false);
  const { items } = await call("GET", "/trash");
  assert.equal(items.length, 1);
  await call("POST", "/trash/restore", { ids: [items[0].id] });
  assert.deepEqual(read(dir + "/meta.json"), before);
});

const project = (slug: string, title: string) => ({
  slug,
  title,
  createdAt: "2026-12-20T00:00:00Z",
  format: { width: 1920, height: 1080, fps: 30 },
  sources: { brollIds: [], referenceIds: [] },
  stages: Array.from({ length: 7 }, (_, i) => ({ n: i + 1, status: "done", files: [] })),
});
const task = (id: string, slug: string, extra: object = {}) =>
  write("tasks/" + id + ".json", {
    id,
    type: "run_stage",
    status: "done",
    target: { projectSlug: slug, stage: 1 },
    createdAt: "2026-12-20T00:00:00Z",
    ...extra,
  });

test("删除项目：任务跟着走、别的项目不受影响，放回后完全复原", async () => {
  write("projects/p5/project.json", project("p5", "第五期"));
  write("projects/p5/07-deliver/final.mp4", "片子");
  write("projects/p5/07-deliver/横封面.jpg", "图");
  write("projects/p6/project.json", project("p6", "第六期"));
  task("t5", "p5", { status: "pending" });
  task("t6", "p6");
  const before = read("tasks/t5.json");
  const plan = await call("GET", "/deletion/project/p5");
  assert.deepEqual([plan.title, plan.hasFinal, plan.covers, plan.tasks, plan.reason], ["第五期", true, 1, 1, ""]);
  await call("DELETE", "/projects/p5");
  assert.equal(fs.existsSync(file("projects/p5")), false);
  assert.equal(fs.existsSync(file("tasks/t5.json")), false);
  assert.ok(fs.existsSync(file("tasks/t6.json")) && fs.existsSync(file("projects/p6")));
  const { items } = await call("GET", "/trash");
  assert.deepEqual(items.map((i: { name: string; kind: string }) => [i.name, i.kind]), [["第五期", "项目"]]);
  await call("POST", "/trash/restore", { ids: [items[0].id] });
  assert.deepEqual(read("tasks/t5.json"), before);
  assert.equal(fs.readFileSync(file("projects/p5/07-deliver/final.mp4"), "utf8"), "片子");
  assert.equal(fs.existsSync(file("projects/p5/.tasks")), false);
});

test("AI 正在做的项目不让删；两小时没动静的可以删", async () => {
  write("projects/p7/project.json", project("p7", "第七期"));
  task("t7", "p7", { status: "running", claimedBy: "claude", claimedAt: new Date().toISOString() });
  const r = await fetch(base + "/projects/p7", { method: "DELETE" });
  assert.notEqual(r.status, 200);
  assert.ok(fs.existsSync(file("projects/p7/project.json")) && fs.existsSync(file("tasks/t7.json")));
  task("t7", "p7", { status: "running", claimedBy: "claude", claimedAt: "2026-12-20T00:00:00Z" });
  const old = new Date(Date.now() - 3 * 3600000);
  fs.utimesSync(file("tasks/t7.json"), old, old);
  await call("DELETE", "/projects/p7");
  assert.equal(fs.existsSync(file("projects/p7")), false);
});

test("删除导入的成品，能放回", async () => {
  const m = { id: "d2", title: "旧片", file: "v.mp4", publishes, createdAt: "2026-11-26T00:00:00Z" };
  write("deliveries/d2/meta.json", m);
  write("deliveries/d2/v.mp4", "片子");
  await call("DELETE", "/deliveries/import/d2");
  assert.equal(fs.existsSync(file("deliveries/d2")), false);
  const { items } = await call("GET", "/trash");
  const hit = items.find((i: { name: string }) => i.name === "旧片");
  assert.equal(hit.kind, "成品");
  await call("POST", "/trash/restore", { ids: [hit.id] });
  assert.deepEqual(read("deliveries/d2/meta.json"), m);
});

test("最近一次成功采集里没有的作品标 stale，采集失败不算", () => {
  daily("2026-12-16", { ...A, ...B });
  daily("2026-12-17", A);
  daily("2026-12-18", {}, { status: "failed" });
  assert.equal(item("b")?.stale, true);
  assert.equal(item("a")?.stale, undefined);
});

test("用户自己改过的 guides 重启后不会被覆盖，缺的会补上", () => {
  assert.ok(fs.existsSync(file("guides/剪辑设定问卷.md")) && fs.existsSync(file("guides/我的要求.md")) && fs.existsSync(file("PROGRESS.md")));
  write("guides/我的要求.md", "我改过的");
  fs.rmSync(file("guides/剪辑流程.md"));
  storage.initialize();
  assert.equal(fs.readFileSync(file("guides/我的要求.md"), "utf8"), "我改过的");
  assert.ok(fs.existsSync(file("guides/剪辑流程.md")));
});

test("分工设定：没有文件是空的，写了能读到，格式不对给提醒", () => {
  assert.deepEqual(readSetup([]), { done: false, roles: { roughcut: "", finecut: "", qa: "", deliver: "" } });
  write("guides/设定.json", { done: true, roles: { qa: "某个 AI" } });
  assert.deepEqual(readSetup([]), { done: true, roles: { roughcut: "", finecut: "", qa: "某个 AI", deliver: "" } });
  write("guides/设定.json", "{坏的");
  const warnings: string[] = [];
  assert.equal(readSetup(warnings).done, false);
  assert.equal(warnings.length, 1);
  fs.rmSync(file("guides/设定.json"));
});

test("选素材文件夹：子文件夹里的口播和字幕也能找到，只有录屏时不乱猜原片", () => {
  const top = file(".cache/素材");
  const put = (rel: string, size = 1) => {
    fs.mkdirSync(path.dirname(path.join(top, rel)), { recursive: true });
    fs.writeFileSync(path.join(top, rel), "x".repeat(size));
  };
  put("录屏/步骤一.mp4", 50);
  put("录屏/步骤一.srt");
  let r = scanFolder(top);
  assert.deepEqual([r.videos, r.original], [["录屏/步骤一.mp4"], undefined]);
  put("02-真人口播/正片.mov");
  put("02-真人口播/字幕.srt");
  put("01-脚本/稿子.md");
  r = scanFolder(top);
  assert.deepEqual([r.original, r.firstSrt, r.script], ["02-真人口播/正片.mov", "02-真人口播/字幕.srt", "01-脚本"]);
  put("成片.mp4", 10);
  put("开场口播.mov", 5);
  put("开场口播.srt");
  r = scanFolder(top);
  assert.deepEqual([r.videos[0], r.original, r.firstSrt], ["成片.mp4", "开场口播.mov", "开场口播.srt"]);
  put("结尾口播.mov", 9);
  put("结尾口播.srt");
  r = scanFolder(top);
  assert.deepEqual([r.original, r.firstSrt], ["开场口播.mov", "开场口播.srt"]);
  assert.throws(() => scanFolder(path.join(top, "没有")), /找不到这个文件夹：.*没有/);
  assert.throws(() => scanFolder(path.join(top, "成片.mp4")), /这不是文件夹/);
  fs.chmodSync(path.join(top, "录屏"), 0);
  assert.throws(() => scanFolder(path.join(top, "录屏")), /Mac 不允许工作台读取/);
  assert.equal(scanFolder(top).original, "开场口播.mov");
  fs.chmodSync(path.join(top, "录屏"), 0o755);
  fs.rmSync(top, { recursive: true });
});

test("手法的音效能读出来、进 index.json；没写音效的老数据照常", async () => {
  const { catalog, writeIndex } = await import("../server/catalog");
  const move = (id: string, extra: object) => ({ id, kind: "动效", at: "00:08", name: id, desc: "说明", how: "做法", ...extra });
  const sfx = [{ name: "嗖声", when: "卡片滑入时", desc: "很短" }];
  write("library/references/r1/meta.json", { id: "r1", platform: "其他", title: "参考", media: [], status: "done", createdAt: "2026-12-25T00:00:00Z" });
  write("library/references/r1/analysis.json", {
    analyzedDurationSec: 10,
    ratio: { aroll: 0, broll: 0, motion: 1 },
    segments: [],
    beats: [],
    moves: [move("m1", { sfx }), move("m2", {})],
  });
  const c = catalog();
  assert.deepEqual(c.warnings, []);
  writeIndex(c);
  const moves = read("library/index.json").moves as { id: string; sfx?: unknown }[];
  assert.deepEqual(moves.find((m) => m.id === "m1")?.sfx, sfx);
  assert.equal(moves.find((m) => m.id === "m2")?.sfx, undefined);
});
