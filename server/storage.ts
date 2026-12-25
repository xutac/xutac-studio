import fs from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { Asset, kinds, filename } from "../shared/schema";
import { workspace, repo } from "./settings";
export const root = workspace();
export function safe(...parts: string[]) {
  const target = path.resolve(root, ...parts);
  if (target !== root && !target.startsWith(root + path.sep))
    throw Error("路径超出工作区");
  let cursor = target;
  while (true) {
    if (fs.lstatSync(cursor, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error("工作区路径含符号链接");
    if (cursor === root) break;
    cursor = path.dirname(cursor);
  }
  return target;
}
// 待审核区：AI 拆出来的参考、风格先放 inbox/（不进 Git），用户审核通过才搬进 library/。
// 这两个函数返回某个参考 / 风格当前所在的相对目录（先找 inbox，再找 library）。
export function refRoot(id: string) {
  const name = filename.parse(id);
  return fs.existsSync(safe("inbox/references", name)) ? "inbox/references/" + name : "library/references/" + name;
}
export function styleRoot(id: string) {
  const name = filename.parse(id);
  return fs.existsSync(safe("inbox/styles", name)) ? "inbox/styles/" + name : "library/styles/" + name;
}
export function initialize() {
  fs.mkdirSync(safe(), { recursive: true });
  for (const dir of [
    "library",
    "library/a-roll",
    "library/b-roll",
    "library/references",
    "library/music",
    "library/styles",
    "library/presets",
    "library/logos",
    "inbox",
    "inbox/references",
    "inbox/styles",
    "deliveries",
    "guides",
    "scripts",
    "voiceovers",
    "projects",
    "tasks",
    ".cache",
    ".trash",
  ]) {
    fs.mkdirSync(safe(dir), { recursive: true });
  }
  const configFile = safe("workspace.json");
  const config = fs.existsSync(configFile)
    ? JSON.parse(fs.readFileSync(configFile, "utf8"))
    : {
        version: 1,
        createdAt: new Date().toISOString(),
        defaults: { fps: 30, width: 1920, height: 1080 },
      };
  // 工作区工具脚本（tools/）、AI 任务细则（rules/）：和模板不一样就用模板覆盖
  for (const dir of ["tools", "rules"]) {
    const srcDir = path.join(repo, "templates/workspace", dir);
    if (!fs.existsSync(srcDir)) continue;
    fs.mkdirSync(safe(dir), { recursive: true });
    for (const n of fs.readdirSync(srcDir)) {
      if (n.startsWith(".")) continue;
      const src = path.join(srcDir, n);
      if (fs.readFileSync(src).equals(fs.existsSync(safe(dir, n)) ? fs.readFileSync(safe(dir, n)) : Buffer.alloc(0))) continue;
      fs.copyFileSync(src, safe(dir, n));
      if (dir === "tools") fs.chmodSync(safe(dir, n), 0o755);
    }
  }
  // 用户自己的文档（guides/、PROGRESS.md）：只在没有时从模板复制，之后不再改动
  for (const rel of ["PROGRESS.md", ...fs.readdirSync(path.join(repo, "templates/workspace/guides")).map((n) => "guides/" + n)]) {
    if (path.basename(rel).startsWith(".") || fs.existsSync(safe(rel))) continue;
    fs.copyFileSync(path.join(repo, "templates/workspace", rel), safe(rel), fs.constants.COPYFILE_EXCL);
  }
  const template = fs.readFileSync(
    path.join(repo, "templates/workspace/AGENTS.md"),
  );
  const hash = (value: Buffer) =>
    createHash("sha256").update(value).digest("hex");
  const newHash = hash(template);
  const agents = safe("AGENTS.md");
  if (!fs.existsSync(agents) || config.agentsTemplateHash !== newHash) {
    if (fs.existsSync(agents)) {
      const oldHash = hash(fs.readFileSync(agents));
      if (
        oldHash !== newHash &&
        oldHash !==
          config.agentsTemplateHash
      ) {
        const day = new Date().toISOString().slice(0, 10);
        let name = "AGENTS.backup-" + day + ".md",
          n = 2;
        while (fs.existsSync(safe(name)))
          name = "AGENTS.backup-" + day + "-" + n++ + ".md";
        fs.copyFileSync(agents, safe(name), fs.constants.COPYFILE_EXCL);
      }
    }
    atomic(agents, template);
  }
  if (
    config.workbenchRepo !== path.resolve(repo) ||
    config.agentsTemplateHash !== newHash
  )
    writeJson(configFile, {
      ...config,
      workbenchRepo: path.resolve(repo),
      agentsTemplateHash: newHash,
    });
  for (const name of ["CLAUDE.md", "GEMINI.md"]) {
    if (!fs.existsSync(safe(name)))
      fs.writeFileSync(safe(name), "请先读并遵守同目录 AGENTS.md。\n", {
        flag: "wx",
      });
  }
}
export function readAsset(kind: string, id: string) {
  const raw = JSON.parse(
    fs.readFileSync(safe("library", kind, id, "meta.json"), "utf8"),
  );
  const asset = Asset.parse(raw);
  if (asset.id !== id || asset.kind !== kind)
    throw Error("素材目录与元数据不匹配");
  return { asset, raw };
}
export function scan() {
  const assets: Asset[] = [];
  const warnings: string[] = [];
  for (const kind of kinds) {
    for (const e of fs.readdirSync(safe("library", kind), {
      withFileTypes: true,
    })) {
      if (!e.isDirectory()) continue;
      try {
        assets.push(readAsset(kind, e.name).asset);
      } catch {
        warnings.push(kind + "/" + e.name + " 的 meta.json 无法读取");
      }
    }
  }
  return {
    assets: assets.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    warnings,
  };
}
export function updateLabels(
  kind: string,
  id: string,
  tags: string[],
  type?: Asset["type"],
) {
  const { raw } = readAsset(kind, id);
  const temp = safe("library", kind, id, randomUUID() + ".tmp");
  fs.writeFileSync(
    temp,
    JSON.stringify(
      {
        ...raw,
        tags,
        type: type ?? raw.type,
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
    { flag: "wx" },
  );
  fs.renameSync(temp, safe("library", kind, id, "meta.json"));
}

export function atomic(target: string, content: string | Buffer) {
  const temp = safe(path.dirname(target), randomUUID() + ".tmp");
  fs.writeFileSync(temp, content, { flag: "wx" });
  fs.renameSync(temp, safe(target));
}
export function writeJson(target: string, value: unknown) {
  atomic(target, JSON.stringify(value, null, 2) + "\n");
}
export function json(...parts: string[]) {
  return JSON.parse(fs.readFileSync(safe(...parts), "utf8"));
}
// 删除 = 移到工作台回收站 .trash/，同时在 .trash/.records.json 记下「从哪来、什么时候删的」，回收站页面才能显示和放回原处
export const trashRecords = () => {
  const file = safe(".trash", ".records.json");
  try {
    return fs.existsSync(file)
      ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, { from: string; deletedAt: string }>)
      : {};
  } catch {
    return {};
  }
};
export function saveTrashRecords(records: Record<string, { from: string; deletedAt: string }>) {
  writeJson(safe(".trash", ".records.json"), records);
}
export function trash(target: string) {
  const src = safe(target);
  const entry = randomUUID() + "-" + path.basename(target);
  fs.mkdirSync(safe(".trash"), { recursive: true });
  fs.renameSync(src, safe(".trash", entry));
  try {
    const records = trashRecords();
    records[entry] = { from: path.relative(root, src), deletedAt: new Date().toISOString() };
    saveTrashRecords(records);
  } catch {
    // 记录失败不影响删除本身
  }
}
