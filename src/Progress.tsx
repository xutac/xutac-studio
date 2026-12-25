import React, { useState } from "react";
import { Link } from "react-router-dom";
import {
  stageNames,
  stageGroups,
  groupStatus,
  type Snapshot,
  type ProjectDoc,
  taskLabels,
} from "../shared/schema";
import { clock, enc } from "./workflow-ui";
import { Guides } from "./Extras";
export function durationText(p: ProjectDoc, data: Snapshot) {
  const original =
    p.durations?.sourceSec ??
    data.voiceovers.find((v) => v.id === p.sources.voiceoverId)?.durationSec;
  if (p.durations?.roughcutSec !== undefined)
    return (
      clock(p.durations.roughcutSec) +
      (original !== undefined ? "（原片 " + clock(original) + "）" : "")
    );
  return original === undefined ? "—" : "原片 " + clock(original);
}
export function ago(ms: number) {
  const min = Math.max(0, Math.floor((Date.now() - ms) / 60000));
  return min < 1
    ? "刚刚"
    : min < 60
      ? min + " 分钟前"
      : min < 1440
        ? Math.floor(min / 60) + " 小时前"
        : Math.floor(min / 1440) + " 天前";
}
export function Projects({
  data,
  onNew,
}: {
  data: Snapshot;
  onNew: () => void;
}) {
  const [filter, F] = useState("全部");
  const [deliveredOpen, setDeliveredOpen] = useState(() => {
    try {
      return localStorage.getItem("projects-delivered-open") === "1";
    } catch {
      return false;
    }
  });
  const toggleDelivered = () => {
    setDeliveredOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("projects-delivered-open", next ? "1" : "0");
      } catch {}
      return next;
    });
  };
  const rows = data.projects
    .map((p) => {
      const task = data.tasks.find((t) => t.target.projectSlug === p.slug);
      const stage = p.stages.find((s) => s.status !== "done");
      return {
        p,
        task,
        status: !stage
          ? "已交付"
          : stage.status === "review"
            ? "等你确认"
            : "进行中",
        time: Math.max(data.projectTimes[p.slug] || 0, task?.mtime || 0),
      };
    })
    .sort(
      (a, b) =>
        Number(b.status === "等你确认") - Number(a.status === "等你确认") ||
        b.time - a.time,
    );
  const filtered = rows.filter((r) => filter === "全部" || filter === r.status);
  const activeRows = filtered.filter((r) => r.status !== "已交付");
  const doneRows = filtered.filter((r) => r.status === "已交付");
  const showDoneList = filter === "已交付" || deliveredOpen;
  const hasVisibleRows = activeRows.length > 0 || (doneRows.length > 0 && showDoneList);
  const renderRow = ({ p, status, task, time }: (typeof rows)[number]) => (
    <Link
      to={"/projects/" + enc(p.slug)}
      className={
        "overviewRow panel " + (status === "等你确认" ? "attention" : "")
      }
      key={p.slug}
    >
      <div>
        <b>{p.title}</b>
        <small>{durationText(p, data)}</small>
      </div>
      <div>
        <div className="progress">
          {stageGroups.map((grp) => (
            <i
              key={grp.name}
              className={groupStatus(p.stages, grp.idx)}
              title={grp.name}
            />
          ))}
        </div>
        <div className="summary">
          <b>{status}</b>{" "}
          {task
            ? task.status === "running"
              ? taskLabels[task.type] +
                " · " +
                stageNames[(task.target.stage || 1) - 1]
              : task.status === "pending"
                ? "等 AI 来做「" + stageNames[(task.target.stage || 1) - 1] + "」，跟 AI 说「处理任务」"
                : task.result?.summary || taskLabels[task.type]
            : "还没有任务"}{" "}
          <code>{task?.claimedBy || task?.assignee}</code>
          <small>{ago(time)}</small>
        </div>
      </div>
    </Link>
  );
  return (
    <main className="overview">
      <header>
        <h1>全部项目</h1>
        <small>
          {rows.length} 条视频 ·{" "}
          {rows.filter((r) => r.status === "等你确认").length} 条等你确认
        </small>
        <div className="filters">
          {["全部", "等你确认", "进行中", "已交付"].map((f) => (
            <button
              key={f}
              className={filter === f ? "active" : ""}
              onClick={() => F(f)}
            >
              {f} {rows.filter((r) => f === "全部" || r.status === f).length}
            </button>
          ))}
        </div>
      </header>
      <div className="overviewTable">
        {hasVisibleRows && (
          <div className="overviewLabels">
            <div />
            {stageGroups.map((grp) => grp.name).map((v, i) => (
              <small key={v}>
                {i + 1} {v}
              </small>
            ))}
          </div>
        )}
        {activeRows.map(renderRow)}
        {doneRows.length > 0 && filter !== "已交付" && (
          <button
            type="button"
            className="deliveredToggle panel"
            aria-expanded={deliveredOpen}
            onClick={toggleDelivered}
          >
            <span>
              {deliveredOpen ? "▾" : "▸"} 已交付项目（{doneRows.length}）
            </span>
            <small>{deliveredOpen ? "点击折叠" : "点击展开"}</small>
          </button>
        )}
        {showDoneList && doneRows.map(renderRow)}
      </div>
      {!rows.length ? (
        <div className="empty">
          暂无项目　<button onClick={onNew}>新建项目</button>
        </div>
      ) : (
        !filtered.length && <p>此状态暂无项目</p>
      )}
      {hasVisibleRows && (
        <div className="legend">
          {[
            ["已完成", "var(--green)"],
            ["进行中", "var(--text)"],
            ["等你确认", "#ffca40"],
            ["未开始", "var(--border2)"],
          ].map(([text, color]) => (
            <small key={text}>
              <i style={{ background: color }} />
              {text}
            </small>
          ))}
        </div>
      )}
      <Guides data={data} />
    </main>
  );
}
