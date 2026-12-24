# pomchat-cli 开发文档

> 动代码前先读本文与文末「决策索引」；涉及架构、项目格式、对外 CLI 行为或兼容性的改动，先新增/修订
> `docs/decisions/NN-slug.md` 并在索引表登记。文档统一用中文。

## 1. 定位

`pomchat-cli` 是 PomChat（上游 `AlanWanco/PomChat`，MIT）渲染核的无头版本：输入上游 `.pomchat` 工程
（JSON），用普通 Node + Remotion 产出成片或 PNG 静帧，**不依赖 Electron / electron-builder / node-pty /
biliup**。上游源码来源与 commit 见 [`NOTICE.md`](../NOTICE.md)，许可沿用 [`LICENSE`](../LICENSE)（MIT）。

当前为第一 + 第二阶段：第一阶段 `doctor` / `still` / `render` 三条命令已在本机真实跑通；第二阶段新增面向
agent 的 `init` / `validate` / `info` / `schema` 与 `still --frame`（决策 07），并行分段、透明导出、取消 API
（决策 08，CLI 已接线 SIGINT/SIGTERM 取消），以及字幕导入 `import-subs` / `from-subs`（ASS/SRT/LRC 零依赖
解析 → `content[]`/完整工程，决策 09），样式目录与 `style` 命令面（141 字段 + 7 条 Markdown 语法；
list/get/set/set-batch/reset、内置/项目预设 list/show/apply/save/export/import，决策 10），ASS 样式映射
`--ass-styles` 与 `export-ass`（上游 `AssImportModal`/`assExport.ts` 移植，决策 11），以及气泡长图
`pomchat snapshot`（两遍渲染 PNG 长图 + `ui.bubbleSnapshot*` 10 字段，决策 12）。仍不包含：导出日志文件、
桌面端资源导入/迁移、`still --transparent`、ASS/SRT/LRC 特效/定位保留，以及 macOS/Linux 实机验证（见决策 06
的后续更新注记与第 6 节）。

## 2. 常用命令

```bash
npm install                 # 安装固定版本依赖（Remotion 4.0.550 / React 19.2.4 等）
npm run build               # esbuild 打包 src/cli → dist/cli.js、src/core/worker → dist/worker.js
npm run typecheck           # tsc --noEmit（Node 侧 + 移植的 Remotion 组合）

node bin/pomchat.mjs init my-video --name "My Video" [--audio examples/demo/assets/demo-audio.m4a] [--force] [--json]
node bin/pomchat.mjs from-subs fixtures/subs/short.srt -o my-video --title "My Video" [--audio <path>] [--force] [--json]
node bin/pomchat.mjs from-subs fixtures/ass/styled.ass --ass-styles -o styled-video --title "Styled" [--json]
node bin/pomchat.mjs import-subs my-video/project.pomchat fixtures/subs/multi.ass --replace [--speaker <name>] [--offset <sec>] [--tail <sec>] [--json]
node bin/pomchat.mjs import-subs my-video/project.pomchat fixtures/ass/styled.ass --replace --ass-styles [--json]
node bin/pomchat.mjs export-ass my-video/project.pomchat -o out.ass [--range 1-2.5] [--json]
node bin/pomchat.mjs snapshot examples/demo/demo.pomchat -o .tmp/snap.png [--range 0-2] [--background-mode transparent] [--json]
node bin/pomchat.mjs validate examples/demo/demo.pomchat [--json]
node bin/pomchat.mjs info examples/demo/demo.pomchat [--json]
node bin/pomchat.mjs schema [--json] [--out pomchat.schema.json]
node bin/pomchat.mjs style list [<project>] [--domain speaker|style|layout|background|slide|font|markdown|all] [--json]
node bin/pomchat.mjs style get <project> speakers.A.style.bgColor [--effective] [--json]
node bin/pomchat.mjs style set <project> speakers.A.style.bgColor "#e11d48" [--dry-run] [--json]
node bin/pomchat.mjs style set-batch <project> --json-patch '{"chatLayout":{"bubbleScale":1.25}}' [--json]
node bin/pomchat.mjs style reset <project> speakers.A.style.bgColor [--json]
node bin/pomchat.mjs style preset list|show <name>|apply <project> <name> --speaker A [--with-layout] [--json]
node bin/pomchat.mjs style preset save|export|import ...
node bin/pomchat.mjs doctor [--json] [--ensure-browser]
node bin/pomchat.mjs still  examples/demo/demo.pomchat -o .tmp/still.png --time 4.8
node bin/pomchat.mjs still  examples/demo/demo.pomchat -o .tmp/frame.png --frame 144
node bin/pomchat.mjs render examples/demo/demo.pomchat -o .tmp/demo.mp4
node bin/pomchat.mjs render examples/demo/demo.pomchat -o .tmp/clip.mp4 --range 2-4

npm run smoke               # e2e：doctor → still → render → ffprobe 断言，产物在 .tmp/smoke/
npm test                    # CLI 35 + 样式 22 + ASS 10 + snapshot 5 = 72 项：test-cli/style/ass/snapshot（先 build，并行约 40s）
npm run test:style          # 仅样式控制测试（目录↔schema↔validate、style 命令、预设、BOM、修复点，22 项）
npm run test:ass            # 仅 ASS 样式映射与 export-ass 测试（scripts/test-ass.mjs，10 项，约 6s）
npm run test:snapshot       # 仅气泡长图 snapshot 测试（scripts/test-snapshot.mjs，5 项，真实小 PNG，约 38s）
npm run smoke:snapshot      # 气泡长图端到端 smoke（project/transparent/solid/custom-image，约 18s，产物 .tmp/snapshot-smoke/）
npm run qa                  # 独立 QA 验收脚本 scripts/qa-acceptance.mjs（约 46s；2026-12-24 修复后 41 PASS / 0 FAIL / 0 KNOWN）
npm run qa:style            # 独立样式 QA 验收 scripts/qa-style-acceptance.mjs（141 字段 + snapshot 域；约 81s，47 PASS / 0 FAIL / 0 KNOWN）
npm run qa:snapshot         # 独立 snapshot QA 验收 scripts/qa-snapshot-acceptance.mjs（约 62s，11 PASS / 0 FAIL）
npm run smoke:parity        # 上游能力回归（字体/背景视频/GIF/多轨/Markdown 图片/alpha/单双段，约 50s）
npm run smoke:style         # 样式真实渲染帧差证据（5 域 + 注释默认 + renderStartsAtZero + 短片，约 45s）
npm run smoke:cancel        # 核心取消 API 验证（预取消/渲染中/静帧/并行/取消后再渲染）
npm run docs:style          # 重新生成 docs/STYLE_REFERENCE.md（先 build；由 style list/preset list 生成）
node scripts/make-example.mjs  # 重新生成 examples/demo（纯 JS PNG + ffmpeg 合成音频）
```

`bin/pomchat.mjs` 是普通 Node 入口（可执行权限/`npm link` 后可当 `pomchat` 用），只做一件事：检查
`dist/cli.js` 存在并 `import` 它；未构建时给出明确提示。**修改源码后必须 `npm run build`**，CLI 不直接跑 TS。

## 3. 架构与模块图

```
bin/pomchat.mjs
  └─ dist/cli.js            （esbuild 打包自 src/cli/index.ts，npm 依赖保持 external）
       ├─ src/cli/index.ts            参数解析、命令分发、进度/摘要/JSON 输出、退出码、SIGINT/SIGTERM 取消接线
       ├─ src/cli/subtitles.ts        ASS/SRT/LRC 零依赖解析（标签清理、说话人标签、时间平移/异常条目 warning、ASS Style 表）
       ├─ src/cli/subtitle-commands.ts importSubtitles()/projectFromSubtitles()：写 content/speakers、--ass-styles 映射、音频探测、exportRange
       ├─ src/cli/ass-styles.ts       ASS [V4+ Styles]/[V4 Styles] 解析、parseAssColor（alpha 反转）、上游映射/注释判定
       ├─ src/cli/ass-export.ts       export-ass：移植上游 assExport.ts（buildAssExport）+ 原子写文件 + --range
       ├─ src/cli/style-commands.ts   runStyleCli()：style list/get/set/set-batch/reset 与 preset 子命令参数/输出
       ├─ src/cli/snapshot-commands.ts runSnapshotCli()/SNAPSHOT_HELP_TEXT：自包含 snapshot 参数解析/JSON/退出码（index 在通用 parseArgs 前早退）
       ├─ src/cli/errors.ts           CliUsageError（CLI_USAGE → 退出 2）
       ├─ src/core/style.ts           listStyles/getStyle/setStyle/setStyleBatch/resetStyle + 预设 list/show/apply/save/export/import、原子写与格式保留
       ├─ src/core/snapshot.ts        renderSnapshot/selectSnapshotSubtitles/resolveSnapshotStyle：选字幕、样式合并、两遍渲染、尺寸上限、原子写、取消
       ├─ src/snapshot/*              BubbleSnapshot Root.tsx / BubbleSnapshotComposition.tsx / types.ts（气泡长图 Remotion 组合）
       ├─ src/core/project.ts         loadProject()：.pomchat → CliRenderConfig（解析相对资源路径、默认值、校验）
       ├─ src/core/validate.ts        validateProjectFile()：纯静态校验（一次收集全部 errors/warnings，不渲染/不联网；字幕引导）
       ├─ src/core/info.ts            inspectProject()：静态摘要（时长/帧数/字幕/说话人/图层/导出/缺失资源）
       ├─ src/core/init.ts            initProject() + 共享 buildProjectTemplate/installAudioAsset/assertProjectFileWritable
       ├─ src/schema/constants.ts     枚举、范围、默认值（与 project.ts / 组合实际使用对齐）
       ├─ src/schema/style-catalog.ts 样式单一事实来源：141 字段（含 snapshot 10）+ Markdown 7 条 + annotationDefaults + 中文说明/默认/范围/作用域
       ├─ src/schema/style-presets.ts 内置 6 套样式预设（default/default-light/dark-glass/neon/minimal-mono/top-annotation）
       ├─ src/schema/project-schema.ts buildProjectSchema()：draft 2020-12 自包含工程 JSON Schema（样式 defs 由 style-catalog 生成）
       ├─ src/core/doctor.ts          环境体检：版本、ffmpeg/ffprobe、浏览器、--ensure-browser
       └─ src/core/export.ts          exportVideo() / renderStill()：预处理 → fork worker → 原子替换产物
            ├─ src/core/remote-assets.ts   远端头像下载缓存（失败回退 AVATAR_PLACEHOLDER）
            ├─ src/core/parallel.ts        并行分段：CPU/并发计算、runConcatMp4、muxPcmAudioIntoVideo
            ├─ src/core/audio-viz.ts       ffmpeg 解码 PCM → audioVizGrid 分析 → 临时 .bin
            └─ fork(dist/worker.js, cwd=PACKAGE_ROOT, IPC)
                 └─ src/core/worker.ts（esbuild 打包自 src/core/worker.ts）
                      ├─ @remotion/bundler   bundle(src/remotion/Root.tsx)（按指纹缓存）
                      ├─ @remotion/renderer  ensureBrowser / openBrowser / selectComposition /
                      │                      renderMedia / renderFrames / renderStill
                      ├─ src/core/media-prep.ts    prepareInputProps、GIF 头像转码、背景视频规范化、FFmpeg 混流
                      ├─ src/core/media-server.ts  127.0.0.1 临时媒体服务 /media?path=...
                      ├─ src/core/static-frames.ts 静态帧复用（planFrames → renderFrames → ffconcat → ffmpeg）
                      ├─ src/core/binaries.ts      ffmpeg/ffprobe 解析、ffprobe 输出探测、macOS compositor 修补
                      └─ src/core/paths.ts         PACKAGE_ROOT / 缓存目录 / worker 路径 / 输出原子替换

Remotion 组合（由 @remotion/bundler 直接打包 TSX，不经过 esbuild）：
  src/remotion/*（Root / PodchatComposition / AudioViz* / audioViz* / textAssetLayout / types）
  src/components/chat/SharedChatBubbles.tsx
  src/fontPresets.ts
  src/utils/avatarFallback.ts
```

模块职责速查：

