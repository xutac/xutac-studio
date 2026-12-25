import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import express from "express";
import { z } from "zod";
import {
  Target,
  TaskType,
  filename,
  Reference,
  type TaskDoc,
} from "../shared/schema";
import { readProject, readReference, readTask, readVoice } from "./catalog";
import { commit, makeId, unique } from "./workflow";
import { json, safe, trash, writeJson, readAsset, refRoot } from "./storage";
import { readTrack } from "./extras";

const Assignee = z.string().trim().min(1).max(80);
function newTask(
  type: z.infer<typeof TaskType>,
  target: z.infer<typeof Target>,
  assignee?: string,
) {
  const createdAt = new Date().toISOString(),
    stamp = createdAt.slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  return {
    id: unique("tasks", stamp + "-" + type, ".json"),
    type,
    status: "pending",
    target,
    assignee,
    createdAt,
  };
}
const taskPath = (id: string) => safe("tasks", filename.parse(id) + ".json");
const refDir = (id: string) => safe(refRoot(id));
const mediaExt = /\.(mp4|mov|m4v|webm|jpe?g|png|webp)$/i;
const pretty = (v: unknown) => JSON.stringify(v, null, 2);
function statusUpdate(t: TaskDoc, patch: Record<string, unknown>) {
  const raw = json(taskPath(t.id));
  writeJson(taskPath(t.id), { ...raw, ...patch });
}
function uploads(tokens: string[]) {
  if (new Set(tokens).size !== tokens.length) throw Error("重复附件");
  return tokens.map((token) => {
    const dir = safe(".cache", "reference-" + token),
      name = filename.parse(fs.readdirSync(dir)[0]);
    if (!mediaExt.test(name)) throw Error("素材格式错误");
    return { dir, name };
  });
}
function copyAttachments(
  dir: string,
  attachments: ReturnType<typeof uploads>,
  media: string[],
) {
  for (const f of attachments) {
    const ext = path.extname(f.name),
      name = unique(safe(dir, "media"), path.basename(f.name, ext), ext) + ext;
    fs.copyFileSync(
      safe(f.dir, f.name),
      safe(dir, "media", name),
      fs.constants.COPYFILE_EXCL,
    );
    media.push(name);
  }
}
export function collaborationRoutes() {
  const r = express.Router(),
    body = express.json();
  r.post("/tasks", body, (req, res) => {
    const { type, target, assignee } = z
      .object({ type: TaskType, target: Target, assignee: Assignee.optional() })
      .parse(req.body);
    if (type === "run_stage") {
      const p = readProject(filename.parse(target.projectSlug));
      if (!target.stage || p.stages[target.stage - 1].status === "done")
        throw Error("请选择未完成的环节");
    }
    if (type === "tag_assets") {
      if (!target.assetKind || !target.assetIds?.length)
        throw Error("没有待标注素材");
      for (const id of target.assetIds) readAsset(target.assetKind, id);
    }
    if (type === "tag_music") {
      if (!target.musicIds?.length) throw Error("没有待标注的音乐");
      for (const id of target.musicIds) readTrack(id);
    }
    if (type === "transcribe_voiceover" || type === "match_voiceover") {
      const v = readVoice(filename.parse(target.voiceoverId));
      if (type === "transcribe_voiceover" && v.srt)
        throw Error("此口播已有字幕");
      if (type === "match_voiceover" && (!v.srt || !v.scriptId))
        throw Error("比对需要脚本和字幕");
    }
    const changes = new Map<string, string>();
    if (type === "analyze_reference") {
      const ref = readReference(filename.parse(target.referenceId));
      if (!ref.media.length) throw Error("缺录屏，无法拆解");
      changes.set(
        safe(refDir(ref.id), "meta.json"),
        pretty({ ...json(refDir(ref.id), "meta.json"), status: "queued" }),
      );
    }
    const t = newTask(type, target, assignee);
    changes.set(taskPath(t.id), pretty(t));
    commit(changes);
    res.json(t);
  });
  r.post("/tasks/:id/claim", body, (req, res) => {
    const t = readTask(req.params.id),
      agent = Assignee.parse(req.body.agent);
    if (t.status !== "pending" || (t.assignee && t.assignee !== agent)) {
      res.status(409).json({ error: "任务不可认领" });
      return;
    }
    statusUpdate(t, {
      status: "running",
      claimedBy: agent,
      claimedAt: new Date().toISOString(),
    });
    res.json({ id: t.id });
  });
  r.post("/tasks/:id/reset", body, (req, res) => {
    const t = readTask(req.params.id);
    if (
      t.status !== "running" ||
      Date.now() - Math.max(t.mtime, Date.parse(t.claimedAt || "") || 0) <
        7200000
    )
      throw Error("仅可重置超过两小时无更新的进行中任务");
    statusUpdate(t, {
      status: "pending",
      claimedBy: undefined,
      claimedAt: undefined,
    });
    res.json({ ok: true });
  });
  r.delete("/tasks/:id", (req, res) => {
    const t = readTask(req.params.id);
    if (t.status !== "pending") throw Error("仅可删除待领任务");
    trash(taskPath(t.id));
    res.json({ ok: true });
  });
  r.post("/ref-uploads", async (req, res) => {
    const name = filename.parse(req.query.name);
    if (!mediaExt.test(name)) throw Error("请选择截图或录屏");
    const token = randomUUID(),
      dir = safe(".cache", "reference-" + token);
    fs.mkdirSync(dir);
    try {
      await pipeline(
        req,
        fs.createWriteStream(safe(dir, name), { flags: "wx" }),
      );
      res.json({ token });
    } catch (e) {
      trash(dir);
      throw e;
    }
  });
  r.post("/references", body, (req, res) => {
    const input = z
      .object({
        url: Reference.shape.url,
        title: z.string().trim().max(200).optional(),
        note: z.string().max(10000).optional(),
        creator: z.string().trim().max(100).optional(),
        tokens: z.array(z.uuid()),
        assignee: Assignee.optional(),
      })
      .parse(req.body);
    if (!input.url && !input.tokens.length) throw Error("请提供链接或自录素材");

    const attachments = uploads(input.tokens);
    const host = input.url ? new URL(input.url).hostname : "";
    const platform = /(^|\.)(bilibili\.com|b23\.tv)$/.test(host)
      ? "B站"
      : /(^|\.)(douyin\.com|iesdouyin\.com)$/.test(host)
        ? "抖音"
        : /(^|\.)(xiaohongshu\.com|xhslink\.com)$/.test(host)
          ? "小红书"
          : "其他";
    const title = input.title || attachments[0]?.name || input.url!,
      // 新收录的视频先进待审核区 inbox/，审核通过才搬进 library/
      id = makeId(["inbox/references", "library/references"], title),
      dir = safe("inbox/references", id);
    fs.mkdirSync(dir);
    const media: string[] = [];
    try {
      fs.mkdirSync(safe(dir, "media"));
      copyAttachments(dir, attachments, media);
      const ref = {
        id,
        title,
        platform,
        creator: input.creator,
        url: input.url,
        note: input.note,
        media,
        status: media.length ? "queued" : "link-only",
        createdAt: new Date().toISOString(),
      };
      const changes = new Map([[safe(dir, "meta.json"), pretty(ref)]]);
      if (media.length) {
        const t = newTask(
          "analyze_reference",
          { referenceId: id },
          input.assignee,
        );
        changes.set(taskPath(t.id), pretty(t));
      }
      commit(changes);
    } catch (e) {
      trash(dir);
      throw e;
    }
    for (const f of attachments) trash(f.dir);
    res.json({ id });
  });
  r.post("/references/:id/attachments", body, (req, res) => {
    const ref = readReference(req.params.id),
      dir = refDir(ref.id);
    if (ref.media.length) throw Error("此参考已有素材，请刷新");
    const tokens = z.array(z.uuid()).min(1).parse(req.body.tokens),
      attachments = uploads(tokens),
      media: string[] = [];
    const t = newTask(
      "analyze_reference",
      { referenceId: ref.id },
      Assignee.optional().parse(req.body.assignee),
    );
    fs.mkdirSync(safe(dir, "media"), { recursive: true });
    try {
      copyAttachments(dir, attachments, media);
      commit(
        new Map([
          [
            safe(dir, "meta.json"),
            pretty({ ...json(dir, "meta.json"), media, status: "queued" }),
          ],
          [taskPath(t.id), pretty(t)],
        ]),
      );
    } catch (e) {
      for (const f of media) trash(safe(dir, "media", f));
      throw e;
    }
    for (const f of attachments) trash(f.dir);
    res.json({ id: ref.id });
  });
  r.post("/references/:id/creator", body, (req, res) => {
    const file = safe(refDir(req.params.id), "meta.json");
    writeJson(file, {
      ...json(file),
      creator: z.string().trim().max(100).parse(req.body.creator),
    });
    res.json({ ok: true });
  });
  r.post("/references/:id/template", body, (req, res) => {
    const ref = readReference(req.params.id);
    if (!ref.analysis) throw Error("尚无拆解结果");
    writeJson(safe(refDir(ref.id), "template.json"), {
      beats: ref.analysis.beats,
      moves: ref.analysis.moves.filter(
        (m) => m.kind === "节奏" || m.at === "全片",
      ),
    });
    res.json({ ok: true });
  });
  r.post("/references/:id/moves/:move", body, (req, res) => {
    const ref = readReference(req.params.id),
      move = ref.analysis?.moves.find((m) => m.id === req.params.move);
    if (!move) throw Error("找不到手法");
    if (req.body.projectSlug) {
      const p = readProject(filename.parse(req.body.projectSlug));
      const moves = z
        .array(z.object({ referenceId: filename, moveId: filename }))
        .parse(p.sources.moves ?? []);
      if (!moves.some((m) => m.referenceId === ref.id && m.moveId === move.id))
        moves.push({ referenceId: ref.id, moveId: move.id });
      p.sources.moves = moves;
      if (!p.sources.referenceIds.includes(ref.id))
        p.sources.referenceIds.push(ref.id);
      writeJson(safe("projects", p.slug, "project.json"), p);
    } else {
      const file = safe(refDir(ref.id), "analysis.json"),
        raw = json(file);
      const m = raw.moves.find((v: { id: string }) => v.id === move.id);
      m.saved = z.boolean().parse(req.body.saved);
      writeJson(file, raw);
    }
    res.json({ ok: true });
  });
  return r;
}
