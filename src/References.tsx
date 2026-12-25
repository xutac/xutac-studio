// 风格库：选择本地视频 → AI 分析 → 待审核（勾选入库，没勾的删除）→ 已入库（风格 / 手法）
import React, { useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import type { Snapshot, RefDoc, Move, StyleDoc } from "../shared/schema";
import type { z } from "zod";
import { PromptView, Presets, Music } from "./Extras";
import { api, enc, useAction } from "./workflow-ui";

type MoveT = z.infer<typeof Move>;
type MoveItem = { r: RefDoc; m: MoveT };
const kindColor: Record<string, string> = {
  动效: "var(--purple)",
  "B-roll": "var(--orange)",
  字卡: "var(--blue)",
  字幕: "var(--blue)",
  转场: "var(--pink)",
  节奏: "var(--green)",
  音效: "var(--green)",
};
const styleShot = (s: StyleDoc, n: string) =>
  "/api/styles/" + enc(s.id) + "/shots/" + enc(n);
const moveShot = (r: RefDoc, n: string) =>
  "/api/references/" + enc(r.id) + "/shots/" + enc(n);
const isPending = (v: { status?: string }) => v.status === "pending";
const moveKey = (x: MoveItem) => x.r.id + "/" + x.m.id;

function useLibrary(data: Snapshot) {
  const moves: MoveItem[] = data.references.flatMap((r) =>
    (r.analysis?.moves || []).map((m) => ({ r, m })),
  );
  return {
    pendingStyles: data.styles.filter(isPending),
    approvedStyles: data.styles.filter((s) => !isPending(s)),
    pendingMoves: moves.filter((x) => isPending(x.m)),
    approvedMoves: moves.filter((x) => !isPending(x.m)),
  };
}

// 风格库一排标签：风格 · 手法 · 待审核 ｜ 默认素材 · 音乐库
const refTabs = ["风格", "手法", "待审核", "默认素材", "音乐库"] as const;
type RefTab = (typeof refTabs)[number];
export function References({ data }: { data: Snapshot }) {
  const [params, setParams] = useSearchParams();
  const lib = useLibrary(data);
  const pendingCount = lib.pendingStyles.length + lib.pendingMoves.length;
  const asked = params.get("tab") || (params.get("view") === "待审核" ? "待审核" : "");
  const tab: RefTab = (refTabs as readonly string[]).includes(asked)
    ? (asked as RefTab)
    : pendingCount
      ? "待审核"
      : "风格";
  const counts: Record<RefTab, string> = {
    风格: String(lib.approvedStyles.length),
    手法: String(lib.approvedMoves.length),
    待审核: String(pendingCount),
    默认素材: data.presets.length + " + " + data.logos.length + " logo",
    音乐库: String(data.tracks.length),
  };
  const analysis = tab === "风格" || tab === "手法" || tab === "待审核";
  return (
    <main className="inspire inspire2">
      <header className="libHead">
        <h1 className="pageTitle">风格库</h1>
        <small className="muted">
          剪辑时 AI 会用到的东西都在这里：拆出来的风格和手法、每期都用的默认素材、BGM 和音效。AI 只用「已入库」的风格和手法。
        </small>
      </header>
      <div className="libTabs" role="tablist">
        {refTabs.map((t) => (
          <React.Fragment key={t}>
            {t === "默认素材" && <span className="libTabSep" />}
            <button
              role="tab"
              aria-selected={t === tab}
              className={t === tab ? "on" : ""}
              onClick={() => setParams({ tab: t })}
            >
              {t}
              {t === "待审核" ? (
                <i className={pendingCount ? "pend on" : "pend"}>{counts[t]}</i>
              ) : (
                <small>{counts[t]}</small>
              )}
            </button>
          </React.Fragment>
        ))}
      </div>
      {analysis && <Collect data={data} />}
      {tab === "待审核" && <Review data={data} lib={lib} />}
      {tab === "风格" && <StyleGrid data={data} styles={lib.approvedStyles} />}
      {tab === "手法" && <MoveGrid data={data} moves={lib.approvedMoves} />}
      {tab === "默认素材" && <Presets data={data} embedded />}
      {tab === "音乐库" && <Music data={data} embedded />}
    </main>
  );
}

// ---------- 选择文件 → 交给 AI 分析 ----------
const refStatus = (r: RefDoc, running: boolean) =>
  running || r.status === "analyzing"
    ? ["分析中", "doing"]
    : r.status === "done"
      ? ["已完成", "done"]
      : r.media.length
        ? ["等 AI 分析", "todo"]
        : ["缺文件", "todo"];
function Collect({ data }: { data: Snapshot }) {
  const [files, setFiles] = useState<File[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const { act, message, setMessage, busy } = useAction();
  const confirm = () =>
    act(async () => {
      let n = 0;
      for (const f of files) {
        setMessage("正在导入 " + (n + 1) + " / " + files.length + " · " + f.name);
        const { token } = await api("/ref-uploads?name=" + enc(f.name), f);
        await api("/references", {
          title: f.name.replace(/\.[^.]+$/, ""),
          tokens: [token],
        });
        n++;
      }
      setFiles([]);
      setMessage(
        "已收录 " + n + " 个，跟 AI 说「处理任务」，AI 就会在本地分析。",
      );
    });
  const recent = data.references
    .filter((r) => !r.hidden)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 12);
  return (
    <section
      className="collect2 panel"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        setFiles([...files, ...Array.from(e.dataTransfer.files)]);
      }}
    >
      <div className="collectRow">
        <b>分析视频</b>
        <span className="muted grow">
          选你想参考的视频或截图（可多选，也可以拖进来），一个文件一条，AI 用本地 ffmpeg 分析
        </span>
        <button className="primary" disabled={busy} onClick={() => input.current?.click()}>
          选择文件
        </button>
        <input
          type="file"
          multiple
          hidden
          ref={input}
          accept="video/*,image/*"
          onChange={(e) => {
            setFiles([...files, ...Array.from(e.target.files || [])]);
            e.target.value = "";
          }}
        />
      </div>
      {files.length > 0 && (
        <div className="chosen">
          <span>
            已选 {files.length} 个：{files.map((f) => f.name).join("、")}
          </span>
          <button className="confirm" disabled={busy} onClick={() => void confirm()}>
            确定，交给 AI 分析
          </button>
          <button disabled={busy} onClick={() => setFiles([])}>
            取消
          </button>
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {recent.length > 0 && (
        <div className="pendingRefs">
          {recent.map((r) => {
            const running = data.tasks.some(
              (t) => t.target.referenceId === r.id && t.status === "running",
            );
            const [text, cls] = refStatus(r, running);
            return (
              <div key={r.id}>
                <span>{r.title}</span>
                <b className={"refState " + cls}>{text}</b>
                <SmallDelete
                  label="从列表移除：只删上传的视频文件，拆出来的风格和手法都保留"
                  confirmText="移除（风格和手法保留）"
                  onDelete={async () => {
                    await api("/references/" + enc(r.id), undefined, "DELETE");
                  }}
                />
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
function SmallDelete({
  onDelete,
  label,
  confirmText = "确定删除",
}: {
  onDelete: () => Promise<void>;
  label: string;
  confirmText?: string;
}) {
  const [sure, setSure] = useState(false);
  const { busy, act } = useAction();
  return sure ? (
    <span className="delAskInline">
      <button className="danger" disabled={busy} onClick={() => void act(onDelete)}>
        {confirmText}
      </button>
      <button onClick={() => setSure(false)}>取消</button>
    </span>
  ) : (
    <button className="linkBtn" title={label} onClick={() => setSure(true)}>
      ×
    </button>
  );
}

// ---------- 待审核：勾选入库，没勾的删除 ----------
function Review({ data, lib }: { data: Snapshot; lib: ReturnType<typeof useLibrary> }) {
  const all = [
    ...lib.pendingStyles.map((s) => "s:" + s.id),
    ...lib.pendingMoves.map((x) => "m:" + moveKey(x)),
  ];
  // 默认全部打勾；不想要的取消勾选
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [asking, setAsking] = useState(false);
  const { message, busy, act } = useAction();
  const checked = (k: string) => !unchecked.has(k);
  const toggle = (k: string) => {
    const next = new Set(unchecked);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    setUnchecked(next);
  };
  const keepN = all.filter(checked).length,
    dropN = all.length - keepN;
  if (!all.length)
    return (
      <div className="empty">
        没有待审核的内容。选择视频交给 AI 分析，拆出来的风格和手法会先出现在这里。
      </div>
    );
  const submit = () =>
    act(async () => {
      const pick = (keep: boolean) => ({
        styles: lib.pendingStyles
          .filter((s) => checked("s:" + s.id) === keep)
          .map((s) => s.id),
        moves: lib.pendingMoves
          .filter((x) => checked("m:" + moveKey(x)) === keep)
          .map((x) => ({ ref: x.r.id, id: x.m.id })),
      });
      const k = pick(true),
        d = pick(false);
      await api("/library/review", {
        styles: { keep: k.styles, drop: d.styles },
        moves: { keep: k.moves, drop: d.moves },
      });
      setAsking(false);
      setUnchecked(new Set());
    });
  return (
    <div className="review">
      <label className="check selectAll">
        <input
          type="checkbox"
          checked={keepN === all.length}
          onChange={() =>
            setUnchecked(keepN === all.length ? new Set(all) : new Set())
          }
        />
        全选（已勾 {keepN} / {all.length}）
      </label>
      {lib.pendingStyles.length > 0 && (
        <>
          <h3>风格 · {lib.pendingStyles.length}</h3>
          <div className="styleGrid">
            {lib.pendingStyles.map((s) => (
              <StyleCard
                key={s.id}
                s={s}
                data={data}
                pick={{ checked: checked("s:" + s.id), toggle: () => toggle("s:" + s.id) }}
              />
            ))}
          </div>
        </>
      )}
      {lib.pendingMoves.length > 0 && (
        <>
          <h3>手法 · {lib.pendingMoves.length}</h3>
          <div className="moveGrid2">
            {lib.pendingMoves.map((x) => (
              <MoveCard
                key={moveKey(x)}
                x={x}
                data={data}
                pick={{
                  checked: checked("m:" + moveKey(x)),
                  toggle: () => toggle("m:" + moveKey(x)),
                }}
              />
            ))}
          </div>
        </>
      )}
      <div className="reviewBar panel">
        <span>
          入库 <b>{keepN}</b> 条，删除 <b>{dropN}</b> 条
        </span>
        <button className="confirm" disabled={busy} onClick={() => setAsking(true)}>
          入库
        </button>
      </div>
      {message && <p role="alert">{message}</p>}
      {asking && (
        <div className="veil">
          <div className="dialog panel" role="dialog" aria-label="确认入库">
            <h2>确认入库</h2>
            <p>
              入库 <b>{keepN}</b> 条，删除 <b>{dropN}</b> 条。
            </p>
            {dropN > 0 && (
              <small className="muted">
                删除的会移到工作台回收站（点右上角「回收站」可以放回或清空）。
              </small>
            )}
            <div className="actions">
              <button onClick={() => setAsking(false)}>取消</button>
              <button className="confirm" disabled={busy} onClick={() => void submit()}>
                确定
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

type Pick = { checked: boolean; toggle: () => void };

// ---------- 风格卡 ----------
function StyleCard({ s, data, pick, onOpen, open }: { s: StyleDoc; data: Snapshot; pick?: Pick; onOpen?: () => void; open?: boolean }) {
  const from = data.references.find((r) => s.referenceIds.includes(r.id));
  return (
    <article
      className={"styleCard2 panel" + (open ? " chosen" : "") + (pick && !pick.checked ? " unpicked" : "")}
      onClick={pick ? pick.toggle : onOpen}
    >
      <div className="cover">
        {s.shots.length ? (
          <img src={styleShot(s, s.shots[0])} alt="" />
        ) : (
          <div className="noShot">
            <small>还没有截图</small>
          </div>
        )}
        {pick && (
          <input
            className="pickBox"
            type="checkbox"
            checked={pick.checked}
            onChange={pick.toggle}
            onClick={(e) => e.stopPropagation()}
          />
        )}
      </div>
      <div className="swatches">
        {s.colors.map((c) => (
          <i key={c} style={{ background: c }} title={c} />
        ))}
      </div>
      <h2>{s.name}</h2>
      <p>{s.summary || "—"}</p>
      <small>
        {from ? "来自「" + from.title + "」" : ""}
        {s.usedIn.length ? "　用在 " + s.usedIn.length + " 个项目" : ""}
      </small>
    </article>
  );
}
function StyleGrid({ data, styles }: { data: Snapshot; styles: StyleDoc[] }) {
  const [open, setOpen] = useState("");
  const current = styles.find((s) => s.id === open);
  if (!styles.length)
    return <div className="empty">还没有入库的风格。</div>;
  return (
    <>
      {current && (
        <section className="styleOpen panel">
          <div className="row">
            <h2>{current.name}</h2>
            <div className="actions">
              <SmallDelete
                label="删除这套风格"
                onDelete={async () => {
                  await api("/styles/" + enc(current.id), undefined, "DELETE");
                  setOpen("");
                }}
              />
              <button onClick={() => setOpen("")}>收起</button>
            </div>
          </div>
          <p>{current.summary}</p>
          {current.shots.length > 0 && (
            <div className="shots">
              {current.shots.map((n) => (
                <a key={n} href={styleShot(current, n)} target="_blank" rel="noreferrer">
                  <img src={styleShot(current, n)} alt="" />
                </a>
              ))}
            </div>
          )}
          <details>
            <summary>详细参数（颜色、字体、字幕、动效，主要给 AI 用）</summary>
            <PromptView text={current.body} />
          </details>
        </section>
      )}
      <div className="styleGrid">
        {styles.map((s) => (
          <StyleCard
            key={s.id}
            s={s}
            data={data}
            open={s.id === open}
            onOpen={() => setOpen(s.id === open ? "" : s.id)}
          />
        ))}
      </div>
    </>
  );
}

// ---------- 手法卡：适用场景可以直接改 ----------
function SceneEdit({ x }: { x: MoveItem }) {
  const [v, setV] = useState(x.m.scene || "");
  const { message, act } = useAction();
  return (
    <label className="sceneEdit" onClick={(e) => e.stopPropagation()}>
      <span>适用场景</span>
      <input
        value={v}
        placeholder="一句话写什么时候用，例如：一段讲完、下结论时"
        onChange={(e) => setV(e.target.value)}
        onBlur={() => {
          if (v.trim() !== (x.m.scene || ""))
            void act(async () => {
              await api(
                "/references/" + enc(x.r.id) + "/moves/" + enc(x.m.id),
                { scene: v.trim() },
                "PATCH",
              );
            });
        }}
      />
      {message && <small role="alert">{message}</small>}
    </label>
  );
}
function MoveCard({ x, data, pick }: { x: MoveItem; data: Snapshot; pick?: Pick }) {
  const { r, m } = x;
  const style = data.styles.find((s) => s.id === m.styleId);
  return (
    <article className={"moveCard2 panel" + (pick && !pick.checked ? " unpicked" : "")}>
      <div className="cover">
        {m.shot ? (
          <a href={moveShot(r, m.shot)} target="_blank" rel="noreferrer">
            <img src={moveShot(r, m.shot)} alt="" />
          </a>
        ) : (
          <div className="noShot">
            <small>还没有截图</small>
          </div>
        )}
        <b className="kindTag" style={{ background: kindColor[m.kind] || "var(--text)" }}>
          {m.kind}
        </b>
        {pick ? (
          <input className="pickBox" type="checkbox" checked={pick.checked} onChange={pick.toggle} />
        ) : (
          <span className="cornerDel">
            <SmallDelete
              label="删除这个手法"
              onDelete={async () => {
                await api("/references/" + enc(r.id) + "/moves/" + enc(m.id), undefined, "DELETE");
              }}
            />
          </span>
        )}
      </div>
      <h2>{m.name}</h2>
      <p>{m.desc}</p>
      {!!m.sfx?.length && (
        <ul className="moveSfx" aria-label="音效">
          {m.sfx.map((s, i) => (
            <li key={i} title={s.desc}>
              <b>♪ {s.name}</b>
              {s.when && " " + s.when}
            </li>
          ))}
        </ul>
      )}
      <SceneEdit key={m.scene} x={x} />
      <small>
        {style ? "风格「" + style.name + "」 · " : "还没归到风格 · "}来自「{r.title}」
        {m.at && m.at !== "全片" ? " " + m.at : ""}
      </small>
    </article>
  );
}
function MoveGrid({ data, moves }: { data: Snapshot; moves: MoveItem[] }) {
  const [kind, setKind] = useState("全部");
  const kinds = ["全部", ...new Set(moves.map((x) => x.m.kind))];
  const shown = moves.filter((x) => kind === "全部" || x.m.kind === kind);
  if (!moves.length) return <div className="empty">还没有入库的手法。</div>;
  return (
    <>
      <div className="filters">
        {kinds.map((k) => (
          <button key={k} className={kind === k ? "active" : ""} onClick={() => setKind(k)}>
            {k}{" "}
            <span>{k === "全部" ? moves.length : moves.filter((x) => x.m.kind === k).length}</span>
          </button>
        ))}
      </div>
      <div className="moveGrid2">
        {shown.map((x) => (
          <MoveCard key={moveKey(x)} x={x} data={data} />
        ))}
      </div>
    </>
  );
}
