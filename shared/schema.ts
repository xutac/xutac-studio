import { z } from "zod";

export const kinds = ["a-roll", "b-roll"] as const;
export const types = ["口播", "录屏", "截图", "空镜", "图片", "动效"] as const;
export const Kind = z.enum(kinds);
export type Kind = z.infer<typeof Kind>;
export const filename = z
  .string()
  .min(1)
  .max(255)
  .refine((s) => !/[\/\\\x00-\x1f]/.test(s) && s !== "." && s !== "..");
export const Asset = z.object({
  id: filename,
  kind: Kind,
  type: z.enum(types),
  file: filename,
  proxy: filename.optional(),
  thumb: filename.optional(),
  durationSec: z.number().nonnegative().optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  fps: z.number().positive().optional(),
  tags: z.array(z.string()),
  aiDescription: z.string().optional(),
  usedIn: z.array(z.string()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Asset = z.infer<typeof Asset>;
export interface Job {
  id: string;
  kind: Kind;
  name: string;
  status: "queued" | "working" | "done" | "failed";
  error?: string;
}
export interface Snapshot {
  assets: Asset[];
  jobs: Job[];
  workspace: string;
  warnings: string[];
}

export const stageDirs = [
  "01-roughcut",
  "02-storyboard",
  "03-preview", // 原 03-keyframes
  "04-build",
  "05-audio",
  "06-qa",
  "07-deliver",
] as const;
export const stageNames = [
  "粗剪",
  "素材校验 · 分镜",
  "预览样片",
  "字幕 · B-roll · 动效",
  "声音",
  "预览 · QA",
  "交付",
];
export const checks = [
  "风格与配色",
  "字体与字号",
  "字幕位置",
  "人像小窗不挡重点",
  "录屏聚焦与裁切",
  "动效不抢口播",
];
export const ScriptFront = z
  .object({
    id: filename,
    title: z.string(),
    version: z.number().int().positive(),
    status: z.enum(["草稿", "定稿"]),
    voiceoverId: filename.optional(),
    projectSlug: filename.optional(),
    updatedAt: z.string(),
  })
  .passthrough();
export type ScriptDoc = z.infer<typeof ScriptFront> & { body: string };
export const Voice = z.object({
  id: filename,
  title: z.string(),
  file: filename,
  srt: filename.optional(),
  srtSource: z.enum(["imported", "ai"]).optional(),
  words: filename.optional(),
  scriptId: filename.optional(),
  durationSec: z.number().optional(),
  matchRate: z.number().optional(),
  fileRemoved: z.boolean().optional(), // 交付后工作台里的原片副本已删（用户自己留着原件）
  mismatches: z
    .array(z.object({ srtIndex: z.number(), note: z.string() }))
    .optional(),
  createdAt: z.string(),
});
export type VoiceDoc = z.infer<typeof Voice> & {
  cues: { number: number; time: string; text: string }[];
};
const Stage = z
  .object({
    n: z.number().int().min(1).max(7),
    status: z.enum(["todo", "doing", "review", "done"]),
    files: z.array(z.string()),
    userFiles: z.array(z.string()).optional(),
    note: z.string().optional(),
    qaRound: z.number().optional(),
  })
  .passthrough();
export const Project = z
  .object({
    slug: filename,
    title: z.string(),
    createdAt: z.string(),
    folder: z.string().optional(), // 这期的素材文件夹（用户自己的，绝对路径，工作台只读）
    durations: z
      .object({
        sourceSec: z.number().optional(),
        roughcutSec: z.number().optional(),
      })
      .optional(),
    format: z.object({
      width: z.literal(1920),
      height: z.literal(1080),
      fps: z.literal(30),
    }),
    sources: z
      .object({
        scriptId: filename.optional(),
        voiceoverId: filename.optional(),
        styleId: filename.optional(), // 风格库
        original: z.string().optional(), // 相对 folder：原片
        firstSrt: z.string().optional(), // 相对 folder：第一版 SRT
        script: z.string().optional(), // 相对 folder：脚本文件或文件夹
        background: filename.optional(), // 默认素材：背景（library/presets/<id>）
        pip: filename.optional(), // 默认素材：人像小窗模版
        styleAuto: z.boolean().optional(), // 风格让 AI 根据脚本推荐
        opening: z.string().max(40).optional(), // 精剪对思路时选定的开场方案（先给结果 / 先抛问题…）
        brollIds: z.array(filename),
        referenceIds: z.array(filename),
      })
      .passthrough(),
    stages: z
      .array(Stage)
      .length(7)
      .refine((s) => s.every((v, i) => v.n === i + 1)),
  })
  .passthrough();
export type ProjectDoc = z.infer<typeof Project>;
export const QaDecision = z.object({
  decision: z.enum(["accept", "reject"]).optional(),
  comment: z.string().max(1000).optional(),
});
export type QaDecision = z.infer<typeof QaDecision>;
export const QaDecisions = z.record(z.string(), QaDecision);
export type QaDecisions = z.infer<typeof QaDecisions>;
export interface ProjectView {
  rough?: {
    files: string[];
    video: boolean;
    cuts: z.infer<typeof Cuts>;
    uncertain: string;
    srtCount?: number;
    approved: boolean; // 用户已确认删减清单
  };
  frames: string[]; // 03-preview 里的样片（mp4）和图片
  storyboard?: string; // 02-storyboard/storyboard.md
  qaReport?: string; // 06-qa/qa-report.md
  qaDecisions?: QaDecisions; // 06-qa/qa-decisions.json（每条质检问题的同意/不同意与想法）
  qa: string[];
  qaVideos: string[]; // 06-qa 里的整片预览
  deliver: string[];
  checked: string[];
  authors: Record<string, string>;
  versions?: Record<string, number>; // 环节目录里媒体文件的修改时间，前端拼进地址防缓存
}
export interface Snapshot {
  scripts: ScriptDoc[];
  voiceovers: VoiceDoc[];
  projects: ProjectDoc[];
  referenceCount: number;
  queue: { pending: number; running: number };
}

export const Cuts = z.array(
  z.object({
    srcStart: z.number().nonnegative(),
    srcEnd: z.number().nonnegative(),
    reason: z.enum(["口误", "停顿", "气口", "重复", "重录", "其他"]),
    note: z.string().optional(),
    skip: z.boolean().optional(), // 用户取消勾选 = 保留不删
  }),
);

export const taskLabels = {
  analyze_reference: "拆解参考",
  tag_assets: "素材打标签",
  tag_music: "音乐打标签",
  match_voiceover: "核对口播与脚本",
  transcribe_voiceover: "生成字幕",
  run_stage: "执行环节",
};
export const TaskType = z.enum([
  "analyze_reference",
  "tag_assets",
  "tag_music",
  "match_voiceover",
  "transcribe_voiceover",
  "run_stage",
]);
export const Target = z.object({
  referenceId: filename.optional(),
  assetIds: z.array(filename).optional(),
  assetKind: Kind.optional(),
  musicIds: z.array(filename).optional(),
  voiceoverId: filename.optional(),
  projectSlug: filename.optional(),
  stage: z.number().int().min(1).max(7).optional(),
});
export const Task = z
  .object({
    id: filename,
    type: TaskType,
    status: z.enum(["pending", "running", "done", "failed"]),
    target: Target,
    assignee: z.string().optional(),
    claimedBy: z.string().optional(),
    claimedAt: z.string().optional(),
    createdAt: z.string(),
    note: z.string().optional(),
    result: z
      .object({ summary: z.string(), files: z.array(z.string()) })
      .optional(),
    error: z.string().optional(),
  })
  .passthrough();
export type TaskDoc = z.infer<typeof Task> & { mtime: number };
export const Reference = z.object({
  id: filename,
  platform: z.enum(["抖音", "B站", "小红书", "其他"]),
  title: z.string(),
  creator: z.string().optional(),
  url: z.url({ protocol: /^https?$/ }).optional(),
  note: z.string().optional(),
  media: z.array(filename),
  status: z.enum(["link-only", "queued", "analyzing", "done"]),
  hidden: z.boolean().optional(), // 从「分析视频」列表移除（视频文件已删，风格和手法保留）
  createdAt: z.string(),
});
export const Move = z.object({
  id: filename,
  kind: z.enum(["B-roll", "动效", "字卡", "字幕", "节奏", "转场", "音效"]),
  at: z.string(),
  name: z.string(),
  desc: z.string(),
  how: z.string(),
  saved: z.boolean().optional(),
  shot: filename.optional(), // 示意截图：library/references/<id>/shots/<shot>
  scene: z.string().max(200).optional(), // 适用场景：一句话写什么时候用
  styleId: filename.optional(), // 属于哪个风格
  // 这个手法配的音效：什么音效、对着哪个动作响、听起来什么样
  sfx: z
    .array(z.object({ name: z.string().max(40), when: z.string().max(200).optional(), desc: z.string().max(300).optional() }))
    .max(12)
    .optional(),
  status: z.enum(["pending", "approved"]).optional(), // 待审核 / 已入库（旧数据没写 = 已入库）
});
const interval = z.object({
  start: z.number().nonnegative(),
  end: z.number().nonnegative(),
  desc: z.string(),
});
export const Analysis = z.object({
  analyzedDurationSec: z.number().positive(),
  ratio: z.object({
    aroll: z.number().min(0).max(1),
    broll: z.number().min(0).max(1),
    motion: z.number().min(0).max(1),
  }),
  segments: z.array(
    interval.extend({ kind: z.enum(["a-roll", "b-roll", "motion"]) }),
  ),
  beats: z.array(interval.extend({ name: z.string() })),
  moves: z.array(Move),
  // 画面风格：可一键「存为风格」
  style: z
    .object({
      colors: z.array(z.string()).default([]),
      font: z.string().optional(),
      subtitle: z.string().optional(),
      layout: z.string().optional(),
      motion: z.string().optional(),
      notes: z.string().optional(),
    })
    .optional(),
});
export type RefDoc = z.infer<typeof Reference> & {
  analysis?: z.infer<typeof Analysis>;
  hasTemplate: boolean;
};
export interface Snapshot {
  references: RefDoc[];
  tasks: TaskDoc[];
  projectTimes: Record<string, number>;
}

// 音乐库：library/music/<id>/meta.json
export const trackTypes = ["BGM", "音效"] as const;
export const licenses = ["未确认", "可商用", "仅非商用", "平台曲库"] as const;
export const tempos = ["慢", "中", "快"] as const;
export const audioExt = /\.(mp3|wav|m4a|aac|flac|aiff?)$/i;
export const Track = z
  .object({
    id: filename,
    type: z.enum(trackTypes),
    title: z.string(),
    file: filename,
    wave: filename.optional(),
    durationSec: z.number().nonnegative().optional(),
    tempo: z.enum(tempos).optional(),
    bpm: z.number().positive().optional(),
    tags: z.array(z.string()),
    aiDescription: z.string().optional(),
    license: z.enum(licenses).optional(), // 旧数据可能有；界面已不再使用
    source: z.string().optional(),
    licenseNote: z.string().optional(),
    usedIn: z.array(z.string()),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .passthrough();
export type TrackDoc = z.infer<typeof Track>;

// 成品：deliveries/<id>/meta.json（外部导入）+ projects/<slug>/07-deliver/publish.json
export const Publish = z.object({
  platform: z.string().trim().min(1).max(40),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  url: z.url({ protocol: /^https?$/ }).optional(),
});
export const PublishInfo = z
  .object({
    publishes: z.array(Publish).default([]),
    note: z.string().max(2000).optional(),
  })
  .passthrough();
export const Delivery = PublishInfo.extend({
  id: filename,
  title: z.string(),
  file: filename,
  thumb: filename.optional(),
  durationSec: z.number().nonnegative().optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  createdAt: z.string(),
});
export interface DeliveryDoc {
  source: "project" | "import";
  id: string; // 项目 slug 或 deliveries/<id>
  title: string;
  file: string; // 相对工作区的路径
  thumb?: boolean;
  durationSec?: number;
  date: string;
  publishes: z.infer<typeof Publish>[];
  note?: string;
}
// 用户自己的文档：guides/*.md。第一次启动从模板复制，之后程序不再改动
export const guideFiles = {
  flow: "剪辑流程.md",
  prompt: "精剪提示词.md",
  mine: "我的要求.md",
  survey: "剪辑设定问卷.md",
  collect: "数据采集提示词.md",
} as const;
// AI 按问卷生成的 guides/设定.json：分工建议显示在界面上，也写进自动建的任务
export const Setup = z.object({
  done: z.boolean().default(false),
  roles: z
    .object({
      roughcut: z.string().trim().max(40).default(""),
      finecut: z.string().trim().max(40).default(""),
      qa: z.string().trim().max(40).default(""),
      deliver: z.string().trim().max(40).default(""),
    })
    .default({ roughcut: "", finecut: "", qa: "", deliver: "" }),
});
export type SetupDoc = z.infer<typeof Setup>;
export type Role = keyof SetupDoc["roles"];
export type GuideKey = keyof typeof guideFiles;
export interface Snapshot {
  guides: Record<GuideKey, string>;
  setup: SetupDoc;
  tracks: TrackDoc[];
  deliveries: DeliveryDoc[];
}


// 风格（在风格库里管理，原名灵感参考）：library/styles/<id>/meta.json + style.md
export const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
export const Style = z
  .object({
    id: filename,
    name: z.string().trim().min(1).max(100),
    colors: z.array(hexColor).max(12).default([]),
    summary: z.string().max(300).optional(),
    referenceIds: z.array(filename).default([]),
    status: z.enum(["pending", "approved"]).optional(), // 待审核 / 已入库
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .passthrough();
export type StyleDoc = z.infer<typeof Style> & {
  body: string;
  usedIn: string[];
  shots: string[]; // library/styles/<id>/shots/ 里的截图
};
export interface Snapshot {
  styles: StyleDoc[];
}

// 界面上只显示 3 个环节：粗剪 / 精剪 / 交付。磁盘上仍是 01–07 七个目录，project.json 仍存 7 个 stages。
export const stageGroups = [
  {
    name: "粗剪",
    idx: [0],
    tip: "列删减清单 → 你勾选 → 剪 → 导入最终 SRT",
    roles: ["roughcut"],
  },
  {
    name: "精剪",
    idx: [1, 2, 3, 4, 5],
    tip: "分镜 → 样片（等你看）→ 制作 → 声音 → 质检",
    roles: ["finecut", "qa"],
  },
  {
    name: "交付",
    idx: [6],
    tip: "高清成片，封面按你的要求",
    roles: ["deliver"],
  },
] as const;
export const fineSteps = ["分镜", "样片", "制作", "声音", "质检"];
type St = "todo" | "doing" | "review" | "done";
export function groupStatus(stages: { status: St }[], idx: readonly number[]): St {
  const list = idx.map((i) => stages[i].status);
  if (list.every((v) => v === "done")) return "done";
  if (list.includes("review")) return "review";
  if (list.some((v) => v === "doing" || v === "done")) return "doing";
  return "todo";
}
export interface FolderScan {
  folder: string;
  videos: string[];
  srts: string[];
  scripts: string[];
  dirs: string[];
  original?: string;
  firstSrt?: string;
  script?: string;
}

// 默认素材：library/presets/<id>/meta.json（背景、人像小窗模版），每期不用再上传
export const presetKinds = ["背景", "人像小窗"] as const;
export const Preset = z
  .object({
    id: filename,
    kind: z.enum(presetKinds),
    name: z.string().trim().min(1).max(100),
    file: filename.optional(), // 背景图/视频本身
    preview: filename.optional(), // 预览图
    detail: filename.optional(), // 局部特写（小窗）
    note: z.string().max(4000).optional(), // 参数说明（主要给 AI 看）
    isDefault: z.boolean().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .passthrough();
export type PresetDoc = z.infer<typeof Preset>;
export interface Snapshot {
  presets: PresetDoc[];
}

// AI 产品 logo 库：library/logos/<id>.png + logos.json（用户提供的官方 logo，剪辑里提到产品就用它）
export const LogoEntry = z
  .object({
    id: filename,
    name: z.string().trim().min(1).max(100),
    file: filename,
    aliases: z.array(z.string().max(100)).optional(),
  })
  .passthrough();
export type LogoDoc = z.infer<typeof LogoEntry>;
export interface Snapshot {
  logos: LogoDoc[];
}

// 回收站（工作台自己的 .trash/，占硬盘）
export interface Snapshot {
  trash: { bytes: number; count: number };
}

// 中控 / 复盘：采集数据的 AI 每天写进 stats/<平台>/<日期>.json 的作品数据
export interface StatItem {
  id: string;
  url?: string | null;
  title?: string | null;
  publishedAt?: string | null;
  durationSec?: number | null;
  exposures?: number | null;
  plays?: number | null;
  likes?: number | null;
  comments?: number | null;
  shares?: number | null;
  favorites?: number | null;
  completionRate?: number | null; // %，12.3 表示 12.3%
  bounce2s?: number | null;
  finish5s?: number | null;
  coverCtr?: number | null;
  avgPlayRatio?: number | null;
  avgPlaySec?: number | null;
  newFollowers?: number | null;
  missing?: Record<string, string>;
  collectedAt: string;
  date: string; // 采到这条的每日文件日期
  series?: { date: string; plays: number }[];
  stale?: boolean; // 最近一次成功采集里没有它
  deleted?: boolean; // 作品已从平台删除（数据只留涨粉）
}
export interface StatsDoc {
  platforms: Record<
    string,
    {
      account?: string;
      last?: { date: string; collectedAt: string; status: string; error?: string };
      followers: { date: string; n: number }[];
      items: StatItem[];
    }
  >;
  settings: { goalDays: number; keepDays: 30 | 60 | 90 };
  handoffs: Record<string, string>; // 项目 slug → 交接记录最后一行
  warnings: string[];
}
export interface Snapshot {
  stats: StatsDoc;
}
// 检查更新（server/update.ts）
export type UpdateInfo = {
  version: string;
  latest?: string; // 有新版时才有
  notes: { version: string; items: string[] }[];
  blocked: string; // 不能自动更新的原因
  checkedAt: number;
  checkError: string;
  step: string; // 正在更新时做到哪一步
  failed: string; // 上次更新失败的原因
};
