# 08 并行分段导出（第二阶段）与同批核心导出变更

- 状态：已采纳（第二阶段）
- 日期：2026-12-24
- 后续更新（QA 最终轮复验）：CLI 退出码 130 已接线落地；软件编码（libx264）并行分段亦实测通过；`still --transparent`
  仍未实现（`renderStill` 强制不透明）。下方历史叙述保留，现状以本注记与正文更新为准。
- 相关：决策 03（导出管线来源）、`src/core/export.ts`、`src/core/parallel.ts`、`src/core/worker.ts`、`src/core/project.ts`

## 1. 并行分段导出

### 实现（按上游 main.ts 恢复，去掉 Electron）

- `src/core/project.ts`：`exportParallelSegments` 改为尊重工程 JSON 的 `parsed.exportParallelSegments === true`
  （第一阶段的强制 `false` 已移除）。`still` 在 `renderStill` 内强制 `false`。
- `src/core/export.ts` `runParallelExport`：移植上游 `export-video` 并行分支：
  - 仅在 `exportParallelSegments && exportFormat` 非 alpha 且 `exportRange` 有效时启用；总帧数用与
    `Root.tsx` 一致的 `computeDurationInFrames`（`round` 容差 `1e-7`，否则 `ceil`）；
  - `firstSegmentFrames = floor(totalFrames / 2)`，`splitTime = exportRange.start + firstSegmentFrames / fps`；
  - 两个 worker 通过 `fork(dist/worker.js)` 同时渲染 `[start, splitTime]` 与 `[splitTime, end]`，
    `Promise` 聚合进度为 `min(0.95, (p0+p1)/2)`，阶段前缀 `Parallel render N/2: ...`；
  - 本地音频：两段 `audioPath: ''` 渲染无声视频，`runConcatMp4` 拼接后再 `muxPcmAudioIntoVideo`
    把整段 PCM 音轨混入（`startTime = exportRange.start`、`duration = 两段 renderedDurationSeconds 之和`）；
  - 非本地（远程）音频：两段带 `audioTranscodeCodec: 'pcm-16'`、中间文件扩展名 `.mov`，拼接后直接得到最终文件（代码路径保留，未实测远程音频）；
  - 进度 0.97 `Concatenating parallel segments`、0.985 `Muxing PCM audio`；结束后 0.99→worker 汇总；
  - 诊断沿用上游 `mode: 'parallel-segments'`、`concatMode`、`actualEncoders/expectedEncoders/finalEncoder/finalEncoderSource`、
    `audioPipelines/audioMuxModes/audioTranscodeCodec/audioMuxMs`、`segments`、`outputMedia` 等，并补充
    `exportParallelSegments: { totalFrames, firstSegmentFrames, secondSegmentFrames, splitTime, perSegmentConcurrency, segmentRange, localAudioMuxed, renderedAudioAsPcm }`，
    以及便于 CLI 摘要使用的 `audioPipeline/audioMuxMode` 聚合字段；
  - 临时目录 `os.tmpdir()/pomchat-parallel-export-*`，`finally` 无条件删除；任一分段非取消失败会向另一段发送 cancel 后等待其退出。
- `src/core/parallel.ts`（新模块）：移植 `getCpuCount`、`getParallelSegmentConcurrency`、`runConcatMp4`
  （先 `-c copy`，失败按是否有音轨重编码 `libx264` + PCM）、`muxPcmAudioIntoVideo`（`pcm_s16le` + `aresample=async=1:first_pts=0`）。
- **并发上限**：每段并发 `min(4, floor(cpu/2))`（上游公式）；本机 32 核 → 每段 4、双 worker 合计 8 个 Remotion 并发帧渲染器，
  与单 worker 默认并发上限 8 相同，不会打满 32 核。CLI `--concurrency N` 经 `config.renderConcurrency` 传入时按
  `min(4, floor(cpu/2), N)` 夹取（`getParallelSegmentConcurrency` 已做上界保护；显式传大于上限不会突破）。
- 仅投影到 `exportRange` 非 alpha 的 mp4/mov/webm（mov-alpha / webm-alpha 不并行，与上游一致）。

### 对比样例与实测（16s 含动画）

