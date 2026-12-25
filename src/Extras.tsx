// 音乐库 /music 与 成品 /deliveries
import React, { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  trackTypes,
  tempos,
  audioExt,
  type Snapshot,
  type TrackDoc,
  type DeliveryDoc,
  type PresetDoc,
  presetKinds,
} from "../shared/schema";
import { api, enc, clock, useAction } from "./workflow-ui";
import { DeleteDialog } from "./DeleteDialog";
import "./extras.css";

const day = (iso: string) => iso.slice(0, 10);
const today = () => {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
};
const trackUrl = (t: TrackDoc, key: "file" | "wave") =>
  "/api/music/" + enc(t.id) + "/" + key;
const deliveryUrl = (d: DeliveryDoc, key: "file" | "thumb") =>
  "/api/deliveries/" + d.source + "/" + enc(d.id) + "/" + key;

// 逐个上传，返回提示语
async function uploadAll(
  files: File[],
  accept: RegExp,
  url: (f: File) => string,
  progress: (s: string) => void,
) {
  const ok = files.filter((f) => accept.test(f.name));
  let done = 0;
  try {
    for (const f of ok) {
      progress("正在导入 " + (done + 1) + " / " + ok.length + " · " + f.name);
      await api(url(f), f);
      done++;
    }
    return files.length > done
      ? "已导入 " + done + " 个，跳过 " + (files.length - done) + " 个不支持的文件"
      : "已导入 " + done + " 个";
  } catch (e) {
    return (e instanceof Error ? e.message : String(e)) + "（已导入 " + done + " 个）";
  }
}
function useDrop(onFiles: (f: File[]) => void) {
  const [over, setOver] = useState(false);
  return {
    className: over ? "drag" : "",
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false);
    },
    onDrop: (e: React.DragEvent) => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      setOver(false);
      onFiles(Array.from(e.dataTransfer.files));
    },
  };
}

