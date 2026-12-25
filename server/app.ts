import express, { type Response, type ErrorRequestHandler } from "express";
import fs from "node:fs";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";

import path from "node:path";
import http from "node:http";
import chokidar from "chokidar";
import { createServer } from "vite";
import { z } from "zod";
import { Kind, filename, types, type Job } from "../shared/schema";
import { root, safe, initialize, readAsset, updateLabels } from "./storage";
import { convert, sourceName, supported } from "./media";
import { repo } from "./settings";

import { catalog, writeIndex } from "./catalog";
import { workflow } from "./workflow";
import { collaborationRoutes } from "./collaboration";
import { extrasRoutes, trashInfo } from "./extras";
import { statsRoutes, loadStats } from "./stats";
import { updater } from "./update";
// 由 main.ts 启动；main.ts 没了就跟着退出，不留下占着端口的进程
process.on("disconnect", () => process.exit(0));
initialize();
const app = express();
const port = Number(process.env.PORT || 5173);
const clients = new Set<Response>();
let index = catalog();
writeIndex(index);
let diskTimer: ReturnType<typeof setTimeout>;
function scheduleIndex() {
  clearTimeout(diskTimer);
  diskTimer = setTimeout(() => {
    try {
      writeIndex(index);
    } catch (e) {
      console.error("索引写入失败", e);
    }
  }, 1000);
}
// Only complete uploads receive a receipt. A restart resumes these from their original source.
const jobs: Job[] = [];
for (const entry of fs.readdirSync(safe(".cache"), { withFileTypes: true })) {
  if (!entry.isDirectory() || !z.uuid().safeParse(entry.name).success) continue;
  const receipt = safe(".cache", entry.name + ".json");
  if (!fs.existsSync(receipt)) continue;
  try {
    const saved = z
      .object({ name: filename, kind: Kind })
      .parse(JSON.parse(fs.readFileSync(receipt, "utf8")));
    if (!supported.test(saved.name)) throw Error("不支持的文件");
    for (const output of ["thumb.jpg", "proxy.mp4", "meta.json"]) {
      const partial = safe(".cache", entry.name, output);
      if (fs.existsSync(partial))
        fs.renameSync(partial, safe(".trash", randomUUID() + "-" + output));
    }
    jobs.push({ ...saved, id: entry.name, status: "queued" });
  } catch (e) {
    console.error("无法恢复导入", entry.name, e);
  }
}
function notify() {
  for (const res of clients) res.write("event: changed\ndata: {}\n\n");
}
let timer: ReturnType<typeof setTimeout>;
function refresh() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    index = catalog();
    scheduleIndex();
    notify();
  }, 60);
}
const watcher = chokidar.watch(
  ["library", "inbox", "scripts", "voiceovers", "projects", "tasks", "deliveries", "guides", "stats"].map((d) => safe(d)),
  {
    ignoreInitial: true,
    followSymlinks: false,
    depth: 7,
    ignored: (p) =>
      p.endsWith(".tmp") ||
      p === safe("library/index.json") ||
      p
        .split(path.sep)
        .some((n) => ["node_modules", ".git", ".history"].includes(n)),
    awaitWriteFinish: { stabilityThreshold: 100, pollInterval: 30 },
  },
);
watcher.on("all", (_, file) => {
  if (/\.(json|md|srt|png|jpe?g|mp4|mov|m4v)$/i.test(file)) refresh();
});
watcher.on("ready", refresh);
app.use((req, res, next) => {
  if (
    !["127.0.0.1", "localhost"].includes(req.hostname) ||
    (req.headers.origin && req.headers.origin !== "http://" + req.headers.host)
  ) {
    res.status(403).end();
    return;
  }
  if (
    req.method !== "GET" &&
    req.method !== "HEAD" &&
    req.headers["x-workbench"] !== "1"
  ) {
    res.status(403).end();
    return;
  }
  next();
});
app.get("/api/library", (_req, res) =>
  res.json({
    guides: index.guides,
    setup: index.setup,
    styles: index.styles,
    presets: index.presets,
    logos: index.logos,
    trash: trashInfo(),
    stats: loadStats(),
    assets: index.assets,
    tracks: index.tracks,
    deliveries: index.deliveries,
    projects: index.projects,
    scripts: index.scripts,
    voiceovers: index.voiceovers,
    warnings: index.warnings,
    tasks: index.tasks,
    references: index.references,
    projectTimes: Object.fromEntries(
      index.projects.map((p) => [
        p.slug,
        fs.statSync(safe("projects", p.slug, "project.json"), {
          throwIfNoEntry: false,
        })?.mtimeMs || Date.parse(p.createdAt),
      ]),
    ),
    referenceCount: index.references.length,
    queue: {
      pending: index.tasks.filter((t) => t.status === "pending").length,
      running: index.tasks.filter((t) => t.status === "running").length,
    },
    jobs,
    workspace: root,
  }),
);
app.get("/api/events", (req, res) => {
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  clients.add(res);
  res.write("event: changed\ndata: {}\n\n");
  const heartbeat = setInterval(() => res.write(": ping\n\n"), 20000);
  req.on("close", () => {
    clients.delete(res);
    clearInterval(heartbeat);
  });
});
let busy = false;
async function processQueue() {
  if (busy) return;
  busy = true;
  try {
    let job;
    while ((job = jobs.find((j) => j.status === "queued"))) {
      job.status = "working";
      notify();
      try {
        await convert(job);
        job.status = "done";
        index = catalog();
        scheduleIndex();
      } catch (e) {
        job.status = "failed";
        job.error =
          e instanceof Error && e.message.includes("ENOENT")
            ? "找不到媒体工具或源文件"
            : "无法处理媒体，请检查格式及可用磁盘空间";
        console.error(job.name, e);
        fs.renameSync(safe(".cache", job.id), safe(".trash", job.id));
      }
      notify();
    }
  } finally {
    busy = false;
  }
}
app.post("/api/import/:kind", async (req, res) => {
  const kind = Kind.parse(req.params.kind);
  const name = filename.parse(req.query.name);
  if (!supported.test(name)) {
    res.status(415).json({ error: "支持 MOV、MP4、PNG、JPG" });
    return;
  }
  const job: Job = { id: randomUUID(), kind, name, status: "queued" };
  fs.mkdirSync(safe(".cache", job.id));
  try {
    await pipeline(
      req,
      fs.createWriteStream(safe(".cache", job.id, sourceName(name)), {
        flags: "wx",
      }),
    );
  } catch (e) {
    fs.renameSync(safe(".cache", job.id), safe(".trash", job.id));
    throw e;
  }
  fs.writeFileSync(
    safe(".cache", job.id + ".json"),
    JSON.stringify({ kind, name }),
    { flag: "wx" },
  );
  jobs.push(job);
  res.status(202).json({ id: job.id });
  void processQueue();
});
app.patch("/api/assets/:kind/:id", express.json(), (req, res) => {
  const kind = Kind.parse(req.params.kind),
    id = filename.parse(req.params.id);
  const tags = z
    .array(z.string().trim().min(1).max(100))
    .max(100)
    .parse(req.body.tags);
  updateLabels(
    kind,
    id,
    [...new Set(tags)],
    z.enum(types).optional().parse(req.body.type),
  );
  index = catalog();
  scheduleIndex();
  notify();
  res.json({ ok: true });
});
app.get("/api/media/:kind/:id/:key", (req, res) => {
  const kind = Kind.parse(req.params.kind),
    id = filename.parse(req.params.id);
  const key = z.enum(["file", "thumb", "proxy"]).parse(req.params.key);
  const file = readAsset(kind, id).asset[key];
  if (!file || !supported.test(file)) {
    res.sendStatus(404);
    return;
  }
  res
    .set("X-Content-Type-Options", "nosniff")
    .sendFile(safe("library", kind, id, file), { dotfiles: "allow" });
});
app.use(
  "/api",
  workflow(() => index.tasks),
);
app.use("/api", collaborationRoutes());
app.use("/api", statsRoutes(() => refresh()));
app.use(
  "/api",
  extrasRoutes(() => {
    index = catalog();
    scheduleIndex();
    notify();
  }),
);
app.use(
  "/api",
  updater(repo, {
    busy: () =>
      jobs.some((j) => j.status === "queued" || j.status === "working") ? "正在导入素材，等导入完再更新" : "",
    apply: process.send && ((swap) => process.send!({ type: "apply", swap })),
  }).routes(),
);
app.use("/api", (_req, res) => res.sendStatus(404));
const errors: ErrorRequestHandler = (err, req, res, next) => {
  // 写进日志方便查原因（只记地址和报错，不记提交的内容）
  console.error(
    new Date().toLocaleString("sv-SE"),
    req.method,
    req.path,
    err instanceof z.ZodError
      ? "数据格式有误：" + err.issues.map((i) => i.path.join(".") + " " + i.message).join("；")
      : (err?.stack ?? err),
  );
  if (res.headersSent) {
    next(err);
    return;
  }
  res.status(400).json({
    error: err instanceof z.ZodError ? "提交的数据格式有误" : err.message,
  });
};
app.use(errors);
const server = http.createServer(app);
const vite = await createServer({
  root: repo,
  server: {
    middlewareMode: true,
    hmr: { server },
    fs: { strict: true, allow: [repo] },
    watch: { ignored: ["**/.update/**"] },
  },
  optimizeDeps: { entries: ["index.html"], include: ["react/jsx-dev-runtime"] },
});
app.use(vite.middlewares);
server.listen(port, "127.0.0.1", () => {
  console.log("剪辑工作台 http://127.0.0.1:" + port + "  数据目录 " + root);
  void processQueue();
});
