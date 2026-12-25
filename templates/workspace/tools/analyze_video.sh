#!/bin/zsh
# 视频分析脚本：本地 ffmpeg + faster-whisper，不联网。
# 用法：tools/analyze_video.sh <视频> <输出目录>
#
# 输出（AI 先看这些，再决定截哪几帧）：
#   info.txt        时长、分辨率、帧率
#   cuts.txt        镜头切点（秒），画面突变的位置
#   sheet_XX.jpg    联系表：每 2 秒一帧拼成 5×4 的大图，每格左上角印着时间。看几张大图就能看完整条视频，比逐帧看省很多
#   transcript.txt  语音转文字，每句带时间（[分:秒] 文字），用来判断结构（开场、步骤、结论）
#   colors.txt      全片主色（#RRGGBB，按出现多少排序）
#   palette.png     主色色板
# 需要高清截图时：ffmpeg -ss <秒> -i <视频> -frames:v 1 -vf "scale='min(1280,iw)':-2" -q:v 4 <文件.jpg>

set -e
setopt NULL_GLOB
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
IN="$1"; OUT="$2"
[ -f "$IN" ] && [ -n "$OUT" ] || { echo "用法：analyze_video.sh <视频> <输出目录>"; exit 1; }
mkdir -p "$OUT"
FONT=/System/Library/Fonts/Helvetica.ttc
PY="${WORKBENCH_ASR_PYTHON:-$HOME/.local/share/jianji-asr/bin/python}"  # 装了 faster-whisper 的 Python，没有就跳过语音转文字

# 1. 基本信息
ffprobe -v error -select_streams v:0 -show_entries stream=width,height,r_frame_rate -show_entries format=duration \
  -of default=nw=1 "$IN" > "$OUT/info.txt"
echo "基本信息：$(tr '\n' ' ' < "$OUT/info.txt")"

# 2. 镜头切点
ffmpeg -v info -nostdin -i "$IN" -an -vf "scale=320:-2,select='gt(scene,0.18)',showinfo" -f null - 2>&1 \
  | grep -o 'pts_time:[0-9.]*' | cut -d: -f2 | awk '{printf "%.1f\n", $1}' > "$OUT/cuts.txt" || true
echo "镜头切点：$(wc -l < "$OUT/cuts.txt" | tr -d ' ') 个"

# 3. 联系表：每 2 秒一帧，5×4 一张，带时间
rm -f "$OUT"/sheet_*.jpg
STAMP=""
if ffmpeg -hide_banner -filters 2>/dev/null | grep -w drawtext >/dev/null; then
  STAMP="drawtext=fontfile=${FONT}:text='%{pts\:hms}':x=6:y=6:fontsize=20:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=4,"
else
  echo "这个 ffmpeg 没有 drawtext，联系表不印时间：从左到右、从上到下每格 2 秒，每张 40 秒"
fi
ffmpeg -v error -nostdin -i "$IN" -an \
  -vf "fps=1/2,scale=384:-2,${STAMP}tile=5x4:padding=4:color=black" \
  -q:v 4 "$OUT/sheet_%02d.jpg"
SHEETS=("$OUT"/sheet_*.jpg); echo "联系表：${#SHEETS} 张"

# 4. 主色
ffmpeg -v error -nostdin -y -i "$IN" -an -vf "fps=1/2,scale=160:-2,palettegen=max_colors=8:stats_mode=full:reserve_transparent=0" "$OUT/palette.png"
ffmpeg -v error -nostdin -i "$OUT/palette.png" -f rawvideo -pix_fmt rgb24 - \
  | xxd -p -c 3 | tr 'a-f' 'A-F' | awk '!seen[$0]++ && n++ < 8 { print "#" $0 }' > "$OUT/colors.txt"
echo "主色：$(tr '\n' ' ' < "$OUT/colors.txt")"

# 5. 语音转文字（没有音轨、没装 faster-whisper 就跳过）
if [ ! -x "$PY" ]; then
  echo "没装 faster-whisper，跳过语音转文字（安装方法见程序仓库 INSTALL.md）"
elif ffprobe -v error -select_streams a -show_entries stream=index -of csv=p=0 "$IN" | grep -q .; then
  ffmpeg -v error -nostdin -y -i "$IN" -vn -ac 1 -ar 16000 "$OUT/audio.wav"
  "$PY" - "$OUT/audio.wav" "$OUT/transcript.txt" <<'PYEOF'
import sys
from faster_whisper import WhisperModel
model = WhisperModel("small", device="cpu", compute_type="int8")
segments, _ = model.transcribe(sys.argv[1], language="zh", vad_filter=True)
with open(sys.argv[2], "w", encoding="utf-8") as f:
    for s in segments:
        f.write(f"[{int(s.start)//60:02d}:{int(s.start)%60:02d}] {s.text.strip()}\n")
PYEOF
  rm -f "$OUT/audio.wav"
  echo "语音转文字：$(wc -l < "$OUT/transcript.txt" | tr -d ' ') 句"
else
  echo "没有音轨，跳过语音转文字"
fi
echo "完成：$OUT"