| 模块 | 职责 |
| --- | --- |
| `src/cli/index.ts` | `init` / `import-subs` / `from-subs` / `export-ass` / `snapshot` / `validate` / `info` / `schema` / `style` / `doctor` / `render` / `still`；snapshot 在通用 parseArgs 前早退（规范化前置 `--json` 下的 snapshot token；`snapshot --help --json` 输出单 JSON help）；参数解析（负数值/空串清晰报错、负数位置参数编码供 style set 使用、`--json` 前后置、`--version` 仅顶层、`--help --json` JSON envelope）；`render`/`still` 接 SIGINT/SIGTERM → AbortSignal（退出码 130）；`--json` 单对象输出（错误信封透传 `path/didYouMean/errors` 可选字段）；退出码 0 成功、1 运行/校验失败、2 用法错误、130 取消 |
| `src/cli/style-commands.ts` | `style` 子命令路由/选项校验（`--domain/--slide/--effective/--dry-run/--json-patch/--annotation/--no-lock/--with-layout`）、预设参数互斥、人类可读输出；用法错误抛 `CliUsageError`（退出 2） |
| `src/cli/errors.ts` | 共享 `CliUsageError` |
| `src/cli/snapshot-commands.ts` | 核心同事交付的自包含 snapshot CLI handler：选项解析（`-o/--output`、`--range/--limit/--exclude-annotations`、背景模式/颜色/自定义背景/平铺/模糊/亮度/留白/宽度/`--scale`、`--json/--help`）、JSON/人类摘要、错误信封（保留 `path/value/selectedCount/limit/maxLimit`）、退出码 0/1/2；`--help --json` 由 index 输出 JSON help |
| `src/core/snapshot.ts` | `renderSnapshot`：`loadProject`（`requireAudio:false`）、`resolveSnapshotStyle`（默认 ← `ui.bubbleSnapshot*` ← 命令行覆盖，枚举/颜色/范围校验 `SNAPSHOT_INVALID_STYLE`）、`selectSnapshotSubtitles`（visible+speaker、`--range` 重叠、最多 100 + `--limit`、默认含注释/`--exclude-annotations`）、预处理（远端头像缓存/背景图/宽度与 64MP 预检）、两遍渲染、`.part` 原子替换与清理、错误码映射、`AbortSignal` 取消 |
| `src/snapshot/**` | 独立 Remotion 组合：`Root.tsx`（`BubbleSnapshot`，fps30/1 帧，`calculateMetadata` 从 inputProps 读取 canvas）、`BubbleSnapshotComposition.tsx`（复用 `SharedChatBubbles` + 字体/图片 `delayRender`、`POMCHAT_SNAPSHOT_HEIGHT` 测高、背景/头像/内联图片/注释规则）、`types.ts`（`SnapshotStyle` 默认值、限额常量、高度标记） |
| `src/core/style.ts` | 样式路径解析（`speakers.<id>[.style].<field>`、`chatLayout.<field>`、`background.<field>`、`background.slides[i].<field>`、`fontPresets.<id>.<field>`）、上下文默认值（注释默认/动态 slide/派生字体 family）、值解析、validate 差异校验（新 error 不写）、原子写并保留缩进/换行/末尾换行/BOM、未知字段 didYouMean、no-op/限作用域 warning、预设 apply/save/export/import（桌面 `{speakers,annotations}` 兼容） |
| `src/cli/subtitles.ts` | 零依赖字幕解析器：`detectSubtitleFormat`、`parseSubtitleFile`；ASS（Format/Dialogue、`{...}`/`\N`/`\h`、Name→Style 回退、记录 assStyleName + 解析 Style 表）、SRT（多行、`,`/`.` 毫秒、HTML 标签剥离）、LRC（多标签展开、元数据忽略、同 start 合并、`--tail`）；`--offset` 平移/夹 0/丢弃、毫秒取整、结构化 warning |
| `src/cli/subtitle-commands.ts` | `importSubtitles`（`--replace` 防覆盖、speakers 合并/新 id 分配/left-right 交替、只写 content/speakers、写入后 validate、exportRange 溢出 warning）与 `projectFromSubtitles`（init 模板、音频复制/ffprobe 时长探测、`exportRange = [0, ceilMs(max(字幕末+0.2, 音频时长))]`、nextSteps）；`--ass-styles`：无样式表 `SUBS_NO_STYLES`、多学样取最频繁+warning、未知样式 fallback+warning、注释判定（`注释`→ANNOTATION/annotation）、已有 style 浅合并（映射覆盖、其余保留）、JSON 追加 stylesMapped/styleMappings/assStylesParsed |
| `src/cli/ass-styles.ts` | `parseAssStyleDefinitions`（`[V4+ Styles]` + 旧 `[V4 Styles]`/TertiaryColour；解析 Fontname/Fontsize/颜色/Bold/Outline/Shadow/Alignment/Margins 等）、`parseAssColor`（上游 `&HAABBGGRR`、alpha 反转、大小写/取整规则）、`mapAssStyleToSpeakerStyle`（上游 `getImportedSpeakerStyle`：bgColor/textColor/nameColor/avatarBorderColor/nameStrokeColor/nameStrokeWidth/borderColor/borderOpacity/opacity/borderWidth/fontFamily 与 fallback）、`findAssStyle`/`requireAssStyles` |
| `src/cli/ass-export.ts` | `buildAssExport`/`exportAssFile`：移植上游 `assExport.ts`（Script Info、23 列 `[V4+ Styles]`、注释 top+6 Alignment、配色公式、样式名去重 `_2`、事件排序/空文本跳过/`visible:false`→Comment、Markdown 原样保留/换行 `\N`、百分秒、BOM+CRLF）；`--range` 裁剪重定位；坏 content warning `EXPORT_ASS_SKIPPED_CONTENT`；同目录 `.part` 原子替换失败 `CLI_OUTPUT_WRITE_FAILED` |
| `src/core/project.ts` | 读取 `.pomchat`；移植上游 `sanitizeProjectConfig` + `getExportConfig` 的默认值与路径解析；校验 `exportRange` 与音频存在性；默认值来自 `constants.ts`；显式 `type:"annotation"` 合并 `DEFAULT_ANNOTATION_STYLE`；保留 `background.renderStartsAtZero`；字体 `family` 缺失时按 `deriveFontPresetFamily(key)` 派生 |
| `src/core/validate.ts` | 纯静态校验：结构/类型/枚举/范围/时间倒挂/speaker 引用/资源存在性（含 content 内本地 Markdown 图片 warning）/颜色白名单；字幕引导 `PROJECT_SUBTITLES_NOT_IMPORTED`（error）/`PROJECT_SUBTITLE_FILE_PRESENT`（warning）；样式字段由 `style-catalog.ts` 遍历生成校验，未知键 warning `PROJECT_UNKNOWN_STYLE_FIELD` + didYouMean，no-op/限作用域/UI-only/字体 family 缺失 warning，`ui.presets`/`ui.annotationPresets` 结构与样式字段校验；一次收集全部 `errors`/`warnings`（含 `PROJECT_*` 码），不发网络、不 bundle |
| `src/core/info.ts` | 静态摘要：归一化 fps/dimensions、composition 同规则时长、字幕/说话人/图层统计、背景类型、音频可视化、导出字段、校验问题 |
| `src/core/init.ts` | 脚手架：目录/文件/默认目标解析，最小完整工程 JSON，`--name`/`--audio`/`--force`，写入后自动 validate 并给 nextSteps；导出 `buildProjectTemplate`/`installAudioAsset`/`assertProjectFileWritable` 供 `from-subs` 复用 |
| `src/schema/constants.ts` | 工程枚举、范围、颜色白名单（hex/数值 rgb/hsl/35 个常见小写命名色）与默认值（`DEFAULT_CHAT_LAYOUT` 含 topFade、`DEFAULT_BUBBLE_STYLE`、`DEFAULT_ANNOTATION_STYLE`；与 `project.ts`/组合一致，供 schema/validate/init/style-catalog 共用） |
| `src/schema/style-catalog.ts` | 样式唯一元数据源：141 字段（speaker 8 / style 35 / layout 27 / background 7 / slide 48 / font 6 / snapshot 10 个 `ui.bubbleSnapshot*`）、Markdown 7 条语法与 ASS 内联说明、`ANNOTATION_DEFAULTS`、`STYLE_LIST_NOTES`、`deriveFontPresetFamily`、Levenshtein didYouMean 工具；schema/validate/style 命令/docs 生成均读取它 |
| `src/schema/style-presets.ts` | 6 套内置预设（name/description/scope/完整 style 与 annotationStyle/layout 建议）；`clonePreset`/`getBuiltinPreset` |
| `src/schema/project-schema.ts` | 生成 draft 2020-12、自包含（仅 `#/$defs/*`）的工程 JSON Schema（样式 defs 从 `style-catalog` 生成，含完整默认/中文说明/范围/枚举/颜色 pattern；`ui.presets`/`ui.annotationPresets` 内联 schema；保持 24 顶层属性、11 `$defs`）；供 `pomchat schema` 输出 |
| `src/core/export.ts` | 父进程编排：头像缓存、音频可视化预计算、临时产物路径、fork worker、进度转发、`replaceExportOutput`、并行分段（`runParallelExport`）、`AbortSignal` 取消、清理；`resolveExportFormatForOutput` 按扩展名选择 alpha 格式；`ExportCancelledError` |
| `src/core/parallel.ts` | 并行导出辅助：每段并发计算（`min(4, floor(cpu/2))`）、`runConcatMp4`（copy → libx264 重编码）、`muxPcmAudioIntoVideo`（PCM 混流） |
| `src/core/worker.ts` | 子进程渲染：bundle 缓存、浏览器准备、硬件/GL 回退重试策略、`renderMedia` 帧复用分支、音频 post-mux、`renderStill`、cancel 消息 → Remotion `cancelSignal` |
| `src/core/media-prep.ts` | 上游 `prepareInputProps`（绝对路径→本地媒体 URL、markdown 图片重映射、字体/GIF/背景处理；保留工程 `background.renderStartsAtZero`，仅在并行裁剪时强制 true）与 FFmpeg 混流（copy → PCM 回退） |
| `src/core/media-server.ts` | 127.0.0.1 临时媒体服务（`/media?path=...`），供浏览器加载本地媒体 |
| `src/core/remote-assets.ts` | 远端 `http(s)` 头像下载缓存（Node 全局 `fetch`，失败回退 `AVATAR_PLACEHOLDER`） |
| `src/core/static-frames.ts` | 静态帧计划与 ffconcat 编码（与上游 `electron/static-frames.cjs` 行为一致） |
| `src/core/audio-viz.ts` | 由 `electron/audioViz.ts` 移植（仅改 import 路径），把音频流式解码成分析网格文件 |
| `src/core/binaries.ts` | `POMCHAT_FFMPEG/FFPROBE` → macOS 修补目录 → `@remotion/compositor-*` → 包内本地 → PATH |
| `src/core/paths.ts` | `PACKAGE_ROOT` 定位、缓存根目录、worker 路径、Windows 安全的产物替换 |
| `src/core/doctor.ts` | 版本、二进制来源/版本、托管 Chrome Headless Shell 状态、`--ensure-browser` 下载 |

### 渲染数据流（`render`）

1. `loadProject`：校验 JSON、合并默认值（移植自上游 `App.tsx` 的 `DEFAULT_CHAT_LAYOUT` / `DEFAULT_BUBBLE_STYLE` /
   annotation 默认值）、把相对资源路径解析为绝对路径、解析气泡文本里的 markdown 图片、按 `start,end` 排序 `content`。
2. `exportVideo`：套用质量映射（`fast/balance/high` → `crf 28/20/14`、`x264Preset fast/veryfast/ultrafast`），
   裁剪范围（`exportRangeCustomized`）且非 `webm-alpha` 时置 `audioTranscodeCodec='pcm-16'`；生成同目录临时产物路径。
3. 预处理：远端 `http(s)` 头像下载到缓存（失败回退占位 SVG）；若 `audioPath` 存在且存在 `audio-viz` 图层，
   用 ffmpeg 解码音频生成分析网格 `.bin`，通过 `audioVizGridPath` 传给 worker。
4. fork `dist/worker.js`（`cwd=PACKAGE_ROOT`）发送 `{type:'render', payload}`：
   - `prepareInputProps`：本地文件映射为 `http://127.0.0.1:<port>/media?path=...`；GIF 头像转码为 mp4 缓存；
   - Remotion bundle 按源码+包指纹缓存到 `remotion-bundles/bundle-<hash>`；
   - `ensureBrowser` 确保 Chrome Headless Shell 存在，再 `openBrowser` → `selectComposition` → 渲染；
   - 本地音频且格式为 mp4/mov-alpha：先渲染无声视频，再由 ffmpeg post-mux（能 `-c copy` 则保留源音轨，否则回退 PCM）；
   - 纯静态场景（无 alpha、无 Remotion 内音频、jpg/png 静态资源）走 `renderFrames` + ffconcat 稀疏帧复用，否则 `renderMedia`；
   - 硬件/GL 失败按上游策略自动回退（ANGLE→SwiftShader、硬件编码→软件编码）；
   - 返回 `result`（诊断含 `captureMode`、`audioPipeline`、`audioMuxMode`、`outputMedia` 等）。
5. 父进程 `replaceExportOutput` 原子替换到 `-o` 路径，清理临时分析文件；失败时清理临时产物。

### 静帧数据流（`still`）

复用同一套 `loadProject` / `prepareConfigForWorker` / worker bundle 缓存；worker 走 `still` 分支：
清空 `inputProps.audioPath`（无声输出；音频可视化仍用预计算网格）、强制不透明背景，
`frame = clamp(round(--time × fps), 0, durationInFrames-1)`，`renderStill` 输出 PNG（ANGLE 失败回退 SwiftShader）。
`--time` 以导出区间起点为 0 秒（与 composition 帧 0 对齐），超出范围报 `CLI_TIME_OUT_OF_RANGE`。
`--frame <n>`（整数 >= 0，与 `--time` 互斥）由 CLI 先按 `computeDurationInFrames` 校验 `n < durationInFrames`
（越界报 `CLI_TIME_OUT_OF_RANGE`），再以 `timeSeconds = n / fps` 传给 `renderStill`，保证 composition 帧精确对齐；
JSON 额外带 `requestedFrame`。

### 字幕导入数据流（`import-subs` / `from-subs`）

- `import-subs`：`readProjectDocument` 读工程（不启动浏览器/不渲染）→ 检查 `content`/`speakers` 类型 → 非空
  `content` 无 `--replace` 抛 `CLI_CONTENT_EXISTS` → `parseSubtitleFile`（零依赖解析，毫秒取整 + `--offset`，
  坏条目 warning 丢弃）→ 说话人标签映射到已有或新增 `speakers`（新 speaker 不写 style，side 交替）→ 仅覆盖
  `content` 与 `speakers` 写回工程 → `validateProjectFile`；内容 end 超出原 `exportRange.end` 记
  `SUBS_CONTENT_BEYOND_EXPORT_RANGE` warning；`warnings` = 解析警告 + 范围警告 + 校验警告。
- `from-subs`：解析字幕 → `resolveInitTarget(-o)` → `assertProjectFileWritable` → 可选 `installAudioAsset` 复制
  音频并用 `resolveFfprobeBinary`/`getFfmpegProbeJson` 探测时长（失败 `SUBS_AUDIO_DURATION_UNKNOWN` warning）→
  `exportRange = {start:0, end: ceilMs(max(字幕最大 end + 0.2, 音频时长 ?? 0))}` → `buildProjectTemplate`（30fps /
  1280x720 / 默认导出字段，`subtitleFormat`=实际格式）→ 写入由字幕生成的 `speakers`/`content` → 自动 `validate`
  并生成 `nextSteps`。`--replace` 为 `--force` 别名。详细解析/映射规则见决策 09。
