// 音乐库（library/music）与成品（deliveries + 项目 07-deliver）
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pipeline } from "node:stream/promises";
import express from "express";
import { z } from "zod";
import {
  Track,
  Delivery,
  PublishInfo,
  Publish,
  filename,
  stageDirs,
  trackTypes,
  licenses,
  tempos,
  audioExt,
  guideFiles,
  type GuideKey,
  Setup,
  type SetupDoc,
  type TrackDoc,
  type DeliveryDoc,
  type ProjectDoc,
  Style,
  hexColor,
  type StyleDoc,
  Preset,
  presetKinds,
  LogoEntry,
  type LogoDoc,
  type PresetDoc,
} from "../shared/schema";
import { readProject, readReference } from "./catalog";
import { safe, json, writeJson, trash, atomic, trashRecords, saveTrashRecords, refRoot, styleRoot } from "./storage";
import { makeId } from "./workflow";

const run = promisify(execFile);
const now = () => new Date().toISOString();
const videoExt = /\.(mp4|mov|m4v)$/i;
const musicDir = (id: string) => safe("library/music", filename.parse(id));
const importDir = (id: string) => safe("deliveries", filename.parse(id));

export function readTrack(id: string) {
  const t = Track.parse(json(musicDir(id), "meta.json"));
  if (t.id !== id) throw Error("音乐 ID 错误");
  return t;
}
function readImport(id: string) {
  const d = Delivery.parse(json(importDir(id), "meta.json"));
  if (d.id !== id) throw Error("成品 ID 错误");
  return d;
}
// 项目成片：优先 final.mp4，否则 07-deliver 下第一个视频
function projectFinal(slug: string) {
  const dir = safe("projects", slug, stageDirs[6]);
  if (!fs.existsSync(dir)) return undefined;
  const names = fs.readdirSync(dir).filter((n) => videoExt.test(n)).sort();
  const name = names.includes("final.mp4") ? "final.mp4" : names[0];
  return name ? { dir, name } : undefined;
}
function projectPublish(slug: string) {
  const file = safe("projects", slug, stageDirs[6], "publish.json");
  return fs.existsSync(file)
    ? PublishInfo.parse(json(file))
    : { publishes: [] };
}