样例在 `.tmp/core/parallel-compare/`（由 `generate.mjs` 生成，不入库）：`960x540 @ 30fps`、`0–16s`（480 帧）、
9 条交替气泡 + 顶部注释 + 标题文字图层 + **贯穿全时间轴的音频可视化**（强制 `planFrames` 返回 `null`，两段都走
`renderMedia` 真实编码，不触发静态帧复用），本地 16s 合成 AAC 音轨。三个工程仅差 `exportParallelSegments` / `exportRangeCustomized`。

| 运行 | 模式 | 耗时（CLI 总耗时） | 帧数 | 视频时长 | 音频 | 音频 MD5 |
| --- | --- | --- | --- | --- | --- | --- |
| `single.pomchat`（AAC copy） | 单 worker | 7.96s（9.14s） | 480 | 16.000s | AAC 16.021s（copy 多约 1 帧） | — |
| `single-pcm.pomchat`（`exportRangeCustomized`） | 单 worker | 7.82s（9.16s） | 480 | 16.000s | PCM s16le 16.000s | `fe8612886e3ab4a7ed5ff10aa1186c0c` |
| `parallel.pomchat` | 双 worker 并行 | 8.48s（9.17s） | 480 | 16.000s | PCM s16le 16.000s | `fe8612886e3ab4a7ed5ff10aa1186c0c`（与 single-pcm 完全一致） |

- 并行诊断：`mode: parallel-segments`、`concatMode: copy`、`totalFrames: 480`、`firstSegmentFrames: 240`、
  `splitTime: 8`、`perSegmentConcurrency: 4`；两段各 8.000s / 240 帧（`renderedDurationSeconds: 8`），`concatMs: 187`、
  `audioMuxMs: 170`、`audioMuxMode: pcm-transcode`、`finalEncoder: h264_nvenc`、`finalEncoderSource: segmentCopy`。
- 帧一致性（解码后逐帧对比，系统 ffmpeg SSIM/PSNR）：480 帧逐帧对齐；前 240 帧（分段 A）像素完全一致
  （SSIM `1.000000`）；第 241 帧起（分段 B）因独立 NVENC 码流/码控状态，最小 SSIM `0.997656`（第 241 帧），
  全片平均 PSNR `60.34 dB`、最小 `52.49 dB`；无错帧/缺帧/时间轴漂移。
- 时间戳：并行输出视频帧 PTS `0.000 … 15.9667s`（严格 30fps 网格）；单 worker NVENC 首帧 PTS 为 `0.021s`
  （single-pcm 为 `0.000s`，属 NVENC 首帧/流封装差异，不影响 480 帧 / 16.000s 与音频同步）。因此 `-ss` 抽帧时
  靠近 `1.95s` 等边界点可能取到相邻帧，自动化比较用整片 SSIM 或按帧号对齐更稳。
- **性能结论（如实记录）**：本机 32 核 + NVENC 下 16s 960x540 样例双 worker 反而略慢于单 worker（8.48s vs 7.96s，差约 0.5s）。
  原因是分段渲染阶段没有随分段缩短一半：单 worker 渲染 6.27s/480 帧，两段各 5.55s、5.70s/240 帧（两 worker 并发时
  共享 NVENC/CPU 与浏览器渲染，且各自额外承担浏览器启动 ~0.72s、composition 解析 ~0.43s），再叠加 concat 0.19s +
  PCM 混音 0.17s。也就是说该路径的功能与一致性已验证，但是否提速强依赖负载：在编码/渲染阶段占主导、单 worker 并发
  未吃满 CPU 或单段足够长的场景才可能获益；短/硬件编码样例应保持默认关闭（上游工程字段 `exportParallelSegments`
  默认 `false`，CLI 不提供强制开关，由工程配置决定）。

## 2. 透明导出（mov-alpha / webm-alpha）

- **格式选择**：`resolveExportFormatForOutput`（`src/core/export.ts` 导出）规定 `-o *.mov` → `mov-alpha`、
  `-o *.webm` → `webm-alpha`，其他扩展名沿用工程 `exportFormat`；临时产物扩展名随之变化。此前仅看工程
  `exportFormat`，导致 `-o out.mov` 仍按 mp4 渲染，已修复。