- `--ass-styles`（仅 `.ass`；SRT/LRC 在 CLI 阶段报 `CLI_USAGE`）：`parseAssStyleDefinitions` 读 `[V4+ Styles]`/
  `[V4 Styles]`；无 Style 行 → `requireAssStyles` 抛 `SUBS_NO_STYLES`（不写文件/不复制音频）。`buildSpeakerAssignment`
  按每个说话人条目的 Style 计数取最频繁（并列取首次出现；多学样 warning `SUBS_MULTIPLE_ASS_STYLES`；未定义样式
  warning `SUBS_UNKNOWN_ASS_STYLE` 并回退默认映射），样式名/标签含 `注释` 判为 annotation（新建 id 优先
  `ANNOTATION`、side center、showAvatar false）。映射字段来自上游 `getImportedSpeakerStyle`（OutlineColour→
  bgColor/avatarBorderColor/nameStrokeColor、PrimaryColour→textColor/nameColor、BackColour→borderColor/
  borderOpacity、Outline→两处宽度 round、alpha 反转→opacity、Fontname→fontFamily）；已有 speaker 的 style
  浅合并覆盖（其余键保留），新 speaker 只写映射字段；`Fontsize/Bold/Shadow/Alignment/Margins` 只解析不映射。
  不带 `--ass-styles` 完全走旧逻辑，不输出新字段。

### ASS 导出数据流（`export-ass`，决策 11）

- `readProjectDocument` 读工程（不要求工程通过 validate；仅检查 `speakers` 为对象、`content` 为数组，否则
  `PROJECT_INVALID_TYPE`）→ `buildAssExport` 把 `content[]` 映射为事件（跳过非对象/非法时间并 warning
  `EXPORT_ASS_SKIPPED_CONTENT`，空文本跳过；`visible:false` 记 `Comment`；`--range` 过滤重叠并裁剪到 0）→
  每个 speaker（空时上游回退 `A` + 默认 Arial 样式）按 `DEFAULT_SPEAKER_STYLE + speaker.style` 生成 23 列样式
  （`Fontname` 首字体、`Fontsize`、`PrimaryColour/SecondaryColour`←textColor、`OutlineColour`←bgColor+opacity、
  `BackColour`←borderColor+borderOpacity、`Bold`←fontWeight、`Outline`←borderWidth、`Shadow`←shadowSize、
  `Alignment`←side 1/2/3 或注释 `annotationAlign` 且 top +6、`MarginL/R`←margin、`MarginV`←paddingY；相同样式
  共享同名，同名不同样式追加 `_2`…）→ 拼接 UTF-8 BOM + CRLF 文本 → 同目录 `.part` 临时文件 + `replaceExportOutput`
  原子替换，失败清理并 `CLI_OUTPUT_WRITE_FAILED`。Markdown 文本按上游原样保留（只把换行转 `\N`）。

### 气泡长图数据流（`snapshot`，决策 12）

- `snapshot` 在 `src/cli/index.ts` 的通用 `parseArgs` 之前早退到 `runSnapshotCli`：扫描时将命令行选项值跳过，定位
  `snapshot` token 后规范化为 `['snapshot', ...其余参数]`，因此 `--json` 前置/后置、`snapshot --help` 与错误信封都
  保持单 JSON 输出（`snapshot --help --json` 由 index 返回 `{ok:true,command:"help",help:SNAPSHOT_HELP_TEXT}`）。
- `runSnapshotCli` 解析选项（`-o` 必填、`--range/--limit/--exclude-annotations`、`--background-mode/color/
  custom-background/sizing/tile-align/blur/brightness/side-padding/bubble-width/scale`、`--json/--help`）→
  `loadProject(project, { requireAudio: false })` → `renderSnapshot(project, {...})`；不写回工程（覆盖仅本次）。
- **样式合并**：`resolveSnapshotStyle` 按 `SNAPSHOT_STYLE_DEFAULTS ← project.ui.bubbleSnapshot* ← 命令行覆盖`，
  以样式目录元数据校验枚举/颜色/范围（错误 `SNAPSHOT_INVALID_STYLE` + `path: ui.<field>`）。
- **选择字幕**：`content[]` 中 `visible !== false` 且 speaker 存在；`--range s-e` 按 `item.end > start &&
  item.start < end` 重叠筛选；默认包含注释字幕（与视频一致），`--exclude-annotations` 对齐桌面选择器；
  最多 100 条，`--limit` 为上限（1–100；`SNAPSHOT_INVALID_LIMIT` / `SNAPSHOT_TOO_MANY_SUBTITLES` 含
  `selectedCount/limit/maxLimit`）；空选择 `SNAPSHOT_EMPTY`。
- **两遍渲染**：父进程先做宽度/64MP 预检（任一边 > 16384 或总像素 > 64,000,000 在 fork 前 `SNAPSHOT_TOO_LARGE`）→
  worker 第 1 遍 `renderStill` 以 `round(snapshotWidth) × 16` 画布测高（组合等待字体/背景图/所有 `<img>` 后
  `console.log('POMCHAT_SNAPSHOT_HEIGHT:<h>')`，worker `onBrowserLog` 收集，`h = ceil(getBoundingClientRect().height)`；
  临时 PNG 即删）→ 检查终稿尺寸（`round(snapshotWidth*scale) × round(h*scale)` 超边/64MP 报 `SNAPSHOT_TOO_LARGE`）→
  第 2 遍 `renderStill` 以最终画布 + wrapper `transform: scale(scale)`（`transform-origin: top left`）出图（透明模式
  `omitBackground`，PNG colorType 6 RGBA）。`snapshot` 单独 bundle 入口（`src/snapshot/Root.tsx`）与缓存指纹
  包含 `src/snapshot/**`；输出同目录 `.part` 写完后 `replaceExportOutput` 原子替换，失败清理占位/测高临时文件。
- 背景模式：`project`（`background.image`，视频扩展名忽略；纯色 fallback 深色 `#0f172a` / `ui.isDarkMode:false`
  时 `#f8fafc`）、`transparent`、`solid`（`backgroundColor`）、`custom-image`（`ui.bubbleSnapshotCustomBackgroundImage`
  或命令行覆盖；`fit-width`/`tile` + `tile-align` + blur/brightness 仅图片背景生效；缺失图片 warning 回退底色）。
- 结果 JSON 含输入/输出尺寸、`snapshotWidth/Height`、`exportScale`、`contentWidth/canvasWidth`、`subtitles[]`、
  `style`、`backgroundImageSrc`、耗时、`browserGl`、`warnings`；错误码 `SNAPSHOT_*`；核心 `AbortSignal` 取消抛
  `ExportCancelledError`（`EXPORT_CANCELLED`）。

### 样式控制数据流（`style`，决策 10）

- **目录**：`src/schema/style-catalog.ts` 定义 141 字段（含 snapshot 域 10 个 `ui.bubbleSnapshot*`）+ 7 条 Markdown 语法 + `ANNOTATION_DEFAULTS` + notes。`project-schema.ts` 的样式 defs 由目录生成；`validate.ts` 的样式字段校验遍历目录生成；`docs/STYLE_REFERENCE.md` 由 `scripts/generate-style-reference.mjs` 调用 `style list/preset list --json` 生成。
- **读取**：`style list [project]`/`get` 读取 `.pomchat` 原始文档（不触发 `loadProject` 的音频/资源解析），按路径模板解析具体路径；`explicit`/`value` 来自原始 JSON，`default/effective` 按上下文计算（显式注释说话人用 `DEFAULT_ANNOTATION_STYLE`；slide 动态默认按 index/画布；字体 family 缺失时用 `deriveFontPresetFamily`；`paddingLeft/Right` 生效值回退 `paddingX`）。
- **修改**：`style set`/`set-batch`/`reset`/`preset apply/save/import` 先克隆文档，在副本上改字段/应用预设/合并 `ui.presets`，然后调用 `validateProjectDocument` 对比修改前后的 errors；只要出现新 error（或路径解析失败）就不写文件。写文件时检测原文件的缩进/换行(`CRLF`/`LF`)/末尾换行/BOM，`JSON.stringify` 后原子替换（同目录临时文件 → `replaceExportOutput`）。`--dry-run` 不写。`style set` 值解析：字符串/enum/color 允许裸值（含双/单引号包裹）；number/integer/boolean/colorArray 需 JSON 字面量；CLI 会把独立的负数位置参数编码后传给 `style` 命令。
- **预设**：`src/schema/style-presets.ts` 内置 6 套（完整 `style`/`annotationStyle` 具体值 + 建议 `layout`）。`apply` 按目标选择 `style`/`annotationStyle`（项目 `ui.presets`/`ui.annotationPresets` 优先，其次内置），写入 `{...contextDefaults, ...existingStyle, ...presetStyle}` + `preset`/`lockPreset`（`--no-lock` 关）；`--with-layout` 才应用 `layout`。`--annotation` 目标为 `speakers.ANNOTATION`（不存在时按 `ANNOTATION_DEFAULTS.speaker` 创建）；`--speaker <id>` 必须存在且若说话人 `type:"annotation"` 按注释样式/scope 处理。`save` 将当前 speaker 样式（合并上下文默认）写入 `ui.presets`/`ui.annotationPresets` 的 `{style,avatar,side}`；`export` 输出 `{speakers,annotations}`（工程 ui 集合 + 被说话人 `preset` 引用的内置预设）；`import` 兼容导出文件、`ui.presets`/`ui.annotationPresets`、顶层 `annotations`、工程 `speakers`/扁平 map，payload 归一化与桌面一致，重名追加 ` (2)`，写前同样做 validate 新 error 检查。
- **validate 增强**：未知样式键 warning（不升级 error）；`ui.presets`/`ui.annotationPresets` 结构校验；`PROJECT_FONT_FAMILY_MISSING`（本地字体也缺失时只报 `PROJECT_MISSING_ASSET` 不叠加）；no-op/限作用域 warning（`PROJECT_STYLE_FIELD_NO_EFFECT`/`PROJECT_STYLE_FIELD_LIMITED_SCOPE`）；`PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS`；`PROJECT_UI_ONLY_FIELD`。噪声控制：普通说话人 `style.margin` 不在 validate 告警（仅 `style set`），`slides[].fit/position` 在 validate 仅对非 overlay 的 image/缺省类型告警（`style set` 对所有类型告警）。
- **修复**：`loadProject` 保留 `background.renderStartsAtZero`，`media-prep` 不再覆盖用户值（仅并行裁剪强制 true）；显式 `type:"annotation"` 说话人合并 `DEFAULT_ANNOTATION_STYLE`；`fontPresets.*.family` 缺失时派生 `PomChat_Font_<id>`。

## 4. 缓存与临时文件

| 位置 | 内容 | 说明 |
| --- | --- | --- |
| `~/.config/pomchat-cli/cache/` | 缓存根 | 可用 `POMCHAT_CACHE_DIR` 覆盖（测试/CI 建议指向临时目录） |
| `…/cache/remotion-bundles/` | Remotion bundle | 指纹 = 平台+架构+`package.json`+`src/fontPresets.ts`+`src/utils/avatarFallback.ts`+`src/remotion/**`+`src/components/chat/**` 的大小与 mtime；最多保留 2 份 |
| `…/cache/avatar-gif-transcodes/`、`background-video-transcodes/` | 转码缓存 | sha1(路径+size+mtime) 命名 |
| `…/cache/remote-assets/` | 远端头像缓存 | sha1(URL) 命名 |
| `…/cache/remotion-compositor-bin/` | macOS 修补后的 compositor | 仅 macOS 使用 |
| `<package>/node_modules/.remotion/chrome-headless-shell/` | Remotion 托管浏览器 | 位置由 Remotion 按 cwd 向上找 `package.json` 决定，所以 worker/doctor 子进程 `cwd=PACKAGE_ROOT` |
| 输出同目录 `.<name>.<pid>.<ts>.part<ext>` | 临时视频/静帧 | 成功后重命名；失败即删 |
| 系统临时目录 `pomchat-audio-viz-*.bin`、`pomchat-frames-*`、`.pomchat-postmux-*` | 音频分析网格 / 静态帧 / post-mux | 各自 `finally` 清理 |

上游克隆 `.ref/` 仅用于第一阶段比对，已写入 `.gitignore` 并在交付前删除，不属于交付物。

## 5. 约定

- **运行时**：Node >= 24（本机 v24.22.1 / npm 11.19.1），ESM（`"type": "module"`）。Remotion 系列固定
  `4.0.550`，React/React DOM 固定 `19.2.4`，esbuild 固定 `0.28.1`；不要引入 electron / electron-builder /
  node-pty / biliup。依赖清单与版本见 `package.json`（精确版本，不用 `^`）。
- **构建**：Node 侧源码在 `src/cli`、`src/core`，由 `scripts/build.mjs` 用 esbuild 打成 `dist/cli.js` 与
  `dist/worker.js`（`packages: 'external'`、`format: 'esm'`、`target: 'node24'`）。新增核心模块要被入口
  import 才会进包；新增 worker 侧依赖要确认 `dist/worker.js` 里能解析到（npm 包从 `PACKAGE_ROOT/node_modules` 解析）。
- **类型检查**：`tsconfig.json` 为 `noEmit` + bundler 解析，覆盖全部 `src/**/*.ts(x)`。Node 侧 import 写 `.js`
  后缀（沿用 esbuild+Node ESM 习惯）；组合内部保持上游无后缀 import。
- **上游组合文件**：`src/remotion/**`、`src/components/chat/SharedChatBubbles.tsx`、`src/fontPresets.ts`、
  `src/utils/avatarFallback.ts` 保持与上游一致；确需修改时同步更新 `NOTICE.md` 与决策记录。
  Node 侧不要 import `SharedChatBubbles.tsx`（会把 React/JSX 拉进 CLI bundle）；只可 import 纯 TS 的
  `src/remotion/audioVizGrid.ts`、`audioVizAnalysis.ts`、`audioVizLayout.ts` 等。
- **路径**：所有工程资源在 `loadProject` 里解析为绝对路径；worker 内不再猜测工程目录。worker 进程
  `chdir(PACKAGE_ROOT)` 以固定浏览器缓存与 `node_modules` 解析。