// ================= 音乐库 =================
export function Music({ data, embedded }: { data: Snapshot; embedded?: boolean }) {
  const Wrap = embedded ? "section" : "main";
  const [type, setType] = useState<TrackDoc["type"]>("BGM"),
    [q, search] = useState(""),
    [selected, select] = useState(""),
    [playing, setPlaying] = useState(""),
    [sending, setSending] = useState(false),
    [message, setMessage] = useState("");
  const input = useRef<HTMLInputElement>(null),
    player = useRef<HTMLAudioElement>(null);
  const tracks = data.tracks.filter((t) => t.type === type);
  const matched = tracks.filter((t) =>
    [t.title, t.file, ...t.tags, t.aiDescription, t.source]
      .join(" ")
      .toLowerCase()
      .includes(q.toLowerCase().trim()),
  );
  const shown = matched;
  const current = shown.find((t) => t.id === selected) || shown[0];
  async function upload(files: File[]) {
    if (sending) return;
    setSending(true);
    setMessage(
      await uploadAll(
        files,
        audioExt,
        (f) => "/music-import?type=" + enc(type) + "&name=" + enc(f.name),
        setMessage,
      ),
    );
    setSending(false);
    if (input.current) input.current.value = "";
  }
  function toggle(t: TrackDoc) {
    const a = player.current;
    if (!a) return;
    if (playing === t.id) {
      a.pause();
      setPlaying("");
      return;
    }
    a.src = trackUrl(t, "file");
    void a.play();
    setPlaying(t.id);
  }
  const drop = useDrop((f) => void upload(f));
  return (
    <Wrap {...drop} className={embedded ? "embeddedLib" : undefined}>
      <audio ref={player} onEnded={() => setPlaying("")} hidden />
      <header>
        <div className="switch">
          {trackTypes.map((k) => (
            <a
              key={k}
              href="#"
              className={k === type ? "on" : ""}
              onClick={(e) => {
                e.preventDefault();
                setType(k);
              }}
            >
              {k} · {data.tracks.filter((t) => t.type === k).length}
            </a>
          ))}
        </div>
        <div className="search">
          <input
            aria-label="搜索音乐"
            placeholder="搜索：标题、情绪、风格、来源（如「轻快」「钢琴」）"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        <input
          className="hidden"
          type="file"
          multiple
          accept=".mp3,.wav,.m4a,.aac,.flac,.aif,.aiff,audio/*"
          ref={input}
          onChange={(e) => void upload(Array.from(e.target.files || []))}
        />
        <button disabled={sending} onClick={() => input.current?.click()}>
          导入音频
        </button>
      </header>
      <div className="filters">
        <button className="active">
          全部 <span>{matched.length}</span>
        </button>
      </div>
      {message && <p role="status">{message}</p>}
      <div className="library">
        <div className="tracks">
          {shown.map((t) => (
            <div
              key={t.id}
              className={"track" + (t === current ? " selected" : "")}
              onClick={() => select(t.id)}
            >
              <button
                className="play"
                aria-label={(playing === t.id ? "暂停 " : "播放 ") + t.title}
                onClick={(e) => {
                  e.stopPropagation();
                  toggle(t);
                }}
              >
                {playing === t.id ? "❚❚" : "▶"}
              </button>
              <div className="trackMain">
                <strong title={t.file}>{t.title}</strong>
                <small>
                  {t.tags.join(" · ") || "暂无标签"}
                </small>
              </div>
              <div className="wave">
                {t.wave && <img src={trackUrl(t, "wave")} alt="" />}
              </div>
              <code>{clock(t.durationSec)}</code>
              <small className="tempo">
                {t.tempo || "—"}
                {t.bpm ? " · " + Math.round(t.bpm) : ""}
              </small>
            </div>
          ))}
          {!shown.length && (
            <div className="empty">
              <h2>
                {tracks.length ? "没有匹配的音乐" : "还没有" + type}
              </h2>
              <p>
                {tracks.length
                  ? "换个关键词试试。"
                  : "拖入 MP3、WAV、M4A、FLAC 等音频，或点「导入音频」。"}
              </p>
            </div>
          )}
        </div>
        {current ? (
          <TrackInspector key={current.id + current.updatedAt} t={current} />
        ) : (
          <section className="inspector panel muted">
            <p>选择一首查看详情</p>
          </section>
        )}
      </div>
    </Wrap>
  );
}
function TrackInspector({ t }: { t: TrackDoc }) {
  const [f, set] = useState({
    title: t.title,
    type: t.type,
    tempo: t.tempo || "",
    source: t.source || "",
    tags: t.tags.join("，"),
  });
  const { message, setMessage, busy, act } = useAction();
  const field =
    (k: keyof typeof f) =>
    (
      e: React.ChangeEvent<
        HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
      >,
    ) =>
      set({ ...f, [k]: e.target.value });
  return (
    <section className="inspector panel">
      <audio controls preload="metadata" src={trackUrl(t, "file")} />
      {t.wave && <img className="bigWave" src={trackUrl(t, "wave")} alt="" />}
      <dl>
        <dt>文件</dt>
        <dd>{t.file}</dd>
        <dt>时长</dt>
        <dd>{clock(t.durationSec)}</dd>
        <dt>用过</dt>
        <dd>{t.usedIn.join("、") || "暂无项目"}</dd>
      </dl>
      <label>AI 描述</label>
      <p>{t.aiDescription || "暂无描述"}</p>
      <form
        className="fields"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            await api(
              "/music/" + enc(t.id),
              {
                title: f.title,
                type: f.type,
                tempo: f.tempo || null,
                source: f.source,
                tags: f.tags
                  .split(/[,，、\n]/)
                  .map((s) => s.trim())
                  .filter(Boolean),
              },
              "PATCH",
            );
            setMessage("已保存");
          });
        }}
      >
        <label>
          标题
          <input value={f.title} onChange={field("title")} />
        </label>
        <div className="row">
          <label>
            类型
            <select value={f.type} onChange={field("type")}>
              {trackTypes.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <label>
            快慢
            <select value={f.tempo} onChange={field("tempo")}>
              <option value="">未填</option>
              {tempos.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        </div>
        <label>
          来源
          <input
            placeholder="可不填，如：某个音乐网站、朋友推荐"
            value={f.source}
            onChange={field("source")}
          />
        </label>
        <label>
          标签
          <input
            placeholder="多个用逗号分隔，如：轻快，钢琴，开头"
            value={f.tags}
            onChange={field("tags")}
          />
        </label>
        <button className="primary" disabled={busy}>
          保存
        </button>
        {message && <small role="status"> {message}</small>}
      </form>
    </section>
  );
}

