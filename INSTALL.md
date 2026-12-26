# 安装说明（给 AI 看）

你是帮用户安装的 AI。按顺序做，每步检查通过再往下。用户不一定懂技术，用简单的话说明在做什么。

**规矩**
- 需要安装软件（Homebrew、Node、ffmpeg、faster-whisper）时，先告诉用户装什么、为什么，用户同意再装。
- 要输入电脑密码时让用户自己输。不用 `sudo npm`。
- 已经装好的不要重装，不要改用户其他项目的设置。
- 全用中文提问，按钮和选项按界面上显示的名字叫：自由填写那一项是「其他回答」，不要写「Other」。

## 1. 检查电脑

```bash
sw_vers -productVersion; uname -m
test -x /usr/bin/trash && echo "trash ok"
git --version; node -v; npm -v
ffmpeg -version | head -1; ffprobe -version | head -1
ffmpeg -hide_banner -encoders | grep libx264
ffmpeg -hide_banner -filters | grep -w drawtext
```

| 需要 | 不满足时 |
|---|---|
| macOS，且 `/usr/bin/trash` 存在（macOS 15 起自带） | 停下，告诉用户系统版本不支持 |
| git | `xcode-select --install`，用户在弹窗里点安装 |
| Node 20.19 或更新 | 有 Homebrew：`brew install node`；没有：请用户从 https://nodejs.org 下载 LTS 安装包 |
| ffmpeg、ffprobe，带 libx264 | 有 Homebrew：`brew install ffmpeg`；没有：先问用户要不要装 Homebrew（https://brew.sh） |
| drawtext（可选） | 没有也能用，只是分析视频时联系表上不印时间 |

## 2. 下载程序

默认放在 `~/xutac-studio`。文件夹已存在时先看里面是什么，不要覆盖。
不要放在桌面、文稿、下载里：macOS 会限制后台服务读取这些位置，开机自启会失败。

```bash
git clone https://github.com/xutac/xutac-studio.git ~/xutac-studio
cd ~/xutac-studio
npm ci
npm run typecheck && npm test
```

## 3. 选数据目录

项目、素材、规则都放在数据目录，和程序分开。默认是 `~/剪辑工作台`，会随视频越来越大，问用户要不要换位置。

- 用默认位置：不用设置。如果 `~/剪辑工作台` 已经存在而且不是本程序建的，换一个。
- 换位置：`npm run settings -- "/绝对路径/数据目录"`（不能放在程序文件夹里面，原因同上，也不建议放桌面）

## 4. 启动

先看端口有没有被占用：`lsof -nP -iTCP:5173 -sTCP:LISTEN`。被别的程序占用时不要关掉它（可能是用户正在用的另一个工作台），换一个空闲端口：在下面的启动命令前加 `PORT=5180`，例如 `PORT=5180 npm run autostart -- on`。后面的检查和网址也都用这个端口。

让用户选一种：

- **开机自启（推荐）**：`npm run autostart -- on`。关闭用 `off`，重启用 `restart`，日志在 `~/Library/Logs/xutac-studio.log`。
- **手动启动**：`npm run dev`，用的时候要一直开着；按 Ctrl+C 停止。

检查（换了端口就把 5173 改成新端口）：

```bash
curl -s http://127.0.0.1:5173/api/library | grep -o '"workspace":"[^"]*"'
```

显示的路径必须是第 3 步选的数据目录；是别的路径，说明查到了另一个工作台，端口不对。正确后，请用户在浏览器打开 http://127.0.0.1:5173 。

## 5. 填剪辑设定问卷

1. 问卷在 `<数据目录>/guides/剪辑设定问卷.md`。让用户选：自己在文件或网页（「项目」页下方 →「剪辑设定问卷」→ 编辑）里填，或者你在对话里一题一题问，替用户写进去。一共 6 题，只问这些，不要自己加题。
2. 填好后按 `<数据目录>/AGENTS.md` 第 1 节「第一次使用：生成剪辑设定」做：生成 `guides/我的要求.md` 和 `guides/设定.json`，再请用户确认。
3. 打开网页，中控上「先填一份剪辑设定」的提醒应该消失了。

