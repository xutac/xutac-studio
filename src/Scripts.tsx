import { VoiceTasks } from "./Tasks";
import React, { useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type { ScriptDoc, Snapshot, VoiceDoc } from "../shared/schema";
import { api, clock, enc, NewProject, useAction } from "./workflow-ui";

function VoiceCard({ v }: { v: VoiceDoc }) {
  const srt = useRef<HTMLInputElement>(null);
  const { act, message } = useAction();
  const src = "/api/voiceovers/" + enc(v.id) + "/media";
  return (
    <div className="panel block voice">
      <div className="voiceMedia">
        {v.fileRemoved ? (
          <p className="muted">
            成品交付后，工作台里的原片副本已删除；原始文件在你自己的文件夹里。
          </p>
        ) : /\.(mp3|m4a|aac|wav|flac|ogg)$/i.test(v.file) ? (
          <audio controls src={src} />
        ) : (
          <video controls src={src} />
        )}
      </div>
      <strong>
        {v.file} · {clock(v.durationSec)}
      </strong>
      <p>
        {v.srt
          ? "SRT 已就绪 · " +
            v.cues.length +
            " 条 · " +
            (v.srtSource === "ai" ? "AI 生成" : "导入")
          : "还没有字幕"}
      </p>
      {!v.srt && (
        <>
          <input
            hidden
            ref={srt}
            type="file"
            accept=".srt"
            aria-label="选择 SRT"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f)
                void act(async () => {
                  await api("/voiceovers/" + enc(v.id) + "/srt", {
                    srt: await f.text(),
                  });
                });
              e.target.value = "";
            }}
          />
          <button onClick={() => srt.current?.click()}>导入 SRT</button>
        </>
      )}
      <VoiceTasks v={v} />
      {message && <p role="alert">{message}</p>}
      <div className="cues">
        {v.cues.map((c, i) => (
          <div key={i}>
            <code>{c.time.slice(0, 8)}</code>
            {c.text}
          </div>
        ))}
      </div>
    </div>
  );
}
function Editor({
  doc,
  creating,
  onSaved,
}: {
  doc?: ScriptDoc;
  creating: boolean;
  onSaved: (id: string) => void;
}) {
  const [editing, E] = useState(creating),
    [draft, D] = useState(""),
    [name, N] = useState(""),
    [status, S] = useState("草稿"),
    [version, V] = useState(0);
  const [history, H] = useState<ScriptDoc[] | null>(null),
    [past, P] = useState<ScriptDoc>();
  const { act, message, busy } = useAction();
  const body = past?.body ?? doc?.body ?? "",
    sections = body.split(/^##\s+(.+)$/gm);
  const count = Array.from(
    body.replace(/^##\s+.*$/gm, "").replace(/\s/g, ""),
  ).length;
  return (
    <section className="panel block scriptBody">
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              const payload = { title: name, status, version, body: draft };
              const result = await api(
                creating ? "/scripts" : "/scripts/" + enc(doc!.id),
                payload,
                creating ? "POST" : "PUT",
              );
              E(false);
              H(null);
              P(undefined);
              onSaved(result.id);
            });
          }}
        >
          <label>
            脚本标题
            <input
              required
              autoFocus
              value={name}
              onChange={(e) => N(e.target.value)}
            />
          </label>
          <label>
            正文
            <textarea
              rows={15}
              value={draft}
              onChange={(e) => D(e.target.value)}
              placeholder="## 钩子"
            />
          </label>
          <select
            aria-label="脚本状态"
            value={status}
            onChange={(e) => S(e.target.value)}
          >
            <option>草稿</option>
            <option>定稿</option>
          </select>{" "}
          <button className="primary" disabled={busy}>
            保存脚本
          </button>{" "}
          {!creating && (
            <button type="button" onClick={() => E(false)}>
              取消
            </button>
          )}
        </form>
      ) : (
        doc && (
          <>
            <div className="row">
              <h1>{past?.title || doc.title}</h1>
              <code>
                v{past?.version || doc.version} · {count} 字 · 预计{" "}
                {clock((count * 60) / 250)}
              </code>
            </div>
            <div className="passage">
              <small></small>
              <p>{sections[0]}</p>
            </div>
            {sections.slice(1).map(
              (v, i) =>
                i % 2 === 0 && (
                  <div className="passage" key={i}>
                    <small>{v}</small>
                    <p>{sections[i + 2]}</p>
                  </div>
                ),
            )}
            <div className="scriptTools">
              <button
                onClick={() => {
                  P(undefined);
                  N(doc.title);
                  D(doc.body);
                  S(doc.status);
                  V(doc.version);
                  E(true);
                }}
              >
                编辑脚本
              </button>{" "}
              <button
                onClick={() =>
                  void act(async () => {
                    H(
                      history
                        ? null
                        : await api("/scripts/" + enc(doc.id) + "/history"),
                    );
                    P(undefined);
                  })
                }
              >
                版本历史
              </button>{" "}
              <a
                className="btn"
                href={"/api/scripts/" + enc(doc.id) + "/export"}
                download
              >
                导出 .md
              </a>
            </div>
            {history && (
              <div>
                <button onClick={() => P(undefined)}>当前版本</button>
                {history.map((h) => (
                  <button key={h.version} onClick={() => P(h)}>
                    v{h.version}
                  </button>
                ))}
                {!history.length && <p>暂无旧版本</p>}
              </div>
            )}
          </>
        )
      )}
      {message && <p role="alert">{message}</p>}
    </section>
  );
}
export function Scripts({
  data,
  voices = false,
}: {
  data: Snapshot;
  voices?: boolean;
}) {
  const { id } = useParams();
  const navigate = useNavigate();
  const creating = id === "new";
  const doc =
    data.scripts.find((s) => s.id === id) ||
    (!id ? data.scripts[0] : undefined);
  const [voiceChoice, chooseVoice] = useState(
      new URLSearchParams(location.search).get("id") || "",
    ),
    [modal, M] = useState(false);
  const selectedVoice =
    data.voiceovers.find((v) => v.id === voiceChoice) || data.voiceovers[0];
  const voice = voices
    ? selectedVoice
    : data.voiceovers.find((v) => v.id === doc?.voiceoverId);
  const script = voices
    ? data.scripts.find((s) => s.id === voice?.scriptId)
    : doc;
  const input = useRef<HTMLInputElement>(null);
  const { act, message, busy } = useAction();
  const imports = useRef<HTMLInputElement>(null);
  const importScripts = (files: File[]) =>
    act(async () => {
      for (const f of files) {
        const { id } = await api("/scripts/import?name=" + enc(f.name), f);
        navigate("/scripts/" + enc(id));
      }
    });
  const upload = (files: File[]) =>
    act(async () => {
      if (!script) throw Error("请先选择脚本");
      const media = files.filter((f) => !f.name.toLowerCase().endsWith(".srt")),
        subs = files.filter((f) => f.name.toLowerCase().endsWith(".srt"));
      if (media.length !== 1 || subs.length > 1)
        throw Error("请选择一段口播，可同时附一份 SRT");
      const { token } = await api(
        "/voice-uploads?name=" + enc(media[0].name),
        media[0],
      );
      const { id } = await api("/voiceovers", {
        scriptId: script.id,
        token,
        srt: subs[0] ? await subs[0].text() : undefined,
      });
      chooseVoice(id);
    });
  return (
    <main className="writing">
      <section
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          void importScripts(Array.from(e.dataTransfer.files));
        }}
      >
        <div className="row">
          <h2>{voices ? "口播区" : "脚本区"}</h2>
          <Link className="btn" to="/scripts/new">
            ＋ 新脚本
          </Link>
          <button onClick={() => imports.current?.click()}>导入</button>
          <input
            ref={imports}
            type="file"
            multiple
            hidden
            accept=".md,.txt,.docx"
            aria-label="导入脚本"
            onChange={(e) => {
              void importScripts(Array.from(e.target.files || []));
              e.target.value = "";
            }}
          />
        </div>
        {voices
          ? data.voiceovers.map((v) => (
              <button
                className={"entry " + (v.id === voice?.id ? "chosen" : "")}
                key={v.id}
                onClick={() => chooseVoice(v.id)}
              >
                {v.title}
                <small>{clock(v.durationSec)}</small>
              </button>
            ))
          : data.scripts.map((s) => (
              <Link
                className={"entry " + (s.id === script?.id ? "chosen" : "")}
                key={s.id}
                to={"/scripts/" + enc(s.id)}
              >
                <b>{s.title}</b>
                <div>
                  {["脚本", "已录制", "已建项目"].map((l, i) => (
                    <span
                      key={l}
                      className={
                        !i || (i === 1 ? s.voiceoverId : s.projectSlug)
                          ? "yes"
                          : ""
                      }
                    >
                      {l}
                    </span>
                  ))}
                </div>
              </Link>
            ))}
      </section>
      {creating || script ? (
        <Editor
          key={creating ? "new" : script?.id}
          doc={script}
          creating={creating}
          onSaved={(id) => navigate("/scripts/" + enc(id))}
        />
      ) : (
        <div className="empty">
          {id ? "找不到这份脚本" : voices ? "暂无关联口播" : "暂无脚本"}　
          <Link to="/scripts/new">新建脚本</Link>
        </div>
      )}
      <section>
        <h2>口播区 · 关联录音</h2>
        {voice ? (
          <VoiceCard v={voice} />
        ) : (
          <div className="empty">暂无关联口播</div>
        )}
        {script && (
          <>
            <input
              className="hidden"
              aria-label="选择口播与字幕"
              type="file"
              multiple
              ref={input}
              accept="audio/*,video/*,.srt"
              onChange={(e) => {
                void upload(Array.from(e.target.files || []));
                e.target.value = "";
              }}
            />
            <button
              className="drop"
              disabled={busy}
              onClick={() => input.current?.click()}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                void upload(Array.from(e.dataTransfer.files));
              }}
            >
              {busy
                ? "正在导入口播…"
                : "拖入新录制的口播 + SRT，关联到当前脚本"}
            </button>
            <button
              className="primary wide"
              disabled={!voice}
              onClick={() => M(true)}
            >
              用此脚本 + 口播新建项目
            </button>
          </>
        )}
        {message && <p role="alert">{message}</p>}
      </section>
      {modal && (
        <NewProject
          data={data}
          scriptId={script?.id}
          voiceId={voice?.id}
          close={() => M(false)}
        />
      )}
    </main>
  );
}