// ================= 成品 =================
const platforms = ["抖音", "B站", "小红书", "视频号", "YouTube", "其他"];
export function Deliveries({ data }: { data: Snapshot }) {
  const [q, search] = useState(""),
    [filter, setFilter] = useState("全部"),
    [selected, select] = useState(""),
    [sending, setSending] = useState(false),
    [message, setMessage] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const all = data.deliveries;
  const matched = all.filter((d) =>
    (d.title + " " + (d.note || "")).toLowerCase().includes(q.toLowerCase().trim()),
  );
  const test = (d: DeliveryDoc, f: string) =>
    f === "全部" || (f === "已发布") === d.publishes.length > 0;
  const shown = matched.filter((d) => test(d, filter));
  const key = (d: DeliveryDoc) => d.source + ":" + d.id;
  const current = shown.find((d) => key(d) === selected) || shown[0];
  async function upload(files: File[]) {
    if (sending) return;
    setSending(true);
    setMessage(
      await uploadAll(
        files,
        /\.(mp4|mov|m4v)$/i,
        (f) => "/delivery-import?name=" + enc(f.name),
        setMessage,
      ),
    );
    setSending(false);
    if (input.current) input.current.value = "";
  }
  const drop = useDrop((f) => void upload(f));
  return (
    <main {...drop}>
      <header>
        <h1 className="pageTitle">发布 · {all.length}</h1>
        <div className="search">
          <input
            aria-label="搜索发布的视频"
            placeholder="搜索标题、备注"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        <input
          className="hidden"
          type="file"
          multiple
          accept=".mp4,.mov,.m4v,video/*"
          ref={input}
          onChange={(e) => void upload(Array.from(e.target.files || []))}
        />
        <button disabled={sending} onClick={() => input.current?.click()}>
          导入以前的视频
        </button>
      </header>
      <div className="filters">
        {["全部", "已发布", "未发布"].map((f) => (
          <button
            key={f}
            className={filter === f ? "active" : ""}
            onClick={() => setFilter(f)}
          >
            {f} <span>{matched.filter((d) => test(d, f)).length}</span>
          </button>
        ))}
      </div>
      {message && <p role="status">{message}</p>}
      <div className="library">
        <div className="grid">
          {shown.map((d) => (
            <button
              key={key(d)}
              className={"card" + (d === current ? " selected" : "")}
              onClick={() => select(key(d))}
            >
              <div className="thumb">
                {d.thumb ? (
                  <img src={deliveryUrl(d, "thumb")} alt="" />
                ) : (
                  <video
                    src={deliveryUrl(d, "file") + "#t=1"}
                    preload="metadata"
                    muted
                    playsInline
                  />
                )}
                <b className={"badge " + (d.source === "project" ? "fromProject" : "fromImport")}>
                  {d.source === "project" ? "项目" : "外部导入"}
                </b>
                {d.durationSec !== undefined && <code>{clock(d.durationSec)}</code>}
              </div>
              <strong title={d.title}>{d.title}</strong>
              <small>
                {day(d.date)} ·{" "}
                {d.publishes.length
                  ? [...new Set(d.publishes.map((p) => p.platform))].join("、")
                  : "未发布"}
              </small>
            </button>
          ))}
          {!shown.length && (
            <div className="empty">
              <h2>{all.length ? "没有匹配的视频" : "还没有做好的视频"}</h2>
              <p>
                {all.length
                  ? "调整关键词或筛选。"
                  : "项目交付、出了成片后会自动出现在这里；以前做好的视频可以点「导入以前的视频」。"}
              </p>
            </div>
          )}
        </div>
        {current ? (
          <DeliveryInspector key={key(current)} d={current} data={data} />
        ) : (
          <section className="inspector panel muted">
            <p>选择一条视频查看详情和发布记录</p>
          </section>
        )}
      </div>
    </main>
  );
}
function DeliveryInspector({ d, data }: { d: DeliveryDoc; data: Snapshot }) {
  const [deleting, setDeleting] = useState(false);
  const { message, setMessage, busy, act } = useAction();
  const [title, setTitle] = useState(d.title),
    // 默认勾上一次发布用的平台；第一次用时都不勾
    [picked, setPicked] = useState<string[]>(() => {
      const last = data.deliveries.flatMap((x) => x.publishes).sort((a, b) => b.date.localeCompare(a.date))[0]?.date;
      return platforms.filter((p) => data.deliveries.some((x) => x.publishes.some((y) => y.date === last && y.platform === p)));
    }),
    [pubDate, setPubDate] = useState(today());
  const base = "/deliveries/" + d.source + "/" + enc(d.id);
  const save = (patch: Record<string, unknown>, done: string) =>
    act(async () => {
      await api(base, patch, "PATCH");
      setMessage(done);
    });
  return (
    <section className="inspector panel">
      <div className="preview">
        <video controls preload="metadata" src={deliveryUrl(d, "file")} />
      </div>
      {d.source === "import" ? (
        <form
          className="fields"
          onSubmit={(e) => {
            e.preventDefault();
            void save({ title }, "标题已保存");
          }}
        >
          <label>
            标题
            <input value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
        </form>
      ) : (
        <h2>{d.title}</h2>
      )}
      <dl>
        <dt>来源</dt>
        <dd>
          {d.source === "project" ? (
            <Link to={"/projects/" + enc(d.id)}>项目 · {d.id}</Link>
          ) : (
            "外部导入"
          )}
        </dd>
        <dt>文件</dt>
        <dd>{d.file}</dd>
        <dt>日期</dt>
        <dd>{day(d.date)}</dd>
      </dl>
      <div className="actions">
        <button
          disabled={busy}
          onClick={() =>
            void act(async () => {
              await api(base + "/reveal", {});
            })
          }
        >
          在 Finder 中显示
        </button>
        {d.source === "import" && (
          <button className="dangerText" disabled={busy} onClick={() => setDeleting(true)}>
            删除…
          </button>
        )}
      </div>
      {deleting && <DeleteDialog data={data} source="import" id={d.id} close={() => setDeleting(false)} />}
      <label>发布记录</label>
      <div className="publishes">
        {d.publishes.map((p, i) => (
          <div key={i} className="pub">
            <b>{p.platform}</b>
            <span>{p.date}</span>
            {p.url ? (
              <a href={p.url} target="_blank" rel="noreferrer">
                链接
              </a>
            ) : (
              <span />
            )}
            <button
              aria-label="删除这条发布记录"
              disabled={busy}
              onClick={() =>
                void save(
                  { publishes: d.publishes.filter((_, j) => j !== i) },
                  "已删除",
                )
              }
            >
              ×
            </button>
          </div>
        ))}
        {!d.publishes.length && <small>还没有发布记录</small>}
      </div>
      <form
        className="fields addPub"
        onSubmit={(e) => {
          e.preventDefault();
          if (!picked.length) {
            setMessage("先勾选发布的平台");
            return;
          }
          void save(
            {
              publishes: [
                ...d.publishes,
                ...picked.map((platform) => ({ platform, date: pubDate })),
              ],
            },
            "已添加发布记录",
          );
        }}
      >
        <div className="pubPlatforms">
          {platforms.map((p) => (
            <label key={p} className={picked.includes(p) ? "on" : ""}>
              <input
                type="checkbox"
                checked={picked.includes(p)}
                onChange={(e) =>
                  setPicked(
                    e.target.checked
                      ? platforms.filter((x) => x === p || picked.includes(x))
                      : picked.filter((x) => x !== p),
                  )
                }
              />
              {p}
            </label>
          ))}
        </div>
        <div className="row">
          <input
            type="date"
            aria-label="发布日期"
            value={pubDate}
            onChange={(e) => setPubDate(e.target.value)}
          />
          <button disabled={busy || !picked.length}>添加发布记录</button>
        </div>
      </form>
      {message && <p role="status">{message}</p>}
    </section>
  );
}

