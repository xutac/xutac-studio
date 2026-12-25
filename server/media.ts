import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Asset, Job } from "../shared/schema";
import { safe } from "./storage";
const run = promisify(execFile);
export const supported = /\.(mov|mp4|png|jpe?g)$/i;
export function sourceName(name: string) {
  return /^(proxy\.mp4|thumb\.jpg)$/i.test(name) ? "source-" + name : name;
}
export async function convert(job: Job) {
  const dir = safe(".cache", job.id);
  const file = sourceName(job.name);
  const src = safe(".cache", job.id, file);
  const video = /\.(mov|mp4)$/i.test(file);
  const format = video
    ? "mov"
    : /\.png$/i.test(file)
      ? "png_pipe"
      : "jpeg_pipe";
  const input = ["-protocol_whitelist", "file,pipe", "-f", format, "-i", src];
  const { stdout } = await run("ffprobe", [
    "-v",
    "error",
    ...input,
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height,avg_frame_rate:format=duration",
    "-of",
    "json",
  ]);
  const data = JSON.parse(stdout);
  const stream = data.streams?.[0];
  if (!stream?.width) throw Error("文件缺少可读画面");
  const encode = (args: string[], name: string) =>
    run("ffmpeg", [
      "-nostdin",
      "-loglevel",
      "error",
      ...input,
      ...args,
      safe(".cache", job.id, name),
    ]);
  await encode(
    [
      "-map",
      "0:v:0",
      "-frames:v",
      "1",
      "-vf",
      "scale=480:270:force_original_aspect_ratio=decrease",
      "-q:v",
      "3",
      "-update",
      "1",
    ],
    "thumb.jpg",
  );
  if (video)
    await encode(
      [
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-vf",
        "scale=1920:1080:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "24",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
      ],
      "proxy.mp4",
    );
  const now = new Date();
  const day = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
  ].join("");
  const base =
    day +
    "-" +
    Array.from(path.parse(job.name).name.replace(/[^\p{L}\p{N}_-]+/gu, "-"))
      .slice(0, 48)
      .join("");
  let id = base,
    suffix = 2;
  while (fs.existsSync(safe("library", job.kind, id)))
    id = base + "-" + suffix++;
  const [n, d] = String(stream.avg_frame_rate).split("/").map(Number);
  const asset: Asset = {
    id,
    kind: job.kind,
    file,
    type: video
      ? job.kind === "a-roll"
        ? "口播"
        : "空镜"
      : /截[屏图]/.test(file)
        ? "截图"
        : "图片",
    width: stream.width,
    height: stream.height,
    thumb: "thumb.jpg",
    ...(video
      ? {
          durationSec: Number(data.format.duration) || 0,
          fps: n / d || undefined,
          proxy: "proxy.mp4",
        }
      : {}),
    tags: [],
    usedIn: [],
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  fs.writeFileSync(
    safe(".cache", job.id, "meta.json"),
    JSON.stringify(asset, null, 2),
    { flag: "wx" },
  );
  fs.renameSync(dir, safe("library", job.kind, id));
}
