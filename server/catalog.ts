import fs from "node:fs";
import path from "node:path";
import * as yaml from "js-yaml";
import {
  Reference,
  Analysis,
  Task,
  ScriptFront,
  Voice,
  Project,
  filename,
  type ScriptDoc,
} from "../shared/schema";
import { safe, scan, json, writeJson, refRoot, styleRoot } from "./storage";
import { scanExtras, readGuides, readSetup, scanStyles, scanPresets, scanLogos } from "./extras";

export function parseScript(source: string) {
  const match =
    /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(
      source,
    );
  if (!match) throw Error("缺少 YAML frontmatter");
  return {
    ...ScriptFront.parse(yaml.load(match[1], { schema: yaml.JSON_SCHEMA })),
    body: match[2],
  };
}
export function readScript(id: string) {
  const doc = parseScript(
    fs.readFileSync(safe("scripts", filename.parse(id) + ".md"), "utf8"),
  );
  if (doc.id !== id) throw Error("脚本 ID 与文件名不一致");
  return doc;
}
export function serialize({ body, ...front }: ScriptDoc) {
  return "---\n" + yaml.dump(front) + "---\n" + body;
}
export function cues(text: string) {
  return text
    .trim()
    .replace(/^\uFEFF/, "")
    .split(/\r?\n\s*\r?\n/)
    .flatMap((block) => {
      const m =
        /^(\d+)\s*\r?\n(\d{2,}:\d{2}:\d{2}[,.]\d{3})\s*-->\s*\d{2,}:\d{2}:\d{2}[,.]\d{3}[^\n]*\n([\s\S]+)/.exec(
          block.trim(),
        );
      return m ? [{ number: Number(m[1]), time: m[2], text: m[3].trim() }] : [];
    });
}
export function readVoice(id: string) {
  const v = Voice.parse(json("voiceovers", filename.parse(id), "meta.json"));
  if (v.id !== id) throw Error("口播 ID 错误");
  return {
    ...v,
    cues: v.srt
      ? cues(fs.readFileSync(safe("voiceovers", id, v.srt), "utf8"))
      : [],
  };
}
export function readProject(id: string) {
  const p = Project.parse(json("projects", filename.parse(id), "project.json"));
  if (p.slug !== id) throw Error("项目 ID 错误");
  return p;
}
export function readReference(id: string) {
  const dir = refRoot(id);
  const r = Reference.parse(json(dir, "meta.json"));
  if (r.id !== id) throw Error("参考 ID 错误");
  const analysis = fs.existsSync(safe(dir, "analysis.json"))
    ? Analysis.parse(json(dir, "analysis.json"))
    : undefined;
  return {
    ...r,
    analysis,
    hasTemplate: fs.existsSync(safe(dir, "template.json")),
  };
}
export function readTask(id: string) {
  const file = safe("tasks", filename.parse(id) + ".json");
  const task = Task.parse(json(file));
  if (task.id !== id) throw Error("任务 ID 错误");
  return { ...task, mtime: fs.statSync(file).mtimeMs };
}
export function catalog() {
  const { assets, warnings } = scan();
  function list<T>(dir: string, ext: string, read: (id: string) => T) {
    return fs
      .readdirSync(safe(dir), { withFileTypes: true })
      .filter(
        (e) =>
          !e.name.startsWith(".") &&
          (ext ? e.isFile() && e.name.endsWith(ext) : e.isDirectory()),
      )
      .flatMap((e) => {
        try {
          return [read(ext ? e.name.slice(0, -ext.length) : e.name)];
        } catch {
          warnings.push(dir + "/" + e.name + " 无法读取");
          return [];
        }
      });
  }
  const scripts = list("scripts", ".md", readScript),
    voiceovers = list("voiceovers", "", readVoice),
    projects = list("projects", "", readProject);
  const references = [
    ...list("library/references", "", readReference),
    ...list("inbox/references", "", readReference),
  ];
  const creators = Array.from(
    new Set(references.map((r) => r.creator).filter((s): s is string => !!s)),
  ).map((name) => {
    const refs = references.filter((r) => r.creator === name);
    return {
      name,
      platforms: [...new Set(refs.map((r) => r.platform))],
      referenceIds: refs.map((r) => r.id),
    };
  });
  const tasks = list("tasks", ".json", readTask).sort(
    (a, b) => b.mtime - a.mtime,
  );
  const { tracks, deliveries } = scanExtras(projects, warnings);
  return {
    guides: readGuides(),
    setup: readSetup(warnings),
    styles: scanStyles(projects, warnings),
    presets: scanPresets(warnings),
    logos: scanLogos(warnings),
    assets,
    tracks,
    deliveries,
    warnings,
    scripts,
    voiceovers,
    projects,
    references,
    creators,
    tasks,
  };
}
export function writeIndex(c: ReturnType<typeof catalog>) {
  writeJson(safe("library/index.json"), {
    generatedAt: new Date().toISOString(),
    assets: c.assets.map(
      ({ id, kind, type, file, durationSec, tags, aiDescription, usedIn }) => ({
        id,
        kind,
        type,
        path: path.posix.join("library", kind, id, file),
        durationSec,
        tags,
        aiDescription,
        usedIn,
      }),
    ),
    references: c.references.map(
      ({ id, platform, creator, title, status, analysis }) => ({
        id,
        platform,
        creator,
        title,
        status,
        path: refRoot(id),
        moves:
          analysis?.moves.map(({ id, name, kind, status }) => ({
            id,
            name,
            kind,
            status: status || "approved",
          })) || [],
      }),
    ),
    creators: c.creators,
    presets: c.presets.map(({ id, kind, name, file, note, isDefault }) => ({
      id,
      kind,
      name,
      path: file ? "library/presets/" + id + "/" + file : undefined,
      note,
      isDefault,
    })),
    // AI 产品 logo：剪辑里提到产品就用 path 指向的文件
    logos: c.logos.map(({ id, name, file, aliases }) => ({ id, name, aliases, path: "library/logos/" + file })),
    styles: c.styles.map(({ id, name, colors, summary, referenceIds, usedIn, status }) => ({
      id,
      name,
      colors,
      summary,
      referenceIds,
      usedIn,
      status: status || "approved",
      path: styleRoot(id) + "/style.md",
    })),
    // 已入库的手法（AI 分镜时按 styleId + scene 来找）；待审核的不列
    moves: c.references.flatMap((r) =>
      (r.analysis?.moves || [])
        .filter((m) => (m.status || "approved") === "approved")
        .map((m) => ({
          refId: r.id,
          id: m.id,
          name: m.name,
          kind: m.kind,
          scene: m.scene,
          styleId: m.styleId,
          desc: m.desc,
          how: m.how,
          sfx: m.sfx,
          shot: m.shot ? refRoot(r.id) + "/shots/" + m.shot : undefined,
        })),
    ),
    // 用户确认过的「场景 → 手法」搭配，count 越大越优先
    pairings: fs.existsSync(safe("library/pairings.json")) ? json("library/pairings.json") : [],
    scripts: c.scripts.map(
      ({ id, title, status, voiceoverId, projectSlug }) => ({
        id,
        title,
        status,
        voiceoverId,
        projectSlug,
        path: "scripts/" + id + ".md",
      }),
    ),
    voiceovers: c.voiceovers.map(
      ({ id, title, file, durationSec, scriptId }) => ({
        id,
        title,
        durationSec,
        scriptId,
        path: "voiceovers/" + id + "/" + file,
      }),
    ),
    music: c.tracks.map(
      ({ id, type, title, file, durationSec, tempo, bpm, tags, aiDescription, usedIn }) => ({
        id,
        type,
        title,
        path: path.posix.join("library/music", id, file),
        durationSec,
        tempo,
        bpm,
        tags,
        aiDescription,
        usedIn,
      }),
    ),
    deliveries: c.deliveries.map(({ source, id, title, file, publishes }) => ({
      key: source + ":" + id,
      source,
      title,
      path: file,
      publishes,
    })),
  });
}