- **CLI 契约**：`--json` 时 stdout 只输出一个 JSON 对象（成功 `ok:true`，失败 `ok:false,error:{code,message}`）；
  进度与 warning 在非 JSON 模式下写 stderr。`--json` 可置于子命令前/后，错误信封 `command` 取真实子命令（无法确定
  为 `null`）；`--help --json`/裸 `--json` 输出 `{ok:true,command:"help",help}`；`--version` 仅顶层生效（子命令内
  为 `CLI_USAGE`）。退出码：0 成功、1 渲染/环境/校验失败、2 用法错误、130 导出取消。
  - `validate`：输出 `{ok,command:"validate",project,valid,errors:[{code,path,message}],warnings,summary}`；
    `ok == valid`，有 error 退出 1（文件不可读/JSON 非法/非对象也是该报告形状，`errors[0]` 为既有 `PROJECT_*` 码）。
  - `info`：输出摘要对象（含 `valid/errors/warnings`）；只要文件可解析为 JSON 对象就退出 0。
  - `schema`：默认 stdout 纯 schema JSON；`--json` 输出 `{ok:true,command:"schema",schema}`；`--out` 写文件。
  - `init`：输出 `{ok:true,command:"init",project,title,created,audio,valid,errors,warnings,summary,nextSteps}`；
    已有目标且无 `--force` 为 `CLI_TARGET_EXISTS`；`--audio` 源缺失为 `PROJECT_NOT_FOUND`；空白 `--name`/目标是
    目录为 `CLI_INVALID_OPTION`（退出 1，见决策 07 错误码→退出码表）。
  - `still --frame <n>`：JSON 在原有字段（含 `frame`）上加 `requestedFrame`；与 `--time` 互斥（退出 2）；负数/
    空串/小数等非法取值统一 `CLI_USAGE`（退出 2）。
  - 取消：`render`/`still` 监听 SIGINT/SIGTERM → `AbortController.abort()` → 核心取消 API；`--json` 输出
    `{ok:false,command,error:{code:"EXPORT_CANCELLED",message:"Export cancelled"}}`，非 JSON stderr 提示，退出码
    130；重复信号忽略，监听在 `finally` 移除，无输出/`.part` 残留。
  - `import-subs`：输出 `{ok:true,command:"import-subs",project,subtitle,format,imported,speakers,speakersAdded,
    durationSeconds,replaced,exportRange,warnings,valid,errors,summary}`；非空 content 未 `--replace` 为
    `CLI_CONTENT_EXISTS`（退出 1，文件不变）；字幕缺失/空/格式错为 `SUBS_NOT_FOUND`/`SUBS_EMPTY`/
    `SUBS_INVALID_FORMAT`（退出 1）；扩展名不支持等为 `CLI_USAGE`（退出 2）。
  - `from-subs`：输出 `{ok:true,command:"from-subs",project,projectPath,title,subtitle,format,audio,created,
    imported,speakers,speakersAdded,durationSeconds,exportRange,valid,errors,warnings,summary,nextSteps}`；目标
    冲突 `CLI_TARGET_EXISTS`、`--audio` 源缺失 `PROJECT_NOT_FOUND`、目标为目录 `CLI_INVALID_OPTION`（均退出 1）；
    用法错误（扩展名/空 `--title`/`--speaker`/`--offset`/`--tail`/`-o`/`--audio`）`CLI_USAGE`（退出 2）。
  - `--ass-styles`（import-subs/from-subs）：仅 `.ass`（否则 `CLI_USAGE` 2）；成功时上述两个命令 JSON 追加
    `stylesMapped`（数量）、`assStylesParsed`（Style 行数）、`styleMappings:[{speakerId,speakerName,styleName,
    annotation,fields}]`；无样式表 `SUBS_NO_STYLES`（退出 1）；警告 `SUBS_MULTIPLE_ASS_STYLES`/
    `SUBS_UNKNOWN_ASS_STYLE`。不带该选项不输出这些字段。
  - `export-ass`：输出 `{ok:true,command:"export-ass",project,outputPath,title,dimensions,range,styles,styleNames,
    dialogues,comments,events,bytes,warnings}`；`-o` 缺失/空、未知选项、非法 `--range` 为 `CLI_USAGE`（退出 2）；
    工程错误/`PROJECT_INVALID_TYPE`/`CLI_OUTPUT_WRITE_FAILED` 退出 1；`EXPORT_ASS_SKIPPED_CONTENT` warning。
  - `snapshot`：由 `src/cli/snapshot-commands.ts` 自包含处理；成功 `{ok:true,command:"snapshot",project,...SnapshotRenderResult}`
    （`outputPath,width,height,snapshotWidth,snapshotHeight,exportScale,contentWidth,canvasWidth,subtitleCount,
    subtitles[],range,limit,style,backgroundImageSrc,elapsedMs,workerElapsedMs,browserGl,message,warnings`）；
    失败 `{ok:false,command:"snapshot",error:{code,message,path?,value?,selectedCount?,limit?,maxLimit?}}`；退出码
    0/1/2；`--json` 前置/后置均可；`snapshot --help --json` 返回 `{ok:true,command:"help",help:SNAPSHOT_HELP_TEXT}`。
    错误码 `SNAPSHOT_INVALID_OUTPUT`/`SNAPSHOT_EMPTY`/`SNAPSHOT_INVALID_RANGE`/`SNAPSHOT_INVALID_LIMIT`/
    `SNAPSHOT_TOO_MANY_SUBTITLES`/`SNAPSHOT_INVALID_STYLE`/`SNAPSHOT_TOO_LARGE`/`SNAPSHOT_HEIGHT_MEASURE_FAILED`/
    `SNAPSHOT_RENDER_FAILED`（兜底 `SNAPSHOT_FAILED`），取消 `EXPORT_CANCELLED`。
  - `style list|get|set|set-batch|reset|preset ...`：`command:"style"`，`action` 标识动作；输出字段与 JSON 形状见
    决策 10 与下方「样式控制数据流」。`--json` 错误信封 `{ok:false,command:"style",error:{code,message,path?,didYouMean?,errors?}}`；
    用法错误退出 2，路径/字段/校验/文件错误退出 1；`style set`/`set-batch`/`reset`/`preset apply` 成功输出含
    `changed/dryRun/valid/errors/warnings/affectedRender`（apply 无 `dryRun/affectedRender`）。
  详细契约见 `docs/decisions/07-agent-cli-schema.md`、`docs/decisions/09-subtitle-import.md`、
  `docs/decisions/10-style-control.md` 与 `docs/decisions/11-ass-style-mapping.md`。
- **错误码与退出码**：`PROJECT_NOT_FOUND` / `PROJECT_INVALID_JSON` / `PROJECT_INVALID_SHAPE` /
  `PROJECT_INVALID_RANGE` / `PROJECT_MISSING_AUDIO` / `PROJECT_MISSING_FIELD` / `PROJECT_INVALID_TYPE` /
  `PROJECT_INVALID_VALUE` / `PROJECT_UNKNOWN_SPEAKER`（error）；`PROJECT_MISSING_ASSET`（含 `content[].text`
  内本地 Markdown 图片）/ `PROJECT_AUDIO_VIZ_NO_AUDIO`（warning，path 精确到 `background.slides[i]`）/
  `PROJECT_SUBTITLE_FILE_PRESENT`（warning：content 空但工程目录顶层有 `.ass/.srt/.lrc`）/
  `SUBS_CONTENT_BEYOND_EXPORT_RANGE` / `SUBS_AUDIO_DURATION_UNKNOWN` / `SUBS_MULTIPLE_ASS_STYLES` /
  `SUBS_UNKNOWN_ASS_STYLE` / `SUBS_SKIPPED_*` / `SUBS_TIME_CLAMPED` / `EXPORT_ASS_SKIPPED_CONTENT`
  （字幕/ASS 导入与导出 warnings）；snapshot 错误码 `SNAPSHOT_INVALID_OUTPUT` / `SNAPSHOT_EMPTY` /
  `SNAPSHOT_INVALID_RANGE` / `SNAPSHOT_INVALID_LIMIT` / `SNAPSHOT_TOO_MANY_SUBTITLES` / `SNAPSHOT_INVALID_STYLE` /
  `SNAPSHOT_TOO_LARGE` / `SNAPSHOT_HEIGHT_MEASURE_FAILED` / `SNAPSHOT_RENDER_FAILED`（兜底 `SNAPSHOT_FAILED`）；
  `STYLE_UNKNOWN_FIELD`（附 `error.didYouMean`）/ `STYLE_INVALID_PATH` /
  `STYLE_UNKNOWN_PRESET` / `STYLE_PRESET_SCOPE` / `STYLE_INVALID_TARGET` / `STYLE_PRESET_FILE_INVALID` /
  `STYLE_INVALID_PRESET_NAME`（样式命令 error，退出 1）；样式相关 warning：`PROJECT_UNKNOWN_STYLE_FIELD`（含
  message didYouMean）、`PROJECT_FONT_FAMILY_MISSING`、`PROJECT_STYLE_FIELD_NO_EFFECT`、
  `PROJECT_STYLE_FIELD_LIMITED_SCOPE`、`PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS`、`PROJECT_UI_ONLY_FIELD`。

  | 错误码 | 退出码 | 说明 |
  | --- | --- | --- |
  | `CLI_USAGE` | 2 | 用法错误：未知命令/选项、缺参数、缺 `-o`、负数值/空串/非法数值选项、`--time`/`--frame` 同用、`render --frame`、子命令内 `--version` |
  | `EXPORT_CANCELLED` | 130 | `render`/`still` 运行中收到 SIGINT/SIGTERM（`message` 固定 `"Export cancelled"`） |
  | `CLI_INVALID_OPTION` | 1 | 特例：`init` 空白 `--name`、目标路径是目录等运行期非法目标；直接调核心 API 时非法 quality/hardware/concurrency/time 也用它 |
  | `CLI_TIME_OUT_OF_RANGE` | 1 | `still --time`/`--frame` 超出可渲染范围 |
  | `CLI_TARGET_EXISTS` / `CLI_OUTPUT_WRITE_FAILED` | 1 | `init`/`from-subs` 目标已存在且无 `--force`、同名音频资产冲突 / `schema --out` 写文件失败 |
  | `CLI_CONTENT_EXISTS` | 1 | `import-subs` 目标工程已有非空 `content[]` 且未传 `--replace` |
  | `SUBS_NOT_FOUND` / `SUBS_EMPTY` / `SUBS_INVALID_FORMAT` | 1 | 字幕文件不可读 / 空或无可用条目 / ASS 缺 `[Events]`/`Format`、SRT 无 `-->` 或合法时间、LRC 无时间标签 |
  | `SUBS_NO_STYLES` | 1 | `--ass-styles` 但 ASS 文件没有 `[V4+ Styles]`/`[V4 Styles]` 的 `Style:` 定义（不写工程/不复制音频） |
  | `SNAPSHOT_INVALID_OUTPUT` / `SNAPSHOT_EMPTY` / `SNAPSHOT_INVALID_RANGE` / `SNAPSHOT_INVALID_LIMIT` / `SNAPSHOT_TOO_MANY_SUBTITLES` / `SNAPSHOT_INVALID_STYLE` / `SNAPSHOT_TOO_LARGE` / `SNAPSHOT_HEIGHT_MEASURE_FAILED` / `SNAPSHOT_RENDER_FAILED` / `SNAPSHOT_FAILED` | 1 | 气泡长图输出非 `.png`/缺 `-o`、无可选字幕、range/limit 非法、超 100 条、样式覆盖非法、超 16384px 或 64MP、测高/渲染失败（`--json` 错误可带 `path/value/selectedCount/limit/maxLimit`） |
  | `PROJECT_SUBTITLES_NOT_IMPORTED` | 1 | 校验错误：`content[]` 为空且 `assPath` 非空；消息指向 `import-subs`/`from-subs` |
  | `STYLE_UNKNOWN_FIELD` | 1 | 样式路径/字段未知；`error.didYouMean` 给最近路径，`style set` 不写文件 |
  | `STYLE_INVALID_PATH` | 1 | 样式路径非法，或父对象（speaker/slide/fontPreset）不存在；`style` 不凭空创建父对象 |
  | `STYLE_UNKNOWN_PRESET` / `STYLE_PRESET_SCOPE` / `STYLE_INVALID_TARGET` / `STYLE_PRESET_FILE_INVALID` / `STYLE_INVALID_PRESET_NAME` | 1 | 预设未知 / scope 不匹配 / apply/save 目标不存在 / 预设文件非对象或无预设 / 空白预设名 |
  | `CLI_MISSING_OUTPUT` | 1 | 仅在直接调用核心 API `exportVideo`/`renderStill` 时出现；CLI 缺 `-o` 报 `CLI_USAGE`（退出 2） |
  | `PROJECT_*` | 1 | 工程不可读/非法 JSON/缺音频等运行/校验错误；`validate` 以完整校验报告形式返回 |
  | `RENDER_FAILED` / `PROJECT_ERROR` | 1 | 无具体 code 的兜底错误（CLI `main` 兜底为 `RENDER_FAILED`；`validate` 读取阶段意外错误兜底 `PROJECT_ERROR`） |

  完整映射见 `docs/decisions/07-agent-cli-schema.md`。
- **Schema 与 validate**：共享 `src/schema/constants.ts` 与 `src/schema/style-catalog.ts`；schema 为 draft 2020-12、
  自包含无外部 `$ref`。样式字段属性/默认/描述由 `style-catalog.ts` 生成到 schema，`validate.ts` 也遍历同一目录
  生成类型/范围/枚举/颜色校验（测试断言目录字段集合 == schema 属性集合 == validate 路径覆盖，仅排除明确列出的
  容器/非样式键）。validate 额外检查 `end > start`、speaker 引用（含隐式 `ANNOTATION`）、本地资源存在性（含
  content 内本地 Markdown 图片 warning）、未知样式键 warning（不升级 error，保持 `additionalProperties:true`）、
  字体 family 缺失 warning、no-op/限作用域 warning 与 UI-only warning。非空字符串用 `trim()` + schema
  `pattern:"\\S"` 对齐；颜色白名单（hex、数值 rgb/rgba/hsl/hsla、35 个常见小写命名色）schema/validate 共用
  `COLOR_PATTERN`。改样式字段/默认/范围时顺序：改 `style-catalog.ts`（必要时 `constants.ts`/`style-presets.ts`）→
  `npm run build` → `npm run docs:style` 重新生成 `docs/STYLE_REFERENCE.md` → 跑 `npm test`（含目录↔schema↔validate
  一致性断言）与 `smoke:style`。决策 04/07/10。