// ================= 剪辑流程 / 精剪提示词（全部项目页下方） =================
function Lines({ text }: { text: string }) {
  return (
    <>
      {text
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((l, i) =>
          /^[·-]\s/.test(l) ? (
            <li key={i}>{l.slice(1).trim()}</li>
          ) : (
            <p key={i}>{l.replace(/^>\s*/, "")}</p>
          ),
        )}
    </>
  );
}
// 流程里写着「AI」的步骤，换成设定里指定的名字；没指定的还是「AI」
function flowWho(who: string | undefined, name: string, roles: Snapshot["setup"]["roles"]) {
  if (who !== "AI") return who;
  if (name.includes("粗剪")) return roles.roughcut || who;
  if (name.includes("精剪")) return (roles.finecut || who) + (roles.qa ? "，质检 " + roles.qa : "");
  if (name.includes("质检")) return roles.qa || who;
  if (name.includes("交付")) return roles.deliver || who;
  return who;
}
function FlowView({ text, roles }: { text: string; roles: Snapshot["setup"]["roles"] }) {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const title = lines.find((l) => l.startsWith("# "))?.slice(2) || "";
  const hint = /（(.+)）\s*$/.exec(title)?.[1];
  const steps = lines.flatMap((l) => {
    const m = /^(\d+)[.、]\s*([^：:]+)[：:]\s*(.*)$/.exec(l);
    if (!m) return [];
    // 「5. 粗剪（建议：某个 AI）：…」→ 名称 + 建议标签
    const who = /[（(]([^）)]+)[）)]\s*$/.exec(m[2]);
    const name = who ? m[2].slice(0, who.index).trim() : m[2];
    return [{ n: m[1], name, who: flowWho(who?.[1], name, roles), desc: m[3] }];
  });
  const rest = lines.filter(
    (l) => !l.startsWith("# ") && !/^\d+[.、]/.test(l),
  );
  return (
    <>
      {hint && <small className="guideHint">{hint}</small>}
      <ol className="flowSteps">
        {steps.map((s) => (
          <li key={s.n}>
            <b>{s.n}</b>
            <strong>
              {s.name}
              {s.who && (
                <span className={"whoTag" + (s.who.includes("你") ? " me" : "")}>
                  {s.who}
                </span>
              )}
            </strong>
            <span>{s.desc}</span>
          </li>
        ))}
      </ol>
      {rest.length > 0 && (
        <div className="guideRest">
          <Lines text={rest.join("\n")} />
        </div>
      )}
    </>
  );
}
export function PromptView({ text }: { text: string }) {
  const body = text.replace(/^#\s+.*\n?/, "");
  const [intro, ...parts] = body.split(/^##\s+/m);
  return (
    <>
      <div className="promptIntro">
        <Lines text={intro} />
      </div>
      <div className="promptSections">
        {parts.map((p, i) => {
          const [head, ...rest] = p.split("\n");
          return (
            <section key={i}>
              <h4>{head.trim()}</h4>
              <ul>
                <Lines text={rest.join("\n")} />
              </ul>
            </section>
          );
        })}
      </div>
    </>
  );
}
export function Guides({ data }: { data: Snapshot }) {
  const tabs = ["flow", "prompt", "mine", "survey"] as const;
  const asked = new URLSearchParams(useLocation().search).get("guide");
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (asked) box.current?.scrollIntoView({ block: "start" });
  }, [asked]);
  const [tab, setTab] = useState<(typeof tabs)[number]>(tabs.find((k) => k === asked) || "flow"),
    [editing, setEditing] = useState(false),
    [draft, setDraft] = useState("");
  const { message, setMessage, busy, act } = useAction();
  const text = data.guides?.[tab] || "";
  const names = { flow: "剪辑流程", prompt: "精剪提示词", mine: "我的要求", survey: "剪辑设定问卷" };
  return (
    <section className="guides panel" ref={box}>
      <div className="guidesHead">
        <div className="switch">
          {tabs.map((k) => (
            <a
              key={k}
              href="#"
              className={k === tab ? "on" : ""}
              onClick={(e) => {
                e.preventDefault();
                setTab(k);
                setEditing(false);
                setMessage("");
              }}
            >
              {names[k]}
            </a>
          ))}
        </div>
        <small>
          {tab === "survey"
            ? "点「编辑」填写，保存后跟 AI 说「按问卷生成我的剪辑设定」"
            : "存在 guides/" + names[tab] + ".md，AI 也会读这份"}
        </small>
        <span className="grow" />
        {message && <small role="status">{message}</small>}
        {!editing && (
          <>
            <button
              disabled={!text}
              onClick={() =>
                void act(async () => {
                  await navigator.clipboard.writeText(text);
                  setMessage("已复制，可以直接发给 AI");
                })
              }
            >
              复制全文
            </button>
            <button
              onClick={() => {
                setDraft(text);
                setEditing(true);
                setMessage("");
              }}
            >
              编辑
            </button>
          </>
        )}
      </div>
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              await api("/guides/" + tab, { text: draft }, "PUT");
              setEditing(false);
              setMessage("已保存");
            });
          }}
        >
          <textarea
            aria-label={names[tab]}
            rows={20}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <div className="actions">
            <button className="primary" disabled={busy}>
              保存
            </button>
            <button type="button" onClick={() => setEditing(false)}>
              取消
            </button>
          </div>
        </form>
      ) : !text.trim() ? (
        <p className="muted">还没有内容，点「编辑」写进去。</p>
      ) : tab === "flow" ? (
        <FlowView text={text} roles={data.setup.roles} />
      ) : (
        <PromptView text={text} />
      )}
    </section>
  );
}

