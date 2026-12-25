// 启动入口：看着 server/app.ts 运行。平时什么都不做；收到「换成新版」时停掉它、替换程序、重新启动，打不开就退回旧版。
// 更新时这里跑的还是旧版代码，node_modules 也会被换掉，所以只用 Node 自带的模块，并且全部在开头导入
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { applyUpdate, clean, recover, rollback, writeState, type Swap } from "./swap";

const repo = fileURLToPath(new URL("../", import.meta.url));
const url = "http://127.0.0.1:" + Number(process.env.PORT || 5173) + "/api/library";
let child!: ChildProcess;
function start() {
  child = spawn(process.execPath, ["--import", "tsx", "server/app.ts"], {
    cwd: repo,
    stdio: ["inherit", "inherit", "inherit", "ipc"],
  });
  return child;
}
const alive = (c: ChildProcess) => c.exitCode === null && c.signalCode === null;
function stop(c: ChildProcess) {
  if (!alive(c)) return Promise.resolve();
  return new Promise<void>((ok) => {
    const force = setTimeout(() => c.kill("SIGKILL"), 5000);
    c.once("exit", () => {
      clearTimeout(force);
      ok();
    });
    c.kill("SIGTERM");
  });
}
async function healthy(c: ChildProcess) {
  for (const end = Date.now() + 90000; Date.now() < end; ) {
    if (!alive(c)) throw Error("新版启动后自己退出了");
    if (await fetch(url, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false)) return;
    await new Promise((ok) => setTimeout(ok, 500));
  }
  throw Error("新版启动后打不开网页");
}
const next = (c: ChildProcess) =>
  new Promise<Swap | number>((ok) => {
    c.on("message", (m: { type?: string; swap?: Swap }) => {
      if (m?.type === "apply" && m.swap) ok(m.swap);
    });
    c.once("exit", (code) => ok(code ?? 1));
  });

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => void stop(child).then(() => process.exit(0)));

if (recover(repo)) console.log("上次更新中途断了，已退回原来的版本");
start();
for (;;) {
  const got = await next(child);
  if (typeof got === "number") process.exit(got);
  console.log("开始更新：" + got.fromVersion + " → " + got.toVersion);
  await stop(child);
  try {
    applyUpdate(repo, got);
    await healthy(start());
    writeState(repo, { ...got, phase: "done", at: new Date().toISOString() });
    clean(repo);
    console.log("已更新到 " + got.toVersion);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    console.error("更新失败，退回 " + got.fromVersion + "：", e);
    await stop(child);
    rollback(repo, got);
    clean(repo);
    writeState(repo, { ...got, phase: "failed", error, at: new Date().toISOString() });
    start();
  }
}
