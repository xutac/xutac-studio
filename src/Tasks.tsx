import React, { useContext } from "react";
import { type TaskDoc, type VoiceDoc } from "../shared/schema";
import { api, useAction } from "./workflow-ui";
export const Workspace = React.createContext("");
// 不复制交接语，提示用户在对话里说一句就行
export async function copyHandoff(_root?: string) {
  void _root;
  return "任务已建好，跟 AI 说「处理任务」就行";
}
export function TaskButton({
  type,
  target,
  children,
  disabled = false,
}: {
  type: TaskDoc["type"];
  target: TaskDoc["target"];
  children: React.ReactNode;
  disabled?: boolean;
}) {
  const root = useContext(Workspace);
  const { message, setMessage, busy, act } = useAction();
  return (
    <div className="dispatch">
      <div>
        <button
          className="primary"
          disabled={disabled || busy}
          onClick={() =>
            void act(async () => {
              await api("/tasks", { type, target });
              setMessage(await copyHandoff(root));
            })
          }
        >
          {children}
        </button>
      </div>
      {message && <small role="status">{message}</small>}
    </div>
  );
}
export function VoiceTasks({ v }: { v: VoiceDoc }) {
  return !v.srt ? (
    <TaskButton type="transcribe_voiceover" target={{ voiceoverId: v.id }}>
      让 AI 生成字幕
    </TaskButton>
  ) : null;
}
