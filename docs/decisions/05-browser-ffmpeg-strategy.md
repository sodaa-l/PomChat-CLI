# 05 浏览器与 ffmpeg 策略

- 状态：已采纳（第一阶段）
- 日期：2026-12-24

## 背景

无头渲染需要两类外部二进制：

1. Remotion 渲染用的 Chromium（Chrome Headless Shell）；
2. FFmpeg / FFprobe：音频 post-mux、裁剪转码、音频可视化分析、静态帧 ffconcat 编码、GIF 头像转码、背景视频规范化、
   产物探测。

要求：只用官方/可信来源；安装只在项目内；不依赖 Electron 打包产物；本机实测可行。

## 决定

### 浏览器

1. **默认使用 Remotion 托管的 Chrome Headless Shell**，通过 `@remotion/renderer` 的 `ensureBrowser()` 获取；
   worker 在 `runRender`/`runStill` 每次任务开始时调用一次（已存在则立即返回），随后
   `openBrowser('chrome', { browserExecutable, chromeMode: 'headless-shell', ... })`，再用
   `puppeteerInstance: browser` 执行 `selectComposition` / `renderMedia` / `renderFrames` / `renderStill`。
2. **下载位置**：Remotion `getDownloadsCacheDir()` 从 `process.cwd()` 向上找最近 `package.json`，落到其
   `node_modules/.remotion/chrome-headless-shell/<version>/<platform>/...`。为保证落在本项目内：
   - 父进程 `fork(dist/worker.js, { cwd: PACKAGE_ROOT })`，worker 启动时还会 `process.chdir(PACKAGE_ROOT)`；
   - `pomchat doctor --ensure-browser` 用 `node --input-type=module -e ...` 子进程并固定 `cwd=PACKAGE_ROOT`
     运行 `ensureBrowser()`。
   本机下载版本：`158.0.8127.2-remotion-v3`，路径
   `node_modules/.remotion/chrome-headless-shell/158.0.8127.2-remotion-v3/win64/chrome-headless-shell-win64/chrome-headless-shell.exe`。
3. **覆盖入口**：`POMCHAT_BROWSER_EXECUTABLE=/path/to/chrome` 时使用指定可执行文件（存在性由 Remotion 校验），
   跳过托管浏览器下载；`doctor` 会显示 `mode: env` 与文件是否存在。
4. **触发时机**：首次 `render`/`still` 在 worker 内自动下载（进度阶段显示 `Preparing browser`）；
   也可以提前执行 `pomchat doctor --ensure-browser`。离线环境需预先准备好浏览器并设置
   `POMCHAT_BROWSER_EXECUTABLE` 或预先填充 `node_modules/.remotion`。
5. **GL 策略**：沿用上游——Windows/Linux 默认 `gl: 'angle'` + `hardwareAcceleration: 'if-possible'`，
   macOS 默认 `gl: 'swiftshader'` + `hardwareAcceleration: 'disable'`，`exportHardware` 为 `cpu` 时
   `disable + swiftshader`。渲染失败按上游规则识别 GL/编码器错误并回退；`still` 在 ANGLE 失败时回退 SwiftShader。

### FFmpeg / FFprobe

1. **解析顺序**（`src/core/binaries.ts`，`doctor` 会报告 `source`）：
   1. 环境变量 `POMCHAT_FFMPEG` / `POMCHAT_FFPROBE`（必须存在，否则明确报错）；
   2. macOS 修补后的 compositor 缓存（仅 darwin）；
   3. `@remotion/compositor-<platform>-<arch>*` 自带二进制（本机 `node_modules/@remotion/compositor-win32-x64-msvc/ffmpeg.exe`
      与 `ffprobe.exe`，**默认来源**）；
   4. 包根/`bin/` 下手动放置的二进制；
   5. 系统 `PATH`。
2. **版本**：Remotion 4.0.550 的 Windows compositor 自带 FFmpeg/FFprobe n7.1（含 libx264、NVENC、AAC、PCM、
   lavfi、concat 等所需能力）；渲染**不需要**系统安装 ffmpeg。`scripts/make-example.mjs` 生成样例音频时用系统
   `ffmpeg`（或 `POMCHAT_FFMPEG`），生成好的 `.m4a` 已入库。
3. **ffprobe 使用点**：
   - worker 结束后 `probeOutputMedia` 写入 `renderDiagnostics.outputMedia`（时长、流 codec/pix_fmt/alpha 标签）；
   - `canSkipBackgroundVideoTranscode`、`probeHasAudioStream`（并行拼接路径使用）。
4. **失败策略**：找不到 ffmpeg/ffprobe 时抛错并给出安装/环境变量提示；`doctor` 标 `ok:false`、退出码 1。
5. **macOS**：保留上游 `patchMacCompositorBinaries`（复制 dylib、`install_name_tool`、`codesign` 到缓存目录），
   但本机为 Windows，未实机验证。

## 安全与合规

- 浏览器只从 Remotion 官方 `ensureBrowser` 下载（`https://www.remotion.dev/chrome-headless-shell` 渠道），
  不执行任何来路不明的脚本/二进制。
- FFmpeg/FFprobe 来自 npm 依赖 `@remotion/compositor-win32-x64-msvc`（Remotion 官方发布）或用户显式指定的环境变量/系统 PATH。
- 没有全局安装、没有改系统 PATH/注册表。

## 验证

- `node bin/pomchat.mjs doctor --json`：`binaries.ffmpeg.source = remotion-compositor`，
  `version = ffmpeg version n7.1 ...`；`binaries.ffprobe.source = remotion-compositor`。
- `node bin/pomchat.mjs doctor --ensure-browser --json`：下载托管 Chrome Headless Shell 后
  `browser.installed = true`、`version = 158.0.8127.2-remotion-v3`，输出位置在项目 `node_modules/.remotion` 下。
- `still`/`render`/`--range` 裁剪/静态帧变体均已用该组合跑通（见 `docs/DEVELOPMENT.md` 第 7 节）。