- **字幕导入**：`src/cli/subtitles.ts` 手写零依赖解析（不新增 npm 包）；`from-subs` 复用 `init` 模板与音频安装，
  用现有 `binaries.ts` ffprobe 探测时长；ASS/SRT/LRC 只保留文本/时间/说话人，不加 `--ass-styles` 时不保留样式；
  仅 UTF-8、仅 `.ass/.srt/.lrc`。规则见决策 09；改解析规则时同步 `fixtures/subs` 与 `docs/decisions/09`。
- **ASS 样式映射/导出**：`ass-styles.ts` 的颜色解析/字段映射逐条对齐上游 `AssImportModal.tsx`，`ass-export.ts`
  逐函数移植上游 `assExport.ts`（见 NOTICE）；不新增 npm 依赖。`--ass-styles` 只映射上游列出的字段（不映射
  Fontsize/Bold/Shadow/Alignment/Margins），不写 `ui.presets` 的 `ASS:<Style>:<epoch>`；`export-ass` 保持上游
  格式（BOM+CRLF、Markdown 原样保留仅换行→`\N`）。规则见决策 11；改映射时同步 `fixtures/ass`、`scripts/test-ass.mjs`
  与决策 11。
- **样式控制**：`style-catalog.ts` 是样式唯一元数据来源；不要在 `project-schema.ts`/`validate.ts`/`style` 命令里
  手写第二份样式字段表。样式写命令必须保留未知字段/缩进/换行/BOM 并原子替换；写前用 `validateProjectDocument`
  对比新 error，出现新 error 不写。无效果/仅注释/仅多轨/被遮蔽字段必须在目录 `affectsRender/scopeNotes` 标注并
  在 `validate` 或 `style set` 给 warning。snapshot 已支持（`ui.bubbleSnapshot*` 10 字段 + `pomchat snapshot`，
  决策 12）；ASS 样式映射/导出见决策 11；`style` 命令不包含桌面 UI 交互与 `still --transparent`。规则见决策 10。
- **气泡长图 snapshot**：核心模块 `src/snapshot/**`、`src/core/snapshot.ts`、`src/cli/snapshot-commands.ts` 由核心
  同事维护；CLI index 只在通用 parseArgs 前早退并补 help/`--help --json`，不重复解析 snapshot 选项。限制：
  ≤100 条、输出任一边 ≤16384px/总像素 ≤64MP、仅 PNG、GIF/视频头像取单帧、Markdown 内联图片失败替换透明像素；
  两遍 renderStill 测高+终稿，`ui.bubbleSnapshot*` 可用 `style set` 持久化或命令行覆盖（不写回）。详见决策 12。
- **验证门槛**：改动后至少跑 `npm run typecheck && npm run build && npm test`（涉及 CLI/Schema/文档时再跑
  `npm run qa`）以及 `npm run smoke`；涉及样式/目录/预设时再跑 `npm run test:style`、`npm run smoke:style`，改过
  目录字段后跑 `npm run docs:style`；涉及组合/上游同步时再跑 `still` 并目检 PNG 或对比帧 md5。

## 6. 已知坑与上游行为

1. **`clearBubblesBefore` 会清掉注释气泡**：上游 `getActiveBubbleItems` 按 `start` 排序，遇到 `clearBubblesBefore`
   时清空当前所有活动项（包括更早出现的 annotation）。示例工程因此不使用它，而用 `maxVisibleBubbles: 3` 轮换气泡。
2. **硬件编码的像素格式**：NVENC 输出 ffprobe 显示 `yuvj420p`（full range），软件 libx264 为 `yuv420p`；验证脚本
   不要断言死 `yuv420p`。
3. **音频 post-mux 时长**：本地音频在 mp4/mov-alpha 下先渲染无声视频再 `-c copy` 音轨；AAC 流复制会多出约 1 帧
   （样例 8.000s 视频 + 8.021s 音频）。裁剪范围（`exportRangeCustomized` 或 `--range`）走 `pcm_s16le` 转码，
   样例 `--range 2-4` 得到视频/音频均精确 2.000s（上游 raw-AAC 同步修复相关的最新行为）。
4. **静态帧复用的启用条件**：`!alpha && !inputProps.audioPath`（本地音频 post-mux 时会被清空，仍可启用）且
   `planFrames` 生成的帧数 ≤ 总帧数 80%；`audio-viz` 图层覆盖大半时间轴时 `planFrames` 返回 `null`，回退
   `renderMedia`。`isStillImage` 只识别真实 JPEG/PNG 文件（APNG 不算，动图/SVG/远端均视为动态）。
5. **浏览器缓存依赖 cwd**：Remotion 的 `getDownloadsCacheDir()` 从 `process.cwd()` 向上找 `package.json` 并落到
   `node_modules/.remotion`。`fork(worker)` 和 `doctor --ensure-browser` 子进程都固定 `cwd=PACKAGE_ROOT`；若新增
   进程入口请保持该约定，否则 Chrome 会被下载到别处。
6. **`PACKAGE_ROOT` 探测**：`src/core/paths.ts` 通过「存在 `package.json` 且存在 `src/remotion/Root.tsx`」识别包根。
   npm 打包字段 `files` 必须同时包含 `src/remotion` 与 `dist`、`bin`。
7. **字体预设位置**：上游 `.pomchat` 保存时会过滤 `ui` 节点，当前保存的工程通常**不含**字体预设；CLI 同时读取
   `ui.fontPresets`（旧版/含 ui 的工程）与顶层 `fontPresets`（导出配置形状），顶层优先。
8. **远端资源**：头像 URL 在父进程下载缓存；背景图/背景视频/GIF/字体/气泡内图片 URL 交给浏览器直接拉取；
   markdown 图片的相对路径在 `loadProject` 解析为绝对路径，再由 worker 映射到本地媒体服务。
9. **缺失资源**：`audioPath` 本地文件不存在直接抛 `PROJECT_MISSING_AUDIO`；背景、slide 图片、头像、字体缺失只记
   warning（头像/气泡渲染时按上游逻辑回退占位）。`background.image` 为空时只显示纯色底。
10. **`--range` 语义**：使用 composition 时间（与工程 `exportRange` 同一坐标系），格式 `start-end`（秒），例如
    `--range 1-3.5`；会置 `exportRangeCustomized=true` 并触发 PCM 裁剪音频规则。`still --time` 相对导出区间起点。
11. **并行分段（第二阶段已实现）**：`exportParallelSegments` 取自工程 JSON（默认 `false`；`still` 强制关闭）；双 worker
    各渲染一半帧（`floor(total/2)`），拼接先 `-c copy`、失败回退 `libx264` 重编码，本地音频整段 PCM post-mux；
    每段并发 `min(4, floor(cpu/2))`（`--concurrency` 可下调/夹取，不能突破上限）；`mov-alpha`/`webm-alpha` 不走并行。
    本机 16s 960x540 NVENC 对比双 worker 略慢于单 worker（8.48s vs 7.96s），默认保持关闭，详见决策 08。
12. **平台**：本机只实测 Windows x64 + Node 24.22.1。macOS compositor 修补与 Linux 路径按上游代码移植，未实机验证；
    `examples/demo` 的音频生成脚本依赖系统 `ffmpeg`（产物已入库，渲染本身不依赖系统 ffmpeg）。
13. **静态校验与渲染的关系**：`validate` 比 `loadProject` 更严格（如缺 `fps/dimensions/exportRange`、枚举非法、
    时间倒挂会报 error，而 `loadProject` 会回填默认值或仅抛单个错误）；`validate` 通过不保证渲染成功（字体/网络/
    编码器仍可能失败），但 `validate` 有 error 时不要直接渲染。`validate` 不检查 content/slide 时间是否在
    `exportRange` 内，也不探测远程 URL（含 Markdown 内联图片）；本地 Markdown 图片缺失只记
    `PROJECT_MISSING_ASSET`（path `content[i].text`）。颜色只接受 hex、数值 `rgb()/rgba()/hsl()/hsla()` 或
    `COLOR_NAMED` 白名单里的小写常见命名色；`audio-viz` 无音频 warning 的 path 精确到 `background.slides[i]`。
14. **`still --frame` 实现**：CLI 用 `n / fps` 复用 `renderStill`（`round(time*fps)` 精确回到 `n`），未改
    `src/core/export.ts` 签名；若后续 `renderStill` 原生接收帧号，可改为直接传帧并保留 `requestedFrame`。
    `--time`/`--frame` 的负数、空串、小数等非法取值在参数解析阶段统一 `CLI_USAGE`（退出 2）；越界为
    `CLI_TIME_OUT_OF_RANGE`（退出 1）；`--time` 恰好等于时长时 clamp 到末帧不报错。
15. **透明导出格式 = 输出扩展名**：`-o *.mov` 强制 `mov-alpha`（ProRes 4444 + `yuva444p*`，本地音频 post-mux），
    `-o *.webm` 强制 `webm-alpha`（VP8 + `TAG:alpha_mode=1`，音频 Opus）；其他扩展名沿用工程 `exportFormat`。
    Remotion 自带 ffprobe 把 ProRes profile 报为数字 `"4"`（系统 ffprobe 为 `"4444"`）；透明性以 `yuva*` 像素格式或
    WebM `alpha_mode=1` + libvpx 解 RGBA 确认。alpha 导出较慢；`still --transparent` 尚未实现（`still` 始终输出
    不透明 PNG）。详见决策 08。
16. **取消 API（核心层 + CLI）**：`exportVideo`/`renderStill` 的 options 接受 `signal?: AbortSignal`；abort 时向 worker 发
    `{type:'cancel'}`（并行时发给两个 worker），8s 宽限后 kill 兜底，清理 `.part`/临时目录/音频网格，抛出
    `ExportCancelledError`（`code: 'EXPORT_CANCELLED'`、`cancelled: true`，从 `src/core/export.ts` 导出）。
    CLI 侧已接线 `SIGINT`/`SIGTERM` → `AbortController.abort()`：`--json` 输出单个错误信封
    `{ok:false,command,error:{code:"EXPORT_CANCELLED",message:"Export cancelled"}}`，非 JSON stderr 提示，退出码
    130；重复信号忽略、无输出/`.part` 残留（`npm test` 真实 spawn still 取消用例覆盖；Windows 子进程用
    `process.emit('SIGINT')` 模拟控制台事件，POSIX 走真实信号）。`node scripts/smoke-cancel.mjs` 覆盖核心层预取消/
    单 worker/still/并行取消与取消后正常渲染。详见决策 07/08。
17. **Remotion 自带 ffmpeg 是精简版**：`@remotion/compositor-*` 的 ffmpeg 只有有限 muxer/filter（无 `md5`/`rawvideo`
    muxer，无 `ssim`/`alphaextract` 滤镜）；`scripts/smoke-parity.mjs` 因此用 `image2pipe + png` 取帧后在 Node 内解码
    做哈希/alpha/PSNR，不依赖系统 ffmpeg。
18. **上游能力回归样例**：`examples/parity/` 覆盖字体预设（JetBrains Mono，OFL 1.1，来源见 `fonts/SOURCE.md`）、
    背景视频、GIF 头像 + 气泡内联 GIF、多轨布局、Markdown 本地图片；`node scripts/smoke-parity.mjs` 另含
    `mov-alpha`/`webm-alpha` 与 4s 单/双段一致性 check（约 50s）；素材已入库，渲染与 smoke 不依赖系统 ffmpeg。
19. **Linux 沙箱**：Remotion 4.0.550 `open-browser.js` 无条件传入 `--no-sandbox`、`--disable-setuid-sandbox`
    （Linux 默认还带 `--single-process`），CLI 无需额外参数；此项为代码核查，未在 Linux 实机验证。
20. **时间戳浮点精度（QA 提示级）**：`PodchatComposition` 用 `currentTime = exportRange.start + frame / fps` 与
    content/slide 的 `start`/`end` 做浮点比较，对 ULP 级误差敏感；agent 写工程时应输出精确小数时间戳（如
    `3.3`，而不是 `4 * 0.8 + 0.1` 得到的 `3.3000000000000003`），否则在边界处（含并行分段边界帧）可能差
    1 帧显隐。无需改代码，已由 QA 记录为提示级。
21. **字幕导入（`import-subs` / `from-subs`，决策 09）**：
    - 解析器在 `src/cli/subtitles.ts`，零新增依赖；只支持 UTF-8 的 `.ass`/`.srt`/`.lrc`（`.ssa`/`.vtt` 等报
      `CLI_USAGE` 退出 2）。ASS 解析 `[Events]` 的 `Format`/`Dialogue`（忽略 `Comment:`、去 `{...}` 标签、
      `\N`/`\n`→换行、`\h`→空格；说话人 Name 空/`Default`/纯数字回退 Style）；SRT 多块+多行文本、`,`/`.` 毫秒、
      剥离 `<i>/<b>/<u>/<s>/<font>` 与 `<br>`；LRC 连续时间标签展开、同 start 多行合并（原文+译文用 `\n`）、
      元数据忽略、最后一条持续 `--tail`（默认 3s）。
    - 时间统一毫秒取整；`--offset` 平移后 `start<0` 夹 0（`SUBS_TIME_CLAMPED`）、`end<=0` 或 `end<=start` 丢弃
      （`SUBS_SKIPPED_INVALID_TIME`）、空文本丢弃（`SUBS_SKIPPED_EMPTY_TEXT`）；全部丢弃/空文件 → `SUBS_EMPTY`。
    - 新说话人不写 `style`（组合默认样式兜底），id 取 ASCII 标签 / `Speaker A`→`A` / 否则 `S1,S2…`，side 按新增
      顺序 left/right 交替；已有 speaker 按 id/name（忽略大小写）复用且不改写。`import-subs` 只改 `content` 与
      `speakers`，不修改 `exportRange`（越界仅 warning `SUBS_CONTENT_BEYOND_EXPORT_RANGE`）；已有非空 content 未
      `--replace` 报 `CLI_CONTENT_EXISTS`。
    - `from-subs` 复用 init 模板（30fps/1280x720/默认导出字段）、目标解析与音频复制；`exportRange.end =
      ceilMs(max(字幕最大 end + 0.2, 音频时长 ?? 0))`（`ceilMs(x)=ceil(x*1000-1e-6)/1000` 防 ULP）；音频时长用现有
      ffprobe 探测，失败 warning `SUBS_AUDIO_DURATION_UNKNOWN` 并回退字幕 end+0.2s；`subtitleFormat` 写实际格式，
      `assPath` 为空。
    - 样式/定位/特效/绘图/逐字高亮不保留；`validate` 的目录字幕提示只看工程目录顶层 `.ass/.srt/.lrc`。
