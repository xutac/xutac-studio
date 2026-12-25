# 剪辑工作台程序 · 开发说明

这里是程序代码。**剪视频时不看这份**，看数据目录里的 `AGENTS.md`。安装看 `INSTALL.md`，设计说明看 `SPEC.md`。

## 目录
- `server/`：本机服务（Express + Vite），入口 `server/main.ts`
- `src/`：界面（React）
- `shared/schema.ts`：前后端共用的数据结构
- `templates/workspace/`：数据目录的模板
  - `AGENTS.md`、`rules/`、`tools/`：每次启动用模板覆盖数据目录里的旧版
  - `guides/`、`PROGRESS.md`：只在数据目录里没有时复制，之后归用户
- `scripts/autostart.sh`：开机自启
- `test/`：自动测试，全部在系统临时目录里跑

## 规矩
- 改完运行 `npm run typecheck`、`npm run lint`、`npm test`，再在浏览器里实际点一遍。
- 试跑时用临时数据目录和别的端口，不要碰用户的数据：`JIANJI_WORKSPACE=/tmp/xx PORT=5199 npm run dev`
- 工作台不调用 AI 接口，不联网，只监听 127.0.0.1。
- 用户的素材文件夹只读。删除一律先进工作台回收站或 Mac 废纸篓。
- 个人偏好（用哪个 AI、画面样式）不写进代码和 `rules/`，放 `guides/`。
- 不提交个人数据、素材和 `workbench.config.json`。
