# 剪辑工作台 · AI 共用规则

所有 AI 都按这份规则干活。工作台是本地网页应用，**只看文件**：改了文件，界面自动刷新。本文件只放每个任务都要用的规则，**具体任务的细则在 `rules/`，做哪个读哪个**（见第 4 节）。在工作台**代码仓库**里改程序时，这份规则不适用。

## 1. 用户的设定最优先

- 有冲突时按这个顺序：用户在对话里说的 → `guides/我的要求.md` → 其他 `guides/` → `rules/` 和本文件。
- **每个任务开工前先读 `guides/我的要求.md`**。没写的地方用 `rules/` 的默认做法，拿不准就问用户。
- `AGENTS.md`、`rules/`、`tools/` 由程序提供，程序启动时会用新版覆盖，**不要改**。用户要长期生效的要求写进 `guides/我的要求.md`，程序不会覆盖 `guides/`。

### 第一次使用：生成剪辑设定
`guides/设定.json` 不存在，或者用户说「按问卷生成我的剪辑设定」时：
1. 读 `guides/剪辑设定问卷.md`。没填的题在对话里问用户，一次问完；用户说「用默认」就按题里的默认。
2. 把答案整理成 `guides/我的要求.md`：保留原有小标题，每条一句话，写成 AI 能直接执行的规则，不写问答过程。
3. 写 `guides/设定.json`（界面显示分工用，名字简短，不指定就留空字符串）：
   `{ "done": true, "roles": { "roughcut": "", "finecut": "", "qa": "", "deliver": "" } }`
4. 答案和 `guides/剪辑流程.md`、`guides/精剪提示词.md` 有冲突的，把那两份也改一致。
5. 把整理结果念给用户确认。以后用户要改，直接改 `我的要求.md` 和 `设定.json`。

## 2. 记录的规矩

- 先用小写给自己定个名字（如 `claude`、`gemini`），认领、写记录都用它。
- **PROGRESS.md 只写整体状态**：开工时在「进行中」写一行（名字 + 哪个项目 + 环节），做完删掉；交付后在「当前状态」写「《标题》已交付」。「进行中」写着别的 AI 在做同一个项目时，先停下来问用户。
- **项目过程只写进 `projects/<slug>/交接记录.md`**：开工先读它；做完在最后追加**一行**：日期、名字、做了什么、留给下一个 AI 的话（尤其是用户否定过的做法）。整份保持在 30 行以内。交付后清理过程文件时它会一起删掉。
- 任务的 `result.summary` 一两句就够。

## 3. 找东西

- **口播、SRT、脚本、录屏在项目素材文件夹里**：`project.json` 的 `folder`；`sources.original` 原片、`sources.firstSrt` 第一版 SRT、`sources.script` 脚本，都相对 folder。**这个文件夹只读**，不新建、不改、不移动、不删除。产出写进 `projects/<slug>/` 对应目录。
- 音乐、风格、手法、默认素材、logo：**先读 `library/index.json`**，拿到 `path` 再打开，不要逐个翻文件夹。`index.json` 只读，改素材改对应的 `meta.json`。
- **省 token**：只打开任务需要的文件，不要通读整个工作台；一个任务做完就结束。

## 4. 处理任务

任务在 `tasks/*.json`，由工作台自动建。**只做用户在对话里点名的那个任务**；用户只说「处理任务」时，只有一个 pending 就做它，有多个先列出来问做哪个。任务 note 里的「建议 XX」只是建议，用户叫谁做就谁做。

- **认领**：只领 `status: "pending"` 的；写入 `status: "running"`、`claimedBy: "<名字>"`、`claimedAt: <ISO 时间>`；写完**重新读一次**，`claimedBy` 不是你就跳过。别人 running 的不要碰。
- **完成**：`status: "done"`、`result.summary`、`result.files`（相对工作区路径）。**失败**：`status: "failed"`、`error`（原因 + 需要用户提供什么）。
- 要删东西移到 `.trash/`；临时文件放系统临时目录，用完删掉。

| 任务 | 读 |
|---|---|
| `analyze_reference` 分析视频 | `rules/分析视频.md` |
| `run_stage` stage 1 粗剪 | `rules/粗剪.md` |
| `run_stage` stage 2–5 精剪 | `rules/精剪.md` + `guides/精剪提示词.md` |
| `run_stage` stage 6 质检 | `rules/质检.md` |
| `run_stage` stage 7 交付 | `rules/交付.md` |
| 出选题提纲卡 | `guides/选题提纲卡.md` |
| 采集作品数据 | `guides/数据采集提示词.md` |

`run_stage` 的通用规则：
- 开工先读 `project.json` 里 `stages[n].note`（用户的修改意见）和 `交接记录.md`。前面的环节可能是别的 AI 做的，以文件为准，不要推翻重做。
- stage 1、3、6 做完设为 `review` 等用户在界面确认，不要自己进入下一步；其他 stage 做完设为 `done`、下一个设为 `doing`，接着做，直到遇到要用户确认的地方。新文件追加到 `stages[n].files`。
- **改版直接覆盖同名文件**，不留 `-v2`、`-old`、`-备份`。要长期保留的只能放 `07-deliver/`。
