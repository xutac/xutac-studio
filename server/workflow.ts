import mammoth from "mammoth";
import express from "express";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import {
  filename,
  checks,
  stageDirs,
  Cuts,
  Kind,
  QaDecisions,
  type ProjectDoc,
  type ScriptDoc,
  type FolderScan,
  type Role,
} from "../shared/schema";
import {
  readProject,
  readVoice,
  readScript,
  serialize,
  cues,
  parseScript,
  catalog,
} from "./catalog";
import { safe, atomic, writeJson, json, readAsset, trash, refRoot } from "./storage";
import { scanPresets, readPreset, mergePairings, readSetup } from "./extras";
const run = promisify(execFile);
const now = () => new Date().toISOString();
export function unique(dir: string | string[], name: string, ext = "") {
  const base = Array.from(name).slice(0, 70).join("");
  const dirs = Array.isArray(dir) ? dir : [dir];
  const taken = (n: string) => dirs.some((d) => fs.existsSync(safe(d, n + ext)));
  let result = base;
  for (let n = 2; taken(result); n++)
    result = base + "-" + n;
  return result;
}
export function makeId(dir: string | string[], title: string, ext = "") {
  const date = new Date();
  const day = [
    date.getFullYear(),
    ...[date.getMonth() + 1, date.getDate()].map((n) =>
      String(n).padStart(2, "0"),
    ),
  ].join("");
  return unique(dir, day + "-" + title.replace(/[^\p{L}\p{N}_-]+/gu, "-"), ext);
}
function projectFile(p: ProjectDoc) {
  return safe("projects", p.slug, "project.json");
}
function scriptFile(id: string) {
  return safe("scripts", filename.parse(id) + ".md");
}
function historyDir() {
  fs.mkdirSync(safe("scripts/.history"), { recursive: true });
  return "scripts/.history";
}
function scriptHistory(id: string) {
  return fs
    .readdirSync(safe(historyDir()))
    .filter(
      (n) =>
        n.startsWith(id + "-v") && /^\d+\.md$/.test(n.slice(id.length + 2)),
    )
    .map((n) => parseScript(fs.readFileSync(safe(historyDir(), n), "utf8")))
    .sort((a, b) => b.version - a.version);
}
// Linked metadata updates are synchronous so uploads and edits cannot interleave at publish time.
export function commit(files: Map<string, string>) {
  const before = new Map<string, Buffer | undefined>();
  try {
    for (const [target, content] of files) {
      const previous = fs.existsSync(target)
        ? fs.readFileSync(safe(target))
        : undefined;
      atomic(target, content);
      before.set(target, previous);
    }
  } catch (e) {
    for (const [target, previous] of before) {
      if (previous) atomic(target, previous);
      else trash(target);
    }
    throw e;
  }
}
const pretty = (v: unknown) => JSON.stringify(v, null, 2) + "\n";
function registerAsset(
  files: Map<string, string>,
  p: ProjectDoc,
  id: string,
  kind: Kind,
) {
  const { asset, raw } = readAsset(kind, id);
  const rel = path.posix.join("..", "..", "library", kind, id, asset.file);
  if (!asset.usedIn.includes(p.slug))
    files.set(
      safe("library", kind, id, "meta.json"),
      pretty({ ...raw, usedIn: [...asset.usedIn, p.slug], updatedAt: now() }),
    );
  if (kind === "b-roll" && !p.sources.brollIds.includes(id))
    p.sources.brollIds.push(id);
  return rel;
}
function filesIn(slug: string, dir: string, pattern: RegExp) {
  const folder = safe("projects", slug, dir);
  if (!fs.existsSync(folder)) return [];
  // 自己逐层走，不进符号链接（如 Remotion 工程里指向共享运行库的 node_modules）、
  // 不进 node_modules / .git：Node 的 recursive readdir 会顺着符号链接走，触发 safe() 报错
  const base = safe("projects", slug);
  const out: string[] = [];
  const walk = (abs: string) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (e.isSymbolicLink() || e.name === "node_modules" || e.name === ".git") continue;
      const child = path.join(abs, e.name);
      if (e.isDirectory()) walk(child);
      else if (e.isFile() && pattern.test(e.name)) out.push(path.relative(base, child));
    }
  };
  walk(folder);
  return out.sort();
}
// 媒体文件的修改时间（毫秒），前端拼进 URL，改版覆盖同名文件后浏览器不再用旧缓存
function mediaVersions(slug: string) {
  const out: Record<string, number> = {};
  for (const dir of stageDirs)
    for (const rel of filesIn(slug, dir, /\.(mp4|mov|png|jpe?g|webm)$/i)) {
      if (rel.includes("node_modules")) continue;
      out[rel] = Math.round(fs.statSync(safe("projects", slug, rel)).mtimeMs);
    }
  return out;
}
function readText(slug: string, rel: string) {
  const file = safe("projects", slug, rel);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
}
function review(slug: string) {
  const file = safe("projects", slug, stageDirs[2], "review.json");
  return fs.existsSync(file)
    ? z
        .object({ checked: z.array(z.string()).default([]) })
        .passthrough()
        .parse(json(file))
    : { checked: [] };
}
// 每期的素材文件夹：用户自己的，工作台只读
const videoRe = /\.(mp4|mov|m4v)$/i;
const noAccess = (e: unknown) => ["EPERM", "EACCES"].includes((e as NodeJS.ErrnoException)?.code || "");
const accessHelp = (folder: string) =>
  Error("Mac 不允许工作台读取这个文件夹：" + folder + "。请到「系统设置 → 隐私与安全性 → 文件与文件夹」允许 node 访问，再重启工作台");