## 6. 可选：让 AI 出字幕

问卷第 3 题选了 B，或者想在分析视频时自动转文字，才需要装。大约占 1 GB，第一次使用会下载语音模型。需要 Python 3.9 或更新。

```bash
python3 -m venv ~/.local/share/jianji-asr
~/.local/share/jianji-asr/bin/pip install faster-whisper
~/.local/share/jianji-asr/bin/python -c "import faster_whisper; print('ok')"
```

装在别处时，把环境变量 `WORKBENCH_ASR_PYTHON` 设成那个 Python 的路径。

## 7. 可选：复盘数据

用户想看抖音、小红书数据时，在「复盘」页点「复制采集提示词」，发给能操作浏览器的 AI。不需要的话，工作台其他功能不受影响。

## 8. 告诉用户

- 打开地址、程序和数据目录在哪、怎么关闭和重启。
- 程序不会自动更新。想更新时，把 README「更新」一节里的那段话发给 AI。
- 以后剪视频：在数据目录里打开 AI，说「处理任务」。
- 备份：拷走整个数据目录。

## 更新

在原来的程序文件夹里更新，**不要删掉重新下载**：`workbench.config.json` 记着数据目录的位置，删了会找不到用户的项目。下面以 `~/xutac-studio` 为例。

1. 看用户有没有改过程序：

   ```bash
   cd ~/xutac-studio && git fetch origin && git status -s && git log --oneline origin/main..HEAD
   ```

2. 把 `git show origin/main:CHANGELOG.md` 里比现在新的几段念给用户，确认要更新。
3. **第 1 步没有任何输出**（没改过）：

   ```bash
   git merge --ff-only origin/main && npm ci && npm run autostart -- restart
   ```

   **有输出**（改过）：告诉用户改了哪些文件，问要不要保留。要保留就先 `git add -A && git commit -m "我的修改"`，再 `git merge origin/main`；有冲突的地方逐条讲清两边的区别，让用户选，不要替他决定。合并完跑 `npm ci && npm run typecheck && npm test`，通过了再重启。
4. 打开网页看一眼，项目都在就好了。手动启动的用户：停掉再 `npm run dev`。

说明：
- 数据目录里的 `AGENTS.md`、`rules/`、`tools/` 每次启动都会换成程序自带的版本，`guides/` 和项目不动。用户直接改过 `rules/` 的，先把他改的内容整理进 `guides/我的要求.md`，再更新。
- 程序文件夹里没有 `.git`（下载的是 ZIP）：把新版下载到另一个文件夹，把旧文件夹里的 `workbench.config.json`（有的话）复制过去，在新文件夹里 `npm ci`，再 `npm run autostart -- on`。确认没问题后，问过用户再删旧的。

## 卸载

`npm run autostart -- off`，再删程序文件夹。数据目录里有用户的视频和项目，**删之前必须让用户确认**。

## 常见问题

| 现象 | 处理 |
|---|---|
| 提示「请为数据选择独立目录」 | 数据目录和程序目录互相包含了，用第 3 步换位置 |
| 导入素材提示「找不到媒体工具」 | ffmpeg 不在 PATH；开机自启的重新运行一次 `npm run autostart -- on`（端口和数据目录沿用上次的） |
| 选文件夹时提示 Mac 不允许读取，或弹窗问能不能访问桌面 | 点「允许」；之前点过不允许的，去「系统设置 → 隐私与安全性 → 文件与文件夹」给 node 打开，再重启工作台 |
| 新建项目时找不到口播视频 | 工作台会找选中的文件夹和它下一层子文件夹，更深的找不到。口播分成几段录的，先按顺序拼成一个视频 |
| 改了端口后采集或 AI 找不到工作台 | AI 只读写数据目录里的文件，不依赖端口，检查它打开的是不是数据目录 |
