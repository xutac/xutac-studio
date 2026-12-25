import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import type { Snapshot, FolderScan } from "../shared/schema";
export const enc = encodeURIComponent;
export const clock = (seconds = 0) =>
  [Math.floor(seconds / 60), Math.floor(seconds % 60)]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
export async function api(
  url: string,
  body?: unknown,
  method = body === undefined ? "GET" : "POST",
) {
  const raw = body instanceof File;
  const r = await fetch("/api" + url, {
    method,
    headers: {
      "X-Workbench": "1",
      ...(body !== undefined && !raw
        ? { "Content-Type": "application/json" }
        : {}),
    },
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  const payload = await r.json();
  if (!r.ok) throw Error(payload.error || "操作失败");
  if (method !== "GET") window.dispatchEvent(new Event("workspace-changed"));
  return payload;
}
export function useAction() {
  const [message, setMessage] = useState(""),
    [pending, setPending] = useState(0);
  async function act(job: () => Promise<void>) {
    setPending((n) => n + 1);
    setMessage("");
    try {
      await job();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setPending((n) => n - 1);
    }
  }
  return { message, busy: pending > 0, act, setMessage };
}
// 新建项目：项目名称 + 这期的素材文件夹（不再关联脚本区、口播区）
export function NewProject({
  data,
  close,
}: {
  data: Snapshot;
  close: () => void;
  scriptId?: string;
  voiceId?: string;
}) {
  const navigate = useNavigate();
  const [title, T] = useState(""),
    [folderInput, setFolderInput] = useState(""),
    [scan, setScan] = useState<FolderScan | null>(null),
    [original, setOriginal] = useState(""),
    [firstSrt, setFirstSrt] = useState(""),
    [script, setScript] = useState(""),
    [style, setStyle] = useState(""),
    [bg, setBg] = useState(
      data.presets.find((p) => p.kind === "背景" && p.isDefault)?.id || "",
    ),
    [pip, setPip] = useState(
      data.presets.find((p) => p.kind === "人像小窗" && p.isDefault)?.id || "",
    );
  const { message, setMessage, busy, act } = useAction();
  function useScan(r: FolderScan) {
    setScan(r);
    setFolderInput(r.folder);
    setOriginal(r.original || "");
    setFirstSrt(r.firstSrt || "");
    setScript(r.script || "");
    if (!title) T(r.folder.split("/").pop() || "");
  }
  const pick = () =>
    act(async () => {
      const r = await api("/pick-folder", {});
      if (!r.cancelled) useScan(r);
    });
  const scanTyped = () =>
    act(async () => {
      useScan(await api("/scan-folder", { folder: folderInput.trim() }));
    });
  const select = (
    label: string,
    value: string,
    set: (v: string) => void,
    options: string[],
    none: string,
  ) => (
    <label>
      {label}
      <select value={value} onChange={(e) => set(e.target.value)}>
        <option value="">{none}</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="veil">
      <form
        className="dialog panel"
        role="dialog"
        aria-label="新建项目"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            if (!scan) throw Error("请先选择这期的素材文件夹");
            if (!original) throw Error("请选出原片");
            const { slug } = await api("/projects", {
              title,
              folder: scan.folder,
              original,
              firstSrt: firstSrt || undefined,
              script: script || undefined,
              background: bg || undefined,
              pip: pip || undefined,
              styleAuto: style === "__auto__" || undefined,
            });
            if (style && style !== "__auto__")
              await api("/styles/" + enc(style) + "/use", { projectSlug: slug });
            close();
            navigate("/projects/" + enc(slug));
          });
        }}
      >
        <h2>新建项目</h2>
        <label>
          项目名称
          <input
            required
            autoFocus
            maxLength={200}
            placeholder="如：第 1 期 视频标题"
            value={title}
            onChange={(e) => T(e.target.value)}
          />
        </label>
        <label>
          这期的素材文件夹
          <div className="folderRow">
            <input
              placeholder="点右边按钮选择，或粘贴文件夹路径"
              value={folderInput}
              onChange={(e) => {
                setFolderInput(e.target.value);
                setScan(null);
              }}
              onBlur={() => {
                if (folderInput.trim() && !scan) void scanTyped();
              }}
            />
            <button type="button" disabled={busy} onClick={() => void pick()}>
              选择文件夹…
            </button>
          </div>
          <small className="muted">选整个文件夹，不用点进去挑文件。里面要有口播视频，最好也有字幕（SRT）。</small>
        </label>
        {scan && (
          <div className="scanResult">
            <small>
              已识别：{scan.videos.length} 个视频、{scan.srts.length} 个字幕、
              {scan.dirs.length} 个子文件夹。识别错了可以在下面改。
            </small>
            {select("原片", original, setOriginal, scan.videos, "请选择")}
            <small className="muted">口播分成几段录的，先用剪辑软件按顺序拼成一个视频，再放进文件夹。</small>
            {select("第一版 SRT", firstSrt, setFirstSrt, scan.srts, "还没有")}
            {select("脚本", script, setScript, scan.scripts, "没有")}
            {scan.dirs.filter((d) => d !== script).length > 0 && (
              <small>
                录屏素材（AI 会按子文件夹找）：
                {scan.dirs.filter((d) => d !== script).join("、")}
              </small>
            )}
          </div>
        )}
        {(["背景", "人像小窗"] as const).map((k) => {
          const list = data.presets.filter((p) => p.kind === k);
          if (!list.length) return null;
          const [value, set] = k === "背景" ? [bg, setBg] : [pip, setPip];
          return (
            <label key={k}>
              {k}（默认素材）
              <select value={value} onChange={(e) => set(e.target.value)}>
                <option value="">不用</option>
                {list.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.isDefault ? "（默认）" : ""}
                  </option>
                ))}
              </select>
            </label>
          );
        })}
        {(
          <label>
            风格
            <select value={style} onChange={(e) => setStyle(e.target.value)}>
              <option value="">暂不选（之后跟 AI 说也行）</option>
              <option value="__auto__">让 AI 根据脚本推荐</option>
              {data.styles.filter((s) => s.status !== "pending").map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <small className="muted">
          工作台只读这个文件夹，不会改动里面的文件；AI 的过程文件放在工作台自己的项目目录里。
        </small>
        <p role="alert">{message}</p>
        <div className="actions">
          <button
            type="button"
            onClick={() => {
              setMessage("");
              close();
            }}
          >
            取消
          </button>
          <button className="primary" disabled={busy}>
            创建项目
          </button>
        </div>
      </form>
    </div>
  );
}