22. **validate 字幕引导与空 content 兼容**：`content[]` 为空且 `assPath` 非空 → error
    `PROJECT_SUBTITLES_NOT_IMPORTED`（退出 1）；`content` 缺失时 `PROJECT_MISSING_FIELD` 消息追加引导；`content[]`
    为空、无 `assPath`、但工程目录顶层有 `.ass/.srt/.lrc` → warning `PROJECT_SUBTITLE_FILE_PRESENT`（仍退出 0）；
    既无 `assPath` 也无字幕文件时空 content 仍合法（QA 验收依赖）。`info` 仍对任何可解析对象退出 0，`valid:false`
    反映引导错误。
23. **样式目录与 schema/validate 同步（决策 10）**：
    - 目录 141 字段（含 snapshot 域 10）+ 7 Markdown；`project-schema.ts`/`validate.ts` 的样式部分由 `style-catalog.ts` 生成。改字段/默认/
      范围必须改目录并重新生成 `docs/STYLE_REFERENCE.md`；测试会断言目录↔schema 集合一致、141 字段逐一非法值都在
      精确路径产生 validate error。`ui.presets`/`ui.annotationPresets` 在 schema 中用内联对象 schema，**不要新增
      `$defs` 条目**（QA 断言 `$defs` 恰为 11、顶层属性 24、`$id` 仍 0.2.0）。
    - **注释默认**：`loadProject` 对显式 `type:"annotation"` 说话人合并 `DEFAULT_ANNOTATION_STYLE`（`#111827`/fontSize
      24/paddingX 24/maxWidth 720/annotationPosition bottom 等）；普通说话人仍合并 `DEFAULT_BUBBLE_STYLE`。隐式
      `ANNOTATION` 仍用 `DEFAULT_ANNOTATION_SPEAKER`。smoke 实测显式仅 `textColor` 与隐式默认帧 md5 一致。
    - **`renderStartsAtZero`**：`loadProject` 必须保留 `background.renderStartsAtZero`（曾经漏字段导致写了无效）；
      `media-prep.ts` 仅在并行裁剪（`trimmedToExportRange`）时强制置 true，否则保留用户值。smoke 用动画背景视频
      在 `exportRange.start=1` 对比 false/true 首帧 md5 不同。
    - **字体 family**：`fontPresets.*.family` 缺失时 `normalizeFontPresets` 派生 `PomChat_Font_<id>`；validate 只在
      字体文件本地存在或为远程 URL 时给 `PROJECT_FONT_FAMILY_MISSING`（本地字体也缺失时只报 `PROJECT_MISSING_ASSET`，
      避免 QA 精确 warning 断言回归）。样式引用必须写 `"Family", sans-serif`（自动 CJK 回退）。
    - **BOM 与预设默认（QA STYLE-QA-01/02 修复）**：`readProjectDocument`/`loadProject`/`style preset import`
      在 `JSON.parse` 前剥离前导 UTF-8 BOM（`^\uFEFF`），覆盖 `validate`/`info`/`style`/`still`/`render`；`style` 写回
      保留原 BOM 与格式。`DEFAULT_BUBBLE_STYLE`/`DEFAULT_ANNOTATION_STYLE` 与目录默认对齐，补齐
      `nameFontFamily:'system-ui'`、`nameFontWeight:'700'`、`bubbleShadow:true`、`textShadow:true`；`preset save/export/apply`
      展开包含这些默认键。内置预设 `show` 保持 QA 断言的 26（speaker）/31（annotation）键形状——`style-presets.ts` 的
      `annotationStyle()` 会移除对注释无效的 `nameFontFamily/nameFontWeight` 两个键，但 `apply`/`export` 合并
      `DEFAULT_ANNOTATION_STYLE` 后仍输出完整默认集合。目录 `paddingLeft/Right` 的 `default` 恒为 48，仅
      `effective` 在未显式设置且 `paddingX` 存在时回退到 `paddingX`（`STYLE_REFERENCE`/`scopeNotes` 已注明）。
    - **无效果/限作用域字段与噪声控制**：`style.scale`、`speaker.theme`、未知预设的 `preset/lockPreset`、单独
      `showMeta:false`、image 图层 `slides[].fit/position` 给 `PROJECT_STYLE_FIELD_NO_EFFECT`；普通说话人的
      `margin/maxWidth/animationStyle/annotation*` 给 `PROJECT_STYLE_FIELD_LIMITED_SCOPE`（`margin` 仅在 `style set`
      提示，**不在 validate 告警**，因为 `examples/demo`、`fixtures/render/tiny` 与 QA 合成工程都带普通 speaker margin
      且断言 0 warning）；`slides[].fit/position` 在 validate 仅对非 overlay 的 image/缺省类型告警（现有示例/QA 的
      text/audio-viz 与 overlay 图层带 position）。`PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS` 对正整数（疑似毫秒）提示；`PROJECT_UI_ONLY_FIELD`
      对 `ui.themeColor`/`bubbleSnapshot*` 等已知 UI-only 键提示；未知 `ui` 键与顶层未知字段不告警。
    - **未知样式字段**：只对已知样式命名空间（speakers.*、speakers.*.style、chatLayout、background、
      background.slides[i]、fontPresets.*、ui.presets/annotationPresets 的样式对象）未知键发 warning
      `PROJECT_UNKNOWN_STYLE_FIELD`（message 含 `Did you mean`），不升级为 error（保持上游/未来字段兼容）。
    - **预设与桌面剥离 ui**：桌面保存 `.pomchat` 会剥离 `ui`（`ui.presets`/`ui.annotationPresets`/`ui.fontPresets`），
      所以 `style preset apply` 必须把预设展开写成具体 `speaker.style` 键值（不依赖 `ui.presets`）；`save/export`
      才写/读 `ui.presets`/`ui.annotationPresets`，`export` 输出桌面 `{speakers,annotations}` 格式并附带被说话人引用
      的内置预设以便往返。`import` 优先 ui.presets/ui.annotationPresets，其次顶层 `annotations`/工程 `speakers`/
      扁平 map（与桌面 `collectImportedPresets` 一致），重名追加 ` (2)`。
    - **样式写命令边界**：`style set` 不创建 speaker/slide/fontPreset 父对象（可创建已有 speaker 的 `style` 与工程
      `chatLayout`/`background` 容器）；字符串字段可裸值、数字/布尔/数组需 JSON 字面量；负数值允许作为位置参数（CLI
      在 parseArgs 前给独立负数 token 加内部前缀，style 命令解码）；`style set`/`set-batch` 写前对比
      `validateProjectDocument` 前后 errors，任何新 error 整批不写；原子替换沿用 `replaceExportOutput`，保留缩进/
      CRLF-LF/末尾换行/BOM/未知字段。`style set-batch --json-patch` 支持路径映射与嵌套对象 patch；非法 JSON/非对象为
      `CLI_USAGE`（退出 2）。`style list --domain markdown` 返回 7 条语法 + ASS 内联覆盖说明。
    - **CLI 错误信封扩展**：`error` 可额外带 `path`、`didYouMean`、`errors`（仅存在时输出；既有命令无这些字段，旧测试
      不受影响）；`CliUsageError` 抽到 `src/cli/errors.ts` 供 `style-commands.ts` 复用（`instanceof` 仍判退出 2）。
    - **气泡长图 snapshot 已支持（决策 12）**：`ui.bubbleSnapshot*` 10 字段纳入 `snapshot` 域，`validate` 按目录
      校验类型/范围/枚举/颜色；`bubbleSnapshotCustomBackgroundImage` 本地缺失记 `PROJECT_MISSING_ASSET` warning；
      `ui.bubbleSnapshot*` 未知键 `PROJECT_UNKNOWN_STYLE_FIELD`（其他未知 `ui` 键保持静默）；不再把它们报成
      `PROJECT_UI_ONLY_FIELD`（`ui.themeColor`/`uiFontScale` 等桌面 UI-only 仍 warning）。ASS 样式映射/导出已由
      决策 11 实现（`--ass-styles` 直接写 `speaker.style`，`export-ass` 反向导出）；CLI 不生成
      `ui.presets`/`ui.annotationPresets` 的 `ASS:<Style>:<epoch>` 预设，也不要误把外部预设文件里的该 key 当作可渲染
      样式（其 style 是原始 ASS 字段，仅作预设/警告未知键）。

24. **ASS 样式映射与 export-ass（决策 11）**：
    - `--ass-styles` 仅 `.ass`（SRT/LRC 报 `CLI_USAGE` 退出 2）；ASS 必须含 `[V4+ Styles]` 或旧 `[V4 Styles]` 的
      `Style:` 行，否则 `SUBS_NO_STYLES`（退出 1，不写工程/不复制音频）。V4 的 `TertiaryColour` 作为
      `OutlineColour` 回退。
    - 映射严格按上游 `AssImportModal.parseAssColor/getImportedSpeakerStyle`：ASS 颜色 `&HAABBGGRR`（BBGGRR 字节序，
      alpha 00 不透明/FF 透明 → `opacity = round(1 - alpha/255, 2)`；合法色输出大写 hex，fallback 字面量小写
      `#2563eb/#111827/#ffffff/#000000`）。`OutlineColour`→`bgColor`/`avatarBorderColor`/`nameStrokeColor`/
      `opacity`；`PrimaryColour`→`textColor`/`nameColor`；`BackColour`→`borderColor`/`borderOpacity`；
      `Outline`→`nameStrokeWidth`/`borderWidth`（仅 >0 时 round，否则 0）；`Fontname`→`fontFamily`（空不写）。
      `Fontsize/Bold/Shadow/Alignment/Margins` 解析但不映射（上游行为，ASS→工程→ASS 往返不保留它们）。
    - 样式选择：同一说话人多条字幕使用多个样式时按条数取最频繁（并列取首次出现）并 warning
      `SUBS_MULTIPLE_ASS_STYLES`；引用未定义样式 warning `SUBS_UNKNOWN_ASS_STYLE` 并回退默认映射。样式名或
      说话人标签含 `注释` → annotation：新建 id 优先 `ANNOTATION`（占用则 `ANNOTATION_2`…）、side center、
      showAvatar false；已有 speaker 仅置 `type:"annotation"`。已有 speaker 的 style 浅合并（映射字段覆盖，
      `borderRadius/fontSize` 等其余键保留）；新 speaker 只写映射字段（组合默认兜底）。不写 `ASS:<Style>:<epoch>`
      预设。仅 `--ass-styles` 时输出 `stylesMapped/assStylesParsed/styleMappings`。
    - `export-ass <project> -o <out.ass> [--range s-e]`：移植上游 `assExport.ts`；输出 UTF-8 BOM + CRLF、23 列
      `[V4+ Styles]`、11 列 `[Events]`。`fontFamily` 首字体→Fontname（缺省 Arial）、fontSize→Fontsize、textColor→
      Primary/Secondary、bgColor+opacity→OutlineColour、borderColor+borderOpacity→BackColour、fontWeight→Bold、
      borderWidth→Outline、shadowSize→Shadow、side→Alignment 1/2/3（注释 annotationAlign 且 top 时 +6）、
      margin→MarginL/R、paddingY→MarginV。同名同样式共享，同名异样式 `_2`…；空文本跳过、`visible:false`→
      `Comment:`；Markdown 原样保留（换行→`\N`）；时间百分秒；`--range` 只导出重叠字幕并裁剪平移到 0；
      坏 content（非对象/非法时间）跳过并 warning `EXPORT_ASS_SKIPPED_CONTENT`；原子写失败
      `CLI_OUTPUT_WRITE_FAILED`。`-o` 必填（缺/空 `CLI_USAGE` 2）。
25. **气泡长图 snapshot（决策 12；集成注记）**：
    - CLI 在 `main()` 通用 `parseArgs` 之前用 `findSnapshotCommandIndex` 定位 `snapshot`（跳过 snapshot 选项值），
      并把 `snapshot` token 规范化为 argv[0] 后调用 `runSnapshotCli`；因此 `--json` 前置/后置/尾部都可用。
      `snapshot --help --json` 由 index 直接输出单 JSON `{ok:true,command:"help",help:SNAPSHOT_HELP_TEXT}`；纯
      `--help` 仍由 snapshot-commands 输出 `SNAPSHOT_HELP_TEXT`。不要把该早退移进通用 `parseArgs` 之后，否则
      snapshot 专属选项（`--limit/--background-mode/...`）会被 generic 解析拒绝。
    - 渲染为两遍 `renderStill`：① 测高用 `round(snapshotWidth)×16` 画布，组合等待字体/背景/所有 `<img>` 后打印
      `POMCHAT_SNAPSHOT_HEIGHT:<h>`（worker `onBrowserLog` 收集，临时 PNG 即删）；② 终稿画布
      `round(snapshotWidth*scale)×round(h*scale)`，wrapper 以基础尺寸布局并 CSS `transform: scale(scale)`
      （`transform-origin: top left`）；透明模式 `omitBackground`（PNG colorType 6 RGBA），默认 project 底色
      `#0f172a`（`ui.isDarkMode:false` 为 `#f8fafc`）。snapshot 独立 bundle（`src/snapshot/Root.tsx`），指纹包含
      `src/snapshot/**`。
    - 限制/差异：仅 PNG；字幕 ≤100（默认包含注释，`--exclude-annotations` 对齐桌面选择器）；输出任一边
      ≤16384px、总像素 ≤64,000,000（宽 fork 前预检、高测高后检查，超限 `SNAPSHOT_TOO_LARGE` 不进大图）；
      GIF/视频头像在静态长图取单帧（视频头像 trimBefore 按 30fps，偏差 ≤1/30s）；头像加载失败回退占位 SVG、
      内联图片失败替换透明像素；CLI 按 `--range`/`visible` 自动选择而非桌面多选交互；snapshot CLI 尚未接 SIGINT
      转发（核心 `renderSnapshot` 支持 `AbortSignal`/`EXPORT_CANCELLED`）；`scripts/generate-style-reference.mjs`
      的 `domainOrder` 必须包含 `snapshot` 才能生成 `ui.bubbleSnapshot*` 表。

