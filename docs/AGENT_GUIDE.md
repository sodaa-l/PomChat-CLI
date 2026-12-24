# pomchat-cli Agent 指南

面向需要独立出片的 AI agent 的浓缩操作手册。完整命令与行为见 [`../README.md`](../README.md)，契约细节见
[`decisions/07-agent-cli-schema.md`](decisions/07-agent-cli-schema.md)、
[`decisions/09-subtitle-import.md`](decisions/09-subtitle-import.md)，架构与坑见 [`DEVELOPMENT.md`](DEVELOPMENT.md)。

## 1. 固定工作流

```text
schema → 写/改 .pomchat → validate --json（修到 valid:true）→ info --json → still --frame 抽帧 → render --json
```

所有命令都加 `--json`（可放在子命令前或后）：stdout 只有一个 JSON 对象；退出码 0 成功、1 运行/校验错误、
2 用法错误（`CLI_USAGE`）、130 导出被取消（`EXPORT_CANCELLED`）。

```bash
node bin/pomchat.mjs schema > pomchat.schema.json
node bin/pomchat.mjs init my-video --name "My Video" --audio examples/demo/assets/demo-audio.m4a --json
node bin/pomchat.mjs validate my-video/project.pomchat --json
node bin/pomchat.mjs info my-video/project.pomchat --json
node bin/pomchat.mjs still my-video/project.pomchat -o .tmp/check.png --frame 30 --json
node bin/pomchat.mjs render my-video/project.pomchat -o out.mp4 --json
```

耗时参考（Windows x64 / Node 24.22.1）：`schema`/`validate`/`info`/`init`/`from-subs`/`import-subs` 约 0.3–0.5s；
`still` 约 2–5s（首次含 bundle/浏览器准备更慢）；8s 1280x720 demo `render` 约 6s（NVENC），
2.4s 320x180 CPU 片段约 4s。先 `render --range 0-1` 做快速冒烟，再整片渲染。

### 从字幕开始（用户只给 `.ass` / `.srt` / `.lrc` 时不要手写 `.pomchat`）

```bash
# 只有字幕：生成 30fps / 1280x720 完整工程（默认 ./pomchat-project/project.pomchat；-o 可指定目录或 .pomchat 文件）
node bin/pomchat.mjs from-subs subtitles.srt -o my-video --title "My Video" --json

# 字幕 + 音频：复制到 my-video/assets/、探测时长，自动把 exportRange.end 扩到 max(字幕末+0.2s, 音频时长)
node bin/pomchat.mjs from-subs subtitles.ass -o my-video --audio voice.m4a --force --json

# 已有工程只替换字幕（非空 content 需 --replace；speakers 合并复用已有，新材料自动加入）
node bin/pomchat.mjs import-subs my-video/project.pomchat subtitles.srt --replace --json
node bin/pomchat.mjs import-subs my-video/project.pomchat captions.lrc --speaker Narrator --tail 2.5 --json

# 之后照常 validate → info → still --frame → render
node bin/pomchat.mjs validate my-video/project.pomchat --json
node bin/pomchat.mjs info my-video/project.pomchat --json
```

- **时间**：毫秒精度；`--offset <sec>` 整体平移（可负；start<0 夹到 0 并 `SUBS_TIME_CLAMPED` warning，end<=0
  丢弃）；LRC 最后一条持续 `--tail <sec>`（默认 3s），同一开始时间的多行（原文+译文）合并为一条。
- **说话人**：ASS 优先 Name（空/`Default`/纯数字回退 Style），SRT/LRC 用 `--speaker` 或默认 `Speaker A`（id `A`）；
  同名合并；新说话人 id 取 ASCII 标签或 `S1/S2…`，不写 style 用组合默认样式，side 按新增顺序 left/right 交替。
- **文本**：去掉 ASS `{...}` 标签、`\N`/`\n`→换行、`\h`→空格；SRT 去掉 `<i>/<b>/<font>` 等标签并保留多行；
  保留 `**Markdown**`。ASS 样式/定位/特效、SRT 颜色、LRC 逐字高亮**不保留**。
- **坑**：支持 `.ass`/`.srt`/`.lrc`（不含 `.ssa`/`.vtt`，其他扩展名 `CLI_USAGE` 退出 2）；仅 UTF-8；
  已有非空 content 未 `--replace` → `CLI_CONTENT_EXISTS`；目标工程/同名音频已存在未 `--force` →
  `CLI_TARGET_EXISTS`；`from-subs` 模板固定 1280x720/30fps（需要其他尺寸/fps 生成后编辑工程）；
  `import-subs` 不改 `exportRange`，超出时记 `SUBS_CONTENT_BEYOND_EXPORT_RANGE` warning；音频探测失败记
  `SUBS_AUDIO_DURATION_UNKNOWN` 并回退字幕末+0.2s。

## 2. 最小工程与常用字段

只有一个合法最小工程（无音频、无背景、320x180 / 10fps / 2s）：

