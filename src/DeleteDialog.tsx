// 删除整个项目 / 导入的成品：先说清楚会删什么，再移到工作台回收站
import React, { useEffect, useState } from "react";
import type { Snapshot } from "../shared/schema";
import { api, enc, useAction } from "./workflow-ui";
import { platformName, useEpisodes } from "./Review";

type Plan = { title: string; size: number; hasFinal: boolean; covers: number; tasks: number; reason: string };
const mb = (n: number) => (n < 1048576 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + " MB");

export function DeleteDialog({
  data,
  source,
  id,
  close,
  done,
}: {
  data: Snapshot;
  source: "project" | "import";
  id: string;
  close: () => void;
  done?: () => void;
}) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const { message, busy, act, setMessage } = useAction();
  const e = useEpisodes(data).episodes.find((x) => x.d.source === source && x.d.id === id);
  const live = Object.keys(e?.items || {}).map((p) => platformName[p] || p);
  useEffect(() => {
    let alive = true;
    api("/deletion/" + source + "/" + enc(id))
      .then((r) => alive && setPlan(r))
      .catch((err) => alive && setMessage(err instanceof Error ? err.message : String(err)));
    return () => {
      alive = false;
    };
  }, [source, id]);
  const parts = plan
    ? [plan.hasFinal && "成片", plan.covers && plan.covers + " 张封面", plan.tasks && plan.tasks + " 条任务记录"].filter(Boolean)
    : [];
  return (
    <div
      className="veil"
      onKeyDown={(ev) => {
        if (ev.key === "Escape" && !busy) close();
      }}
    >
      <div className="dialog panel deleteDialog" role="alertdialog" aria-label="删除确认">
        <h2>{source === "project" ? "删除这个项目？" : "删除这条成品？"}</h2>
        {plan && (
          <>
            <p>
              <b>{plan.title}</b>
              <br />
              <span className="muted">
                {mb(plan.size)}
                {parts.length ? "，含" + parts.join("、") : ""}
              </span>
            </p>
            <ul>
              <li>先进工作台回收站，可以放回原处。</li>
              {source === "project" && <li>你自己的素材文件夹、素材库、风格库和音乐库都不动。</li>}
              {plan.hasFinal && <li>还想留着成片{plan.covers ? "和封面" : ""}的话，先在访达里拷一份出来。</li>}
              {live.length > 0 && (
                <li>
                  {live.join("、")}上还有这一期的数据。平台上的作品也删掉后，下次采集完，复盘里就不再显示。
                </li>
              )}
            </ul>
            {plan.reason && <p className="warnText">{plan.reason}</p>}
          </>
        )}
        <p role="alert">{message}</p>
        <div className="actions">
          {plan?.hasFinal && (
            <button
              className="left"
              disabled={busy}
              onClick={() => void act(() => api("/deliveries/" + source + "/" + enc(id) + "/reveal", {}))}
            >
              在访达中显示成片
            </button>
          )}
          <button autoFocus disabled={busy} onClick={close}>
            取消
          </button>
          <button
            className="danger"
            disabled={busy || !plan || !!plan.reason}
            onClick={() =>
              void act(async () => {
                await api((source === "project" ? "/projects/" : "/deliveries/import/") + enc(id), undefined, "DELETE");
                close();
                done?.();
              })
            }
          >
            移到回收站
          </button>
        </div>
      </div>
    </div>
  );
}
