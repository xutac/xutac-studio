import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  BrowserRouter,
  Link,
  NavLink,
  Navigate,
  Route,
  Routes,
} from "react-router-dom";
import {
  type Snapshot,
  type Kind,
  type Asset,
  kinds,
  types,
} from "../shared/schema";
import "./style.css";
import "./phase2.css";
import "./phase3.css";
import { Workspace, TaskButton } from "./Tasks";
import { References } from "./References";
import { Scripts } from "./Scripts";
import { Projects, ProjectPage } from "./Projects";
import { NewProject, api, enc } from "./workflow-ui";
import { Deliveries, Trash, TrashLink } from "./Extras";
import { UpdateButton } from "./Update";
import { Dashboard, Review } from "./Review";

const libraries = { "a-roll": "A-roll 库", "b-roll": "B-roll 库" };
function Icon({ name }: { name: "brand" | "search" | "folder" | "play" }) {
  const paths = {
    brand: (
      <>
        <rect x="2" y="4" width="20" height="16" rx="3" />
        <path d="m10 9 5 3-5 3z" />
      </>
    ),
    search: (
      <>
        <circle cx="10" cy="10" r="6.5" />
        <path d="m15 15 5 5" />
      </>
    ),
    folder: <path d="M2 7V5a1 1 0 0 1 1-1h6l3 3h9v13H2z" />,
    play: (
      <>
        <circle cx="12" cy="12" r="10" />
        <path d="m10 8 6 4-6 4z" />
      </>
    ),
  };
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      aria-hidden
    >
      {paths[name]}
    </svg>
  );
}
const duration = (s = 0) =>
  [Math.floor(s / 60), Math.floor(s % 60)]
    .map((v) => String(v).padStart(2, "0"))
    .join(":");
const media = (a: Asset, key: string) =>
  "/api/media/" + a.kind + "/" + encodeURIComponent(a.id) + "/" + key;