```json
{
  "projectTitle": "Minimal",
  "fps": 10,
  "dimensions": { "width": 320, "height": 180 },
  "exportRange": { "start": 0, "end": 2 },
  "speakers": { "A": { "name": "Speaker A", "side": "left" } },
  "content": [
    { "start": 0.2, "end": 1.8, "speaker": "A", "text": "Hello from **pomchat-cli**" }
  ]
}
```

- **必填**：`fps`、`dimensions`（`width`/`height` 整数 ≥ 16）、`exportRange`（`end > start`）、`speakers`、
  `content`；`content[]` 必填 `start`/`end`/`speaker`/`text`（`end > start`、`speaker` 非空白、`type` 只能为
  `"text"` 或缺省、`text` 可为空串）、`speaker` 必须存在于 `speakers`（或使用隐式 `ANNOTATION`，需至少有一个
  非注释说话人）。
- **常用可选**：
  - `audioPath`：本地音频相对 `.pomchat` 目录；本地文件不存在是 error；空串 = 静音。
  - `background`：`image`（png/jpg/gif/mp4/webm/mov/mkv，空串纯色底）、`blur`、`brightness`、`fit`、`position`；
    `slides[]` 为叠加图层（`type: "image" | "text" | "audio-viz"`，`layer: "background" | "overlay"`，
    必填 `start`/`end`）。
  - `speakers.<id>`：`name`、`side`（`left|right|center`）、`type`（`speaker|annotation`）、`avatar`、`style`
    （气泡颜色/字号/圆角等）；`ANNOTATION` 用于注释气泡（`content[].speaker = "ANNOTATION"`）。
  - `chatLayout`：布局（`maxVisibleBubbles`、`bubbleScale`、`independentTracksEnabled` / `trackCount` 多轨等）。
  - `fontPresets`：`{ "<id>": { "family": "...", "filePath": "fonts/x.ttf", "weight": "...", "style": "..." } }`；
    也读取 `ui.fontPresets`，顶层优先。缺失字体文件只记 warning。
  - 导出字段：`exportFormat`（`mp4|mov-alpha|webm-alpha`）、`exportQuality`（`fast|balance|high`）、
    `exportHardware`（`auto|gpu|cpu`）、`exportParallelSegments`（默认 `false`）、`exportConcurrency`、`exportLogEnabled`。
- 字段全集、枚举、范围、默认值以 `pomchat.schema.json` 为准；未知顶层字段会被忽略（`additionalProperties: true`）。
- **资源路径**一律相对 `.pomchat` 所在目录；也接受绝对路径、`file://`、`http(s)://`、`data:`（`blob:` 不支持）。
  移动工程时把 `assets/` 一起移动。

## 3. 校验与修复循环

`validate --json` 返回 `{ok, valid, errors:[{code,path,message}], warnings, summary}`，一次给出全部问题。
退出码 0 表示无 error（可有 warning），1 表示有 error。按 `errors[]` 逐条修复，`path` 用点/下标定位
（如 `content[0].speaker`、`background.slides[1].audioVizBars`、`exportRange.end`）。

常见规则与坑：

- **颜色**：只接受 hex（3/4/6/8 位）、带数值通道的 `rgb()/rgba()/hsl()/hsla()`，或 35 个小写常见 CSS 命名色
  （`white`、`black`、`red`、`transparent` 等，完整列表见 `src/schema/constants.ts` 的 `COLOR_NAMED`）。
  `notacolor`、`brandBlue`、`rgb(a)` 都会被拒绝。
- **数值范围**：`chatLayout.bubbleMaxWidthPercent` 15–95；`opacity`/`borderOpacity` 0–1；
  `audioVizBars` 8–96、`audioVizGain` 0.5–12、`audioVizSmoothing` 0–0.18、`audioVizColors` 2–5 个。
- **资源**：本地 `audioPath` 缺失 = error（`PROJECT_MISSING_AUDIO`）；背景/slide 图片、头像、字体、
  `content[].text` 本地 Markdown 图片缺失 = warning（`PROJECT_MISSING_ASSET`）。远程 URL 不探测。
  `background.image` 为空串是合法的（纯色底）。
- **audio-viz 无音频**：有 `audio-viz` 图层但 `audioPath` 为空 → 每个 slide 一条 warning
  `PROJECT_AUDIO_VIZ_NO_AUDIO`（path `background.slides[i]`），渲染为静音基线。
- **不检查**：content/slide 时间是否落在 `exportRange` 内；远程 URL 可达性。`validate` 通过不保证一定渲染
  成功（网络、字体、编码器仍可能失败），但有 error 时不要直接渲染。
- **字幕引导**：`content[]` 为空且 `assPath` 非空 → error `PROJECT_SUBTITLES_NOT_IMPORTED`（退出 1，消息给出
  `import-subs`/`from-subs` 命令）；`content` 字段缺失时 `PROJECT_MISSING_FIELD` 消息追加同样引导；`content[]`
  为空、无 `assPath` 但工程目录顶层有 `.ass/.srt/.lrc` → warning `PROJECT_SUBTITLE_FILE_PRESENT`（仍退出 0）。
  既无 `assPath` 也无字幕文件时空 content 仍合法。修法：用 `import-subs` 导入或 `from-subs` 重建工程。