// ================= 默认素材（背景、人像小窗模版） =================
const presetUrl = (p: PresetDoc, key: "file" | "preview" | "detail") =>
  "/api/presets/" + enc(p.id) + "/" + key;
function PresetCard({ p }: { p: PresetDoc }) {
  const { message, busy, act } = useAction();
  const [sure, setSure] = useState(false);
  const video = !!p.file && /\.(mp4|mov)$/i.test(p.file);
  return (
    <article className={"presetCard panel" + (p.isDefault ? " isDefault" : "")}>
      <div className="cover">
        {p.preview ? (
          <img src={presetUrl(p, "preview")} alt="" />
        ) : video ? (
          <video src={presetUrl(p, "file") + "#t=1"} preload="metadata" muted />
        ) : p.file ? (
          <img src={presetUrl(p, "file")} alt="" />
        ) : (
          <div className="noShot">
            <small>没有预览</small>
          </div>
        )}
        {p.isDefault && <b className="defaultTag">默认</b>}
      </div>
      {p.detail && (
        <img className="presetDetail" src={presetUrl(p, "detail")} alt="" />
      )}
      <h2>{p.name}</h2>
      {p.note && (
        <details>
          <summary>参数（给 AI 看）</summary>
          <p className="presetNote">{p.note}</p>
        </details>
      )}
      <div className="actions">
        {!p.isDefault && (
          <button
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await api("/presets/" + enc(p.id), { isDefault: true }, "PATCH");
              })
            }
          >
            设为默认
          </button>
        )}
        {sure ? (
          <>
            <button
              className="danger"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await api("/presets/" + enc(p.id), undefined, "DELETE");
                })
              }
            >
              确定删除
            </button>
            <button onClick={() => setSure(false)}>取消</button>
          </>
        ) : (
          <button onClick={() => setSure(true)}>删除</button>
        )}
      </div>
      {message && <small role="status">{message}</small>}
    </article>
  );
}
// AI 产品 logo 库（library/logos）
function LogoTile({ l }: { l: Snapshot["logos"][number] }) {
  const { message, busy, act } = useAction();
  const [sure, setSure] = useState(false);
  return (
    <article className="logoTile panel">
      <img src={"/api/logos/" + enc(l.id) + "?v=" + enc(l.file)} alt={l.name} />
      <b title={l.name}>{l.name}</b>
      <small className="muted">{l.id}</small>
      {sure ? (
        <span className="actions">
          <button className="danger" disabled={busy} onClick={() => void act(async () => { await api("/logos/" + enc(l.id), undefined, "DELETE"); })}>
            确定删除
          </button>
          <button onClick={() => setSure(false)}>取消</button>
        </span>
      ) : (
        <button onClick={() => setSure(true)}>删除</button>
      )}
      {message && <small role="status">{message}</small>}
    </article>
  );
}
function LogoSection({ data }: { data: Snapshot }) {
  const input = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState(""),
    [sending, setSending] = useState(false);
  async function upload(files: File[]) {
    if (sending) return;
    setSending(true);
    setMessage(await uploadAll(files, /\.(png|jpe?g|webp)$/i, (f) => "/logo-import?name=" + enc(f.name), setMessage));
    setSending(false);
    if (input.current) input.current.value = "";
  }
  const logos = data.logos || [];
  return (
    <section className="presetGroup">
      <div className="row">
        <h2>
          AI 产品 logo <small className="muted">剪辑里提到这些产品，AI 直接用这里的 logo。文件名叫「豆包 logo.png」这样就行，同名会覆盖。</small>
        </h2>
        <input hidden ref={input} type="file" multiple accept="image/png,image/jpeg,image/webp" onChange={(e) => void upload(Array.from(e.target.files || []))} />
        <button disabled={sending} onClick={() => input.current?.click()}>
          导入 logo
        </button>
      </div>
      {message && <p role="status">{message}</p>}
      <div className="logoGrid">
        {logos.map((l) => (
          <LogoTile key={l.id + l.file} l={l} />
        ))}
        {!logos.length && <p className="muted">还没有 logo。点右上角导入。</p>}
      </div>
    </section>
  );
}
export function Presets({ data, embedded }: { data: Snapshot; embedded?: boolean }) {
  const Wrap = embedded ? "section" : "main";
  const input = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState(""),
    [sending, setSending] = useState(false);
  async function upload(files: File[]) {
    if (sending) return;
    setSending(true);
    setMessage(
      await uploadAll(
        files,
        /\.(jpe?g|png|webp|mp4|mov)$/i,
        (f) => "/preset-import?kind=" + enc("背景") + "&name=" + enc(f.name),
        setMessage,
      ),
    );
    setSending(false);
    if (input.current) input.current.value = "";
  }
  const drop = useDrop((f) => void upload(f));
  return (
    <Wrap {...drop} className={embedded ? "embeddedLib" : undefined}>
      {!embedded && (
        <header>
          <h1 className="pageTitle">默认素材</h1>
          <small className="muted">
            每期都要用的背景、人像小窗和 AI 产品 logo 放这里，AI 剪辑时直接用，不用每期再上传。
          </small>
        </header>
      )}
      {message && <p role="status">{message}</p>}
      {presetKinds.map((k) => {
        const list = data.presets.filter((p) => p.kind === k);
        return (
          <section key={k} className="presetGroup">
            <div className="row">
              <h2>{k}</h2>
              {k === "背景" && (
                <>
                  <input
                    hidden
                    ref={input}
                    type="file"
                    multiple
                    accept="image/*,video/*"
                    onChange={(e) => void upload(Array.from(e.target.files || []))}
                  />
                  <button disabled={sending} onClick={() => input.current?.click()}>
                    导入背景图 / 视频
                  </button>
                </>
              )}
            </div>
            <div className="presetGrid">
              {list.map((p) => (
                <PresetCard key={p.id + p.updatedAt} p={p} />
              ))}
              {!list.length && (
                <p className="muted">
                  {k === "背景"
                    ? "还没有背景。点右上角导入，或直接拖进来。"
                    : "还没有人像小窗模版。不用人像小窗可以不管；需要的话，让 AI 做一个存进来，以后每期直接用。"}
                </p>
              )}
            </div>
          </section>
        );
      })}
      <LogoSection data={data} />
    </Wrap>
  );
}

