// 替换程序文件和退回旧版。只用 Node 自带的模块（原因见 main.ts）
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export type Swap = { from: string; to: string; fromVersion: string; toVersion: string };
export type State = Swap & { phase: "applying" | "done" | "failed"; error?: string; at: string };
// 更新用的临时文件都在程序文件夹的 .update/ 里（不进 Git）
export const updateDir = (repo: string, ...p: string[]) => path.join(repo, ".update", ...p);
const git = (repo: string, ...args: string[]) =>
  execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

export function readState(repo: string): State | undefined {
  try {
    return JSON.parse(fs.readFileSync(updateDir(repo, "state.json"), "utf8"));
  } catch {
    return undefined;
  }
}
export function writeState(repo: string, state: State) {
  const file = updateDir(repo, "state.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + ".tmp", JSON.stringify(state, null, 2));
  fs.renameSync(file + ".tmp", file);
}
// 新版的 node_modules 已经在 .update/next 里装好、试跑过
export function applyUpdate(repo: string, swap: Swap) {
  const modules = path.join(repo, "node_modules"),
    ready = updateDir(repo, "next", "node_modules"),
    old = updateDir(repo, "old_modules");
  if (!fs.existsSync(ready)) throw Error("新版没有准备好");
  fs.rmSync(old, { recursive: true, force: true });
  writeState(repo, { ...swap, phase: "applying", at: new Date().toISOString() });
  // 有没存档的改动、或分支对不上时 git 会拒绝，不会覆盖用户改过的文件
  git(repo, "merge", "--ff-only", "--quiet", swap.to);
  fs.renameSync(modules, old);
  fs.renameSync(ready, modules);
}
export function rollback(repo: string, swap: Swap) {
  const modules = path.join(repo, "node_modules"),
    old = updateDir(repo, "old_modules"),
    bad = updateDir(repo, "bad_modules");
  if (fs.existsSync(old)) {
    fs.rmSync(bad, { recursive: true, force: true });
    if (fs.existsSync(modules)) fs.renameSync(modules, bad);
    fs.renameSync(old, modules);
  }
  // --keep：万一有用户改动，git 会拒绝，不会丢掉
  if (git(repo, "rev-parse", "HEAD") !== swap.from) git(repo, "reset", "--keep", "--quiet", swap.from);
}
// 更新用的临时文件和旧版依赖，确认新版能用后就不要了
export function clean(repo: string) {
  for (const p of ["next", "next.tar", "old_modules", "bad_modules", "ws"])
    fs.rmSync(updateDir(repo, p), { recursive: true, force: true });
}
// 换到一半断电或被关掉：下次启动先退回旧版
export function recover(repo: string) {
  const state = readState(repo);
  if (state?.phase !== "applying") return false;
  rollback(repo, state);
  writeState(repo, { ...state, phase: "failed", error: "更新中途断了", at: new Date().toISOString() });
  return true;
}