// 顶部导航：中控 · 项目 · 发布 · 复盘 · 风格库（默认素材、音乐库并进风格库）
const navIcons: Record<string, React.ReactNode> = {
  中控: (
    <>
      <rect x="2" y="2" width="5" height="5" rx="1" />
      <rect x="9" y="2" width="5" height="5" rx="1" />
      <rect x="2" y="9" width="5" height="5" rx="1" />
      <rect x="9" y="9" width="5" height="5" rx="1" />
    </>
  ),
  项目: <path d="M2 4.5a1 1 0 0 1 1-1h3.2l1.5 1.6H13a1 1 0 0 1 1 1V12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z" />,
  发布: (
    <>
      <path d="M14 2 7 9" />
      <path d="M14 2 9.5 14 7 9 2 6.5z" />
    </>
  ),
  复盘: (
    <>
      <path d="M2 14h12" />
      <path d="M4.5 11V7" />
      <path d="M8 11V4" />
      <path d="M11.5 11V8.5" />
    </>
  ),
  风格库: <path d="M8 2l1.6 3.6L13.5 6l-2.9 2.6.8 3.9L8 10.6 4.6 12.5l.8-3.9L2.5 6l3.9-.4z" />,
};
function TopBar({ data, onNew }: { data: Snapshot; onNew: () => void }) {
  const items: [string, string, number?][] = [
    ["/dashboard", "中控"],
    ["/projects", "项目", data.projects.length],
    ["/deliveries", "发布", data.deliveries.length],
    ["/review", "复盘"],
    ["/references", "风格库", data.styles.filter((s) => s.status !== "pending").length],
  ];
  return (
    <div className="topBar">
      <Link to="/dashboard" className="brand">
        <span>
          <Icon name="brand" />
        </span>
        剪辑工作台
      </Link>
      <nav className="topNav">
        {items.map(([to, label, count]) => (
          <NavLink key={to} to={to}>
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              {navIcons[label]}
            </svg>
            {label}
            {count !== undefined && <small>{count}</small>}
          </NavLink>
        ))}
      </nav>
      <div className="topRight">
        <UpdateButton />
        <TrashLink data={data} />
        <button className="primary" onClick={onNew}>
          ＋ 新建项目
        </button>
      </div>
    </div>
  );
}
function Card({
  asset: a,
  selected,
  choose,
}: {
  asset: Asset;
  selected: boolean;
  choose: () => void;
}) {
  const [hover, setHover] = useState(false);
  return (
    <button
      className={"card " + (selected ? "selected" : "")}
      draggable
      onDragStart={(e) =>
        e.dataTransfer.setData(
          "application/x-jianji-asset",
          JSON.stringify({ kind: a.kind, id: a.id }),
        )
      }
      onClick={choose}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <div className="thumb">
        {hover && a.proxy ? (
          <video src={media(a, "proxy")} muted autoPlay playsInline loop />
        ) : (
          a.thumb && <img src={media(a, "thumb")} alt="" />
        )}
        <b className={"badge " + (a.type === "动效" ? "motion" : a.kind)}>
          {a.type}
        </b>
        <code>{a.proxy ? duration(a.durationSec) : "图片"}</code>
      </div>
      <strong title={a.file}>{a.file}</strong>
      <small>{a.tags.join(" · ") || "暂无标签"}</small>
    </button>
  );
}
function Inspector({ a, project }: { a: Asset; project?: string }) {
  const [type, setType] = useState(a.type);
  const [editing, edit] = useState(false),
    [draft, setDraft] = useState(""),
    [error, setError] = useState(""),
    [saving, save] = useState(false);
  async function submit() {
    save(true);
    setError("");
    try {
      const res = await fetch(
        "/api/assets/" + a.kind + "/" + encodeURIComponent(a.id),
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json", "X-Workbench": "1" },
          body: JSON.stringify({
            type,
            tags: draft
              .split(/[,，、\n]/)
              .map((t) => t.trim())
              .filter(Boolean),
          }),
        },
      );
      if (!res.ok) throw Error((await res.json()).error);
      edit(false);
    } catch (e) {
      setError(String(e));
    } finally {
      save(false);
    }
  }
  return (
    <section className="inspector panel">
      <div className="preview">
        {a.proxy ? (
          <video
            controls
            preload="metadata"
            poster={a.thumb && media(a, "thumb")}
            src={media(a, "proxy")}
          />
        ) : (
          <img src={media(a, "file")} alt={a.file} />
        )}
      </div>
      <h2>{a.file}</h2>
      {!editing && error && <p role="status">{error}</p>}
      <dl>
        <dt>类型</dt>
        <dd>{a.type}</dd>
        <dt>时长</dt>
        <dd>{a.proxy ? duration(a.durationSec) : "—"}</dd>
        <dt>规格</dt>
        <dd>
          {a.width}×{a.height}
          {a.fps ? " · " + Number(a.fps.toFixed(2)) + "fps" : ""}
          {a.proxy ? " · 有代理" : ""}
        </dd>
        <dt>用过</dt>
        <dd>{a.usedIn.join("、") || "暂无项目"}</dd>
      </dl>
      <label>AI 描述</label>
      <p>{a.aiDescription || "暂无描述"}</p>
      <label>标签</label>
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label>
            类型{" "}
            <select
              value={type}
              onChange={(e) => setType(e.target.value as Asset["type"])}
            >
              {types.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <textarea
            autoFocus
            aria-label="素材标签"
            placeholder="多个标签用逗号分隔"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          {error && <p role="alert">{error}</p>}
          <button disabled={saving}>保存标签</button>{" "}
          <button type="button" onClick={() => edit(false)}>
            取消
          </button>
        </form>
      ) : (
        <>
          <div className="tags">
            {a.tags.length
              ? a.tags.map((t) => <span key={t}>{t}</span>)
              : "暂无标签"}
          </div>
          <div className="actions">
            <button
              className="primary"
              disabled={!project}
              title={project || "请先打开项目"}
              onClick={async () => {
                try {
                  await api("/projects/" + enc(project!) + "/stages/4/asset", {
                    id: a.id,
                    kind: a.kind,
                  });
                  setError("已加入精剪");
                } catch (e) {
                  setError(String(e));
                }
              }}
            >
              加入当前项目
            </button>
            <button
              onClick={() => {
                setDraft(a.tags.join("，"));
                setType(a.type);
                edit(true);
              }}
            >
              编辑标签
            </button>
          </div>
        </>
      )}
    </section>
  );
}
function Library({ data, kind }: { data: Snapshot; kind: Kind }) {
  const [q, search] = useState(""),
    [filter, setFilter] = useState("全部"),
    [selected, select] = useState(""),
    [sending, setSending] = useState(false),
    [message, setMessage] = useState(""),
    [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const assets = data.assets.filter((a) => a.kind === kind);
  const matched = assets.filter((a) =>
    [a.file, ...a.tags, a.aiDescription]
      .join(" ")
      .toLowerCase()
      .includes(q.toLowerCase().trim()),
  );
  const shown = matched.filter((a) => filter === "全部" || a.type === filter);
  const current = shown.find((a) => a.id === selected) || shown[0];
  const jobs = data.jobs.filter((j) => j.kind === kind);
  const active = jobs.filter((j) =>
    ["queued", "working"].includes(j.status),
  ).length;
  async function upload(files: File[]) {
    if (sending) return;
    setSending(true);
    const supported = files.filter((f) =>
      /\.(mov|mp4|png|jpe?g)$/i.test(f.name),
    );
    let accepted = 0;
    try {
      for (const f of supported) {
        setMessage(
          "正在导入 " +
            (accepted + 1) +
            " / " +
            supported.length +
            " · " +
            f.name,
        );
        const res = await fetch(
          "/api/import/" + kind + "?name=" + encodeURIComponent(f.name),
          { method: "POST", headers: { "X-Workbench": "1" }, body: f },
        );
        if (!res.ok) throw Error(f.name + " 导入失败");
        accepted++;
      }
      setMessage(
        files.length > accepted
          ? "跳过 " + (files.length - accepted) + " 个不支持的文件"
          : "",
      );
    } catch (e) {
      setMessage(String(e) + "（已接收 " + accepted + " 个）");
    } finally {
      setSending(false);
      if (input.current) input.current.value = "";
    }
  }
  return (
    <main
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void upload(Array.from(e.dataTransfer.files));
      }}
      className={over ? "drag" : ""}
    >
      <header>
        <div className="switch">
          {kinds.map((k) => (
            <Link
              className={k === kind ? "on" : ""}
              key={k}
              to={"/library/" + k}
            >
              {libraries[k]} · {data.assets.filter((a) => a.kind === k).length}
            </Link>
          ))}
        </div>
        <div className="search">
          <Icon name="search" />
          <input
            aria-label="搜索素材"
            placeholder="搜索：文件名、标签、AI 描述（如「键盘特写」「数据增长」）"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        <input
          className="hidden"
          type="file"
          multiple
          webkitdirectory=""
          ref={input}
          onChange={(e) => void upload(Array.from(e.target.files || []))}
        />
        <button disabled={sending} onClick={() => input.current?.click()}>
          导入文件夹
        </button>
        <TaskButton
          type="tag_assets"
          target={{
            assetKind: kind,
            assetIds: assets.filter((a) => !a.aiDescription).map((a) => a.id),
          }}
          disabled={!assets.some((a) => !a.aiDescription)}
        >
          让 AI 打标签 · {assets.filter((a) => !a.aiDescription).length}{" "}
          个未标注
        </TaskButton>
      </header>
      <div className="filters">
        {[
          "全部",
          ...types.filter(
            (t) =>
              t !== "口播" ||
              kind === "a-roll" ||
              assets.some((a) => a.type === t),
          ),
        ].map((t) => (
          <button
            className={filter === t ? "active" : ""}
            key={t}
            onClick={() => setFilter(t)}
          >
            {t}{" "}
            <span>
              {t === "全部"
                ? matched.length
                : matched.filter((a) => a.type === t).length}
            </span>
          </button>
        ))}
      </div>
      {(message || active > 0) && (
        <p role="status">
          {message} {active > 0 && "媒体处理中 · " + active + " 个待完成"}
        </p>
      )}
      {jobs
        .filter((j) => j.status === "failed")
        .map((j) => (
          <p role="alert" key={j.id}>
            {j.name} · {j.error}
          </p>
        ))}
      <div className="library">
        <div className="grid">
          {shown.map((a) => (
            <Card
              key={a.id}
              asset={a}
              selected={a === current}
              choose={() => select(a.id)}
            />
          ))}
          {!shown.length && (
            <div className="empty">
              <Icon name="folder" />
              <h2>
                {assets.length
                  ? "没有匹配的素材"
                  : libraries[kind] + "暂无素材"}
              </h2>
              <p>
                {assets.length
                  ? "调整关键词或类型筛选。"
                  : "拖入 MOV、MP4、PNG、JPG，或选择文件夹批量导入。"}
              </p>
              {!assets.length && (
                <button
                  onClick={() => input.current?.click()}
                  disabled={sending}
                >
                  导入文件夹
                </button>
              )}
            </div>
          )}
        </div>
        {current ? (
          <Inspector
            key={current.id}
            a={current}
            project={
              data.projects.find(
                (p) => p.slug === sessionStorage.getItem("current-project"),
              )?.slug
            }
          />
        ) : (
          <section className="inspector panel muted">
            <div className="preview">
              <Icon name="play" />
            </div>
            <p>选择素材查看详情</p>
          </section>
        )}
      </div>
    </main>
  );
}
function NotFound() {
  return (
    <main>
      <h1>页面未找到</h1>
      <Link to="/dashboard">返回中控</Link>
    </main>
  );
}
function App() {
  const [modal, showModal] = useState(false);
  const [data, setData] = useState<Snapshot>(),
    [error, setError] = useState("");
  useEffect(() => {
    let sequence = 0;
    async function load() {
      const seq = ++sequence;
      try {
        const r = await fetch("/api/library");
        if (!r.ok) throw Error();
        const d = await r.json();
        if (seq === sequence) {
          setData(d);
          setError("");
        }
      } catch {
        if (seq === sequence) setError("连接本地服务失败，正在重连…");
      }
    }
    void load();
    window.addEventListener("workspace-changed", load);
    const events = new EventSource("/api/events");
    events.addEventListener("changed", load);
    events.onerror = () => setError("连接中断，正在重连…");
    return () => {
      sequence++;
      events.close();
      window.removeEventListener("workspace-changed", load);
    };
  }, []);
  if (!data) return <p>{error || "正在读取工作区…"}</p>;
  return (
    <Workspace.Provider value={data.workspace}>
      <TopBar data={data} onNew={() => showModal(true)} />
      {modal && <NewProject data={data} close={() => showModal(false)} />}
      {(error || data.warnings.length > 0) && (
        <div className="warning" role="alert">
          {error || data.warnings.join("；")}
        </div>
      )}
      <Routes>
        <Route path="/" element={<Navigate replace to="/dashboard" />} />
        <Route path="/dashboard" element={<Dashboard data={data} />} />
        <Route path="/review" element={<Review data={data} />} />
        {kinds.map((k) => (
          <Route
            key={k}
            path={"/library/" + k}
            element={<Library key={k} data={data} kind={k} />}
          />
        ))}
        <Route path="/scripts/:id?" element={<Scripts data={data} />} />
        <Route path="/voiceovers" element={<Scripts data={data} voices />} />
        <Route
          path="/projects"
          element={<Projects data={data} onNew={() => showModal(true)} />}
        />
        <Route path="/projects/:slug" element={<ProjectPage data={data} />} />
        <Route path="/references/:id?" element={<References data={data} />} />
        <Route
          path="/moves"
          element={<Navigate replace to={"/references?tab=" + enc("手法")} />}
        />
        <Route
          path="/music"
          element={<Navigate replace to={"/references?tab=" + enc("音乐库")} />}
        />
        <Route
          path="/presets"
          element={<Navigate replace to={"/references?tab=" + enc("默认素材")} />}
        />
        <Route path="/trash" element={<Trash data={data} />} />
        <Route path="/deliveries" element={<Deliveries data={data} />} />
        <Route path="/publish" element={<Navigate replace to="/deliveries" />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </Workspace.Provider>
  );
}
createRoot(document.getElementById("root")!).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>,
);
