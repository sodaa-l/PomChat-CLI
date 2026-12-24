# 03 导出管线来源与改编

- 状态：已采纳（第一阶段）
- 日期：2026-12-24

> 后续更新（保留下方第一阶段历史正文）：双 worker 并行分段与取消 API 已在第二阶段实现，分别见
> [`08-parallel-segments.md`](08-parallel-segments.md) 与 [`07-agent-cli-schema.md`](07-agent-cli-schema.md)
> （取消退出码 130）；`exportParallelSegments` 已尊重工程 JSON，不再强制 `false`。导出日志文件、
> 桌面端资源导入/迁移仍未移植。

## 背景

上游导出链路由 Electron 主进程 `electron/main.ts`（`export-video` IPC 处理器 + 辅助函数）、纯 CJS 的
`electron/remotion-worker.cjs` / `electron/static-frames.cjs` 和 `electron/audioViz.ts` 组成。必须去掉所有
Electron API 并保留上游已经踩过的坑（硬件编码回退、静态帧复用、音频 post-mux、裁剪范围 PCM 规则、GIF 头像转码、
背景视频规范化、音频可视化预计算等）。

## 决定：函数级来源对照

| 上游位置 | 本仓库位置 | 改编说明 |
| --- | --- | --- |
| `electron/remotion-worker.cjs` 顶部工具（content-type、路径解析、缓存目录、缓存清理、`estimateRemainingMs`、`sendMessage`） | `src/core/media-server.ts`、`src/core/paths.ts`、`src/core/worker.ts` | 缓存根从 `~/.config/pomchat/cache` 改为 `~/.config/pomchat-cli/cache`（`POMCHAT_CACHE_DIR` 可覆盖）；其余逻辑一致 |
| `resolveFfmpegBinary` / `resolveFfprobeBinary` / `probeOutputMedia` / `patchMacCompositorBinaries` | `src/core/binaries.ts` | 搜索根改为 `@remotion/renderer` 所在 `node_modules/@remotion` + 包根 + cwd，支持 `POMCHAT_FFMPEG` / `POMCHAT_FFPROBE`；macOS 修补逻辑保留但未在 mac 实测 |
| `muxAudioIntoVideo`（copy → PCM 回退） | `src/core/media-prep.ts` | 原样移植，包括最新 AAC 同步修复相关行为：先 `-c copy` 保留源流，失败再用 `pcm_s16le` + `aresample=async=1:first_pts=0` |
| `canSkipBackgroundVideoTranscode` / `normalizeBackgroundVideoForRender` / `transcodeGifAvatarToMp4` / `prepareInputProps` | `src/core/media-prep.ts` | 原样移植；`resolveAppFilePath` 去掉 `/projects/` 分支（CLI 不再有 Vite public 目录），保留 `/@fs/` 兼容 |
| `getBundle`、`computeRemotionBundleFingerprint`、`pruneCacheSubdirs` | `src/core/worker.ts`、`src/core/paths.ts` | 指纹公式保持 `v1|entryPoint|platform|arch` + `package.json`/`src/fontPresets.ts`/`src/utils/avatarFallback.ts`/`src/remotion/**`/`src/components/chat/**`；入口固定为 `<PACKAGE_ROOT>/src/remotion/Root.tsx`，去掉 asar/resourcesPath 候选 |
| `resolvePackagedModuleEntry` / `requirePackagedModule` | 删除 | 改为静态 `import { bundle } from '@remotion/bundler'` 与 `import {...} from '@remotion/renderer'`，普通 `node_modules` 解析 |
| `getBundledBrowserExecutable` | `src/core/worker.ts` `getBrowserExecutable()` | 去掉 Electron `resourcesPath` 清单；支持 `POMCHAT_BROWSER_EXECUTABLE`；其余交由 Remotion `ensureBrowser()`（仅 `runRender`/`runStill` 开头调用一次） |
| `runRender`（硬件策略、失败回退、质量参数、静态帧分支、`ffmpegOverride`、进度加权、post-mux、诊断） | `src/core/worker.ts` `runRender` | 流程与判定阈值原样移植；`openBrowser`/`ensureBrowser` 显式 `chromeMode: 'headless-shell'`；新增 `browserPrepareMs` 诊断；进度/错误 IPC 载荷不变 |
| —（上游无静帧接口） | `src/core/worker.ts` `runStill` | 新增 `still` 任务：复用 bundle 缓存、`prepareInputProps`、`ensureBrowser`，ANGLE 失败回退 SwiftShader，输出 PNG |
| `electron/static-frames.cjs` | `src/core/static-frames.ts` | 逐函数移植（`isStillImage`、`planFrames`、`frameManifest`、`renderSparse`），仅补 TS 类型 |
| `electron/audioViz.ts` | `src/core/audio-viz.ts` | 仅改 import 路径；`writeAudioVizGridFile` 供父进程预计算分析网格 |
| `electron/main.ts` `cacheRemoteAssetToDisk` / `fetchRemoteWithSession` / `prepareExportAvatars` | `src/core/remote-assets.ts` | Electron `net.fetch` 改为 Node 全局 `fetch` + `AbortSignal.timeout/any`，请求头保留；缓存目录改为新缓存根；失败回退 `AVATAR_PLACEHOLDER` |
| `main.ts` `runWorkerExport` + 日志压缩 | `src/core/export.ts` | `fork` 参数保留（IPC + stderr/stdout 捕获 + 5 小时超时 + 错误拼接日志）；`cwd` 从 `app.getPath('userData')` 改为 `PACKAGE_ROOT`（固定浏览器缓存位置），env 只保留 `POMCHAT_ROOT`（不再需要 `APP_ROOT`/`VITE_PUBLIC`） |
| `main.ts` `replaceExportOutput` | `src/core/paths.ts` | 原样移植（Windows 备份重命名） |
| `main.ts` `export-video` 处理器可复用逻辑 | `src/core/export.ts` | 临时产物同目录 `.part` + 成功后替换；头像准备；音频可视化网格（`app.getPath('temp')` → `os.tmpdir()`）；`exportRangeCustomized && format !== 'webm-alpha'` → `audioTranscodeCodec='pcm-16'`；质量→`crf`/`x264Preset` 映射沿用 `App.tsx` 的 `calculateCRF`/`calculateX264Preset` |