// ================= 回收站：像 Mac 废纸篓一样，能看、能放回原处、能彻底删除 =================
const sizeText = (bytes: number) =>
  bytes <= 0
    ? "0 KB"
    : bytes >= 1024 ** 3
    ? (bytes / 1024 ** 3).toFixed(2) + " GB"
    : bytes >= 1024 ** 2
      ? (bytes / 1024 ** 2).toFixed(1) + " MB"
      : Math.max(1, Math.ceil(bytes / 1024)) + " KB";
// 侧边栏底部的入口
export function TrashLink({ data }: { data: Snapshot }) {
  const { bytes, count } = data.trash || { bytes: 0, count: 0 };
  return (
    <Link to="/trash" className="trashLink">
      <span>🗑 回收站</span>
      <small>{count ? count + " 项 · " + sizeText(bytes) : "空"}</small>
    </Link>
  );
}
type TrashItem = {
  id: string;
  name: string;
  kind: string;
  from?: string;
  size: number;
  isDir: boolean;
  deletedAt?: string;
  preview: boolean;
};
export function Trash({ data }: { data: Snapshot }) {
  const [items, setItems] = useState<TrashItem[]>([]),
    [picked, setPicked] = useState<Set<string>>(new Set()),
    [ask, setAsk] = useState<"" | "empty">("");
  const { message, setMessage, busy, act } = useAction();
  React.useEffect(() => {
    let alive = true;
    api("/trash").then((r) => {
      if (alive) {
        setItems(r.items);
        setPicked((old) => new Set([...old].filter((id) => r.items.some((x: TrashItem) => x.id === id))));
      }
    });
    return () => {
      alive = false;
    };
  }, [data]);
  const total = items.reduce((n, x) => n + x.size, 0);
  const sel = items.filter((x) => picked.has(x.id));
  const selSize = sel.reduce((n, x) => n + x.size, 0);
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
    setAsk("");
  };
  const allOn = items.length > 0 && sel.length === items.length;
  return (
    <main className="trashPage">
      <header className="libHead">
        <h1 className="pageTitle">回收站</h1>
        <small className="muted">
          工作台里删掉的项目、成品、风格、手法截图、默认素材、任务等先放在这里，可以放回原处。点「清空回收站」会全部移到 Mac 废纸篓，最后在废纸篓里清空。（交付后删的剪辑过程文件直接在 Mac 废纸篓里。）
        </small>
      </header>
      <div className="trashBar panel">
        <label className="check">
          <input
            type="checkbox"
            disabled={!items.length}
            checked={allOn}
            onChange={() => setPicked(allOn ? new Set() : new Set(items.map((x) => x.id)))}
          />
          全选
        </label>
        <span className="grow">
          共 {items.length} 项 · {sizeText(total)}
          {sel.length > 0 && "　已选 " + sel.length + " 项 · " + sizeText(selSize)}
        </span>
        {ask === "empty" ? (
          <>
            <small>
              把全部 {items.length} 项（{sizeText(total)}）移到 Mac 废纸篓？在废纸篓里还能放回原处，最后由你在废纸篓里清空。
            </small>
            <button
              className="danger"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  const r = await api("/trash/empty", { confirm: true });
                  setPicked(new Set());
                  setAsk("");
                  setMessage(
                    "已把 " + r.moved + " 项（" + sizeText(r.bytes) + "）移到 Mac 废纸篓，去废纸篓里确认清空才会释放空间",
                  );
                })
              }
            >
              移到废纸篓
            </button>
            <button onClick={() => setAsk("")}>取消</button>
          </>
        ) : (
          <>
            <button
              disabled={busy || !sel.length}
              onClick={() =>
                void act(async () => {
                  const r = await api("/trash/restore", { ids: sel.map((x) => x.id) });
                  setPicked(new Set());
                  setMessage(
                    "已放回 " + r.restored + " 项" + (r.skipped.length ? "；没放回：" + r.skipped.join("、") : ""),
                  );
                })
              }
            >
              放回原处
            </button>
            <button className="danger" disabled={busy || !items.length} onClick={() => setAsk("empty")}>
              清空回收站
            </button>
          </>
        )}
      </div>
      {message && <p role="status">{message}</p>}
      {items.length ? (
        <div className="trashList">
          {items.map((x) => (
            <label key={x.id} className={"trashItem panel" + (picked.has(x.id) ? " on" : "")}>
              <input type="checkbox" checked={picked.has(x.id)} onChange={() => toggle(x.id)} />
              <div className="thumb">
                {x.preview ? (
                  <img src={"/api/trash/preview/" + enc(x.id)} alt="" loading="lazy" />
                ) : (
                  <span>{x.isDir ? "📁" : "📄"}</span>
                )}
              </div>
              <div className="info">
                <b title={x.name}>{x.name}</b>
                <small>
                  {x.kind}
                  {x.from ? " · 原来在 " + x.from : ""}
                </small>
              </div>
              <code>{sizeText(x.size)}</code>
              <small className="when">
                {x.deletedAt ? x.deletedAt.slice(0, 16).replace("T", " ") : ""}
              </small>
            </label>
          ))}
        </div>
      ) : (
        <div className="empty">回收站是空的。</div>
      )}
    </main>
  );
}