## 7. 本机验证记录（2026-12-24，Windows x64 / Node v24.22.1 / npm 11.19.1）

- `npm run build` + `npm run typecheck`：通过。
- `node bin/pomchat.mjs doctor --ensure-browser --json`：下载 Remotion Chrome Headless Shell
  `158.0.8127.2-remotion-v3` 到 `node_modules/.remotion/chrome-headless-shell/...`，ffmpeg/ffprobe 来自
  `@remotion/compositor-win32-x64-msvc`（n7.1）。
- `node bin/pomchat.mjs still examples/demo/demo.pomchat -o .tmp/still-4.8.png --time 4.8 --json`：
  1280x720 PNG，frame 144 @ 30fps，约 1.6s（bundle 已缓存）。
- `node bin/pomchat.mjs render examples/demo/demo.pomchat -o .tmp/demo.mp4 --json`：
  `h264_nvenc`（hardware，GL angle，capture `jpeg`），`ffmpeg-postmux` `copy`，约 6s；ffprobe：
  1280x720 / 30fps / 240 帧 / 视频 8.000s / 音频 AAC 48k mono 8.021s。
- `--range 2-4`：2.000s / 60 帧 / 音频 `pcm_s16le` 2.000s（`pcm-transcode`）。
- 静态帧变体（去掉 audio-viz 图层、3s）：`captureMode: jpeg-ffconcat`，22 帧实拍 + 68 帧复用。
- 帧 md5 在 0.5s / 1.5s / 4.8s / 7.2s 四处均不同（气泡、音频可视化随时间变化）。

### 第二阶段（agent 命令面与 Schema，2026-12-24）

- `npm run typecheck && npm run build`：通过。
- `node bin/pomchat.mjs validate examples/demo/demo.pomchat --json`：`valid:true`、0 error / 0 warning，summary
  `contentCount:6 / speakerCount:3 / slideCount:2 / layers:{image:0,text:1,audioViz:1} / durationInFrames:240 / durationSeconds:8`。
- `node bin/pomchat.mjs info examples/demo/demo.pomchat`：1280x720 @ 30fps、240 帧/8s、6 条 content、3 说话人
  （A/B/ANNOTATION）、背景 image、音频 + audio-viz。
- `node bin/pomchat.mjs schema --json`：draft 2020-12，24 个顶层属性、11 个 `$defs`、`$ref` 全部本地。
- `npm test`：20/20 通过（当时 20 项记录；QA 收尾后扩到 28 项，见下；含 `still --frame 2` 用 160x90 / 4fps / 1s tiny
  样例真实渲染出 PNG，约 2–5s）。

### 第二阶段 QA 收尾与取消接线（2026-12-24）

- QA 验收问题修复：`--json` 前置时错误信封 `command` 取真实子命令/`null`；schema 非空字符串加 `pattern:"\\S"`；
  `--time`/`--frame`/`--concurrency` 负数/空串/空白统一清晰 `CLI_USAGE`（退出 2，支持 `--time -1` 写法）；
  `--help --json` 与裸 `--json` 输出单个 `{ok:true,command:"help",help}`；颜色改为 hex/数值 rgb/hsl/35 个常见
  小写命名色白名单；`content[].text` 本地 Markdown 图片缺失记 `PROJECT_MISSING_ASSET`（path `content[i].text`）；
  `PROJECT_AUDIO_VIZ_NO_AUDIO` path 精确到 `background.slides[i]`；`--version` 仅顶层生效（子命令内 `CLI_USAGE`）。
- CLI 取消接线：`render`/`still` 监听 SIGINT/SIGTERM → `AbortSignal`，取消输出 `EXPORT_CANCELLED` 信封/人类提示，
  退出码 130；重复信号忽略、无残留。`npm test` 的 SIGINT 用例真实 spawn `still fixtures/render/tiny.pomchat --frame 2`
  并在 700ms/780ms 发两次信号，1.7s 内退出 130、stdout 单个 JSON、输出目录为空。
- `npm run typecheck && npm run build`：通过（`dist/cli.js` 约 164 KB、`dist/worker.js` 62 KB）。
- `npm test`：**28/28 通过**（约 17.6s，含 `still --frame` 与 SIGINT 取消真实渲染）。
- `node scripts/qa-acceptance.mjs`：**41 PASS / 0 FAIL / 0 KNOWN**（原 QA-01~04 四个 KNOWN 全部转 PASS，退出 0）。
- `package.json` scripts 新增 `smoke:parity`、`smoke:cancel`、`qa`；README 修正 `--audio` 示例并补取消/退出码/
  脚本清单。
- 重渲染能力交付（并行/alpha/取消/parity）见决策 07/08 与 `.tmp/core/`、`.tmp/qa/` 实测记录；`npm run smoke:parity`
  约 50s 全部通过，`npm run smoke:cancel` 全部通过。

### 文档整合抽查（2026-12-24，只重跑轻量命令与少量 still；未与 QA 抢重渲染）

隔离缓存 `POMCHAT_CACHE_DIR=.tmp/docs/cache`，证据在 `.tmp/docs/`（临时目录）：

- `node bin/pomchat.mjs --version` → `0.1.0`，退出 0（约 0.4s）；`--help --json` → 单个
  `{ok:true,command:"help",help}`（约 0.4s）。
- `node bin/pomchat.mjs schema --out .tmp/docs/pomchat.schema.json` 与 `schema --json`：退出 0（约 0.4s）；
  draft 2020-12、`$id: urn:pomchat:schema:project:0.2.0`、24 个顶层属性、11 个 `$defs`。
- `validate examples/demo/demo.pomchat --json`：退出 0（约 0.4s），`valid:true`、0 error / 0 warning，summary
  与上节一致（6 content / 3 speaker / 2 slides / 240 帧 / 8s）。
- `info examples/demo/demo.pomchat --json`：退出 0（约 0.4s），`PomChat CLI Demo / 1280x720 @ 30fps / 240 帧 / 8s /
  3 说话人 / audio + audio-viz`。
- `init .tmp/docs/my-video --name "My Video" --audio examples/demo/assets/demo-audio.m4a --json`：退出 0（约 0.4s），
  `valid:true`，`audio.path: assets/demo-audio.m4a`（`copied:true`），`created` 2 项；随后 `validate` / `info`
  该工程均退出 0（各约 0.4s）；`still --frame 30` 真实渲染 1280x720 PNG（约 5s，首跑，受并行任务 CPU 竞争影响）。
- `still examples/demo/demo.pomchat -o .tmp/docs/demo-4.8.png --time 4.8 --json`：退出 0（约 2.9s），frame 144 @
  30fps / 240 帧 / 1280x720；PNG md5 `5d5469942337af1952f926c56975fdb9`，与 QA/前次记录一致。
- 最短可跑示例（README 中的 320x180 / 10fps / 2s 无音频工程，`.tmp/docs/minimal.pomchat`）：`validate` 退出 0
  `valid:true`，`info` 显示 20 帧 / 2s / `exportFormat: mp4`，`still --frame 10` 退出 0 输出 320x180 PNG。
- 负例：`still fixtures/render/tiny.pomchat --time 5 --json` → 退出 1 `CLI_TIME_OUT_OF_RANGE`（stdout 单个 JSON，
  约 0.4s）；`--json nope` → 退出 2 `CLI_USAGE` 且 `command:"nope"`（`--json` 前置不污染 `command`）；
  `--json still fixtures/render/tiny.pomchat -o x.png --frame=-1` → 退出 2 `CLI_USAGE`（约 0.4s）。
- 未重跑：`render`、`npm test`、`smoke*`、`qa`（避免与 QA/核心并行抢 CPU）；耗时与结果引用上节既有记录
  （`npm test` 28/28 约 18s、`qa` 41 PASS / 0 FAIL / 0 KNOWN 约 46s、`smoke:parity` 约 50s）。

### 字幕导入与 from-subs（2026-12-24）

- 新增 `import-subs` / `from-subs`（`src/cli/subtitles.ts`、`src/cli/subtitle-commands.ts`）；`fixtures/subs/`
  自造 `multi.ass`、`multiline.srt`、`sample.lrc`、`short.srt`、`empty.srt`、`bad.srt`、`bad.ass`、`inverted.srt`；
  `scripts/test-cli.mjs` 28 → **35 项**（新增 7 项覆盖解析、说话人映射、`--replace`/`--force`、--audio/探测、
  validate 引导与真实出图出片）。
- 隔离缓存下实测（`.tmp/cli/`）：`from-subs fixtures/subs/short.srt -o .tmp/cli/manual/short.pomchat --json`
  退出 0（0.8s），`imported:1`、`speakers:["A"]`、`exportRange:{0,0.8}`、`summary.durationInFrames:24`、`valid:true`；
  `import-subs` 对 `fixtures/subs/multi.ass` 退出 0（4 条、speakers `Alice/CommentStyle/Default`、文字
  `Hello\nSecond line !`、`Back to **Alice**`）；`fixtures/subs/sample.lrc` 4 条区间
  `0.5-1.5 / 1.5-2 / 2-3 / 3-6`（`--tail 1.5` 最后一条 `3-4.5`，`--offset -0.75` 首条夹到 `0-0.75` 并 warning）；
  `from-subs --audio examples/demo/assets/demo-audio.m4a` 退出 0、`audioPath:assets/demo-audio.m4a`、
  `exportRange.end` 扩到音频时长（≈8s）；坏音频探测 warning `SUBS_AUDIO_DURATION_UNKNOWN`、回退 `0.8s`。
- `from-subs fixtures/subs/short.srt` → `validate`（valid，1 content / 1 speaker / 24 帧 / 0.8s）→ `info` →
  `still --frame 12`（1280x720 PNG，约 2–6s）→ `render -o clip.mp4 --range 0-0.4 --quality fast --hardware cpu
  --concurrency 2`（退出 0，真实出片）整链路在 `npm test` 中通过。
- 错误码实测：空字幕 `SUBS_EMPTY`（退出 1）、坏 SRT/ASS `SUBS_INVALID_FORMAT`（退出 1）、字幕缺失
  `SUBS_NOT_FOUND`（退出 1）、已有 content 未 `--replace` `CLI_CONTENT_EXISTS`（退出 1）、非 `.ass/.srt/.lrc`
  扩展名 `CLI_USAGE`（退出 2）。
- 门槛：`npm run typecheck && npm run build && npm test` **35/35 通过**（约 33s）；`node scripts/qa-acceptance.mjs`
  复跑仍为 **41 PASS / 0 FAIL / 0 KNOWN**（空 content 兼容未破坏）。

### 样式目录与 `style` 命令面（2026-12-24，决策 10）

- 新增 `src/schema/style-catalog.ts`（当时 131 字段 + 7 Markdown + `ANNOTATION_DEFAULTS`；snapshot 合入后 141）、`style-presets.ts`（6 内置预设）、
  `src/core/style.ts`、`src/cli/style-commands.ts`、`src/cli/errors.ts`；`scripts/test-style.mjs`（18 项）、
  `scripts/smoke-style.mjs`、`scripts/generate-style-reference.mjs`；文档 `docs/decisions/10-style-control.md`、
  `docs/STYLE_REFERENCE.md`（自动生成，291 行）。不新增依赖、不改 `src/remotion/**`/`examples/**`/`fixtures/**`/QA 脚本。
- 目录/契约：`style list` 当时 131 字段（snapshot 合入后 141）+ 7 语法（目录版本 `1.0.0`）；schema 仍 24 顶层属性/11 `$defs`/`$id` 0.2.0；
  测试断言目录字段集合==schema 属性集合、各字段逐一注入非法值在 validate 精确路径报错（snapshot 后为 141）；`style set` 保留
  4 空格缩进/CRLF/末尾换行/未知字段；非法路径/值/范围/枚举/颜色/父对象缺失均退出 1 且文件字节不变；`set-batch`
  含一坏字段时整批不写；负数位置值可写。
- 修复实测：`loadProject` 保留 `background.renderStartsAtZero` 且 `media-prep` 不再覆盖；显式 `type:"annotation"`
  仅 `textColor` 合并注释默认（`#111827`/fontSize 24/paddingX 24/maxWidth 720）；`fontPresets.f1.family` 缺失派生
  `PomChat_Font_f1` 并给 `PROJECT_FONT_FAMILY_MISSING`（本地字体也缺失时仅 `PROJECT_MISSING_ASSET`）。validate 新
  warning 对 `examples/demo`、`examples/parity/*`、`fixtures/render/tiny`、`fixtures/valid/minimal` 均 0 误报；
  `fixtures/invalid/missing-assets` 仍恰好 4 条 `PROJECT_MISSING_ASSET`，`audio-viz-no-audio` 仍 1 条
  `PROJECT_AUDIO_VIZ_NO_AUDIO`。
- `npm run typecheck && npm run build`：通过（`dist/cli.js` 约 325 KB、`dist/worker.js` 62 KB）。
- `npm test`：**53/53 通过**（35 CLI + 18 style，约 30–34s）。
- `node scripts/qa-acceptance.mjs`：**41 PASS / 0 FAIL / 0 KNOWN**（约 46s；曾因 QA synthetic overlay image 图层的
  `position` 触发 slide no-op warning 失败 1 项，改为 validate 仅对非 overlay image 层告警后通过；`style set` 仍对
  所有图层类型提示）。