- `info` 对字段非法但可解析的工程仍退出 0（`valid:false` + `errors`），适合在修复过程中查看归一化后的
  fps/尺寸/时长/导出字段。
- `clearBubblesBefore: true` 会清掉当前所有活动气泡（**包括更早的注释气泡**）；需要气泡轮换时优先用
  `chatLayout.maxVisibleBubbles`。

## 4. 静帧与成片

- **`still`**：`--frame <n>` 精确按 composition 帧（0 起），或 `--time <seconds>`（导出区间内秒数，默认 0），
  二者互斥。`--time` 恰好等于时长会 clamp 到末帧，超出报 `CLI_TIME_OUT_OF_RANGE`；`--frame` 越界报同码。
  非法（负数/空/小数/非数字）报 `CLI_USAGE`（退出 2）。`--range s-e` 覆盖导出区间，帧号相对该区间。
  `still` 始终输出不透明 PNG，不支持透明背景。
- **`render`**：输出扩展名决定透明格式：`.mov` → ProRes 4444 alpha；`.webm` → VP8 alpha（`alpha_mode=1`，
  音频 Opus）；其他扩展名用工程 `exportFormat`。`--range s-e` 同时置 `exportRangeCustomized`，非
  `webm-alpha` 时音频走 PCM 无损裁剪；不裁剪时 AAC copy 可能比视频长约 1 帧（属正常上游行为）。
  硬件编码输出像素格式可能是 `yuvj420p`（软件 libx264 为 `yuv420p`），不要写死断言。
- **并行分段**：默认关闭；仅当工程 `exportParallelSegments: true` 且输出非 alpha 时启用，`--concurrency`
  只能下调每段并发（上限 `min(4, floor(cpu/2))`），不能突破。短片段/硬件编码下可能不快于单 worker。
- **取消**：`render`/`still` 运行中收到 SIGINT/SIGTERM → 清理临时文件、无最终产物、退出码 130，JSON 错误码
  `EXPORT_CANCELLED`。重复信号安全。其他命令是同步短操作，无需取消。

## 5. 常见错误与排查

| 现象 | 原因 / 处理 |
| --- | --- |
| 退出 2 `CLI_USAGE` | 选项拼写/取值非法或缺参数；看 `error.message`。`--version` 只能放顶层 |
| 退出 1 `CLI_INVALID_OPTION` | `init` 空白 `--name`、目标路径是目录等运行期非法目标（退出 1 特例） |
| 退出 1 `CLI_TARGET_EXISTS` | `init` 目标文件或同名音频资产已存在；加 `--force` 或换目录 |
| 退出 1 `CLI_TIME_OUT_OF_RANGE` | `still` 的 `--time`/`--frame` 超出可渲染范围；用 `info` 查 `durationInFrames` |
| 退出 1 `CLI_OUTPUT_WRITE_FAILED` | `schema --out` 写入失败（如目标路径是目录/无权限） |
| 退出 1 `PROJECT_NOT_FOUND` / `PROJECT_INVALID_JSON` / `PROJECT_INVALID_SHAPE` | 工程路径/内容问题；`validate` 会以校验报告形状返回 |
| 退出 1 `PROJECT_MISSING_AUDIO` | 本地 `audioPath` 不存在；改为空串（静音）或提供文件 |
| 退出 1 `SUBS_NOT_FOUND` / `SUBS_EMPTY` / `SUBS_INVALID_FORMAT` | 字幕文件不可读 / 空或全部条目被丢弃 / 不是合法 ASS/SRT/LRC；检查内容或重新导出字幕 |
| 退出 1 `CLI_CONTENT_EXISTS` | `import-subs` 目标已有非空 content；加 `--replace` 或换工程 |
| 退出 1 `PROJECT_SUBTITLES_NOT_IMPORTED` | `content[]` 为空但 `assPath` 非空；用 `import-subs` 导入字幕 |
| 退出 130 `EXPORT_CANCELLED` | 收到 SIGINT/SIGTERM；非故障 |
| 渲染失败 `RENDER_FAILED` | 看 `error.message`（常含 worker 日志）；先试 `still` 缩小问题，或 `--hardware cpu` |
| 无浏览器 / 首次很慢 | 运行 `doctor --ensure-browser` 预下载，或设置 `POMCHAT_BROWSER_EXECUTABLE` |
| 离线环境 | 预先准备浏览器；`POMCHAT_FFMPEG`/`POMCHAT_FFPROBE` 可覆盖二进制；缓存根用 `POMCHAT_CACHE_DIR` |

`doctor --json` 可确认版本、ffmpeg/ffprobe 来源、托管浏览器路径与缓存目录。