function realFolder(folder: string) {
  if (!path.isAbsolute(folder)) throw Error("文件夹路径不对：" + folder);
  try {
    const st = fs.statSync(folder, { throwIfNoEntry: false });
    if (!st) throw Error("找不到这个文件夹：" + folder);
    if (!st.isDirectory()) throw Error("这不是文件夹：" + folder);
    return fs.realpathSync(folder);
  } catch (e) {
    throw noAccess(e) ? accessHelp(folder) : e;
  }
}
// 文件夹里的文件（只读），防止 ../ 跳出文件夹
export function folderFile(folder: string, rel: string) {
  const root = realFolder(folder);
  const target = path.resolve(root, rel);
  if (!target.startsWith(root + path.sep)) throw Error("路径超出项目文件夹");
  return target;
}
// 找最外层和下一层子文件夹里的视频、字幕（返回相对路径，最外层的排前面）
export function scanFolder(folder: string): FolderScan {
  const root = realFolder(folder);
  const list = (dir: string) =>
    fs
      .readdirSync(path.join(root, dir), { withFileTypes: true })
      .filter((e) => !e.name.startsWith("."))
      .sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
  let entries: fs.Dirent[];
  try {
    entries = list("");
  } catch (e) {
    throw noAccess(e) ? accessHelp(folder) : e;
  }
  const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const files = entries.filter((e) => e.isFile()).map((e) => e.name);
  for (const d of dirs)
    try {
      files.push(...list(d).filter((e) => e.isFile()).map((e) => d + "/" + e.name));
    } catch {
      // 读不了的子文件夹跳过
    }
  const videos = files.filter((f) => videoRe.test(f));
  const srts = files.filter((f) => /\.srt$/i.test(f));
  const scripts = [
    ...dirs.filter((d) => /脚本|script/i.test(d)),
    ...files.filter((f) => !f.includes("/") && /\.(md|txt|docx)$/i.test(f)),
  ];
  // 原片：名字带「口播 / 原片」的（先看文件名，再看子文件夹名）。有好几个时选开场那段，分不出就让用户选。
  // 都没有时取最外层最大的视频；只有子文件夹里有视频时不猜
  const size = (f: string) => fs.statSync(path.join(root, f)).size;
  const spoken = /口播|原片/;
  const byName = videos.filter((f) => spoken.test(path.basename(f)));
  const named = byName.length ? byName : videos.filter((f) => spoken.test(f));
  const original =
    named.length > 1
      ? named.find((f) => /开场|开头|完整/.test(path.basename(f)))
      : named[0] || videos.filter((f) => !f.includes("/")).sort((a, b) => size(b) - size(a))[0];
  // 第一版 SRT：优先同一文件夹里、和原片名字开头最像的
  const like = (f: string) => {
    if (!original) return 0;
    const [a, b] = [path.parse(f).name, path.parse(original).name];
    let n = 0;
    while (n < a.length && a[n] === b[n]) n++;
    return n * 2 + (path.dirname(f) === path.dirname(original) ? 1 : 0);
  };
  const firstSrt = [...srts].sort((a, b) => like(b) - like(a))[0];
  return { folder: root, videos, srts, scripts, dirs, original, firstSrt, script: scripts[0] };
}
export function workflow(getTasks: () => ReturnType<typeof catalog>["tasks"]) {
  const r = express.Router();
  // 不再有「交给 AI」按钮：新建项目、确认粗剪、确认样片时自动建好下一步的任务
  const by = (role: Role) => {
    const name = readSetup([]).roles[role];
    return name ? "（建议 " + name + "）" : "";
  };
  const autoNotes = (): Record<number, string> => ({
    1: "粗剪" + by("roughcut") + "：按项目素材文件夹里的原片和第一版 SRT 列出删减清单（只列不剪），等用户勾选确认。",
    2: "精剪" + by("finecut") + "：粗剪已确认、口播已定稿。开工前先在对话里跟用户对一遍思路（风格、节奏、开场、每段素材、全屏动效、人像和背景），用户同意后再做环节 2（分镜），接着做环节 3（预览样片），然后停下等用户确认样片。",
    4: "样片已确认" + by("finecut") + "。从环节 4 开始连续做完环节 4（字幕·画面·动效）、5（声音），渲染 720p 整片预览到 06-qa/preview-720p.mp4，然后建一个环节 6 质检任务" + by("qa") + "并停下。",
    7: "质检通过" + by("deliver") + "。交付 07-deliver/ 默认三样：高清 final.mp4、横封面.jpg（1440×1080）、竖封面.jpg（1080×1440）；guides/我的要求.md 里另有规定的按那份来。",
  });
  function queueStage(changes: Map<string, string>, slug: string, n: number) {
    const busy = getTasks().some(
      (t) =>
        t.type === "run_stage" &&
        t.target.projectSlug === slug &&
        ["pending", "running"].includes(t.status),
    );
    if (busy) return;
    const stamp = now(),
      id = unique(
        "tasks",
        stamp.slice(0, 19).replace(/[-:]/g, "").replace("T", "-") + "-run_stage",
        ".json",
      );
    changes.set(
      safe("tasks", id + ".json"),
      pretty({
        id,
        type: "run_stage",
        status: "pending",
        target: { projectSlug: slug, stage: n },
        note: autoNotes()[n] || "继续做第 " + n + " 步。",
        createdAt: stamp,
      }),
    );
  }
  const body = express.json({ limit: "8mb" });
  const title = z.string().trim().min(1).max(200);
  r.post(
    "/scripts/import",
    express.raw({ type: () => true, limit: "32mb" }),
    async (req, res) => {
      const name = filename.parse(req.query.name),
        ext = path.extname(name).toLowerCase(),
        title = path.parse(name).name;
      if (![".docx", ".md", ".txt"].includes(ext))
        throw Error("支持 MD、TXT 和 DOCX");
      const bytes: Buffer = req.body;
      const converter = mammoth as typeof mammoth & {
        convertToMarkdown: typeof mammoth.convertToHtml;
      };
      const body =
        ext === ".docx"
          ? (
              await converter.convertToMarkdown(
                { buffer: bytes },
                {
                  includeEmbeddedStyleMap: false,
                  externalFileAccess: false,
                  convertImage: mammoth.images.imgElement(async () => ({
                    src: "",
                  })),
                },
              )
            ).value.replace(/!\[[^\]]*\]\(\)/g, "")
          : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      const id = makeId("scripts", title, ".md");
      const original = safe("scripts/.originals", id);
      fs.mkdirSync(original, { recursive: true });
      try {
        atomic(safe(original, name), bytes);
        atomic(
          scriptFile(id),
          serialize({
            id,
            title,
            body,
            version: 1,
            status: "草稿",
            updatedAt: now(),
          }),
        );
      } catch (e) {
        trash(original);
        throw e;
      }
      res.json({ id });
    },
  );
  r.post("/scripts", body, (req, res) => {
    const input = z
      .object({
        title,
        body: z.string(),
        status: z.enum(["定稿", "草稿"]).default("草稿"),
      })
      .parse(req.body);
    const id = makeId("scripts", input.title, ".md");
    const doc = { ...input, id, version: 1, updatedAt: now() };
    atomic(scriptFile(id), serialize(doc));
    res.json({ id });
  });
  r.put("/scripts/:id", body, (req, res) => {
    const old = readScript(req.params.id);
    const input = z
      .object({
        title,
        body: z.string(),
        status: z.enum(["草稿", "定稿"]),
        version: z.number(),
      })
      .parse(req.body);
    if (old.version !== input.version) {
      res.status(409).json({ error: "脚本已更新，请重新载入最新版本后保存" });
      return;
    }
    const doc: ScriptDoc = {
      ...old,
      ...input,
      version: old.version + 1,
      updatedAt: now(),
    };
    const history = safe(historyDir(), old.id + "-v" + old.version + ".md");
    if (fs.existsSync(history)) throw Error("该版本的历史文件已存在");
    commit(
      new Map([
        [history, fs.readFileSync(scriptFile(old.id), "utf8")],
        [scriptFile(old.id), serialize(doc)],
      ]),
    );
    res.json({ id: doc.id });
  });
  r.get("/scripts/:id/history", (req, res) =>
    res.json(scriptHistory(filename.parse(req.params.id))),
  );
  r.get("/scripts/:id/export", (req, res) =>
    res.download(scriptFile(req.params.id)),
  );
  // Stream large recordings to disk; only the short SRT travels as JSON.
  r.post("/voice-uploads", async (req, res) => {
    const name = filename.parse(req.query.name);
    if (!/\.(mp4|mov|m4v|webm|mp3|m4a|aac|wav|flac|ogg)$/i.test(name))
      throw Error("不支持此口播格式");
    const token = randomUUID(),
      dir = safe(".cache", "voice-" + token);
    fs.mkdirSync(dir);
    try {
      await pipeline(
        req,
        fs.createWriteStream(safe(dir, name), { flags: "wx" }),
      );
      const { stdout } = await run("ffprobe", [
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-format_whitelist",
        "mov,mp3,wav,flac,ogg,aac,matroska,webm",
        "-show_entries",
        "format=duration:stream=codec_type",
        "-of",
        "json",
        safe(dir, name),
      ]);
      const info = JSON.parse(stdout);
      if (
        !info.streams?.some((s: { codec_type: string }) =>
          ["audio", "video"].includes(s.codec_type),
        )
      )
        throw Error("无音视频轨");
      writeJson(safe(dir, "upload.json"), {
        name,
        durationSec: Number(info.format.duration) || undefined,
      });
      res.json({ token });
    } catch (e) {
      trash(dir);
      throw e;
    }
  });
  r.post("/voiceovers", body, (req, res) => {
    const { token, scriptId, srt } = z
      .object({
        token: z.uuid(),
        scriptId: filename,
        srt: z.string().optional(),
      })
      .parse(req.body);
    const script = readScript(scriptId);
    if (srt !== undefined && !cues(srt).length)
      throw Error("SRT 中没有有效字幕");
    const stage = safe(".cache", "voice-" + token),
      { name, durationSec } = json(stage, "upload.json");
    const file = filename.parse(name),
      id = makeId("voiceovers", path.parse(file).name);
    const dir = safe("voiceovers", id);
    if (srt) atomic(safe(stage, "subtitle.srt"), srt);
    writeJson(safe(stage, "meta.json"), {
      id,
      title: path.parse(file).name,
      file,
      durationSec,
      scriptId,
      srtSource: srt ? "imported" : undefined,
      srt: srt ? "subtitle.srt" : undefined,
      createdAt: now(),
    });
    fs.renameSync(stage, dir);
    try {
      trash(safe(dir, "upload.json"));
      atomic(scriptFile(scriptId), serialize({ ...script, voiceoverId: id }));
    } catch (e) {
      trash(dir);
      throw e;
    }
    res.json({ id });
  });
  r.post("/voiceovers/:id/srt", body, (req, res) => {
    const id = filename.parse(req.params.id),
      v = readVoice(id),
      srt = z.string().parse(req.body.srt);
    if (v.srt) throw Error("此口播已有字幕");
    if (!cues(srt).length) throw Error("SRT 中没有有效字幕");
    commit(
      new Map([
        [safe("voiceovers", id, "subtitle.srt"), srt],
        [
          safe("voiceovers", id, "meta.json"),
          pretty({
            ...json("voiceovers", id, "meta.json"),
            srt: "subtitle.srt",
            srtSource: "imported",
          }),
        ],
      ]),
    );
    res.json({ ok: true });
  });
  r.get("/voiceovers/:id/media", (req, res) => {
    const v = readVoice(req.params.id);
    res.sendFile(safe("voiceovers", v.id, v.file));
  });
  // 弹出 Mac 的「选择文件夹」窗口
  r.post("/pick-folder", body, async (_req, res) => {
    try {
      const { stdout } = await run("osascript", [
        "-e",
        'POSIX path of (choose folder with prompt "单击选中这一期的文件夹就行，不用点进去（里面的文件是灰色的，属于正常）")',
      ]);
      const folder = stdout.trim().replace(/\/$/, "");
      res.json(scanFolder(folder));
    } catch (e) {
      if (String(e).includes("-128")) res.json({ cancelled: true });
      else throw e;
    }
  });
  r.post("/scan-folder", body, (req, res) => {
    res.json(scanFolder(z.string().min(1).parse(req.body.folder)));
  });
  r.post("/projects/:slug/open-folder", body, async (req, res) => {
    const p = readProject(req.params.slug);
    if (!p.folder) throw Error("这个项目没有关联素材文件夹");
    await run("open", [realFolder(p.folder)]);
    res.json({ ok: true });
  });
  r.get("/projects/:slug/original", (req, res) => {
    const p = readProject(req.params.slug);
    if (!p.folder || !p.sources.original) throw Error("这个项目没有关联原片");
    res.sendFile(folderFile(p.folder, p.sources.original));
  });
  r.post("/projects", body, (req, res) => {
    const input = z
      .object({
        title,
        scriptId: filename.optional(),
        voiceoverId: filename.optional(),
        brollIds: z.array(filename).default([]),
        templateId: filename.optional(),
        folder: z.string().optional(),
        original: z.string().optional(),
        firstSrt: z.string().optional(),
        script: z.string().optional(),
        background: filename.optional(),
        pip: filename.optional(),
        styleAuto: z.boolean().optional(),
      })
      .parse(req.body);
    // 默认素材：没选就用标了「默认」的
    const presets = scanPresets([]);
    const pickPreset = (id: string | undefined, kind: string) =>
      id ? readPreset(id).id : presets.find((x) => x.kind === kind && x.isDefault)?.id;
    const background = pickPreset(input.background, "背景"),
      pip = pickPreset(input.pip, "人像小窗");
    const folder = input.folder ? realFolder(input.folder) : undefined;
    for (const rel of [input.original, input.firstSrt, input.script])
      if (folder && rel) folderFile(folder, rel);
    const script = input.scriptId ? readScript(input.scriptId) : undefined,
      voice = input.voiceoverId ? readVoice(input.voiceoverId) : undefined;
    if (script && voice?.scriptId && voice.scriptId !== script.id)
      throw Error("所选口播属于其他脚本");
    const slug = makeId("projects", input.title);
    const p: ProjectDoc = {
      slug,
      title: input.title,
      createdAt: now(),
      ...(folder ? { folder } : {}),
      durations: { sourceSec: voice?.durationSec },
      format: { width: 1920, height: 1080, fps: 30 },
      sources: {
        scriptId: script?.id,
        voiceoverId: voice?.id,
        brollIds: [],
        referenceIds: input.templateId ? [input.templateId] : [],
        ...(input.original ? { original: input.original } : {}),
        ...(input.firstSrt ? { firstSrt: input.firstSrt } : {}),
        ...(input.script ? { script: input.script } : {}),
        ...(background ? { background } : {}),
        ...(pip ? { pip } : {}),
        ...(input.styleAuto ? { styleAuto: true } : {}),
      },
      stages: stageDirs.map((_, i) => ({
        n: i + 1,
        status: i ? "todo" : "doing",
        files: [],
      })),
    };
    const changes = new Map<string, string>();
    if (input.templateId)
      changes.set(
        safe("projects", slug, stageDirs[1], "template.json"),
        pretty(json(refRoot(input.templateId), "template.json")),
      );
    for (const id of new Set(input.brollIds))
      p.stages[3].files.push(registerAsset(changes, p, id, "b-roll"));
    if (p.stages[3].files.length)
      p.stages[3].userFiles = [...p.stages[3].files];
    if (script)
      changes.set(
        scriptFile(script.id),
        serialize({ ...script, projectSlug: slug }),
      );
    const dir = safe("projects", slug);
    fs.mkdirSync(dir);
    try {
      for (const s of stageDirs) fs.mkdirSync(safe(dir, s));
      changes.set(projectFile(p), pretty(p));
      queueStage(changes, slug, 1);
      commit(changes);
    } catch (e) {
      trash(dir);
      throw e;
    }
    res.json({ slug });
  });
  r.post("/projects/:slug/open", async (req, res) => {
    const p = readProject(req.params.slug);
    await run("open", [safe("projects", p.slug)]);
    res.json({ ok: true });
  });
  r.get("/projects/:slug/view", (req, res) => {
    const p = readProject(req.params.slug);
    const authors: Record<string, string> = {};
    for (const st of p.stages)
      for (const file of st.userFiles || []) authors[file] = "你";
    for (const t of getTasks().filter(
      (t) => t.target?.projectSlug === p.slug && t.claimedBy,
    )) {
      for (const f of t.result?.files || []) {
        authors[f.replace("projects/" + p.slug + "/", "")] = t.claimedBy!;
      }
    }
    const folder = safe("projects", p.slug, stageDirs[0]);
    const lines = fs.existsSync(safe(folder, "roughcut.md"))
      ? fs.readFileSync(safe(folder, "roughcut.md"), "utf8")
      : "";
    const uncertain =
      lines
        .match(
          /^#{1,6}[^\n]*拿不准的地方[^\n]*\n([\s\S]*?)(?=^#{1,6} |(?![\s\S]))/m,
        )?.[1]
        ?.trim() || "";
    const rough = {
      files: filesIn(
        p.slug,
        stageDirs[0],
        /^(roughcut\.(md|mp4)|cuts\.json|subtitle\.srt|words\.json)$/,
      ),
      video: fs.existsSync(safe(folder, "roughcut.mp4")),
      cuts: fs.existsSync(safe(folder, "cuts.json"))
        ? Cuts.parse(json(folder, "cuts.json"))
        : [],
      uncertain,
      srtCount: fs.existsSync(safe(folder, "subtitle.srt"))
        ? cues(fs.readFileSync(safe(folder, "subtitle.srt"), "utf8")).length
        : undefined,
      approved: fs.existsSync(safe(folder, "approved.json")),
    };
    const qaDecisionsFile = safe("projects", p.slug, stageDirs[5], "qa-decisions.json");
    let qaDecisions: QaDecisions = {};
    if (fs.existsSync(qaDecisionsFile)) {
      try {
        qaDecisions = QaDecisions.parse(json(qaDecisionsFile));
      } catch {
        qaDecisions = {};
      }
    }
    res.json({
      rough,
      frames: filesIn(p.slug, stageDirs[2], /\.(png|jpe?g|mp4)$/i),
      storyboard: readText(p.slug, stageDirs[1] + "/storyboard.md"),
      qaReport: readText(p.slug, stageDirs[5] + "/qa-report.md"),
      qaDecisions,
      qa: filesIn(p.slug, stageDirs[5] + "/out/qa", /\.(png|jpe?g)$/i),
      qaVideos: filesIn(p.slug, stageDirs[5], /\.mp4$/i).filter(
        (f) => !f.includes("/out/"),
      ),
      deliver: filesIn(p.slug, stageDirs[6], /.+/),
      checked: review(p.slug).checked,
      authors,
      versions: mediaVersions(p.slug),
    });
  });
  r.get("/projects/:slug/file", (req, res) => {
    const slug = filename.parse(req.params.slug),
      f = z.string().parse(req.query.path);
    const parts = f.split("/");
    parts.forEach((v) => filename.parse(v));
    if (!stageDirs.some((d) => d === parts[0])) throw Error("无效环节目录");
    const target = safe("projects", slug, ...parts);
    if (/\.(png|jpg|jpeg|mp4|mov)$/i.test(f)) res.sendFile(target);
    else res.download(target);
  });
  const stage = (v: unknown) =>
    z.coerce.number().int().min(1).max(7).parse(v) - 1;
  r.post("/projects/:slug/stages/:n/asset", body, (req, res) => {
    const p = readProject(req.params.slug),
      s = p.stages[stage(req.params.n)];
    const changes = new Map<string, string>();
    const rel = registerAsset(
      changes,
      p,
      filename.parse(req.body.id),
      Kind.parse(req.body.kind),
    );
    if (!s.files.includes(rel)) {
      s.files.push(rel);
      (s.userFiles ??= []).push(rel);
    }
    changes.set(projectFile(p), pretty(p));
    commit(changes);
    res.json({ ok: true });
  });
  r.post("/projects/:slug/stages/:n/upload", async (req, res) => {
    const slug = filename.parse(req.params.slug),
      i = stage(req.params.n),
      name = filename.parse(req.query.name);
    readProject(slug);
    const temp = safe(".cache", "stage-" + randomUUID());
    try {
      await pipeline(req, fs.createWriteStream(temp, { flags: "wx" }));
      const p = readProject(slug),
        dir = safe("projects", slug, stageDirs[i]),
        ext = path.extname(name);
      const file = unique(dir, path.basename(name, ext), ext) + ext;
      const dest = safe(dir, file);
      fs.renameSync(temp, dest);
      try {
        p.stages[i].files.push(stageDirs[i] + "/" + file);
        (p.stages[i].userFiles ??= []).push(stageDirs[i] + "/" + file);
        writeJson(projectFile(p), p);
      } catch (e) {
        trash(dest);
        throw e;
      }
      res.json({ ok: true });
    } catch (e) {
      if (fs.existsSync(temp)) trash(temp);
      throw e;
    }
  });
  r.post("/projects/:slug/review", body, (req, res) => {
    const p = readProject(req.params.slug),
      s = p.stages[2];
    const checked = z
      .array(z.enum(checks as [string, ...string[]]))
      .parse(req.body.checked);
    writeJson(safe("projects", p.slug, stageDirs[2], "review.json"), {
      ...review(p.slug),
      checked: [...new Set(checked)],
    });
    res.json({ ok: true, status: s.status });
  });
  r.post("/projects/:slug/qa/decisions", body, (req, res) => {
    const p = readProject(req.params.slug);
    const decisions = QaDecisions.parse(req.body.decisions ?? {});
    const cleaned: QaDecisions = {};
    for (const [k, v] of Object.entries(decisions)) {
      const comment = v.comment?.trim();
      if (v.decision || comment) {
        cleaned[k] = {
          ...(v.decision ? { decision: v.decision } : {}),
          ...(comment ? { comment } : {}),
        };
      }
    }
    writeJson(safe("projects", p.slug, stageDirs[5], "qa-decisions.json"), cleaned);
    res.json({ ok: true, decisions: cleaned });
  });
  r.post("/projects/:slug/stages/:n/advance", body, (req, res) => {
    const p = readProject(req.params.slug),
      i = stage(req.params.n),
      s = p.stages[i];
    if (
      p.stages.slice(0, i).some((s) => s.status !== "done") ||
      s.status !== req.body.expected ||
      !["doing", "review"].includes(s.status)
    )
      throw Error("环节状态已变化，请核对当前进度");
    if (
      i === 0 &&
      !fs.existsSync(safe("projects", p.slug, stageDirs[0], "roughcut.mp4"))
    )
      throw Error("请先放入粗剪成片");
    if (
      i === 0 &&
      !fs.existsSync(safe("projects", p.slug, stageDirs[0], "subtitle.srt"))
    )
      throw Error("请先导入最终 SRT");
    if (i === 0 && p.durations?.roughcutSec === undefined) {
      const seconds = Number(
        execFileSync(
          "ffprobe",
          [
            "-v",
            "error",
            "-f",
            "mov",
            "-protocol_whitelist",
            "file,pipe",
            "-show_entries",
            "format=duration",
            "-of",
            "default=nw=1:nk=1",
            safe("projects", p.slug, stageDirs[0], "roughcut.mp4"),
          ],
          { encoding: "utf8", timeout: 8000 },
        ),
      );
      if (!Number.isFinite(seconds) || seconds <= 0)
        throw Error("无法读取粗剪时长");
      p.durations = { ...p.durations, roughcutSec: seconds };
    }
    if (i === 2 && !filesIn(p.slug, stageDirs[2], /\.(png|jpe?g|mp4)$/i).length)
      throw Error("请先放入预览样片");
    const changes = new Map<string, string>();
    if (i === 2 && s.status === "doing") s.status = "review";
    else {
      // 确认样片时，把这期分镜里的「场景 → 手法」搭配记进风格库
      if (i === 2) {
        const merged = mergePairings(p.slug);
        if (merged) changes.set(merged[0], merged[1]);
      }
      s.status = "done";
      if (p.stages[i + 1]?.status === "todo") {
        p.stages[i + 1].status = "doing";
        queueStage(changes, p.slug, i + 2);
      }
    }
    changes.set(projectFile(p), pretty(p));
    commit(changes);
    res.json({ ok: true });
  });
  // 粗剪：用户勾选确认删减清单 → 建任务让 AI 按清单剪
  r.post("/projects/:slug/roughcut/approve", body, (req, res) => {
    const p = readProject(req.params.slug),
      s = p.stages[0],
      folder = safe("projects", p.slug, stageDirs[0]);
    if (s.status === "done") throw Error("粗剪已确认完成");
    if (!fs.existsSync(safe(folder, "cuts.json"))) throw Error("还没有删减清单");
    const cutList = Cuts.parse(json(folder, "cuts.json"));
    const skips = new Set(
      z.array(z.number().int().min(0)).parse(req.body.skips ?? []),
    );
    const updated = cutList.map((c, i) => ({
      ...c,
      skip: skips.has(i) ? true : undefined,
    }));
    const stamp = now(),
      id = unique(
        "tasks",
        stamp.slice(0, 19).replace(/[-:]/g, "").replace("T", "-") + "-run_stage",
        ".json",
      );
    const toCut = updated.filter((c) => !c.skip).length;
    const note =
      "删减清单已确认：共 " +
      updated.length +
      " 处，删 " +
      toCut +
      " 处，标了 skip 的保留不删。请按 cuts.json 剪出 roughcut.mp4，剪完把环节 1 设为 review。" +
      (typeof req.body.note === "string" && req.body.note.trim()
        ? "补充意见：" + req.body.note.trim()
        : "");
    s.status = "doing";
    s.note = note;
    commit(
      new Map([
        [safe(folder, "cuts.json"), pretty(updated)],
        [safe(folder, "approved.json"), pretty({ approvedAt: stamp, cut: toCut, keep: updated.length - toCut })],
        [projectFile(p), pretty(p)],
        [
          safe("tasks", id + ".json"),
          pretty({
            id,
            type: "run_stage",
            status: "pending",
            target: { projectSlug: p.slug, stage: 1 },
            note,
            createdAt: stamp,
          }),
        ],
      ]),
    );
    res.json({ ok: true, task: id });
  });
  // 粗剪后导入最终 SRT
  r.post("/projects/:slug/roughcut/srt", body, (req, res) => {
    const p = readProject(req.params.slug);
    const text = z.string().min(1).max(2_000_000).parse(req.body.text);
    if (!cues(text).length) throw Error("这不是有效的 SRT 字幕");
    const rel = stageDirs[0] + "/subtitle.srt";
    const s = p.stages[0];
    if (!s.files.includes(rel)) s.files.push(rel);
    s.userFiles = [...new Set([...(s.userFiles || []), rel])];
    const changes = new Map<string, string>([
      [safe("projects", p.slug, stageDirs[0], "subtitle.srt"), text],
    ]);
    // 导入最终 SRT = 粗剪完成：环节 1 done，环节 2 开始并自动建任务
    let finished = false;
    const video = safe("projects", p.slug, stageDirs[0], "roughcut.mp4");
    if (s.status !== "done" && fs.existsSync(video)) {
      if (p.durations?.roughcutSec === undefined) {
        const seconds = Number(
          execFileSync(
            "ffprobe",
            ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", video],
            { encoding: "utf8", timeout: 8000 },
          ),
        );
        if (Number.isFinite(seconds) && seconds > 0)
          p.durations = { ...p.durations, roughcutSec: seconds };
      }
      s.status = "done";
      if (p.stages[1].status === "todo") {
        p.stages[1].status = "doing";
        queueStage(changes, p.slug, 2);
      }
      finished = true;
    }
    changes.set(projectFile(p), pretty(p));
    commit(changes);
    res.json({ ok: true, count: cues(text).length, finished });
  });
  // 确认粗剪：在访达里选中粗剪成片，方便拖进字幕工具识别
  r.post("/projects/:slug/roughcut/reveal", body, async (req, res) => {
    const p = readProject(req.params.slug);
    const video = safe("projects", p.slug, stageDirs[0], "roughcut.mp4");
    if (!fs.existsSync(video)) throw Error("还没有粗剪成片");
    await run("open", ["-R", video]);
    res.json({ ok: true });
  });
  r.post("/projects/:slug/feedback", body, (req, res) => {
    const p = readProject(req.params.slug),
      n = z.union([z.literal(1), z.literal(3), z.literal(6)]).parse(req.body.stage),
      s = p.stages[n - 1];
    if (s.status !== "review" && !(n === 1 && s.status === "doing"))
      throw Error("当前环节不能提修改意见");
    const note = z.string().trim().min(1).max(10000).parse(req.body.note);
    const stamp = now(),
      base =
        stamp.slice(0, 19).replace(/[-:]/g, "").replace("T", "-") +
        "-run_stage",
      id = unique("tasks", base, ".json");
    s.note = note;
    s.status = "doing";
    commit(
      new Map([
        [projectFile(p), pretty(p)],
        [
          safe("tasks", id + ".json"),
          pretty({
            id,
            type: "run_stage",
            status: "pending",
            target: { projectSlug: p.slug, stage: n },
            note,
            createdAt: stamp,
          }),
        ],
      ]),
    );
    res.json({ ok: true });
  });
  return r;
}
