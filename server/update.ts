// 检查更新：和 GitHub 上的版本号比。安装：先在 .update/next 里装好并试跑，通过了再交给 main.ts 替换
import express from "express";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { clean, readState, updateDir, type Swap } from "./swap";
import type { UpdateInfo } from "../shared/schema";

const run = promisify(execFile);
const branch = "main";
const every = 12 * 3600 * 1000;

const parts = (v: string) => v.split(".").map((n) => parseInt(n, 10) || 0);
export function newer(a: string, b: string) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
// CHANGELOG.md 里比现在新的几段：「## 0.2.0 · 日期」下面的「- …」
export function notesSince(changelog: string, current: string) {
  return changelog
    .split(/^## /m)
    .slice(1)
    .map((s) => ({
      version: s.match(/^\d+\.\d+\.\d+/)?.[0] || "",
      items: [...s.matchAll(/^- (.+)$/gm)].map((m) => m[1]),
    }))
    .filter((s) => s.version && newer(s.version, current));
}

export function updater(repo: string, options: { busy?: () => string; apply?: (swap: Swap) => void } = {}) {
  const git = async (...args: string[]) =>
    (
      await run("git", ["-c", "http.lowSpeedLimit=1000", "-c", "http.lowSpeedTime=20", ...args], {
        cwd: repo,
        timeout: 120000,
        maxBuffer: 1 << 24,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      })
    ).stdout.trim();
  const versionOf = (json: string) => String(JSON.parse(json).version);
  const version = versionOf(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
  let latest: { sha: string; version: string; notes: UpdateInfo["notes"] } | undefined,
    checkedAt = 0,
    checkError = "",
    step = "",
    failed = "",
    checking: Promise<void> | undefined;

  // 不能自动更新的原因；空 = 可以
  async function blocked(sha: string) {
    if ((await git("rev-parse", "--abbrev-ref", "HEAD")) !== branch) return "程序文件夹不在 main 分支上";
    const changed = await git("-c", "core.quotepath=false", "status", "--porcelain", "--untracked-files=no");
    if (changed)
      return (
        "你改过程序文件，自动更新会冲突：" +
        changed
          .split("\n")
          .map((l) => l.trim().replace(/^\S+\s+/, ""))
          .slice(0, 5)
          .join("、")
      );
    if (!(await git("merge-base", "--is-ancestor", "HEAD", sha).then(() => true, () => false)))
      return "你的程序里有自己的提交，和新版对不上";
    return "";
  }
  async function look() {
    checkError = "";
    try {
      if (!fs.existsSync(path.join(repo, ".git"))) throw Error("程序不是用 git 下载的，不能自动更新");
      try {
        await git("fetch", "--quiet", "origin", branch);
      } catch (e) {
        console.error("检查更新失败", e);
        throw Error("连不上 GitHub，稍后再试", { cause: e });
      }
      const sha = await git("rev-parse", "FETCH_HEAD");
      const found = versionOf(await git("show", sha + ":package.json"));
      latest = newer(found, version)
        ? { sha, version: found, notes: notesSince(await git("show", sha + ":CHANGELOG.md").catch(() => ""), version) }
        : undefined;
    } catch (e) {
      checkError = e instanceof Error ? e.message : String(e);
    }
    checkedAt = Date.now();
  }
  const check = () => (checking ??= look().finally(() => (checking = undefined)));

  // 用空的临时数据目录和空闲端口试跑新版，不碰用户的数据
  async function trial(next: string) {
    const port = await new Promise<number>((ok, no) => {
      const s = net.createServer().once("error", no);
      s.listen(0, "127.0.0.1", () => {
        const { port } = s.address() as net.AddressInfo;
        s.close(() => ok(port));
      });
    });
    const ws = updateDir(repo, "ws");
    fs.rmSync(ws, { recursive: true, force: true });
    const child = spawn(process.execPath, ["--import", "tsx", "server/app.ts"], {
      cwd: next,
      env: { ...process.env, PORT: String(port), JIANJI_WORKSPACE: ws },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let log = "";
    child.stderr.on("data", (d) => (log = (log + d).slice(-4000)));
    const gone = new Promise<void>((ok) => child.once("exit", () => ok()));
    const works = async () => {
      for (const p of ["/api/library", "/", "/src/main.tsx"])
        if (!(await fetch("http://127.0.0.1:" + port + p, { signal: AbortSignal.timeout(10000) })).ok) return false;
      return true;
    };
    try {
      for (const end = Date.now() + 60000; Date.now() < end; ) {
        if (child.exitCode !== null || child.signalCode !== null) break;
        if (await works().catch(() => false)) return;
        await new Promise((ok) => setTimeout(ok, 500));
      }
      console.error("新版试跑没通过", log);
      throw Error("新版在这台电脑上试跑没通过");
    } finally {
      child.kill("SIGKILL");
      await gone;
      fs.rmSync(ws, { recursive: true, force: true });
      fs.rmSync(path.join(next, "node_modules", ".vite"), { recursive: true, force: true });
    }
  }
  async function prepare(target: NonNullable<typeof latest>) {
    step = "正在下载新版";
    const why = await blocked(target.sha);
    if (why) throw Error(why);
    const next = updateDir(repo, "next"),
      tar = updateDir(repo, "next.tar");
    clean(repo);
    fs.mkdirSync(next, { recursive: true });
    await git("archive", "--format=tar", "-o", tar, target.sha);
    await run("tar", ["-xf", tar, "-C", next]);
    fs.rmSync(tar);
    step = "正在安装";
    try {
      await run("npm", ["ci", "--no-audit", "--no-fund"], {
        cwd: next,
        timeout: 15 * 60000,
        maxBuffer: 1 << 24,
        env: { ...process.env, PATH: path.dirname(process.execPath) + ":" + process.env.PATH },
      });
    } catch (e) {
      console.error("安装新版依赖失败", e);
      throw Error("安装没成功，可能是网络断了", { cause: e });
    }
    step = "正在试跑新版";
    await trial(next);
    step = "正在重启工作台";
    return { from: await git("rev-parse", "HEAD"), to: target.sha, fromVersion: version, toVersion: target.version };
  }
  async function info(): Promise<UpdateInfo> {
    const state = readState(repo);
    return {
      version,
      latest: latest?.version,
      notes: latest?.notes || [],
      blocked: latest && !step ? await blocked(latest.sha).catch(() => "") : "",
      checkedAt,
      checkError,
      step,
      failed: failed || (state?.phase === "failed" && state.fromVersion === version ? state.error || "没有写明原因" : ""),
    };
  }
  async function install() {
    if (step) throw Error("正在更新");
    const why = options.busy?.();
    if (why) throw Error(why);
    if (!latest) await check();
    if (!latest) throw Error(checkError || "已经是最新版");
    failed = "";
    step = "正在准备";
    const target = latest;
    void prepare(target)
      .then((swap) => {
        const again = options.busy?.();
        if (again) throw Error(again);
        if (!options.apply) throw Error("请用 npm run dev 或开机自启的方式启动后再更新");
        options.apply(swap);
      })
      .catch((e) => {
        failed = e instanceof Error ? e.message : String(e);
        step = "";
        clean(repo);
      });
  }
  return {
    info,
    check,
    install,
    routes() {
      const r = express.Router();
      r.get("/update", async (_req, res) => {
        if (Date.now() - checkedAt > every && !step) void check();
        res.json(await info());
      });
      r.post("/update/check", async (_req, res) => {
        if (!step) await check();
        res.json(await info());
      });
      r.post("/update/install", async (_req, res) => {
        await install();
        res.status(202).json(await info());
      });
      return r;
    },
  };
}
