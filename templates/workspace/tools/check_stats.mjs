#!/usr/bin/env node
// 检查复盘数据格式：node tools/check_stats.mjs（检查每个平台最新一份），或在后面写文件路径
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const stats = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "stats");
const platforms = ["douyin", "xiaohongshu"];
const counts = ["durationSec", "exposures", "plays", "likes", "comments", "shares", "favorites", "avgPlaySec"];
const percents = ["completionRate", "bounce2s", "finish5s", "coverCtr", "avgPlayRatio"];
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

let files = process.argv.slice(2);
if (!files.length)
  files = platforms.flatMap((p) => {
    const dir = path.join(stats, p);
    const last = fs.existsSync(dir) && fs.readdirSync(dir).filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort().pop();
    return last ? [path.join(dir, last)] : [];
  });
if (!files.length) {
  console.error("stats/ 里还没有数据文件");
  process.exit(1);
}

let bad = 0;
for (const file of files) {
  const errors = [];
  let d = {};
  try {
    d = JSON.parse(fs.readFileSync(file, "utf8")) ?? {};
  } catch (e) {
    errors.push("读不了：" + e.message);
  }
  if (!errors.length) {
    const folder = path.basename(path.dirname(path.resolve(file)));
    if (!platforms.includes(d.platform)) errors.push("platform 要写 " + platforms.join(" 或 "));
    else if (d.platform !== folder) errors.push("platform 和所在文件夹 " + folder + " 不一致");
    if (!/^\d{4}-\d{2}-\d{2}\.json$/.test(path.basename(file))) errors.push("文件名要写成 YYYY-MM-DD.json");
    if (typeof d.collectedAt !== "string" || Number.isNaN(Date.parse(d.collectedAt))) errors.push("collectedAt 要写 ISO 时间");
    if (!["ok", "partial", "failed"].includes(d.status)) errors.push("status 要写 ok、partial 或 failed");
    if (d.status === "failed" && !d.error) errors.push("failed 时 error 要写原因");
    if (d.followers != null && !isNum(d.followers)) errors.push("followers 要写数字或 null");
    if (!Array.isArray(d.items)) errors.push("items 要写成数组");
    const seen = new Set();
    for (const [i, it] of (Array.isArray(d.items) ? d.items : []).entries()) {
      const at = "第 " + (i + 1) + " 条：";
      if (!it || typeof it !== "object") {
        errors.push(at + "要写成对象");
        continue;
      }
      if (typeof it.id !== "string" || !it.id || it.id.length > 80) errors.push(at + "id 要写成字符串");
      else if (seen.has(it.id)) errors.push(at + "id 重复");
      seen.add(it.id);
      if (typeof it.publishedAt !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(it.publishedAt) || Number.isNaN(Date.parse(it.publishedAt)))
        errors.push(at + "publishedAt 要写成 2026-01-01T18:30:00+08:00 这样");
      if (it.title != null && (typeof it.title !== "string" || it.title.length > 300)) errors.push(at + "title 太长或不是文字");
      if (it.url != null && (typeof it.url !== "string" || it.url.length > 500)) errors.push(at + "url 太长或不是文字");
      for (const k of counts) if (it[k] != null && (!isNum(it[k]) || it[k] < 0)) errors.push(at + k + " 要写数字或 null");
      for (const k of percents) if (it[k] != null && (!isNum(it[k]) || it[k] < 0)) errors.push(at + k + " 要写百分数（12.3 表示 12.3%）或 null");
      if (it.newFollowers != null && !isNum(it.newFollowers)) errors.push(at + "newFollowers 要写数字或 null");
      if (it.missing != null && (typeof it.missing !== "object" || Array.isArray(it.missing) || Object.values(it.missing).some((v) => typeof v !== "string")))
        errors.push(at + "missing 要写成 { 字段: 原因 }");
    }
  }
  bad += errors.length;
  console.log((errors.length ? "✕ " : "✓ ") + file + (errors.length ? "" : "（" + d.items.length + " 条作品）"));
  for (const e of errors) console.log("  - " + e);
}
process.exit(bad ? 1 : 0);
