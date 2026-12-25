import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
export const repo = fileURLToPath(new URL("../", import.meta.url));
const config = path.join(repo, "workbench.config.json");
export function resolveWorkspace(value: string) {
  const expanded = value.replace(/^~(?=\/|$)/, os.homedir());
  if (!path.isAbsolute(expanded)) throw Error("请填写绝对路径");
  const root = path.resolve(expanded);
  if (
    root === os.homedir() ||
    root === "/" ||
    root.startsWith(repo) ||
    (repo + "/").startsWith(root + "/")
  )
    throw Error("请为数据选择独立目录");
  return root;
}
export function workspace() {
  return resolveWorkspace(
    process.env.JIANJI_WORKSPACE ||
      (fs.existsSync(config) &&
        JSON.parse(fs.readFileSync(config, "utf8")).workspace) ||
      "~/剪辑工作台",
  );
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const value = process.argv[2];
  if (!value)
    console.log(
      "当前数据目录：",
      workspace(),
      '\n设置目录：npm run settings -- "/绝对路径"',
    );
  else {
    fs.writeFileSync(
      config,
      JSON.stringify({ workspace: resolveWorkspace(value) }, null, 2) + "\n",
    );
    console.log("目录已设置，下次启动生效。");
  }
}