- **实测（`examples/parity/font.pomchat`，960x540 @ 24fps，2.5s / 60 帧，本地音频）**：

| 输出 | 编码 | ffprobe 关键字段 | 帧/时长 | 音频 | 透明通道 |
| --- | --- | --- | --- | --- | --- |
| `.mov`（3.51s） | `prores_ks` | `codec_name=prores`、`profile=4444`（Remotion 精简 ffprobe 显示数字 `4`）、`pix_fmt=yuva444p12le`、capture `png` | 60 帧 / 视频 2.500s | AAC (LC) copy 2.538667s（源 AAC 帧对齐 padding） | 解 RGBA：透明占比 85.5%，min 0 / max 255 |
| `.webm`（4.46s） | `libvpx`（VP8） | `codec_name=vp8`、`pix_fmt=yuv420p`（alpha 在 BlockAdditional）、`TAG:alpha_mode=1`、`ENCODER=Lavc61.19.100 libvpx` | 60 帧 / 容器 2.508s | Opus 48k 双声道 | 用 `-c:v libvpx` 解 RGBA：透明占比 85.4%，min 0 / max 255 |

- 结论：两种透明导出均已真实可用（背景被移除、气泡/头像保留 alpha）；上游选择 VP8（非 VP9）承载 WebM alpha，
  用 `alpha_mode=1` 标识，任务描述中的 “vp9 yuva420p” 只是示例，保持与上游一致未改编码器。透明组合逻辑
  （`transparentBackground`、清空背景、仅保留 overlay/audio-viz 图层、`disableSharedMemoryCapture`/`disallowParallelEncoding`）
  未改动即可工作。`--range` 裁剪+mov-alpha 走 PCM 音频（2.000s）也已实测。
- `still --transparent` 透明导出未实现（`renderStill` 始终强制不透明 PNG）；CLI 取消已接线（SIGINT/SIGTERM →
  abort → `EXPORT_CANCELLED`，退出码 130，见决策 07）。

## 3. 取消 API 契约

- `exportVideo(project, { outputPath, signal?, ... })` 与 `renderStill(project, { outputPath, timeSeconds?, signal?, ... })`
  新增可选 `signal?: AbortSignal`（`src/core/export.ts`）。
- 取消行为：
  - 入口/预处理/替换前检查 `signal.aborted`；预取消直接抛错、不 fork worker；
  - 渲染中 `abort` → 父进程向 worker（并行时为两个 worker）发送 `{type:'cancel'}`；worker 调用 Remotion
    `cancelSignal`（`render` 与 `still` 均已接入），并在阶段边界检查 `cancelRequested`；父进程 8s 宽限期后强制 kill 兜底；
  - 失败/取消统一清理：临时产物（含 `.part` 文件）、音频分析网格、并行临时目录；并行中一段非取消失败会取消另一段；
  - 抛出 `ExportCancelledError`：`name === 'ExportCancelledError'`、`code === 'EXPORT_CANCELLED'`、`cancelled === true`
    （从 `src/core/export.ts` 导出；CLI 已接线：`render`/`still` 监听 SIGINT/SIGTERM → abort，退出码 130，
    `--json` 输出 `EXPORT_CANCELLED` 信封，见决策 07）。
- 自动化验证 `node scripts/smoke-cancel.mjs`（用 esbuild 打包临时 runner 直接调用核心 API，不改 `src/cli`）：

| 用例 | 结果 |
| --- | --- |
| 预取消 `render`（先 `abort()`） | 4ms 抛 `EXPORT_CANCELLED`，无输出、无 `.part` |
| 渲染中取消（demo 8s，900ms 后 abort） | 2244ms 抛 `EXPORT_CANCELLED`，无最终产物、无 `.part` |
| 静帧中取消（250ms 后 abort） | 1736ms 抛 `EXPORT_CANCELLED`，无残留 |
| 并行渲染中取消（`exportParallelSegments: true`，1400ms 后 abort） | 2647ms 抛 `EXPORT_CANCELLED`，无 `.part`，`pomchat-parallel-export-*` 临时目录无残留 |
| 取消后再正常渲染 | 3598ms 成功，证明 worker/浏览器状态可恢复 |

