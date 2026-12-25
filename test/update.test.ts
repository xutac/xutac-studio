// 检查更新和退回旧版。全部在系统临时目录里用假的仓库跑，不联网、不碰程序本身
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { newer, notesSince, updater } from "../server/update";
import { applyUpdate, readState, recover, rollback, updateDir, writeState } from "../server/swap";

const top = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "update-test-"));
const git = (cwd: string, ...a: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
const origin = path.join(top, "origin");
function release(version: string, text: string) {
  fs.writeFileSync(path.join(origin, "package.json"), JSON.stringify({ version }));
  fs.writeFileSync(path.join(origin, "a.txt"), text);
  fs.writeFileSync(path.join(origin, "CHANGELOG.md"), `# 更新记录\n\n## ${version} · 今天\n- ${text}\n\n## 0.1.0 · 昨天\n- 第一版\n`);
  git(origin, "add", "-A");
  git(origin, "commit", "-qm", version);
}
let n = 0;
function install() {
  const repo = path.join(top, "repo" + ++n);
  git(top, "clone", "-q", origin, repo);
  fs.mkdirSync(path.join(repo, "node_modules"));
  fs.writeFileSync(path.join(repo, "node_modules", "v"), "旧");
  return repo;
}
const text = (repo: string, f: string) => fs.readFileSync(path.join(repo, f), "utf8");
before(() => {
  fs.mkdirSync(origin);
  git(origin, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(origin, ".gitignore"), "node_modules/\n.update/\n");
  release("0.1.0", "旧内容");
});
after(() => fs.rmSync(top, { recursive: true, force: true }));

test("版本号比较和更新说明", () => {
  assert.deepEqual([newer("0.10.0", "0.9.9"), newer("0.2.0", "0.2.0"), newer("0.1.9", "0.2.0")], [true, false, false]);
  const log = "# 更新记录\n说明\n\n## 0.3.0 · 今天\n- 甲\n- 乙\n\n## 0.2.0\n- 丙\n\n## 0.1.0\n- 丁\n";
  assert.deepEqual(notesSince(log, "0.1.0"), [
    { version: "0.3.0", items: ["甲", "乙"] },
    { version: "0.2.0", items: ["丙"] },
  ]);
});

test("检查更新、换成新版、退回、断电恢复", async () => {
  const repo = install(),
    changed = install(),
    own = install();
  let u = updater(repo);
  await u.check();
  assert.deepEqual([(await u.info()).latest, (await u.info()).checkError], [undefined, ""]);

  const from = git(repo, "rev-parse", "HEAD");
  release("0.2.0", "新内容");
  await u.check();
  const info = await u.info();
  assert.deepEqual([info.latest, info.notes, info.blocked], ["0.2.0", [{ version: "0.2.0", items: ["新内容"] }], ""]);

  // 用户改过程序：说明原因，不能更新
  fs.writeFileSync(path.join(changed, "a.txt"), "我改的");
  u = updater(changed);
  await u.check();
  assert.match((await u.info()).blocked, /你改过程序文件.*a\.txt/);
  fs.writeFileSync(path.join(own, "b.txt"), "x");
  git(own, "add", "-A");
  git(own, "commit", "-qm", "我的提交");
  u = updater(own);
  await u.check();
  assert.match((await u.info()).blocked, /自己的提交/);

  const swap = { from, to: git(repo, "rev-parse", "FETCH_HEAD"), fromVersion: "0.1.0", toVersion: "0.2.0" };
  const ready = (dir: string) => {
    fs.mkdirSync(updateDir(dir, "next", "node_modules"), { recursive: true });
    fs.writeFileSync(updateDir(dir, "next", "node_modules", "v"), "新");
  };
  ready(repo);
  applyUpdate(repo, swap);
  assert.deepEqual([text(repo, "a.txt"), text(repo, "node_modules/v")], ["新内容", "新"]);
  // 标记还停在「正在替换」= 中途断了，下次启动退回
  assert.equal(readState(repo)?.phase, "applying");
  assert.equal(recover(repo), true);
  assert.deepEqual([text(repo, "a.txt"), text(repo, "node_modules/v"), readState(repo)?.phase], ["旧内容", "旧", "failed"]);
  assert.equal(recover(repo), false);
  assert.match((await updater(repo).info()).failed, /中途断了/);
  // 退回后可以再更新一次
  ready(repo);
  applyUpdate(repo, swap);
  writeState(repo, { ...swap, phase: "done", at: "" });
  assert.equal(recover(repo), false);
  assert.equal(text(repo, "a.txt"), "新内容");

  // 替换前一刻用户改了文件：git 拒绝，退回后改动还在
  ready(changed);
  assert.throws(() => applyUpdate(changed, swap));
  rollback(changed, swap);
  assert.deepEqual([text(changed, "a.txt"), text(changed, "node_modules/v")], ["我改的", "旧"]);
});

test("连不上 GitHub、不是 git 下载的：说明原因，不报错", async () => {
  const repo = install();
  git(repo, "remote", "set-url", "origin", path.join(top, "没有"));
  const old = console.error;
  console.error = () => {};
  const u = updater(repo);
  await u.check();
  assert.match((await u.info()).checkError, /连不上 GitHub/);
  await assert.rejects(u.install(), /连不上 GitHub/);
  console.error = old;
  const zip = path.join(top, "zip");
  fs.cpSync(repo, zip, { recursive: true, filter: (f) => path.basename(f) !== ".git" });
  const z = updater(zip);
  await z.check();
  assert.match((await z.info()).checkError, /不是用 git 下载/);
});