- `npm run smoke`：通过（doctor/still 4.8s 1280x720/240 帧、render 8s demo 约 6.7s NVENC h264_nvenc、ffprobe h264+aac）。
- `npm run smoke:style`：通过，**40.6s**（缓存冷启动约 44.8s），11 张 still + 1 个短 MP4（`.tmp/style/smoke/`）：
  基线帧 6 md5 `1d72ddc4757d0a2c447b86233fc0c146`；`speaker.style.bgColor`→`f869b4c2…`、
  `chatLayout.bubbleScale`→`f5370fdf…`、`background.blur`→`a09332e3…`、`background.slides[0].audioVizColor`→
  `4c573ed3…`、`fontPresets.smoke.family`→`b1cfe86c…` 全部变化；注释隐式 vs 显式仅 textColor 均
  `81b51bbb6bc3966b5c3ff4d61ecca0fa`（显式蓝底 `5e459bc2…` 不同）；`renderStartsAtZero` false
  `01769165465d48cdaf60670955890432` vs true `7de1bc4739213fe7e0c1567cb90ae76a`；neon 预设 apply 后 160x90/5fps/
  0.6s CPU 短片成功（h264，3027 字节，约 2.9s）。
- 文档：`README.md`（命令表/选项/契约/脚本/目录结构）、`docs/AGENT_GUIDE.md`（样式章节、输出字段说明、错误表、BOM/
  隐式 ANNOTATION/预设 show 说明）、`docs/DEVELOPMENT.md`、`docs/decisions/10-style-control.md`、`docs/STYLE_REFERENCE.md`
  （`npm run docs:style` 可重生成；含 paddingLeft default/effective 与 BOM 读时剥离/写回保留说明）。
- **独立 QA 收尾（2026-12-24，STYLE-QA-01/02）**：修复 BOM 工程解析（`validate`/`info`/`style`/`still`/`render` 可读，
  `style set` 写回保留 BOM/CRLF/缩进/末尾换行）与预设默认缺失（`DEFAULT_*` 补 `bubbleShadow/textShadow/nameFontWeight/
  nameFontFamily`，save/export/apply 完整展开）；同步 README 目录结构、AGENT_GUIDE 输出字段/smoothing/预设 show、决策 10
  拼写与归类、STYLE_REFERENCE 重新生成。`npm test` **56/56 通过**（35+21，约 44s）；`node scripts/qa-acceptance.mjs`
  **41 PASS / 0 FAIL / 0 KNOWN**；`npm run smoke` 通过；`node scripts/qa-style-acceptance.mjs` **47 PASS / 0 FAIL /
  0 KNOWN**（两项 known 标记不再复现，QA 随后移除标记）；`npm run typecheck && npm run build` 通过。

### ASS 样式映射与 export-ass（2026-12-25）

- 新增 `src/cli/ass-styles.ts`、`src/cli/ass-export.ts`；`fixtures/ass/`（`styled.ass` 三说话人含 `注释` 样式、
  `fallback-v4.ass` 旧 V4+TertiaryColour、`no-styles.ass`）；`scripts/test-ass.mjs` 10 项接入 `npm test`
  （`test:ass`）；上游 `AssImportModal.tsx`/`assExport.ts` 移植声明已记入 `NOTICE.md`。
- 实证（`.tmp/ass/evidence`，`POMCHAT_CACHE_DIR=.tmp/ass/cache`）：
  - `node bin/pomchat.mjs from-subs fixtures/ass/styled.ass --ass-styles -o .tmp/ass/evidence/styled --title "Styled Evidence" --json`
    → 退出 0；`imported:4`、`speakers:["Alice","Bob","ANNOTATION"]`、`stylesMapped:3`、`assStylesParsed:3`、
    `exportRange:{start:0,end:4.8}`、`warnings:[]`；Alice `bgColor #2563EB / opacity 1 / Outline 2 / back #FFFFFF
    opacity 0.5 / Segoe UI`，Bob `#112233 / #FFCC00 / 0.8 / Arial`，ANNOTATION `注释` type annotation side center。
  - `style list .tmp/ass/evidence/styled/project.pomchat --domain style --json` 列出上述显式映射字段。
  - `still .tmp/ass/evidence/styled/project.pomchat -o .tmp/ass/evidence/still-frame105.png --frame 105 --json`：
    退出 0，1280x720 / 30fps / frame 105，PNG 68,587 字节（冷缓存 8.4s，含 bundle/浏览器准备）。
  - `export-ass .tmp/ass/evidence/styled/project.pomchat -o .tmp/ass/evidence/exported.ass --json`：退出 0，
    `styles:3`、`styleNames:["Alice","Bob","注释"]`、`dialogues:4`、`comments:0`、`events:4`、`bytes:1109`、
    `warnings:[]`；文件 BOM=true/CRLF=true；Style 行例如
    `Style: Alice,Segoe UI,30,&H00FFFFFF,&H00FFFFFF,&H00EB6325,&H80FFFFFF,0,0,0,0,100,100,0,0,1,2,1,1,14,14,12,1`、
    `Style: 注释,...,&H00332211,...`，Dialogue 保留 `**Alice**` Markdown 与 `Bob\Nsecond line`。
- 门槛：`npm run typecheck && npm run build && npm test` **66/66 通过**（35 CLI + 21 样式 + 10 ASS，约 36s）；
  `npm run qa` **41 PASS / 0 FAIL / 0 KNOWN**（退出 0）；`node scripts/qa-style-acceptance.mjs` **47 PASS /
  0 FAIL / 0 KNOWN**（退出 0）。QA/style 脚本在 snapshot 集成后已按 141 字段 + snapshot 域更新（最终轮 47 PASS，见下）；
  本阶段未重跑 `smoke:parity` / `smoke:cancel` 长脚本。

### snapshot 集成与总门槛（2026-12-25）

- 接线：`src/cli/index.ts` 在通用 `parseArgs` 之前早退到 `runSnapshotCli`，扫描时跳过 snapshot 选项值并把
  `snapshot` token 规范化为 argv[0]，保证 `--json` 前置/后置；`snapshot --help --json` 由 index 输出单 JSON
  `{ok:true,command:"help",help:SNAPSHOT_HELP_TEXT}`；HELP_TEXT 增加 snapshot 用法与主要选项。`package.json`
  scripts 补 `test:snapshot`、`smoke:snapshot`，`test` 追加 `scripts/test-snapshot.mjs`（4 文件 72 项）。
  `scripts/generate-style-reference.mjs` 的 `domainOrder` 加 `snapshot`、排除句改为现状并重生成
  `docs/STYLE_REFERENCE.md`（312 行 / 141 字段，含 `ui.bubbleSnapshot*` 表 10 行）；`NOTICE.md` 补
  `src/components/BubbleSnapshotModal.tsx` 与 `electron/main.ts render-html-to-png` 来源声明；README/AGENT_GUIDE/
  DEVELOPMENT/决策 10/12 同步 141 字段、snapshot 命令/错误码/限制/脚本/目录。
- 实证（`.tmp/integration`，`POMCHAT_CACHE_DIR=.tmp/integration/cache`）：
  - `node bin/pomchat.mjs --help` 含 snapshot 用法/选项；`snapshot --help --json` 输出单 JSON `{ok:true,command:"help",help:...}`。
  - `snapshot examples/demo/demo.pomchat -o .tmp/integration/snap.png --json`：退出 0，1280×568 RGB PNG
    （colorType 2，282,997 B），`subtitleCount:6`、`style.backgroundMode:"project"`、`elapsedMs:7546`
    （冷缓存含 snapshot bundle）；`--json snapshot ...` 前置写法复跑 3,089ms 成功（同输出）。
  - `snapshot ... --background-mode transparent --scale 1.5 --json`：退出 0，1920×852 RGBA（colorType 6，
    314,411 B）、`elapsedMs:7758`。
  - 错误：`snapshot ... -o bad.jpg --json` → 退出 1 `SNAPSHOT_INVALID_OUTPUT`；`--json snapshot` 缺参数 →
    退出 2 `CLI_USAGE`（`command:"snapshot"`）；`role missing --json` 未知命令 → 退出 2 `CLI_USAGE`（`command:"role"`）。
  - `style list --domain snapshot --json`：`fieldCount:141`、`domains.snapshot.fields.length:10`（10 个
    `ui.bubbleSnapshot*` key）。
  - ASS 回归：`export-ass .tmp/ass/evidence/styled/project.pomchat -o .tmp/integration/exp.ass --json` 退出 0
    （styles 3 / dialogues 4 / bytes 1109）；`from-subs fixtures/ass/styled.ass --ass-styles -o .tmp/integration/styled --json`
    退出 0（imported 4 / stylesMapped 3 / valid true）。
- 门槛实测：`npm run typecheck && npm run build` 通过（dist/cli.js 388.0 KB / dist/worker.js 71.6 KB）；`npm test`
  **72/72 通过**（35 CLI + 22 样式 + 10 ASS + 5 snapshot，约 44s）；`npm run smoke` 退出 0（18s）；`npm run smoke:style`
  退出 0（49s）；`npm run smoke:snapshot` 退出 0（25s）；`npm run qa` **41 PASS / 0 FAIL / 0 KNOWN**（61s，退出 0）。
- QA 最终轮（功能 commit `733ed34`）：`node scripts/qa-style-acceptance.mjs`（`npm run qa:style`）**47 PASS / 0 FAIL /
  0 KNOWN**（约 81s，141 字段 + snapshot 域已更新）；新增 `node scripts/qa-snapshot-acceptance.mjs`（`npm run qa:snapshot`）
  **11 PASS / 0 FAIL**（约 62s）。`package.json` scripts 已登记 `qa:style` / `qa:snapshot`（并保留 `qa`、`docs:style` 等全部条目）。

## 8. 决策索引

| 编号 | 决策 | 文档 | 摘要 |
| --- | --- | --- | --- |
| 01 | 技术栈与 Node-only 取舍 | [`decisions/01-tech-stack-node-only.md`](decisions/01-tech-stack-node-only.md) | TS + esbuild 打包 CLI/worker，Node ≥24；固定 Remotion 4.0.550 / React 19.2.4；不引入 Electron 等 |
| 02 | 组合移植范围 | [`decisions/02-composition-port-scope.md`](decisions/02-composition-port-scope.md) | 原样保留 `src/remotion/**` 等上游文件；仅 `audio-viz.ts` 改 import；保留全部渲染能力 |
| 03 | 导出管线来源与改编 | [`decisions/03-export-pipeline-provenance.md`](decisions/03-export-pipeline-provenance.md) | 函数级对应上游 `remotion-worker.cjs` / `static-frames.cjs` / `main.ts`；去掉 Electron API；第一阶段单 worker，并行/取消后续见 08/07 |
| 04 | 项目 JSON 形状与 `.pomchat` 兼容性 | [`decisions/04-project-json-compat.md`](decisions/04-project-json-compat.md) | 兼容上游保存的工程 JSON；相对路径解析、默认值、字体预设双来源、裁剪音频规则；并行配置已改为尊重工程字段（见 08） |
| 05 | 浏览器与 ffmpeg 策略 | [`decisions/05-browser-ffmpeg-strategy.md`](decisions/05-browser-ffmpeg-strategy.md) | Remotion `ensureBrowser` 托管 Chrome Headless Shell；ffmpeg/ffprobe 优先 Remotion compositor，可环境变量覆盖 |
| 06 | CLI 契约、第一阶段范围与限制 | [`decisions/06-cli-contract-phase1.md`](decisions/06-cli-contract-phase1.md) | 第一阶段三命令 + `--json` + 退出码与限制（历史正文）；并行/alpha/取消/agent 命令面的后续更新见 07/08 |
| 07 | Agent 命令面与 Project Schema（第二阶段） | [`decisions/07-agent-cli-schema.md`](decisions/07-agent-cli-schema.md) | `init` / `validate` / `info` / `schema` + `still --frame`；JSON 契约、错误/警告码→退出码、validate↔schema 规则（含 Markdown 本地图片 warning 与颜色白名单）、init 行为、参数边界、SIGINT/SIGTERM 取消（退出 130）与测试 |
| 08 | 并行分段导出与第二阶段核心变更 | [`decisions/08-parallel-segments.md`](decisions/08-parallel-segments.md) | 恢复上游双 worker 分段/拼接/PCM 混流与 16s 对比数据；`.mov/.webm`→alpha 实测；取消 API；parity 样例；Linux 沙箱/字体告警核查 |
| 09 | 字幕导入与从字幕生成工程 | [`decisions/09-subtitle-import.md`](decisions/09-subtitle-import.md) | `import-subs` / `from-subs`；ASS/SRT/LRC 零依赖解析、说话人映射、`--offset`/`--tail`、`exportRange` 算法与音频探测、validate 字幕引导与错误码 |
| 10 | 样式目录与 `style` 命令面 | [`decisions/10-style-control.md`](decisions/10-style-control.md) | `style-catalog.ts` 单一来源（初始 131 字段 + 7 Markdown + 注释默认，后续 11/12 扩到 141 含 snapshot）、`style list/get/set/set-batch/reset`、内置/项目预设 list/show/apply/save/export/import、validate 未知键 didYouMean 与 no-op/限作用域/UI-only warning、renderStartsAtZero/注释默认/font family 修复；snapshot/ASS 映射后续见 11/12 |
| 11 | ASS 样式映射与 export-ass | [`decisions/11-ass-style-mapping.md`](decisions/11-ass-style-mapping.md) | `--ass-styles`（V4+/V4 Styles 上游 `AssImportModal` 映射、alpha 反转、注释识别、多学样/未知样式 warning、无样式表 `SUBS_NO_STYLES`、浅合并覆盖）；`export-ass`（上游 `assExport.ts` 移植、Alignment top+6、Markdown 原样、`--range` 裁剪平移、原子写）；`fixtures/ass` + `test-ass` 10 项 |
| 12 | 气泡长图 snapshot | [`decisions/12-bubble-snapshot.md`](decisions/12-bubble-snapshot.md) | `pomchat snapshot` 无头 PNG 长图（两遍 renderStill 测高+scale、背景 project/transparent/solid/custom-image、`ui.bubbleSnapshot*` 10 字段纳入目录 141 字段、≤100 条/16384px/64MP、错误码 `SNAPSHOT_*`）；`src/snapshot/**`、`src/core/snapshot.ts`、`src/cli/snapshot-commands.ts`、`fixtures/snapshot`、`test-snapshot` 5 项 + `smoke:snapshot` |