- 顺带修复：`runWorkerExport` 的 5h 超时定时器此前未清理导致 CLI 进程不退出（CLI 同事发现）；现 `exportTimeout`
  纳入 `detach()` 的 `clearTimeout` 且 `.unref()`。另 `PACKAGE_ROOT` 探测支持 `POMCHAT_ROOT` 环境变量与从
  模块目录/cwd 向上查找，便于测试/嵌入方在其他目录打包调用核心 API。

## 4. 上游能力回归样例（`examples/parity/`）

- `font.pomchat`（字体预设：JetBrains Mono，OFL 1.1，来自 Google Fonts 官方仓库 `google/fonts` 的
  `ofl/jetbrainsmono`；来源/SHA-256 见 `examples/parity/fonts/SOURCE.md`）、`background-video.pomchat`（ffmpeg
  testsrc2 背景视频 + Loop）、`gif.pomchat`（GIF 头像走 worker 转码缓存 + 气泡内联 GIF 走 `@remotion/gif`）、
  `multitrack.pomchat`（`independentTracksEnabled` + `trackCount: 2`）、`markdown-image.pomchat`（本地相对路径
  Markdown 图片）。每个 960x540 @ 24fps / 2.5s，带本地合成音频；共用 `examples/demo` 的合成背景/头像/音频。
- 实测（`node scripts/smoke-parity.mjs`，约 50s，全部退出码 0）：5 个样例均成功、60 帧、960x540、24fps、2.5s、
  h264+aac、0 warnings，且 0.05s 与 1.5s 帧哈希不同；抽帧目检确认：A 气泡为 JetBrains Mono 等宽字体而 B 为默认字体、
  背景为动态 testcard 视频、A 头像与 B 气泡内联动图正常播放、双轨各两列气泡、Markdown 图片与加粗正常显示。
- 样例由 `examples/parity/generate.mjs` 生成并已入库（`assets/*`、`fonts/*`、`*.pomchat`），渲染与 smoke 不依赖系统 ffmpeg。

## 5. Linux 沙箱与字体缺失告警（代码核查/实测）

- **Linux `--no-sandbox`**：核查 Remotion `4.0.550` 的 `@remotion/renderer/dist/open-browser.js`，Chrome 启动参数
  无条件包含 `--no-sandbox`、`--disable-setuid-sandbox`；Linux 在非 vulkan 且未启用多进程时还会加 `--single-process`。
  因此本 CLI 在 Linux 下不需要额外传入 `--no-sandbox`（`chromiumOptions` 只设置 `disableWebSecurity`/`gl`）。
  本机为 Windows，Linux 仅代码核查，未实机运行。
- **字体缺失告警**：`normalizeFontPresets` 对本地字体做存在性检查，缺失记入 `warnings`（如
  `font preset "jetbrains" file not found: …`）但继续渲染；浏览器忽略加载失败的 `@font-face`，回退到
  `withCjkFontFallback` 字体栈。实测 `.tmp/core/font-missing/missing-font.pomchat`（1s）退出码 0、2.9s 成功、
  `warnings` 含该条、输出 h264+aac。`validate` 命令是否把缺失字体列为 error 由 CLI/Schema 模块决定。

## 6. 风险与未覆盖

- 并行路径已在 Windows x64 实测：硬件（NVENC）16s 样例通过；软件编码（libx264）并行已由 QA 最终轮小规模实测
  （480x270 / 10fps / 6.5s，单段与并行均 65 帧、PCM md5 一致）；长片、远程音频并行、GPU 回退与并行组合仍未实测。
- 分段 B 与单段输出存在有损编码级差异（SSIM ≥ 0.9977 / PSNR avg 60.3 dB），若后续要求逐帧比特一致需改用
  软件编码统一或拼接时重编码（会变慢，不采纳）。
- 单 worker NVENC 首帧 PTS `0.021s` 与并行拼接 `0.000s` 的差异属上游封装行为，未改。
- 平台：macOS/Linux 未实机验证；透明导出对播放器兼容性（ProRes 4444 / VP8 alpha）依赖播放器支持。