export function readGuides() {
  const out = {} as Record<GuideKey, string>;
  for (const [k, name] of Object.entries(guideFiles) as [GuideKey, string][]) {
    const file = safe("guides", name);
    out[k] = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  }
  return out;
}
export function readSetup(warnings: string[]): SetupDoc {
  const file = safe("guides", "设定.json");
  try {
    return Setup.parse(fs.existsSync(file) ? json(file) : {});
  } catch {
    warnings.push("guides/设定.json 格式不对，暂时按没设定处理");
    return Setup.parse({});
  }
}
// ---- 清理：成品交付后，删掉工作台里剪辑留下的东西 ----
// 用户的原始文件在他自己的文件夹里，不归工作台管；这里只删环节 1–6 的全部内容和工作台复制进来的原片副本。
function sizeOf(p: string): number {
  const st = fs.lstatSync(p);
  if (st.isSymbolicLink()) return 0;
  if (!st.isDirectory()) return st.size;
  return fs.readdirSync(p).reduce((n, c) => n + sizeOf(path.join(p, c)), 0);
}
interface CleanItem {
  path: string; // 相对工作区
  size: number;
  kind: string;
}
const stageLabels = ["粗剪", "分镜", "预览样片", "字幕 · B-roll · 动效", "声音", "预览 · QA"];
export function cleanupPlan(slug: string) {
  const p = readProject(slug);
  if (!projectFinal(slug))
    return { ready: false, reason: "07-deliver 里还没有成片，先交付再清理", items: [] as CleanItem[] };
  const items: CleanItem[] = [];
  stageDirs.slice(0, 6).forEach((d, i) => {
    const rel = "projects/" + slug + "/" + d;
    if (!fs.existsSync(safe(rel))) return;
    for (const e of fs.readdirSync(safe(rel), { withFileTypes: true })) {
      if (e.isSymbolicLink() || e.name === ".DS_Store") continue;
      const child = rel + "/" + e.name;
      items.push({ path: child, size: sizeOf(safe(child)), kind: "环节 " + (i + 1) + " " + stageLabels[i] });
    }
  });
  // 这期的交接记录（AI 之间的过程备注），交付后一起删
  const handoff = "projects/" + slug + "/交接记录.md";
  if (fs.existsSync(safe(handoff)))
    items.push({ path: handoff, size: fs.statSync(safe(handoff)).size, kind: "交接记录" });
  const vid = p.sources.voiceoverId;
  // 别的还没交付的项目也在用这条口播时，不删原片副本
  const sharedWithOpen =
    !!vid &&
    fs
      .readdirSync(safe("projects"), { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== slug && !e.name.startsWith("."))
      .some((e) => {
        try {
          const other = readProject(e.name);
          return other.sources.voiceoverId === vid && !projectFinal(other.slug);
        } catch {
          return false;
        }
      });
  if (vid && !sharedWithOpen && fs.existsSync(safe("voiceovers", vid, "meta.json"))) {
    const v = json("voiceovers", vid, "meta.json");
    if (v.file && fs.existsSync(safe("voiceovers", vid, v.file)))
      items.push({
        path: "voiceovers/" + vid + "/" + v.file,
        size: fs.statSync(safe("voiceovers", vid, v.file)).size,
        kind: "工作台里的原片副本",
      });
  }
  return { ready: true, reason: "", items };
}

// ---- 删除整个项目 / 导入的成品：进工作台回收站，可以放回 ----
// 项目的任务（tasks/*.json）删除时收进项目目录的 .tasks/ 一起走，放回时再还回去
const heldTasks = ".tasks";
const RUNNING_MS = 7200000; // 和「重置任务」一致：两小时没动静的进行中任务当作已经停了
function projectTasks(slug: string) {
  return fs
    .readdirSync(safe("tasks"))
    .filter((n) => n.endsWith(".json") && !n.startsWith("."))
    .flatMap((name) => {
      try {
        const t = json("tasks", name) as { status?: string; claimedBy?: string; claimedAt?: string; target?: { projectSlug?: string } };
        if (t.target?.projectSlug !== slug) return [];
        const touched = Math.max(fs.statSync(safe("tasks", name)).mtimeMs, Date.parse(t.claimedAt || "") || 0);
        return [{ name, by: t.claimedBy, running: t.status === "running" && Date.now() - touched < RUNNING_MS }];
      } catch {
        return [];
      }
    });
}
function deletionPlan(source: string, id: string) {
  if (z.enum(["project", "import"]).parse(source) === "import") {
    const d = readImport(id);
    return { title: d.title, size: sizeOf(importDir(d.id)), hasFinal: true, covers: 0, tasks: 0, reason: "" };
  }
  const p = readProject(id);
  const f = projectFinal(p.slug);
  const tasks = projectTasks(p.slug);
  const active = tasks.find((t) => t.running);
  return {
    title: p.title,
    size: sizeOf(safe("projects", p.slug)),
    hasFinal: !!f,
    covers: f ? fs.readdirSync(f.dir).filter((n) => /封面.*\.(jpe?g|png|webp)$/i.test(n)).length : 0,
    tasks: tasks.length,
    reason: active ? "AI（" + (active.by || "未知") + "）正在做这个项目，先让它停下再删" : "",
  };
}
function trashProject(slug: string) {
  const dir = safe("projects", slug);
  const held = safe(dir, heldTasks);
  const moved: string[] = [];
  try {
    for (const { name } of projectTasks(slug)) {
      fs.mkdirSync(held, { recursive: true });
      fs.renameSync(safe("tasks", name), safe(held, name));
      moved.push(name);
    }
    trash(dir);
  } catch (e) {
    for (const name of moved) fs.renameSync(safe(held, name), safe("tasks", name));
    throw e;
  }
}
function returnTasks(dir: string) {
  const held = safe(dir, heldTasks);
  if (!fs.existsSync(held)) return;
  for (const name of fs.readdirSync(held))
    if (!fs.existsSync(safe("tasks", name))) fs.renameSync(safe(held, name), safe("tasks", name));
  if (!fs.readdirSync(held).length) fs.rmdirSync(held);
}

// ---- 回收站：工作台自己的 .trash/（像 Mac 废纸篓：能看、能放回原处、能彻底删除） ----
const trashEntries = () =>
  fs.existsSync(safe(".trash"))
    ? fs.readdirSync(safe(".trash")).filter((n) => !n.startsWith("."))
    : [];
export function trashInfo() {
  const names = trashEntries();
  return {
    bytes: names.reduce((n, x) => n + sizeOf(safe(".trash", x)), 0),
    count: names.length,
  };
}
const imgRe = /\.(jpe?g|png|webp)$/i;
// 文件夹里找一张能当预览的图（风格的 shots/1.jpg、默认素材的预览图等）
function findPreview(abs: string, depth = 2): string | undefined {
  const st = fs.lstatSync(abs);
  if (st.isFile()) return imgRe.test(abs) ? abs : undefined;
  if (!st.isDirectory() || depth < 0) return undefined;
  const names = fs.readdirSync(abs).filter((n) => !n.startsWith(".")).sort();
  for (const n of names) if (imgRe.test(n) && fs.statSync(path.join(abs, n)).isFile()) return path.join(abs, n);
  for (const n of names) {
    const sub = path.join(abs, n);
    if (fs.lstatSync(sub).isDirectory()) {
      const hit = findPreview(sub, depth - 1);
      if (hit) return hit;
    }
  }
  return undefined;
}
function describeTrash(entry: string, from?: string) {
  const abs = safe(".trash", entry);
  const base = entry.replace(/^[0-9a-f-]{36}-/, "");
  const f = from || "";
  let kind = "其他",
    name = base;
  const metaName = () => {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(abs, "meta.json"), "utf8"));
      return m.name || m.title || base;
    } catch {
      return base;
    }
  };
  if (/^(library|inbox)\/styles\//.test(f)) [kind, name] = ["风格", metaName()];
  else if (/^(library|inbox)\/references\/[^/]+\/shots\//.test(f)) kind = "手法截图";
  else if (/^(library|inbox)\/references\/[^/]+\/media\//.test(f)) kind = "收录的视频文件";
  else if (/^(library|inbox)\/references\/[^/]+$/.test(f)) [kind, name] = ["收录的视频", metaName()];
  else if (f.startsWith("library/presets/")) [kind, name] = ["默认素材", metaName()];
  else if (f.startsWith("library/music/")) [kind, name] = ["音乐", metaName()];
  else if (f.startsWith("tasks/")) kind = "任务";
  else if (f.startsWith(".cache/") || /^(up|voice|reference)-/.test(base)) kind = "上传临时文件";
  else if (/^projects\/[^/]+$/.test(f)) {
    kind = "项目";
    try {
      name = JSON.parse(fs.readFileSync(path.join(abs, "project.json"), "utf8")).title || base;
    } catch {
      // 读不了就用文件夹名
    }
  } else if (f.startsWith("projects/")) kind = "项目文件";
  else if (f.startsWith("deliveries/")) [kind, name] = ["成品", metaName()];
  const st = fs.lstatSync(abs);
  return {
    id: entry,
    name,
    kind,
    from: f || undefined,
    size: sizeOf(abs),
    isDir: st.isDirectory(),
    deletedAt: undefined as string | undefined,
    preview: !!findPreview(abs),
  };
}
export function trashList() {
  const records = trashRecords();
  return trashEntries()
    .map((e) => {
      const d = describeTrash(e, records[e]?.from);
      d.deletedAt = records[e]?.deletedAt || fs.lstatSync(safe(".trash", e)).ctime.toISOString();
      return d;
    })
    .sort((a, b) => (b.deletedAt || "").localeCompare(a.deletedAt || ""));
}

// ---- 搭配记录：用户确认样片时，把分镜里「场景 → 手法」的搭配记进 library/pairings.json ----
const Pairing = z.object({
  styleId: z.string().optional(),
  scene: z.string(),
  refId: z.string(),
  moveId: z.string(),
});
export function mergePairings(slug: string) {
  const file = safe("projects", slug, stageDirs[1], "pairings.json");
  if (!fs.existsSync(file)) return undefined;
  let items: z.infer<typeof Pairing>[];
  try {
    items = z.array(Pairing).parse(json(file));
  } catch {
    return undefined;
  }
  const libFile = safe("library/pairings.json");
  const lib: (z.infer<typeof Pairing> & { count: number; projects: string[]; lastUsed: string })[] =
    fs.existsSync(libFile) ? json(libFile) : [];
  for (const it of items) {
    const hit = lib.find(
      (x) => x.styleId === it.styleId && x.scene === it.scene && x.refId === it.refId && x.moveId === it.moveId,
    );
    if (hit) {
      if (!hit.projects.includes(slug)) {
        hit.count++;
        hit.projects.push(slug);
      }
      hit.lastUsed = now();
    } else lib.push({ ...it, count: 1, projects: [slug], lastUsed: now() });
  }
  return [libFile, JSON.stringify(lib.sort((a, b) => b.count - a.count), null, 2) + "\n"] as const;
}

// ---- 默认素材 ----
const presetDir = (id: string) => safe("library/presets", filename.parse(id));
export function readPreset(id: string) {
  const p = Preset.parse(json(presetDir(id), "meta.json"));
  if (p.id !== id) throw Error("默认素材 ID 错误");
  return p;
}
export function scanPresets(warnings: string[]) {
  const out: PresetDoc[] = [];
  if (!fs.existsSync(safe("library/presets"))) return out;
  for (const e of fs.readdirSync(safe("library/presets"), { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    try {
      out.push(readPreset(e.name));
    } catch {
      warnings.push("presets/" + e.name + " 无法读取");
    }
  }
  return out.sort((a, b) => Number(!!b.isDefault) - Number(!!a.isDefault) || a.createdAt.localeCompare(b.createdAt));
}

// ---- AI 产品 logo 库 ----
const LOGO_NOTE =
  "AI 产品 logo 库：用户提供的官方 logo（正方形图片）。剪辑里提到这些产品时直接用这里的文件，不要用字母块代替，也不要上网下载。缺的 logo 请用户在工作台「默认素材」里导入。";
function readLogoManifest(): { note: string; logos: LogoDoc[]; [k: string]: unknown } {
  if (!fs.existsSync(safe("library/logos", "logos.json"))) return { note: LOGO_NOTE, logos: [] };
  const raw = json("library/logos", "logos.json");
  return { ...raw, note: raw.note || LOGO_NOTE, logos: z.array(LogoEntry).parse(raw.logos || []) };
}
function saveLogoManifest(m: ReturnType<typeof readLogoManifest>) {
  fs.mkdirSync(safe("library/logos"), { recursive: true });
  writeJson(safe("library/logos", "logos.json"), { ...m, logos: [...m.logos].sort((a, b) => a.id.localeCompare(b.id)) });
}
export function scanLogos(warnings: string[]): LogoDoc[] {
  try {
    return readLogoManifest().logos.filter((l) => fs.existsSync(safe("library/logos", l.file)));
  } catch {
    warnings.push("logos/logos.json 无法读取");
    return [];
  }
}
const logoId = (name: string) => {
  const base = stem(name).replace(/[\s_-]*logo[\s_-]*/gi, " ").trim();
  const key = base.toLowerCase();
  return key.replace(/[^a-z0-9\u4e00-\u9fa5]+/g, "-").replace(/^-+|-+$/g, "") || "logo";
};

// ---- 风格 ----
const styleDir = (id: string) => safe(styleRoot(id));
export function readStyle(id: string) {
  const s = Style.parse(json(styleDir(id), "meta.json"));
  if (s.id !== id) throw Error("风格 ID 错误");
  const md = safe(styleDir(id), "style.md");
  return { ...s, body: fs.existsSync(md) ? fs.readFileSync(md, "utf8") : "" };
}
export function scanStyles(projects: ProjectDoc[], warnings: string[]) {
  const out: StyleDoc[] = [];
  const entries = ["library/styles", "inbox/styles"].flatMap((d) =>
    fs.existsSync(safe(d)) ? fs.readdirSync(safe(d), { withFileTypes: true }) : [],
  );
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    try {
      const s = readStyle(e.name);
      const shotDir = safe(styleDir(s.id), "shots");
      out.push({
        ...s,
        shots: fs.existsSync(shotDir)
          ? fs.readdirSync(shotDir).filter((n) => /\.(jpe?g|png|webp)$/i.test(n)).sort()
          : [],
        usedIn: projects
          .filter((p) => p.sources.styleId === s.id)
          .map((p) => p.slug),
      });
    } catch {
      warnings.push("styles/" + e.name + " 无法读取");
    }
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
function styleFromAnalysis(refId: string) {
  const ref = readReference(refId);
  const st = ref.analysis?.style;
  const colors = (st?.colors || []).filter((c) => hexColor.safeParse(c).success);
  const lines = ["# " + (ref.creator ? ref.creator + " · " : "") + ref.title, ""];
  const part = (h: string, v?: string) => {
    if (v) lines.push("## " + h, v, "");
  };
  part("颜色", colors.length ? colors.join("、") : undefined);
  part("字体", st?.font);
  part("字幕样式", st?.subtitle);
  part("版式与人像小窗", st?.layout);
  part("动效参数", st?.motion);
  part("备注", st?.notes);
  if (!st) lines.push("（这条参考还没有拆出风格，请补充）");
  return { ref, colors, body: lines.join("\n") };
}

export function scanExtras(projects: ProjectDoc[], warnings: string[]) {
  const tracks: TrackDoc[] = [];
  for (const e of fs.readdirSync(safe("library/music"), {
    withFileTypes: true,
  })) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    try {
      tracks.push(readTrack(e.name));
    } catch {
      warnings.push("music/" + e.name + " 的 meta.json 无法读取");
    }
  }
  const deliveries: DeliveryDoc[] = [];
  for (const p of projects) {
    try {
      const f = projectFinal(p.slug);
      if (!f) continue;
      const info = projectPublish(p.slug);
      deliveries.push({
        source: "project",
        id: p.slug,
        title: p.title,
        file: path.posix.join("projects", p.slug, stageDirs[6], f.name),
        thumb: fs.existsSync(safe(f.dir, "横封面.jpg")),
        date: fs.statSync(safe(f.dir, f.name)).mtime.toISOString(),
        publishes: info.publishes,
        note: info.note,
      });
    } catch {
      warnings.push("projects/" + p.slug + " 的成品信息无法读取");
    }
  }
  for (const e of fs.readdirSync(safe("deliveries"), { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    try {
      const d = readImport(e.name);
      deliveries.push({
        source: "import",
        id: d.id,
        title: d.title,
        file: path.posix.join("deliveries", d.id, d.file),
        thumb: !!d.thumb,
        durationSec: d.durationSec,
        date: d.createdAt,
        publishes: d.publishes,
        note: d.note,
      });
    } catch {
      warnings.push("deliveries/" + e.name + " 的 meta.json 无法读取");
    }
  }
  return {
    tracks: tracks.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    deliveries: deliveries.sort((a, b) => b.date.localeCompare(a.date)),
  };
}

async function probe(file: string) {
  const { stdout } = await run("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration:stream=codec_type,width,height",
    "-of",
    "json",
    file,
  ]);
  const info = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: { codec_type: string; width?: number; height?: number }[];
  };
  return {
    durationSec: Number(info.format?.duration) || undefined,
    audio: info.streams?.some((s) => s.codec_type === "audio"),
    video: info.streams?.find((s) => s.codec_type === "video" && s.width),
  };
}
// 先把上传流写进 .cache 临时目录，处理成功后整目录改名到目标位置
async function receive(req: express.Request, name: string) {
  const dir = safe(".cache", "up-" + randomUUID());
  fs.mkdirSync(dir);
  try {
    await pipeline(req, fs.createWriteStream(safe(dir, name), { flags: "wx" }));
  } catch (e) {
    trash(dir);
    throw e;
  }
  return dir;
}
const stem = (name: string) => path.parse(name).name.trim() || "未命名";

export function extrasRoutes(onChange: () => void) {
  const r = express.Router(),
    body = express.json();

  // ---- 音乐库 ----
  r.post("/music-import", async (req, res) => {
    const name = filename.parse(req.query.name);
    const type = z.enum(trackTypes).parse(req.query.type);
    if (!audioExt.test(name)) throw Error("支持 MP3、WAV、M4A、AAC、FLAC、AIFF");
    const dir = await receive(req, name);
    try {
      const info = await probe(safe(dir, name));
      if (!info.audio) throw Error(name + " 没有音轨");
      let wave: string | undefined = "wave.png";
      try {
        await run("ffmpeg", [
          "-nostdin",
          "-loglevel",
          "error",
          "-i",
          safe(dir, name),
          "-filter_complex",
          "aformat=channel_layouts=mono,showwavespic=s=800x96:colors=#F472B6",
          "-frames:v",
          "1",
          safe(dir, wave),
        ]);
      } catch {
        wave = undefined;
      }
      const id = makeId("library/music", stem(name));
      const t: TrackDoc = {
        id,
        type,
        title: stem(name),
        file: name,
        ...(wave ? { wave } : {}),
        durationSec: info.durationSec,
        tags: [],
        usedIn: [],
        createdAt: now(),
        updatedAt: now(),
      };
      writeJson(safe(dir, "meta.json"), t);
      fs.renameSync(dir, musicDir(id));
      onChange();
      res.json({ id });
    } catch (e) {
      if (fs.existsSync(dir)) trash(dir);
      throw e;
    }
  });
  r.get("/music/:id/:key", (req, res) => {
    const t = readTrack(req.params.id);
    const key = z.enum(["file", "wave"]).parse(req.params.key);
    const file = t[key];
    if (!file) {
      res.sendStatus(404);
      return;
    }
    res
      .set("X-Content-Type-Options", "nosniff")
      .sendFile(safe(musicDir(t.id), file), { dotfiles: "allow" });
  });
  r.patch("/music/:id", body, (req, res) => {
    const t = readTrack(req.params.id);
    const patch = z
      .object({
        title: z.string().trim().min(1).max(200).optional(),
        type: z.enum(trackTypes).optional(),
        tempo: z.enum(tempos).nullable().optional(),
        license: z.enum(licenses).optional(),
        source: z.string().trim().max(300).optional(),
        licenseNote: z.string().trim().max(2000).optional(),
        tags: z.array(z.string().trim().min(1).max(100)).max(100).optional(),
      })
      .parse(req.body);
    const raw = json(musicDir(t.id), "meta.json");
    const next = { ...raw, ...patch, updatedAt: now() };
    if (patch.tags) next.tags = [...new Set(patch.tags)];
    if (patch.tempo === null) delete next.tempo;
    for (const k of ["source", "licenseNote"] as const)
      if (patch[k] === "") delete next[k];
    writeJson(safe(musicDir(t.id), "meta.json"), Track.parse(next));
    onChange();
    res.json({ ok: true });
  });

  // ---- 风格 ----
  r.post("/styles", body, (req, res) => {
    const input = z
      .object({
        name: z.string().trim().min(1).max(100).optional(),
        referenceId: filename.optional(),
      })
      .parse(req.body);
    const from = input.referenceId ? styleFromAnalysis(input.referenceId) : undefined;
    const name = input.name || from?.ref.title || "新风格";
    const id = makeId(["library/styles", "inbox/styles"], name);
    const dir = styleDir(id);
    fs.mkdirSync(dir, { recursive: true });
    writeJson(
      safe(dir, "meta.json"),
      Style.parse({
        id,
        name,
        colors: from?.colors || [],
        referenceIds: from ? [from.ref.id] : [],
        createdAt: now(),
        updatedAt: now(),
      }),
    );
    atomic(
      safe(dir, "style.md"),
      from?.body ||
        "# " + name + "\n\n## 颜色\n\n## 字体\n\n## 字幕样式\n\n## 版式与人像小窗\n\n## 动效参数\n",
    );
    onChange();
    res.json({ id });
  });
  r.put("/styles/:id", body, (req, res) => {
    const s = readStyle(req.params.id);
    const patch = z
      .object({
        name: z.string().trim().min(1).max(100).optional(),
        colors: z.array(hexColor).max(12).optional(),
        summary: z.string().trim().max(300).optional(),
        body: z.string().max(100000).optional(),
      })
      .parse(req.body);
    const { body: text, ...meta } = patch;
    const raw = json(styleDir(s.id), "meta.json");
    const next = { ...raw, ...meta, updatedAt: now() };
    if (meta.summary === "") delete next.summary;
    if (text !== undefined) atomic(safe(styleDir(s.id), "style.md"), text);
    writeJson(safe(styleDir(s.id), "meta.json"), Style.parse(next));
    onChange();
    res.json({ ok: true });
  });
  // 截图、删除
  const shotName = (v: unknown) => {
    const n = filename.parse(v);
    if (!/\.(jpe?g|png|webp)$/i.test(n)) throw Error("不是图片");
    return n;
  };
  r.get("/styles/:id/shots/:name", (req, res) => {
    const s = readStyle(req.params.id);
    res.set("X-Content-Type-Options", "nosniff").sendFile(safe(styleDir(s.id), "shots", shotName(req.params.name)));
  });
  r.get("/references/:id/shots/:name", (req, res) => {
    const ref = readReference(req.params.id);
    res
      .set("X-Content-Type-Options", "nosniff")
      .sendFile(safe(refRoot(ref.id), "shots", shotName(req.params.name)));
  });
  r.delete("/styles/:id", (req, res) => {
    const s = readStyle(req.params.id);
    trash(styleDir(s.id));
    onChange();
    res.json({ ok: true });
  });
  r.delete("/references/:id/moves/:move", (req, res) => {
    const ref = readReference(req.params.id);
    const dir = refRoot(ref.id);
    const raw = json(dir, "analysis.json");
    const move = raw.moves.find((m: { id: string }) => m.id === req.params.move);
    if (!move) throw Error("找不到这个手法");
    raw.moves = raw.moves.filter((m: { id: string }) => m.id !== move.id);
    writeJson(safe(dir, "analysis.json"), raw);
    if (move.shot && fs.existsSync(safe(dir, "shots", move.shot))) trash(safe(dir, "shots", move.shot));
    onChange();
    res.json({ ok: true });
  });
  r.post("/styles/:id/use", body, (req, res) => {
    const s = readStyle(req.params.id);
    const p = readProject(filename.parse(req.body.projectSlug));
    p.sources.styleId = s.id;
    writeJson(safe("projects", p.slug, "project.json"), p);
    onChange();
    res.json({ ok: true });
  });

  // ---- 成品交付后删除剪辑过程文件：确认后移到 Mac 废纸篓，用户自己决定要不要清空 ----
  r.get("/projects/:slug/cleanup", (req, res) => {
    res.json(cleanupPlan(filename.parse(req.params.slug)));
  });
  r.post("/projects/:slug/cleanup", body, async (req, res) => {
    const slug = filename.parse(req.params.slug);
    const plan = cleanupPlan(slug);
    if (!plan.ready) throw Error(plan.reason);
    const wanted = new Set(z.array(z.string()).min(1).parse(req.body.paths));
    const items = plan.items.filter((i) => wanted.has(i.path));
    if (items.length !== wanted.size) throw Error("清理列表已变化，请刷新");
    // macOS 自带的 /usr/bin/trash：和访达「移到废纸篓」一样，可以「放回原处」
    await run("/usr/bin/trash", items.map((it) => safe(it.path)));
    const left = items.filter((it) => fs.existsSync(safe(it.path)));
    if (left.length) throw Error("有 " + left.length + " 个文件没能移到废纸篓，请重试");
    // 01–06 清空后连空文件夹一起去掉（只删真正空的，.DS_Store 不算内容）
    for (const d of stageDirs.slice(0, 6)) {
      const dir = safe("projects", slug, d);
      if (!fs.existsSync(dir)) continue;
      const rest = fs.readdirSync(dir).filter((n) => n !== ".DS_Store");
      if (!rest.length) fs.rmSync(dir, { recursive: true, force: true });
    }
    const p = readProject(slug);
    const prefix = "projects/" + slug + "/";
    const removed = items.map((i) => i.path);
    for (const st of p.stages) {
      const keep = (f: string) => !removed.some((r) => (prefix + f).startsWith(r));
      st.files = st.files.filter(keep);
      if (st.userFiles) st.userFiles = st.userFiles.filter(keep);
    }
    const vid = p.sources.voiceoverId;
    if (vid && removed.some((r) => r.startsWith("voiceovers/" + vid + "/"))) {
      const metaFile = safe("voiceovers", vid, "meta.json");
      writeJson(metaFile, { ...json(metaFile), fileRemoved: true });
    }
    const freed = items.reduce((n, i) => n + i.size, 0);
    p.cleanup = { at: now(), freedBytes: freed, removed, to: "废纸篓" };
    writeJson(safe("projects", slug, "project.json"), p);
    onChange();
    res.json({ ok: true, freedBytes: freed });
  });

  // ---- 删除整个项目 / 导入的成品 ----
  r.get("/deletion/:source/:id", (req, res) => {
    res.json(deletionPlan(req.params.source, filename.parse(req.params.id)));
  });
  r.delete("/projects/:slug", (req, res) => {
    const slug = filename.parse(req.params.slug);
    const { reason } = deletionPlan("project", slug);
    if (reason) throw Error(reason);
    trashProject(slug);
    onChange();
    res.json({ ok: true });
  });
  r.delete("/deliveries/import/:id", (req, res) => {
    trash(importDir(readImport(req.params.id).id));
    onChange();
    res.json({ ok: true });
  });

  // ---- 风格库审核：打勾的入库，没打勾的删除（移到工作台回收站） ----
  r.post("/library/review", body, (req, res) => {
    const Ref = z.object({ ref: filename, id: filename });
    const input = z
      .object({
        styles: z.object({ keep: z.array(filename), drop: z.array(filename) }),
        moves: z.object({ keep: z.array(Ref), drop: z.array(Ref) }),
      })
      .parse(req.body);
    for (const id of [...input.styles.keep, ...input.styles.drop]) {
      const st = readStyle(id);
      if (st.status !== "pending") throw Error("「" + st.name + "」已经不在待审核里了，请刷新");
    }
    // 入库 = 改成 approved，并从待审核区 inbox/ 搬进 library/（只有 library/ 会推送到 GitHub）
    const toLibrary = (from: string) => {
      const to = from.replace(/^inbox\//, "library/");
      if (fs.existsSync(safe(to))) throw Error("library 里已经有同名目录：" + to + "，请先处理");
      fs.renameSync(safe(from), safe(to));
    };
    for (const id of input.styles.keep) {
      const raw = json(styleDir(id), "meta.json");
      writeJson(safe(styleDir(id), "meta.json"), { ...raw, status: "approved", updatedAt: now() });
      if (styleRoot(id).startsWith("inbox/")) toLibrary(styleRoot(id));
    }
    for (const id of input.styles.drop) trash(styleDir(id));
    const byRef = new Map<string, { keep: string[]; drop: string[] }>();
    for (const [k, list] of [["keep", input.moves.keep], ["drop", input.moves.drop]] as const)
      for (const m of list) {
        const e = byRef.get(m.ref) || { keep: [], drop: [] };
        e[k].push(m.id);
        byRef.set(m.ref, e);
      }
    for (const [refId, e] of byRef) {
      const dir = refRoot(readReference(refId).id);
      const raw = json(dir, "analysis.json");
      for (const m of raw.moves)
        if (e.keep.includes(m.id)) m.status = "approved";
      for (const m of raw.moves.filter((m: { id: string }) => e.drop.includes(m.id)))
        if (m.shot && fs.existsSync(safe(dir, "shots", m.shot))) trash(safe(dir, "shots", m.shot));
      raw.moves = raw.moves.filter((m: { id: string }) => !e.drop.includes(m.id));
      writeJson(safe(dir, "analysis.json"), raw);
      if (!dir.startsWith("inbox/")) continue;
      // 待审核区的参考：留下了手法就搬进 library/（去掉视频链接和作者），一条都没留就整条移到回收站
      if (raw.moves.length) {
        const meta = json(dir, "meta.json");
        delete meta.url;
        delete meta.creator;
        writeJson(safe(dir, "meta.json"), meta);
        toLibrary(dir);
        // 手法归入的是已入库的风格时，把这条参考记进那套风格的 referenceIds
        for (const sid of new Set<string>(raw.moves.map((m: { styleId?: string }) => m.styleId).filter(Boolean))) {
          if (!fs.existsSync(safe("library/styles", sid, "meta.json"))) continue;
          const sm = json("library/styles", sid, "meta.json");
          if ((sm.referenceIds || []).includes(refId)) continue;
          writeJson(safe("library/styles", sid, "meta.json"), {
            ...sm,
            referenceIds: [...(sm.referenceIds || []), refId],
            updatedAt: now(),
          });
        }
      } else trash(dir);
    }
    onChange();
    res.json({ ok: true });
  });
  // 改手法的适用场景、名字、说明（审核时和入库后都能改）
  r.patch("/references/:id/moves/:move", body, (req, res) => {
    const ref = readReference(req.params.id);
    const patch = z
      .object({
        scene: z.string().trim().max(200).optional(),
        name: z.string().trim().min(1).max(60).optional(),
        desc: z.string().trim().max(1000).optional(),
      })
      .parse(req.body);
    const dir = refRoot(ref.id);
    const raw = json(dir, "analysis.json");
    const m = raw.moves.find((x: { id: string }) => x.id === req.params.move);
    if (!m) throw Error("找不到这个手法");
    Object.assign(m, patch);
    writeJson(safe(dir, "analysis.json"), raw);
    onChange();
    res.json({ ok: true });
  });
  // 从「分析视频」列表移除：只把上传的视频 / 截图移到回收站，并从列表隐藏；
  // 拆出来的手法（analysis.json + shots/）和风格都保留，不受影响
  r.delete("/references/:id", (req, res) => {
    const ref = readReference(req.params.id);
    const dir = refRoot(ref.id);
    for (const f of ref.media)
      if (fs.existsSync(safe(dir, "media", f))) trash(safe(dir, "media", f));
    writeJson(safe(dir, "meta.json"), { ...json(dir, "meta.json"), media: [], hidden: true });
    onChange();
    res.json({ ok: true });
  });
  // ---- 回收站 ----
  const TrashIds = z.array(z.string().min(1).max(300)).min(1);
  const trashEntry = (id: string) => {
    const name = filename.parse(id);
    if (name.startsWith(".") || !fs.existsSync(safe(".trash", name))) throw Error("回收站里没有这一项，请刷新");
    return name;
  };
  r.get("/trash", (_req, res) => {
    res.json({ ...trashInfo(), items: trashList() });
  });
  r.get("/trash/preview/:id", (req, res) => {
    const hit = findPreview(safe(".trash", trashEntry(req.params.id)));
    if (!hit) {
      res.sendStatus(404);
      return;
    }
    res.set("X-Content-Type-Options", "nosniff").sendFile(hit, { dotfiles: "allow" });
  });
  // 清空回收站 = 全部移到 Mac 废纸篓（用户在废纸篓里还能放回原处，最后由用户自己清空）
  r.post("/trash/empty", body, async (req, res) => {
    z.literal(true).parse(req.body.confirm);
    const before = trashInfo();
    const records = trashRecords();
    for (const id of trashEntries()) {
      // 去掉回收站加的随机前缀，废纸篓里显示原来的名字
      const clean = id.replace(/^[0-9a-f-]{36}-/, "") || id;
      const wrap = safe(".trash", "." + randomUUID());
      fs.mkdirSync(wrap);
      fs.renameSync(safe(".trash", id), path.join(wrap, clean));
      try {
        await run("/usr/bin/trash", [path.join(wrap, clean)]);
      } catch (e) {
        fs.renameSync(path.join(wrap, clean), safe(".trash", id)); // 没移成功就放回工作台回收站
        fs.rmSync(wrap, { recursive: true, force: true });
        throw e;
      }
      fs.rmSync(wrap, { recursive: true, force: true });
      delete records[id];
    }
    saveTrashRecords(records);
    onChange();
    res.json({ ok: true, moved: before.count, bytes: before.bytes });
  });
  // 放回原处（原位置已经有同名东西、或不知道原位置的不放）
  r.post("/trash/restore", body, (req, res) => {
    const ids = TrashIds.parse(req.body.ids).map(trashEntry);
    const records = trashRecords();
    const done: string[] = [],
      skipped: string[] = [];
    for (const id of ids) {
      const from = records[id]?.from;
      if (!from) {
        skipped.push(id + "（不知道原来在哪）");
        continue;
      }
      const target = safe(from);
      if (fs.existsSync(target)) {
        skipped.push(id + "（原位置已有同名的）");
        continue;
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.renameSync(safe(".trash", id), target);
      if (/^projects\/[^/]+$/.test(from)) returnTasks(target);
      delete records[id];
      done.push(id);
    }
    saveTrashRecords(records);
    onChange();
    res.json({ ok: true, restored: done.length, skipped });
  });

  // ---- 默认素材 ----
  r.get("/presets/:id/:key", (req, res) => {
    const p = readPreset(req.params.id);
    const key = z.enum(["file", "preview", "detail"]).parse(req.params.key);
    const name = p[key];
    if (!name) {
      res.sendStatus(404);
      return;
    }
    res.set("X-Content-Type-Options", "nosniff").sendFile(safe(presetDir(p.id), name), { dotfiles: "allow" });
  });
  r.post("/preset-import", async (req, res) => {
    const name = filename.parse(req.query.name);
    const kind = z.enum(presetKinds).parse(req.query.kind);
    if (!/\.(jpe?g|png|webp|mp4|mov)$/i.test(name)) throw Error("支持 JPG、PNG、WEBP、MP4、MOV");
    const dir = await receive(req, name);
    try {
      const video = /\.(mp4|mov)$/i.test(name);
      let preview: string | undefined = video ? "preview.jpg" : undefined;
      if (video)
        try {
          await run("ffmpeg", ["-nostdin", "-loglevel", "error", "-ss", "1", "-i", safe(dir, name), "-frames:v", "1", "-vf", "scale=960:-2", "-q:v", "4", safe(dir, "preview.jpg")]);
        } catch {
          preview = undefined;
        }
      const id = makeId("library/presets", stem(name));
      writeJson(
        safe(dir, "meta.json"),
        Preset.parse({ id, kind, name: stem(name), file: name, ...(preview ? { preview } : {}), createdAt: now(), updatedAt: now() }),
      );
      fs.renameSync(dir, presetDir(id));
      onChange();
      res.json({ id });
    } catch (e) {
      if (fs.existsSync(dir)) trash(dir);
      throw e;
    }
  });
  r.patch("/presets/:id", body, (req, res) => {
    const p = readPreset(req.params.id);
    const patch = z
      .object({
        name: z.string().trim().min(1).max(100).optional(),
        note: z.string().max(4000).optional(),
        isDefault: z.literal(true).optional(),
      })
      .parse(req.body);
    // 同一类只能有一个默认
    if (patch.isDefault)
      for (const other of scanPresets([]))
        if (other.kind === p.kind && other.id !== p.id && other.isDefault) {
          const raw = json(presetDir(other.id), "meta.json");
          delete raw.isDefault;
          writeJson(safe(presetDir(other.id), "meta.json"), raw);
        }
    const raw = json(presetDir(p.id), "meta.json");
    writeJson(safe(presetDir(p.id), "meta.json"), Preset.parse({ ...raw, ...patch, updatedAt: now() }));
    onChange();
    res.json({ ok: true });
  });
  r.delete("/presets/:id", (req, res) => {
    const p = readPreset(req.params.id);
    trash(presetDir(p.id));
    onChange();
    res.json({ ok: true });
  });

  // ---- AI 产品 logo ----
  r.get("/logos/:id", (req, res) => {
    const l = readLogoManifest().logos.find((x) => x.id === req.params.id);
    if (!l || !fs.existsSync(safe("library/logos", l.file))) {
      res.sendStatus(404);
      return;
    }
    res.set("X-Content-Type-Options", "nosniff").sendFile(safe("library/logos", l.file), { dotfiles: "allow" });
  });
  r.post("/logo-import", async (req, res) => {
    const name = filename.parse(req.query.name);
    if (!/\.(png|jpe?g|webp)$/i.test(name)) throw Error("logo 支持 PNG、JPG、WEBP");
    const dir = await receive(req, name);
    try {
      const id = logoId(name);
      const display = stem(name).replace(/[\s_-]*logo[\s_-]*/gi, " ").trim() || id;
      const file = id + path.extname(name).toLowerCase();
      const m = readLogoManifest();
      const old = m.logos.find((x) => x.id === id);
      // 同名覆盖（旧文件进工作台回收站）
      if (old && fs.existsSync(safe("library/logos", old.file))) trash(path.posix.join("library/logos", old.file));
      fs.mkdirSync(safe("library/logos"), { recursive: true });
      fs.renameSync(safe(dir, name), safe("library/logos", file));
      m.logos = [...m.logos.filter((x) => x.id !== id), LogoEntry.parse({ ...(old || {}), id, name: old?.name || display, file })];
      saveLogoManifest(m);
      onChange();
      res.json({ id });
    } finally {
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  r.delete("/logos/:id", (req, res) => {
    const m = readLogoManifest();
    const l = m.logos.find((x) => x.id === req.params.id);
    if (!l) throw Error("没有这个 logo");
    if (fs.existsSync(safe("library/logos", l.file))) trash(path.posix.join("library/logos", l.file));
    m.logos = m.logos.filter((x) => x.id !== l.id);
    saveLogoManifest(m);
    onChange();
    res.json({ ok: true });
  });

  // ---- 剪辑流程 / 精剪提示词 ----
  r.put("/guides/:key", body, (req, res) => {
    const key = z.enum(Object.keys(guideFiles) as [GuideKey, ...GuideKey[]]).parse(req.params.key);
    const text = z.string().max(200000).parse(req.body.text);
    atomic(safe("guides", guideFiles[key]), text.endsWith("\n") ? text : text + "\n");
    onChange();
    res.json({ ok: true });
  });

  // 先用默认设置：不填问卷，关掉中控上的提醒
  r.post("/setup/skip", body, (_req, res) => {
    writeJson(safe("guides", "设定.json"), { ...readSetup([]), done: true });
    onChange();
    res.json({ ok: true });
  });

  // ---- 成品 ----
  const Source = z.enum(["project", "import"]);
  function locate(source: string, id: string) {
    if (Source.parse(source) === "project") {
      const slug = filename.parse(id);
      const f = projectFinal(slug);
      if (!f) throw Error("这个项目还没有成片");
      return { file: safe(f.dir, f.name), dir: f.dir };
    }
    const d = readImport(id);
    return { file: safe(importDir(d.id), d.file), dir: importDir(d.id), d };
  }
  r.post("/delivery-import", async (req, res) => {
    const name = filename.parse(req.query.name);
    if (!videoExt.test(name)) throw Error("支持 MP4、MOV、M4V");
    const dir = await receive(req, name);
    try {
      const info = await probe(safe(dir, name));
      if (!info.video) throw Error(name + " 没有画面");
      let thumb: string | undefined = "thumb.jpg";
      try {
        await run("ffmpeg", [
          "-nostdin",
          "-loglevel",
          "error",
          "-ss",
          String(Math.min(1, (info.durationSec || 0) / 2)),
          "-i",
          safe(dir, name),
          "-frames:v",
          "1",
          "-vf",
          "scale=640:360:force_original_aspect_ratio=decrease",
          "-q:v",
          "3",
          safe(dir, thumb),
        ]);
      } catch {
        thumb = undefined;
      }
      const id = makeId("deliveries", stem(name));
      writeJson(
        safe(dir, "meta.json"),
        Delivery.parse({
          id,
          title: stem(name),
          file: name,
          ...(thumb ? { thumb } : {}),
          durationSec: info.durationSec,
          width: info.video.width,
          height: info.video.height,
          publishes: [],
          createdAt: now(),
        }),
      );
      fs.renameSync(dir, importDir(id));
      onChange();
      res.json({ id });
    } catch (e) {
      if (fs.existsSync(dir)) trash(dir);
      throw e;
    }
  });
  r.get("/deliveries/:source/:id/:key", (req, res) => {
    const key = z.enum(["file", "thumb"]).parse(req.params.key);
    const loc = locate(req.params.source, req.params.id);
    const projectCover = safe(loc.dir, "横封面.jpg");
    const target =
      key === "file"
        ? loc.file
        : loc.d?.thumb
          ? safe(loc.dir, loc.d.thumb)
          : !loc.d && fs.existsSync(projectCover)
            ? projectCover
            : undefined;
    if (!target) {
      res.sendStatus(404);
      return;
    }
    res
      .set("X-Content-Type-Options", "nosniff")
      .sendFile(target, { dotfiles: "allow" });
  });
  r.patch("/deliveries/:source/:id", body, (req, res) => {
    const patch = z
      .object({
        title: z.string().trim().min(1).max(200).optional(),
        // 不能用 PublishInfo 里带 default([]) 的那个：只改标题时会把发布记录清空
        publishes: z.array(Publish).optional(),
        note: z.string().trim().max(2000).optional(),
      })
      .parse(req.body);
    const loc = locate(req.params.source, req.params.id);
    const metaFile = loc.d
      ? safe(loc.dir, "meta.json")
      : safe(loc.dir, "publish.json");
    const raw = fs.existsSync(metaFile) ? json(metaFile) : { publishes: [] };
    const next = { ...raw, ...patch };
    if (!loc.d) delete next.title; // 项目成品标题跟项目走
    if (patch.note === "") delete next.note;
    writeJson(metaFile, loc.d ? Delivery.parse(next) : PublishInfo.parse(next));
    onChange();
    res.json({ ok: true });
  });
  r.post("/deliveries/:source/:id/reveal", async (req, res) => {
    const loc = locate(req.params.source, req.params.id);
    await run("open", ["-R", loc.file]);
    res.json({ ok: true });
  });
  return r;
}