## 明确未移植（后续补）

- **双 worker 并行分段**（`main.ts` 1459–1636 行）：`canUseParallelSegments` 分支、`runConcatMp4`、
  `muxPcmAudioIntoVideo`、`getCpuCount` 分段并发计算、合并进度与拼接诊断。第一阶段 `loadProject` 与
  `buildRenderConfig` 强制 `exportParallelSegments = false`；`prepareInputProps` 中的背景视频规范化代码已保留，
  补并行时直接启用即可。补齐时需要恢复的细节：
  - 分段帧数计算（`totalFrames = round/ceil`、`splitTime = start + firstSegmentFrames/fps`）；
  - 分段输出扩展名（PCM 渲染音频中间文件用 `.mov`）；`renderConcurrency = min(4, floor(cpu/2))`；
  - 两段 `audioPath=''` 后拼接，再 `muxPcmAudioIntoVideo`（`pcm_s16le`）；或非本地音频时 PCM 转码后拼接；
  - `runConcatMp4` 先 `-c copy`，失败按是否有音轨重编码 `libx264`；诊断 `mode: 'parallel-segments'`。
- **取消导出**（`cancel-export` IPC 与 `preparingExports`）：CLI 目前没有取消信号入口；worker 的 `cancel`
  消息处理已保留，父进程后续可接 `AbortSignal`/SIGINT 转发。
- **导出日志文件**（`exportLogEnabled` / `writeExportLog`）与桌面端 `collectMediaFiles`：CLI 改为返回
  `renderDiagnostics` 与 `warnings` JSON，不写 `~/.config/pomchat/export-logs`。
- **桌面端资源导入/迁移**（`persistAvatarToPresetDir`、`importFileToProjectAssets`、`inspectProjectResources`）：
  编辑器职责，不在渲染后端范围。

## 后果

- 与上游导出行为高度一致，上游修复（如 raw-AAC 同步、硬件编码回退）能通过对照表低成本同步。
- worker 包不依赖 Electron 打包布局；代价是 `PACKAGE_ROOT` 必须同时含 `package.json`、`dist/`、`src/remotion/`。
- `prepareInputProps` 依赖 Node 可用的 Remotion 包与本地媒体服务；如果以后要支持远程渲染/浏览器直连，需要调整
  URL 重映射策略。
