# 设计说明

## 思路
工作台是 AI 和人共用的「文件中枢」。所有状态都是数据目录里的 JSON 和 Markdown：AI 改文件，服务监听到变化后刷新界面；人在界面上的操作也写回文件。换任何能读写本机文件的 AI 都能接着做。

## 数据目录
默认 `~/剪辑工作台`，读取顺序：环境变量 `JIANJI_WORKSPACE` → 仓库的 `workbench.config.json` → 默认值。

```
剪辑工作台/
├── AGENTS.md、rules/、tools/   AI 规则和脚本（程序更新时覆盖）
├── guides/                     用户自己的设定和提示词（程序不覆盖）
│   ├── 剪辑设定问卷.md → 我的要求.md + 设定.json（分工，界面会读）
│   └── 剪辑流程.md、精剪提示词.md、选题提纲卡.md、数据采集提示词.md
├── projects/<slug>/            project.json + 01-roughcut … 07-deliver
├── tasks/<id>.json             AI 任务
├── library/                    styles、references、presets、logos、music、a-roll、b-roll、index.json
├── inbox/                      待审核的风格和手法
├── deliveries/                 外部导入的成品
├── stats/<平台>/<日期>.json     复盘数据，过期并进 summary.json
└── .trash/                     回收站
```

数据结构以 `shared/schema.ts` 为准。

## 项目环节
界面 3 个环节，磁盘上 7 个 stage：

| 界面 | stage | 等用户确认 |
|---|---|---|
| 粗剪 | 1 粗剪 | 勾选删减清单；导入最终 SRT，或确认 AI 出的字幕 |
| 精剪 | 2 分镜 · 3 样片 · 4 制作 · 5 声音 · 6 质检 | 3 样片、6 质检 |
| 交付 | 7 交付 | — |

状态 `todo → doing → review → done`。新建项目、确认删减、确认样片、通过质检时自动建下一个任务。

## 任务协议
`pending → running → done / failed`。AI 写入 `claimedBy` 后重读确认，防止两个 AI 抢同一个任务。服务运行时也可以 `POST /api/tasks/<id>/claim`，请求头带 `X-Workbench: 1`，正文 `{"agent":"名字"}`，抢不到返回 409。

## 复盘数据
- 格式见 `templates/workspace/guides/数据采集提示词.md`，用 `tools/check_stats.mjs` 检查。
- 作品按「发布」页的链接（包含作品 ID）对到项目；没填链接的按平台和发布日期（相差 1 天内）对。
- 近 30 天内的作品连续两次采集都没出现，算已删除。
- 每日文件保留 30 / 60 / 90 天，过期的先并进 `stats/summary.json`，再进 Mac 废纸篓。
- 加平台：改 `server/stats.ts` 的 `platforms`、`src/Review.tsx` 的平台名和链接、`tools/check_stats.mjs`、采集提示词。

## 检查更新
- `server/main.ts` 是启动入口，只负责看着 `server/app.ts` 运行；收到「换成新版」时停掉它、替换、重启，打不开就退回。替换和退回在 `server/swap.ts`。
- `server/update.ts`：每 12 小时 `git fetch` 一次，`origin/main` 的 `package.json` 版本号更大才算有新版，更新内容取自 `CHANGELOG.md`。只推代码不改版本号，用户不会收到提醒。
- 安装：`.update/next/` 里解出新版 → `npm ci` → 用空的临时数据目录和空闲端口试跑 → `git merge --ff-only` 并换掉 `node_modules` → 重启后 90 秒内要能打开。换到一半断电，下次启动时先退回。
- 用户改过程序文件、有自己的提交、不在 main 分支、不是用 git 下载的，都不自动更新，只说明原因。
- **发布新版时**：`package.json`（和 lock）改版本号，`CHANGELOG.md` 加一段。更新时跑的是旧版的 `main.ts`，所以 `server/app.ts` 这个文件名、`PORT` / `JIANJI_WORKSPACE` 环境变量和 `GET /api/library` 不能改。

## 安全
- 只监听 127.0.0.1；检查 Host 和 Origin；写操作必须带 `X-Workbench` 请求头。
- 数据目录内的路径都经过 `safe()`，拒绝跳出目录和符号链接。
- 用户素材文件夹只读，只能访问选中的文件夹。
