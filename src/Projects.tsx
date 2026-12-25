import React, { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  type Role,
  checks,
  stageGroups,
  groupStatus,
  fineSteps,
  type Snapshot,
  type ProjectView,
  type ProjectDoc,
  type QaDecision,
  type QaDecisions,
} from "../shared/schema";
import { api, enc, useAction } from "./workflow-ui";
import { DeleteDialog } from "./DeleteDialog";
const states = {
  todo: "待开始",
  doing: "进行中",
  review: "待你确认",
  done: "已完成",
};
const emptyView: ProjectView = {
  frames: [],
  qa: [],
  qaVideos: [],
  deliver: [],
  checked: [],
  authors: {},
};
export { Projects } from "./Progress";
export function ProjectPage({ data }: { data: Snapshot }) {
  const { slug } = useParams();
  const p = data.projects.find((p) => p.slug === slug);
  return p ? (
    <Board key={p.slug} p={p} data={data} />
  ) : (
    <main>
      <h2>正在查找项目</h2>
      <Link to="/projects">返回全部项目</Link>
    </main>
  );
}
function Board({ p, data }: { p: ProjectDoc; data: Snapshot }) {
  // 界面 3 个环节：粗剪 / 精剪 / 交付（底层仍是 7 个 stages）
  const gStatus = stageGroups.map((g) => groupStatus(p.stages, g.idx));
  const activeG = Math.max(0, gStatus.findIndex((v) => v !== "done"));
  const allDone = gStatus.every((v) => v === "done");
  const [picked, pick] = useState<number | null>(null),
    g = picked ?? (allDone ? 2 : activeG);
  const qaStorageKey = "qa-decisions:" + p.slug;
  const readLocalQa = (): QaDecisions => {
    try {
      const raw = localStorage.getItem(qaStorageKey);
      return raw ? (JSON.parse(raw) as QaDecisions) : {};
    } catch {
      return {};
    }
  };
  const [view, setView] = useState<ProjectView>(emptyView),
    [note, N] = useState("");
  const [qaDecisions, setQaDecisions] = useState<QaDecisions>(readLocalQa);
  const qaSaveTimer = React.useRef<number | null>(null);
  const [viewError, VE] = useState("");
  const [deleting, setDeleting] = useState(false);
  const navigate = useNavigate();
  // 点菜单外面就收起。不能用 onBlur：Safari 点按钮不给焦点，菜单会在点击生效前先关掉
  const menu = React.useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const shut = (e: PointerEvent) => {
      if (menu.current && !menu.current.contains(e.target as Node)) menu.current.open = false;
    };
    document.addEventListener("pointerdown", shut);
    return () => document.removeEventListener("pointerdown", shut);
  }, []);
  const { message, busy, act } = useAction();
  const [notice, setNotice] = useState("");
  const qaVideo = React.useRef<HTMLVideoElement>(null);
  const seekQa = (seconds: number) => {
    const v = qaVideo.current;
    if (!v) return;
    v.currentTime = Math.max(0, seconds);
    v.scrollIntoView({ behavior: "smooth", block: "center" });
    void v.play().catch(() => {});
  };
  const base = "/projects/" + enc(p.slug);
  useEffect(() => {
    sessionStorage.setItem("current-project", p.slug);
  }, [p.slug]);
  useEffect(() => {
    let alive = true;
    api(base + "/view")
      .then((v) => {
        if (alive) {
          setView(v);
          if (v.qaDecisions !== undefined) {
            setQaDecisions(v.qaDecisions);
            try {
              localStorage.setItem(qaStorageKey, JSON.stringify(v.qaDecisions));
            } catch {}
          }
          VE("");
        }
      })
      .catch((e) => {
        if (alive) VE(String(e));
      });
    return () => {
      alive = false;
    };
  }, [base, data]);
  const voice = data.voiceovers.find((v) => v.id === p.sources.voiceoverId),
    style = data.styles.find((v) => v.id === p.sources.styleId),
    bgPreset = data.presets.find((v) => v.id === p.sources.background),
    pipPreset = data.presets.find((v) => v.id === p.sources.pip);
  // 带上文件修改时间，同名文件被覆盖后地址会变，浏览器不会继续放旧缓存
  const preview = (f: string) =>
    "/api" + base + "/file?path=" + enc(f) +
    (view.versions?.[f] ? "&v=" + view.versions[f] : "");
  // 原片：新项目读素材文件夹；老项目读口播区副本
  const originalName = p.sources.original || voice?.file;
  const originalSrc =
    p.folder && p.sources.original
      ? "/api" + base + "/original"
      : voice && !voice.fileRemoved
        ? "/api/voiceovers/" + enc(voice.id) + "/media"
        : undefined;
  const firstSrtName = p.sources.firstSrt || voice?.srt;
  const advanceStage = (n: number) =>
    act(async () => {
      await api(base + "/stages/" + n + "/advance", {
        expected: p.stages[n - 1].status,
      });
    });
  const qaRows = React.useMemo(
    () => (view.qaReport ? extractQaTableRows(view.qaReport) : []),
    [view.qaReport],
  );
  const persistQaDecisions = (next: QaDecisions) => {
    try {
      localStorage.setItem(qaStorageKey, JSON.stringify(next));
    } catch {}
    void api(base + "/qa/decisions", { decisions: next }).catch(() => {
      // 后端未重启时先暂存本地，重启后自动持久化到 06-qa/qa-decisions.json
    });
  };
  const updateQaDecision = (
    key: string,
    patch: Partial<QaDecision>,
    immediate = false,
  ) => {
    setQaDecisions((prev) => {
      const cur = prev[key] || {};
      const merged: QaDecision = { ...cur, ...patch };
      const next: QaDecisions = { ...prev };
      if (!merged.decision && !merged.comment?.trim()) delete next[key];
      else next[key] = merged;
      if (qaSaveTimer.current !== null) {
        window.clearTimeout(qaSaveTimer.current);
        qaSaveTimer.current = null;
      }
      if (immediate) persistQaDecisions(next);
      else {
        qaSaveTimer.current = window.setTimeout(() => {
          qaSaveTimer.current = null;
          persistQaDecisions(next);
        }, 400);
      }
      return next;
    });
  };
  const bulkQaDecision = (mode: "accept" | "clear") => {
    const next: QaDecisions = {};
    if (mode === "accept") {
      for (const r of qaRows) {
        const cur = qaDecisions[r.key];
        next[r.key] = { ...(cur?.comment ? { comment: cur.comment } : {}), decision: "accept" };
      }
    }
    setQaDecisions(next);
    persistQaDecisions(next);
  };
  const qaAcceptCount = qaRows.filter((r) => qaDecisions[r.key]?.decision === "accept").length;
  const qaRejectCount = qaRows.filter((r) => qaDecisions[r.key]?.decision === "reject").length;
  const qaCommentCount = qaRows.filter((r) => qaDecisions[r.key]?.comment?.trim()).length;
  const hasQaFeedback = qaAcceptCount > 0 || qaRejectCount > 0 || qaCommentCount > 0;
  const buildQaFeedback = () => {
    const pickedRows = qaRows.filter((r) => {
      const d = qaDecisions[r.key];
      return d?.decision || d?.comment?.trim();
    });
    if (!pickedRows.length) return "";
    const header = `【质检逐条确认】（同意修改 ${qaAcceptCount} 条 · 不同意修改 ${qaRejectCount} 条）`;
    const body = pickedRows.map((r) => {
      const d = qaDecisions[r.key] || {};
      const tag =
        d.decision === "accept"
          ? "✓ 同意修改"
          : d.decision === "reject"
            ? "✕ 不同意修改"
            : "• 补充意见";
      const brief = r.issue.length > 60 ? r.issue.slice(0, 60) + "…" : r.issue;
      const head = `- [${r.time}] ${tag}｜${brief}`;
      const comment = d.comment?.trim();
      return comment ? `${head}\n  想法：${comment}` : head;
    });
    return [header, ...body].join("\n");
  };
  const feedbackBox = (
    stage: number,
    placeholder: string,
    hint?: string,
    extraSubmitText?: string,
    extraSummary?: string,
  ) => (
    <div className="feedback">
      {extraSummary && <div className="qaFeedbackSummary">{extraSummary}</div>}
      <label>
        给 AI 的修改意见
        <textarea
          value={note}
          rows={4}
          placeholder={placeholder}
          onChange={(e) => N(e.target.value)}
        />
      </label>
      <div className="feedbackActions">
        <small>{hint || "提交后会建一个任务，让 AI 按你的意见重做"}</small>
        <button
          className="primary"
          disabled={busy || (!note.trim() && !extraSubmitText)}
          onClick={() =>
            void act(async () => {
              const combined = [
                extraSubmitText || "",
                note.trim()
                  ? extraSubmitText
                    ? "【其他补充意见】\n" + note.trim()
                    : note.trim()
                  : "",
              ]
                .filter(Boolean)
                .join("\n\n");
              await api(base + "/feedback", { note: combined, stage });
              N("");
            })
          }
        >
          提交修改意见
        </button>
      </div>
    </div>
  );
  const s1 = p.stages[0],
    s3 = p.stages[2],
    s6 = p.stages[5];
  const subState = (i: number) => p.stages[i].status;
  const sourceCards: [string, string, string, string, string][] = [
    [
      "素材文件夹",
      p.folder ? p.folder.split("/").pop() || p.folder : "还没关联",
      p.folder
        ? [
            p.sources.original && "原片 " + p.sources.original,
            p.sources.firstSrt && "SRT " + p.sources.firstSrt,
          ]
            .filter(Boolean)
            .join(" · ")
        : "老项目：原片在口播区",
      "",
      "var(--blue)",
    ],
    [
      "风格",
      style?.name || "还没选风格",
      style
        ? style.summary || style.colors.join(" ")
        : p.sources.styleAuto
          ? "让 AI 根据脚本推荐（精剪对思路时定）"
          : "跟 AI 说用哪套，或去风格库看看",
      "/references?tab=" + enc("风格"),
      "var(--purple)",
    ],
    [
      "默认素材",
      bgPreset ? "背景 · " + bgPreset.name : "没选背景",
      pipPreset ? "小窗 · " + pipPreset.name : "没选人像小窗",
      "/presets",
      "var(--blue)",
    ],
  ];
  return (
    <main className="board">
      <div className="boardHead">
        <div>
          <Link to="/projects">全部项目</Link> / {allDone ? "已完成" : "进行中"}
          <h1>{p.title}</h1>
        </div>
        <div className="actions">
          {p.folder && (
            <button
              onClick={() =>
                void act(async () => {
                  await api(base + "/open-folder", {});
                })
              }
            >
              打开素材文件夹
            </button>
          )}
          <button
            onClick={() =>
              void act(async () => {
                await api(base + "/open", {});
              })
            }
          >
            打开工作文件夹
          </button>
          <details className="moreMenu" ref={menu}>
            <summary aria-label="更多操作" title="更多操作">⋯</summary>
            <button
              className="dangerText"
              onClick={() => {
                if (menu.current) menu.current.open = false;
                setDeleting(true);
              }}
            >
              删除项目…
            </button>
          </details>
        </div>
      </div>
      {deleting && (
        <DeleteDialog data={data} source="project" id={p.slug} close={() => setDeleting(false)} done={() => navigate("/projects")} />
      )}
      <div className="sources three">
        {sourceCards.map(([label, title, sub, to, color]) => {
          const inner = (
            <>
              <small>
                <i style={{ background: color }} />
                {label}
              </small>
              <b title={label === "素材文件夹" ? p.folder : undefined}>{title}</b>
              <code>{sub || "—"}</code>
            </>
          );
          return to ? (
            <Link key={label} to={to} className="panel">
              {inner}
            </Link>
          ) : (
            <div key={label} className="panel">
              {inner}
            </div>
          );
        })}
      </div>
      <div className="stages three">
        {stageGroups.map((grp, i) => (
          <button
            key={grp.name}
            className={"panel stage stageBtn " + (g === i ? "chosen" : "")}
            onClick={() => {
              pick(i);
              N("");
            }}
          >
            <small>
              0{i + 1}
              <span className={"state " + gStatus[i]}>{states[gStatus[i]]}</span>
            </small>
            <h2>{grp.name}</h2>
            <small>{grp.tip}</small>
            {whoText(data, grp.roles) && <em className="who">{whoText(data, grp.roles)}</em>}
            {i === 0 && (
              <div className="fileList">
                {originalName && (
                  <div title={originalName}>
                    <i />
                    <b>{originalName}</b>
                    <code>原片</code>
                  </div>
                )}
                {firstSrtName && (
                  <div title={firstSrtName}>
                    <i />
                    <b>{firstSrtName}</b>
                    <code>第一版 SRT</code>
                  </div>
                )}
              </div>
            )}
            {i === 1 && (
              <div className="subSteps">
                {fineSteps.map((name, k) => {
                  const st = subState(k + 1);
                  return (
                    <span key={name} className={"sub " + st}>
                      {st === "done" ? "✓ " : ""}
                      {name}
                      {st === "review" ? "（等你看）" : st === "doing" ? "（进行中）" : ""}
                    </span>
                  );
                })}
              </div>
            )}
          </button>
        ))}
      </div>
      {(viewError || message) && <p role="alert">{viewError || message}</p>}

      {g === 0 && (
        <div className="detail">
          <section className="panel block">
            <div className="row">
              <h2>粗剪</h2>
              <div className="actions">
                {["doing", "review"].includes(s1.status) && !!view.rough?.video && (
                  <button
                    className="confirm"
                    disabled={busy}
                    title="在访达里选中粗剪成片，拖进字幕工具识别后导出 SRT"
                    onClick={() =>
                      void act(async () => {
                        await api(base + "/roughcut/reveal", {});
                        setNotice(
                          "已在访达里选中粗剪成片（roughcut.mp4）。拖进你的字幕工具（如剪映）识别、导出 SRT，再点下面绿色的「导入 SRT」，粗剪就完成了。",
                        );
                      })
                    }
                  >
                    确认粗剪（打开成片）
                  </button>
                )}
              </div>
            </div>
            {notice && s1.status !== "done" && (
              <p role="status" className="notice">
                {notice}
              </p>
            )}
            <Roughcut
              rough={view.rough}
              preview={preview}
              originalSrc={originalSrc}
              base={base}
              status={s1.status}
              note={note}
              clearNote={() => N("")}
            />
            {s1.status !== "done" &&
              (view.rough?.video || !!view.rough?.cuts.length) &&
              feedbackBox(1, "例：1:08 那里有停顿也删掉；34 秒那句口头禅删掉")}
            {s1.note && <p>上次修改意见 · {s1.note}</p>}
          </section>
        </div>
      )}

      {g === 1 && (
        <div className="detail fine">
          {gStatus[1] === "todo" && (
            <section className="panel block">
              <p>粗剪完成后开始精剪：分镜 → 样片（等你看）→ 制作 → 声音 → 质检。</p>
            </section>
          )}
          {view.storyboard && (
            <section className="panel block">
              <details open={subState(1) !== "done"}>
                <summary>
                  <h2>分镜表</h2>
                  <small>{states[subState(1)]}</small>
                </summary>
                <MdView text={view.storyboard} />
              </details>
            </section>
          )}
          {(view.frames.length > 0 || ["doing", "review"].includes(s3.status)) && (
            <section className="panel block">
              <div className="row">
                <h2>样片</h2>
                <div className="actions">
                  {s3.status === "review" && (
                    <button
                      className="confirm"
                      disabled={busy}
                      onClick={() => void advanceStage(3)}
                    >
                      确认样片，继续制作
                    </button>
                  )}
                  {s3.status === "done" && <small>已确认</small>}
                </div>
              </div>
              <div className="frames">
                {view.frames.map((f) =>
                  f.endsWith(".mp4") ? (
                    <div key={f} className="sample">
                      <video controls preload="metadata" src={preview(f)} />
                      <small>{f.split("/").pop()}</small>
                    </div>
                  ) : (
                    <a key={f} href={preview(f)} target="_blank" rel="noreferrer">
                      <img src={preview(f)} alt={f} />
                      <small>{f.split("/").pop()}</small>
                    </a>
                  ),
                )}
              </div>
              {!view.frames.length && <p>样片还没出来</p>}
              {s3.status === "review" && (
                <>
                  <div className="checks">
                    {checks.map((c) => (
                      <label key={c} className="check">
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={view.checked.includes(c)}
                          onChange={(e) => {
                            const checked = e.target.checked
                              ? [...view.checked, c]
                              : view.checked.filter((x) => x !== c);
                            const previous = view.checked;
                            setView((v) => ({ ...v, checked }));
                            void act(async () => {
                              try {
                                await api(base + "/review", { checked });
                              } catch (error) {
                                setView((v) => ({ ...v, checked: previous }));
                                throw error;
                              }
                            });
                          }}
                        />
                        {c}
                      </label>
                    ))}
                  </div>
                  {feedbackBox(3, "例：第 2 段样片字幕再往上一点，数字动效慢一些")}
                </>
              )}
              {s3.note && <p>上次修改意见 · {s3.note}</p>}
            </section>
          )}
          {(view.qaVideos.length > 0 || view.qa.length > 0 || view.qaReport) && (
            <section className="panel block">
              <div className="row">
                <h2>整片预览 · 质检</h2>
                <div className="actions">
                  {s6.status === "review" && (
                    <button
                      className="confirm"
                      disabled={busy}
                      onClick={() => void advanceStage(6)}
                    >
                      没问题，出高清成片
                    </button>
                  )}
                </div>
              </div>
              {view.qaVideos.map((f, idx) => (
                <video
                  key={f}
                  ref={idx === 0 ? qaVideo : undefined}
                  controls
                  src={preview(f)}
                />
              ))}
              {view.qaReport && (
                <details open>
                  <summary>
                    <h3>质检报告</h3>
                  </summary>
                  {qaRows.length > 0 && (
                    <div className="qaToolbar">
                      <span className="qaStats">
                        共 {qaRows.length} 条 · <b className="ok">✓ 同意 {qaAcceptCount}</b> ·{" "}
                        <b className="no">✕ 不同意 {qaRejectCount}</b>
                      </span>
                      <div className="qaToolbarBtns">
                        <button
                          type="button"
                          onClick={() => bulkQaDecision("accept")}
                        >
                          全部同意 ✓
                        </button>
                        {hasQaFeedback && (
                          <button
                            type="button"
                            onClick={() => bulkQaDecision("clear")}
                          >
                            清空选择
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                  <MdView
                    text={view.qaReport}
                    onSeek={view.qaVideos.length > 0 ? seekQa : undefined}
                    qaReview={{
                      decisions: qaDecisions,
                      onChange: updateQaDecision,
                    }}
                  />
                </details>
              )}
              {view.qa.length > 0 && (
                <div className="frames">
                  {view.qa.map((f) => (
                    <a key={f} href={preview(f)} target="_blank" rel="noreferrer">
                      <img src={preview(f)} alt={f} />
                      <small>{f.split("/").pop()}</small>
                    </a>
                  ))}
                </div>
              )}
              {s6.status === "review" &&
                feedbackBox(
                  6,
                  hasQaFeedback
                    ? "可选：补充整体要求（上方勾选的逐条决定与想法会自动附带）"
                    : "例：按质检报告全部改；或者只改第 2、3 条",
                  "提交后建任务交给 AI 修改",
                  hasQaFeedback ? buildQaFeedback() : undefined,
                  hasQaFeedback
                    ? `已标记：✓ 同意修改 ${qaAcceptCount} 条 · ✕ 不同意 ${qaRejectCount} 条（提交时会自动附带逐条决定和想法）`
                    : undefined,
                )}
              {s6.note && <p>上次修改意见 · {s6.note}</p>}
            </section>
          )}
        </div>
      )}

      {g === 2 && (
        <div className="detail">
          <section className="panel block">
            <h2>交付</h2>
            {view.deliver
              .filter((f) => f.endsWith(".mp4"))
              .map((f) => (
                <video key={f} controls src={preview(f)} />
              ))}
            <div className="covers">
              {view.deliver
                .filter((f) => /封面\.(jpe?g|png)$/i.test(f))
                .map((f) => (
                  <a
                    key={f}
                    className={f.includes("竖") ? "v" : "h"}
                    href={preview(f)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <img src={preview(f)} alt={f} />
                    <small>{f.split("/").pop()}</small>
                  </a>
                ))}
            </div>
            <h3>交付清单</h3>
            {view.deliver.map((f) => (
              <p key={f}>
                <a href={preview(f)}>{f.split("/").pop()}</a>
              </p>
            ))}
            {!view.deliver.length && <p>暂无交付文件</p>}
            <Cleanup
              p={p}
              base={base}
              hasFinal={view.deliver.some((f) => /\.(mp4|mov|m4v)$/i.test(f))}
            />
          </section>
        </div>
      )}
    </main>
  );
}
// 解析 MM:SS / HH:MM:SS（可选小数秒）为秒数
function parseTimestamp(raw: string): number | null {
  const parts = raw.split(":");
  if (parts.length !== 2 && parts.length !== 3) return null;
  const nums = parts.map(Number);
  if (nums.some((n) => Number.isNaN(n) || n < 0)) return null;
  if (parts.length === 2) {
    const [m, s] = nums;
    if (s >= 60) return null;
    return m * 60 + s;
  }
  const [h, m, s] = nums;
  if (m >= 60 || s >= 60) return null;
  return h * 3600 + m * 60 + s;
}
interface QaTableRow {
  key: string;
  time: string;
  issue: string;
  suggestion: string;
}
function cleanMdCell(t: string) {
  return t.replace(/\*\*/g, "").replace(/`/g, "");
}
function extractQaTableRows(text: string): QaTableRow[] {
  const lines = text.replace(/\r/g, "").split("\n");
  const list: QaTableRow[] = [];
  let tableIdx = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l.startsWith("|")) continue;
    const rows: string[][] = [];
    while (i < lines.length && lines[i].trim().startsWith("|")) {
      const cells = lines[i].trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
      i++;
    }
    i--;
    const [, ...body] = rows;
    body.forEach((r, k) => {
      list.push({
        key: `t${tableIdx}-r${k}`,
        time: cleanMdCell(r[0] || ""),
        issue: cleanMdCell(r[1] || ""),
        suggestion: cleanMdCell(r[2] || ""),
      });
    });
    tableIdx++;
  }
  return list;
}
// 简单的 Markdown 显示：标题、列表、表格（传入 onSeek 时自动将时间节点渲染为跳转按钮）
function MdView({
  text,
  onSeek,
  qaReview,
}: {
  text: string;
  onSeek?: (seconds: number) => void;
  qaReview?: {
    decisions: QaDecisions;
    onChange: (key: string, patch: Partial<QaDecision>, immediate?: boolean) => void;
  };
}) {
  const lines = text.replace(/\r/g, "").split("\n");
  const out: React.ReactNode[] = [];
  const clean = cleanMdCell;
  const renderText = (raw: string): React.ReactNode => {
    const cleaned = clean(raw);
    if (!onSeek) return cleaned;
    const re = /(?<![A-Za-z0-9])(\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?)(?![A-Za-z0-9])/g;
    const nodes: React.ReactNode[] = [];
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(cleaned)) !== null) {
      const ts = m[1];
      const sec = parseTimestamp(ts);
      if (sec === null) continue;
      if (m.index > last) nodes.push(cleaned.slice(last, m.index));
      nodes.push(
        <button
          key={`${m.index}-${ts}`}
          type="button"
          className="qaSeek"
          title={`跳转到视频 ${ts}`}
          onClick={() => onSeek(sec)}
        >
          ▶ {ts}
        </button>,
      );
      last = m.index + ts.length;
    }
    if (!nodes.length) return cleaned;
    if (last < cleaned.length) nodes.push(cleaned.slice(last));
    return nodes;
  };
  let tableIdx = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l) continue;
    if (l.startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        const cells = lines[i].trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
        i++;
      }
      i--;
      const [head, ...body] = rows;
      const curTableIdx = tableIdx++;
      out.push(
        <div className="mdTable" key={i}>
          <table>
            <thead>
              <tr>
                {qaReview && <th className="qaActHead">是否修改</th>}
                {head.map((c, k) => (
                  <th key={k}>{clean(c)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {body.map((r, k) => {
                const rowKey = `t${curTableIdx}-r${k}`;
                const cur = qaReview?.decisions[rowKey];
                const rowClass =
                  cur?.decision === "accept"
                    ? "qaRowAccept"
                    : cur?.decision === "reject"
                      ? "qaRowReject"
                      : undefined;
                const showComment = Boolean(cur?.decision || cur?.comment);
                return (
                  <tr key={k} className={rowClass}>
                    {qaReview && (
                      <td className="qaActCell">
                        <div className="qaActBtns">
                          <button
                            type="button"
                            className={"qaBtn ok" + (cur?.decision === "accept" ? " on" : "")}
                            title="同意修改"
                            aria-pressed={cur?.decision === "accept"}
                            onClick={() =>
                              qaReview.onChange(
                                rowKey,
                                { decision: cur?.decision === "accept" ? undefined : "accept" },
                                true,
                              )
                            }
                          >
                            ✓
                          </button>
                          <button
                            type="button"
                            className={"qaBtn no" + (cur?.decision === "reject" ? " on" : "")}
                            title="不同意修改"
                            aria-pressed={cur?.decision === "reject"}
                            onClick={() =>
                              qaReview.onChange(
                                rowKey,
                                { decision: cur?.decision === "reject" ? undefined : "reject" },
                                true,
                              )
                            }
                          >
                            ✕
                          </button>
                        </div>
                        {showComment && (
                          <textarea
                            className="qaNoteInput"
                            rows={2}
                            placeholder={
                              cur?.decision === "reject"
                                ? "不同意的原因 / 想法（选填）"
                                : "补充想法（选填）"
                            }
                            value={cur?.comment ?? ""}
                            onChange={(e) =>
                              qaReview.onChange(rowKey, { comment: e.target.value }, false)
                            }
                            onBlur={(e) =>
                              qaReview.onChange(rowKey, { comment: e.target.value }, true)
                            }
                          />
                        )}
                      </td>
                    )}
                    {r.map((c, m) => (
                      <td key={m}>{renderText(c)}</td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>,
      );
    } else if (/^#{1,2}\s/.test(l)) out.push(<h3 key={i}>{clean(l.replace(/^#+\s*/, ""))}</h3>);
    else if (/^#{3,}\s/.test(l)) out.push(<h4 key={i}>{clean(l.replace(/^#+\s*/, ""))}</h4>);
    else if (/^[-*·]\s/.test(l)) out.push(<li key={i}>{renderText(l.replace(/^[-*·]\s*/, ""))}</li>);
    else out.push(<p key={i}>{renderText(l)}</p>);
  }
  return <div className="md">{out}</div>;
}
const sec = (t: number) =>
  String(Math.floor(t / 60)).padStart(2, "0") +
  ":" +
  (t % 60).toFixed(1).padStart(4, "0");
function Roughcut({
  rough,
  preview,
  originalSrc,
  base,
  status,
  note,
  clearNote,
}: {
  rough: ProjectView["rough"];
  preview: (f: string) => string;
  originalSrc?: string;
  base: string;
  status: string;
  note: string;
  clearNote: () => void;
}) {
  const original = React.useRef<HTMLVideoElement>(null);
  const srtInput = React.useRef<HTMLInputElement>(null);
  const [audition, setAudition] = useState(false);
  const cuts = rough?.cuts || [];
  const [skips, setSkips] = useState<Set<number>>(
    () => new Set(cuts.flatMap((c, i) => (c.skip ? [i] : []))),
  );
  const { message, setMessage, busy, act } = useAction();
  // 阶段：没清单 → 等你勾选确认 → 等 AI 剪 → 有成片（导入最终 SRT 后可确认）
  const phase = rough?.video
    ? "cut"
    : rough?.approved
      ? "cutting"
      : cuts.length
        ? "choose"
        : "none";
  const editable = phase === "choose" && status !== "done";
  const listen = (t: number) => {
    setAudition(true);
    if (original.current) {
      original.current.currentTime = t;
      void original.current.play().catch(() => {});
    }
  };
  const cutTotal = cuts.reduce(
    (sum, c, i) =>
      sum +
      ((phase === "choose" ? skips.has(i) : c.skip) ? 0 : c.srcEnd - c.srcStart),
    0,
  );
  return (
    <div className="rough">
      {status === "done" && !rough?.video && <p>粗剪已确认，口播已定稿。</p>}
      {status !== "done" && phase === "none" && (
        <p>
          还没有删减清单。点右上角「交给 AI 执行环节 1」，AI 会按口播的 SRT
          先列出要删的口误、重复、气口，你确认后再剪。
        </p>
      )}
      {status !== "done" && phase === "cutting" && <p>删减清单已确认，等 AI 按清单剪出粗剪成片。</p>}
      {rough?.video && (
        <video controls src={preview("01-roughcut/roughcut.mp4")} />
      )}
      {originalSrc && (
        <video
          ref={original}
          hidden={!audition}
          preload="metadata"
          controls
          aria-label="原片试听"
          src={originalSrc}
        />
      )}
      {cuts.length > 0 && (
        <>
          <h3>
            删减清单 · {cuts.length} 处
            <small>
              {" "}
              · 删{" "}
              {phase === "choose"
                ? cuts.length - skips.size
                : cuts.filter((c) => !c.skip).length}{" "}
              处，共 {cutTotal.toFixed(1)} 秒
              {editable && " · 取消勾选的保留不删"}
            </small>
          </h3>
          <div className="cutList">
            {cuts.map((cut, i) => {
              const kept = phase === "choose" ? skips.has(i) : !!cut.skip;
              return (
                <div key={i} className={"cut" + (kept ? " kept" : "")}>
                  <input
                    type="checkbox"
                    aria-label={"删掉第 " + (i + 1) + " 处"}
                    disabled={!editable}
                    checked={!kept}
                    onChange={() => {
                      const next = new Set(skips);
                      if (next.has(i)) next.delete(i);
                      else next.add(i);
                      setSkips(next);
                    }}
                  />
                  <code>
                    {sec(cut.srcStart)}–{sec(cut.srcEnd)}
                  </code>
                  <b>{cut.reason}</b>
                  <span>{cut.note}</span>
                  <button
                    disabled={!originalSrc}
                    onClick={() => listen(Math.max(0, cut.srcStart - 1))}
                  >
                    试听
                  </button>
                </div>
              );
            })}
          </div>
        </>
      )}
      {rough?.uncertain && (
        <>
          <h3>拿不准的地方</h3>
          <p style={{ whiteSpace: "pre-wrap" }}>
            {rough.uncertain.replace(/\*\*/g, "")}
          </p>
        </>
      )}
      {editable && (
        <button
          className="primary"
          disabled={busy}
          onClick={() =>
            void act(async () => {
              await api(base + "/roughcut/approve", {
                skips: [...skips],
                note,
              });
              clearNote();
              setMessage("已确认，已建好剪辑任务，发给 AI 处理即可");
            })
          }
        >
          确认这些删减，开始剪（删 {cuts.length - skips.size} 处）
        </button>
      )}
      {phase === "cut" && (
        <div className="finalSrt">
          <b>最终字幕</b>
          {rough?.srtCount !== undefined ? (
            <span>已有字幕 · {rough.srtCount} 条</span>
          ) : (
            <span>
              把粗剪成片放进字幕工具（如剪映）识别，导出 SRT 后导入这里，粗剪就完成了；也可以让 AI 出字幕
            </span>
          )}
          <input
            ref={srtInput}
            type="file"
            accept=".srt"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f)
                void act(async () => {
                  const r = await api(base + "/roughcut/srt", {
                    text: await f.text(),
                  });
                  setMessage(
                    r.finished
                      ? "已导入最终 SRT · " + r.count + " 条。粗剪完成，已进入环节 2，跟 AI 说「处理任务」就行"
                      : "已导入最终 SRT · " + r.count + " 条",
                  );
                });
            }}
          />
          <button
            className={rough?.srtCount !== undefined ? "" : "confirm"}
            disabled={busy}
            onClick={() => srtInput.current?.click()}
          >
            {rough?.srtCount !== undefined ? "重新导入" : "导入 SRT（完成粗剪）"}
          </button>
          {rough?.srtCount !== undefined && status !== "done" && (
            <button
              className="confirm"
              disabled={busy}
              onClick={() => void act(() => api(base + "/stages/1/advance", { expected: status }))}
            >
              字幕没问题，完成粗剪
            </button>
          )}
        </div>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}

// 分工建议：来自 guides/设定.json，没设定就不显示
const roleNames: Record<Role, string> = { roughcut: "建议", finecut: "建议", qa: "质检", deliver: "出片" };
const whoText = (data: Snapshot, roles: readonly Role[]) =>
  roles
    .filter((r) => data.setup.roles[r])
    .map((r) => roleNames[r] + "：" + data.setup.roles[r])
    .join("；");

// 成品交付后删除剪辑过程文件
type CleanItem = { path: string; size: number; kind: string };
const mb = (n: number) =>
  n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(2) + " GB" : (n / 1024 ** 2).toFixed(1) + " MB";
function Cleanup({ p, base, hasFinal }: { p: ProjectDoc; base: string; hasFinal: boolean }) {
  const done = (p as { cleanup?: { freedBytes: number; at: string } }).cleanup;
  const [items, setItems] = useState<CleanItem[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sure, setSure] = useState(false);
  const { message, busy, act } = useAction();
  if (!hasFinal && !done) return null;
  const total = (items || [])
    .filter((i) => picked.has(i.path))
    .reduce((n, i) => n + i.size, 0);
  const groups = new Map<string, CleanItem[]>();
  for (const it of items || []) groups.set(it.kind, [...(groups.get(it.kind) || []), it]);
  return (
    <div className="cleanup panel">
      <h3>删除剪辑过程文件</h3>
      {done ? (
        <p>
          {done.at.slice(0, 10)} 已把 {mb(done.freedBytes)} 的过程文件移到废纸篓。要不要彻底删掉、释放空间，由你在废纸篓里决定；成品和你自己文件夹里的原始文件都还在。
        </p>
      ) : !items ? (
        <>
          <p>
            成品已经出来了。工作台在剪辑过程中留下的东西（粗剪、字幕、分镜、样片、预览、渲染工程，以及导入时复制进来的原片副本）都可以删掉；成品和你自己文件夹里的原始文件不受影响。
          </p>
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              void act(async () => {
                const r = await api(base + "/cleanup");
                if (!r.ready) throw Error(r.reason);
                setItems(r.items);
                setPicked(new Set(r.items.map((i: CleanItem) => i.path)));
              })
            }
          >
            看看要删哪些
          </button>
        </>
      ) : (
        <>
          {items.length ? (
            <div className="cleanList">
              {[...groups].map(([kind, list]) => (
                <div key={kind}>
                  <b>
                    {kind} · {mb(list.reduce((n, i) => n + i.size, 0))}
                  </b>
                  {list.map((i) => (
                    <label key={i.path} className="check">
                      <input
                        type="checkbox"
                        checked={picked.has(i.path)}
                        onChange={() => {
                          const next = new Set(picked);
                          if (next.has(i.path)) next.delete(i.path);
                          else next.add(i.path);
                          setPicked(next);
                          setSure(false);
                        }}
                      />
                      <code>{mb(i.size)}</code>
                      <span title={i.path}>{i.path.split("/").pop()}</span>
                    </label>
                  ))}
                </div>
              ))}
            </div>
          ) : (
            <p>没有要删的过程文件。</p>
          )}
          <small>删除的文件会移到 Mac 的废纸篓，还能「放回原处」。会保留：交付里的成片和横竖封面、项目记录、音乐库和灵感参考，以及你自己文件夹里的原始文件。删完后空的 01–06 文件夹也会一起去掉。</small>
          <div className="actions">
            {sure ? (
              <>
                <button
                  className="danger"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await api(base + "/cleanup", { paths: [...picked] });
                      setItems(null);
                      setSure(false);
                    })
                  }
                >
                  确定删除（{mb(total)}，移到废纸篓）
                </button>
                <button onClick={() => setSure(false)}>再想想</button>
              </>
            ) : (
              <>
                <button
                  className="primary"
                  disabled={busy || !picked.size}
                  onClick={() => setSure(true)}
                >
                  删除选中的（{mb(total)}）
                </button>
                <button onClick={() => setItems(null)}>取消</button>
              </>
            )}
          </div>
        </>
      )}
      {message && <p role="status">{message}</p>}
    </div>
  );
}
