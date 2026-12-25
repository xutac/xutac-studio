// 右上角的版本号：有新版时变成「有新版本」，点开看更新内容、一键更新
import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { UpdateInfo } from "../shared/schema";
import { api, useAction } from "./workflow-ui";

const mark = "updating-from";
export function UpdateButton() {
  const [info, setInfo] = useState<UpdateInfo>(),
    [open, setOpen] = useState(false),
    [updated, setUpdated] = useState("");
  const running = useRef("");
  const { message, busy, act } = useAction();
  const working = !!info?.step;
  const close = () => {
    if (!working) sessionStorage.removeItem(mark);
    setOpen(false);
  };
  useEffect(() => {
    let alive = true;
    const load = () =>
      api("/update").then(
        (d: UpdateInfo) => {
          if (!alive) return;
          // 服务已经换成新版，刷新网页才能用上新界面
          if (running.current && running.current !== d.version) {
            location.reload();
            return;
          }
          running.current = d.version;
          setInfo(d);
          // 更新完（或退回）网页会刷新一两次，重新打开弹窗告诉用户结果；关掉弹窗才算看过
          const from = sessionStorage.getItem(mark);
          if (from && !d.step) {
            if (from !== d.version) setUpdated(d.version);
            setOpen(true);
          }
        },
        () => {}, // 重启时会断开几秒，下次再试
      );
    void load();
    // 打开网页时后台才开始查，过几秒再问一次结果
    const soon = working ? undefined : setTimeout(load, 8000);
    const timer = setInterval(load, working ? 1500 : 30 * 60000);
    return () => {
      alive = false;
      clearTimeout(soon);
      clearInterval(timer);
    };
  }, [working]);
  if (!info) return null;
  const fresh = !!info.latest;
  return (
    <>
      <button className={"versionButton" + (fresh || working ? " fresh" : "")} onClick={() => setOpen(true)}>
        {working ? "正在更新…" : fresh ? "有新版本" : "v" + info.version}
      </button>
      {open && createPortal(
        <div
          className="veil"
          onKeyDown={(e) => {
            if (e.key === "Escape") close();
          }}
        >
          <div className="dialog panel deleteDialog updateDialog" role="dialog" aria-label="检查更新">
            <h2>
              {working
                ? "正在更新到 " + (info.latest || "新版")
                : fresh
                  ? "有新版本 " + info.latest
                  : updated
                    ? "已更新到 " + updated
                    : info.checkError
                      ? "没查到有没有新版"
                      : info.checkedAt
                        ? "已经是最新版"
                        : "正在检查有没有新版"}
            </h2>
            <p className="muted">现在的版本：{info.version}</p>
            {fresh &&
              info.notes.map((n) => (
                <div key={n.version}>
                  <b>{n.version}</b>
                  <ul>
                    {n.items.map((t, i) => (
                      <li key={i}>{t}</li>
                    ))}
                  </ul>
                </div>
              ))}
            {working ? (
              <p role="status">{info.step}…网慢时要等几分钟，好了会自动刷新网页。</p>
            ) : (
              <>
                {fresh && <p className="muted">你的项目、素材和设定都不会动。更新时工作台会断开几秒。</p>}
                {info.blocked && (
                  <p className="warnText">{info.blocked}。请在程序文件夹里打开 AI，让它帮你更新。</p>
                )}
                {info.failed && <p className="warnText">上次更新没成功，还在用 {info.version}：{info.failed}。</p>}
                {info.checkError && <p className="warnText">{info.checkError}。</p>}
              </>
            )}
            <p role="alert">{message}</p>
            <div className="actions">
              <button autoFocus onClick={close}>
                {fresh && !working ? "以后再说" : "关闭"}
              </button>
              {!working && !fresh && (
                <button disabled={busy} onClick={() => void act(async () => setInfo(await api("/update/check", {})))}>
                  {busy ? "正在检查…" : "检查更新"}
                </button>
              )}
              {!working && fresh && (
                <button
                  className="primary"
                  disabled={busy || !!info.blocked}
                  onClick={() =>
                    void act(async () => {
                      const d: UpdateInfo = await api("/update/install", {});
                      sessionStorage.setItem(mark, d.version);
                      setInfo(d);
                    })
                  }
                >
                  更新
                </button>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
