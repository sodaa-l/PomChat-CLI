# 12 气泡长图 snapshot（无头渲染引擎 + `ui.bubbleSnapshot*` 样式字段）

- 状态：已采纳（第三阶段；已完成集成，功能 commit `733ed34`：CLI `pomchat snapshot`、样式目录 141 字段、样式参考/文档/QA 脚本均已同步）
- 日期：2026-12-25
- 相关：`src/snapshot/**`、`src/core/snapshot.ts`、`src/core/worker.ts`（snapshot job）、`src/core/export.ts`（`runWorkerExport`/取消）、`src/cli/snapshot-commands.ts`、`src/schema/style-catalog.ts`、`src/schema/project-schema.ts`、`src/core/validate.ts`、`src/core/style.ts`、`scripts/test-snapshot.mjs`、`scripts/smoke-snapshot.mjs`、`fixtures/snapshot/**`
- 上游来源：`AlanWanco/PomChat` commit `6c0fe5e0bf851916520bb36eb3742564678f2af3`（v0.7.3，MIT），只读克隆于 `.tmp/snapshot-upstream/PomChat`（结束后删除）

## 背景

桌面 PomChat 的"气泡长图"是 `BubbleSnapshotModal.tsx`：用户在字幕面板多选最多 100 条字幕，弹窗用真实聊天气泡组件竖排成一张长图，支持四种背景模式、背景图平铺/模糊/亮度、左右留白、气泡宽度百分比、导出缩放，再通过 Electron 离屏窗口 `render-html-to-png` 截图为 PNG（大图在 Windows 上切片拼接）。`ui.bubbleSnapshot*` 10 个字段是桌面 `DEFAULT_UI_CONFIG` / `sanitizeProjectConfig` 中的本地偏好（桌面保存 `.pomchat` 时会剥离 `ui`）。

此前 CLI 只有 `still`（视频抽帧）与 `render`；样式目录（决策 10）明确把 `ui.bubbleSnapshot*` 列为"仅桌面 UI-only、不支持"。本阶段补齐无头气泡长图：新增独立 Remotion 组合 + worker snapshot 任务 + `renderSnapshot` API + 自包含 CLI 命令模块，并把 10 个字段纳入样式目录（新 domain `snapshot`），支持 `style list/get/set/set-batch/reset` 读写与 validate/schema 校验。**不安装新依赖、不改 `src/remotion/**`、不依赖 Electron。**

## A. 桌面规则 → 实现对照

| 桌面规则（`src/components/BubbleSnapshotModal.tsx` / `App.tsx`） | 无头实现（`src/snapshot/**`、`src/core/snapshot.ts`、`src/core/worker.ts`） |
| --- | --- |
| 选中字幕（`bubbleSnapshotSubtitles`）按 `subtitles` 顺序渲染；最多 100 条（`handleOpenBubbleSnapshot` `.slice(0,100)`） | CLI 按 `content[]`（`loadProject` 已按 `start,end` 排序）选出 `visible !== false` 且 speaker 存在的字幕；支持 `--range start-end` 重叠筛选（`item.end > start && item.start < end`）与 `--limit n`（默认 100，1–100，超过上限或选中数超过 limit 均明确报错）；最多 100 |
| 桌面选择器过滤 `speaker.type === 'annotation'`（`handleOpenBubbleSnapshot` 的 `validSpeakerIds` 与 `bubbleSnapshotSubtitles` 均排除），但模态 `renderSnapshotBubble` 完整实现了注释气泡分支 | CLI 默认**包含**注释字幕（与视频内容一致，`ANNOTATION` 走 `ChatAnnotationBubble`）；`--exclude-annotations` 可切到桌面选择器的"仅普通气泡"行为 |
| `contentWidth = max(240, canvasWidth - paddingLeft - paddingRight)`，`paddingLeft/Right = chatLayout.paddingLeft ?? paddingX ?? 48` | `renderSnapshot` 同样计算（`canvasWidth = project.dimensions.width || 1920`）；传给 `ChatMessageBubble` 的 `canvasWidth = contentWidth` |
| `snapshotWidth = contentWidth + sidePadding * 2`；外层 `width: snapshotWidth` + `paddingLeft/Right: sidePadding` + `paddingTop/Bottom: 28px`（桌面 Tailwind 全局 `box-sizing: border-box`，所以内容区恰为 `contentWidth`） | 组合内 `#pomchat-snapshot-root, * { box-sizing: border-box }` 复刻 preflight；wrapper `width: snapshotWidth`、padding `28px sidePadding`，内容区 `contentWidth` |
| `snapshotChatLayout = { ...chatLayout, bubbleMaxWidthPercent: bubbleWidthPercent }`；`layoutScale = 1`；`canvasWidth = contentWidth` | 完全一致（`bubbleWidthPercent` 只作用于本次长图，不写回工程） |
| 气泡 `currentTime = subtitle.start + 1`（动画完成态）、`prev/nextSpeakerId` 相邻判断、`isLatestVisible = index === last`、`renderBubble` 仅 outer div + content div | 完全一致（`src/snapshot/BubbleSnapshotComposition.tsx`） |
| 注释气泡：`width:100%` 外层 + `ChatAnnotationBubble`，`layoutScale=1`，`currentTime=start+1` | 完全一致 |
| 头像：`speaker.avatar` 为空返回 null；边框宽 = `round(avatarBorderWidth * chatLayout.bubbleScale)`（缺省 `max(2, round(4*bubbleScale))`），`border: Npx solid avatarBorderColor`、`backgroundColor=borderColor`、`boxSizing=border-box`、`display=block`、`borderRadius: 999px`、`objectFit: cover`；图片/GIF 用 `<img>`，视频 `<video>` seek 到 `subtitle.start+1` 秒 | 图片/GIF 用 Remotion `<Img>`（加载失败回退 `AVATAR_PLACEHOLDER`）；视频用 Remotion `<OffthreadVideo trimBefore={round((start+1)*30)}>`（内部 30fps，误差 ≤1/30s） |
| 气泡内联图片/GIF：`<img src=resolveAssetSrc(src)>`；本地缺失浏览器显示破图 | 用 Remotion `<Img>`（失败替换为透明 1x1 像素避免 delayRender 卡住）；GIF 在静态 PNG 中取捕获帧 |
| 背景 `snapshotBackgroundColor`：transparent → `transparent`；solid → `backgroundColor`；project/custom-image → `isDarkMode ? '#0f172a' : '#f8fafc'` | `backgroundMode` 四态一致；`fallbackBackgroundColor` 取 `project.ui.isDarkMode === false ? '#f8fafc' : '#0f172a'`（默认深色，桌面 `DEFAULT_UI_CONFIG.isDarkMode=true`） |
| 背景图选择：custom-image → `resolveAssetSrc(customBackgroundImage)`；project → `background.image`（视频扩展名 `mp4/webm/mov/mkv/m4v` 忽略）；仅 `mode !== transparent && mode !== solid && image` 时渲染图片层 | 一致：`custom-image` 解析 `ui.bubbleSnapshotCustomBackgroundImage`（相对工程目录；缺失 warning 并继续，回退底色）；`project` 使用已解析的 `background.image` 并忽略视频 |
| 图片层：`backgroundRepeat = tile ? 'repeat' : 'repeat-y'`；`backgroundPositionX = tile ? tileAlign : 'center'`；`backgroundPositionY='top'`；`backgroundSize = tile ? 原始尺寸 : '100% auto'`；背景容器 `absolute inset:0; overflow:hidden`，内层 `inset: blur ? -12px : 0`，`filter: blur(blur px) brightness(brightness)`，`transform: blur ? scale(1.03)` | 逐项一致（tile align left/center/right 与 fit-width 实测像素不同） |
| `backgroundBlur`（0–50，默认 8）/ `backgroundBrightness`（0.1–2.0，默认 1）仅在渲染图片背景时生效（`effectiveBackgroundBlur = shouldRenderBackground ? blur : 0`） | 一致：仅 `usesImageBackground` 时应用 blur/brightness（实测 blur 8 vs 24、brightness 0.4 vs 1.8 像素/亮度不同） |
| 导出：`renderHtmlToPng({ html, width: ceil(snapshotWidth), height: ceil(snapshotHeight), scale })`：`targetWidth = round(width*scale)`、`targetHeight = round(height*scale)`；图片/字体就绪后 `capturePage`，Windows 超高时切片拼接 | 两遍 `renderStill`：① 测高：canvas `round(snapshotWidth) × 16`，组合等待字体/背景图/所有 `<img>` 后 `console.log('POMCHAT_SNAPSHOT_HEIGHT:<h>')`（worker 用 `onBrowserLog` 收集，`h = ceil(getBoundingClientRect().height)`）；② 终稿：canvas `round(snapshotWidth*scale) × round(h*scale)`，wrapper 以基础尺寸 `snapshotWidth × h` 布局并 `transform: scale(scale)`（`transform-origin: top left`），输出尺寸与桌面取整公式一致 |
| 背景透明：离屏窗口 `transparent: true` + `capturePage` 透明底 | Remotion `renderStill` PNG 使用 `omitBackground`；组合根/外层 `background: transparent`；实测 transparent 模式输出 RGBA、角部 alpha=0（透明像素 58.19%） |
| 桌面弹窗预览缩放/拖拽、复制到剪贴板、保存对话框、实时滑块 | 不移植（UI 交互）；CLI 用参数/工程 `ui.bubbleSnapshot*` 一次性渲染 PNG |

## B. 无头渲染引擎

- `src/snapshot/Root.tsx`：独立 Remotion Root，注册 composition `BubbleSnapshot`（fps 30、durationInFrames 1，`calculateMetadata` 从 inputProps 读取 `canvasWidth/canvasHeight`）。
- `src/snapshot/BubbleSnapshotComposition.tsx`：复用 `SharedChatBubbles` 的 `ChatMessageBubble`/`ChatAnnotationBubble`、`buildFontFaceCss`、`AVATAR_PLACEHOLDER`；`delayRender` 等待 `document.fonts`（`fonts.ready` + 对每个字体预设 `fonts.load`）、背景图 `Image` 预加载、DOM 内所有 `<img>`，再测量/截图。
- `src/snapshot/types.ts`：`SnapshotStyle` 默认值、`SnapshotCompositionProps`、限制常量与高度标记。
- `src/core/worker.ts`：`getBundle(entryPoint)` 改为按入口缓存；指纹新增 `src/snapshot/**`；新增 `snapshot` 任务（`runSnapshot`）：`prepareSnapshotInputProps` 把头像/背景图/字体/markdown 内联图片映射到本地媒体服务（`toMediaUrl`），ANGLE→SwiftShader 回退，取消走 Remotion `cancelSignal`；错误码通过 `sendError.payload.code` 传出并由 `runWorkerExport` 保留。
- `src/core/snapshot.ts`（对外 API）：
  - `DEFAULT/SNAPSHOT_STYLE_DEFAULTS`、`resolveSnapshotStyle(project, overrides?)`（默认值 ← 工程 `ui.bubbleSnapshot*` ← 本次覆盖；按目录元数据校验枚举/颜色/范围，错误 `SNAPSHOT_INVALID_STYLE` + `path: ui.<field>`）；
  - `selectSnapshotSubtitles(project, { range?, limit?, excludeAnnotations? })`；
  - `renderSnapshot(project: LoadedProject, options): Promise<SnapshotRenderResult>`：`options = { outputPath, range?, limit?, excludeAnnotations?, style?, signal?, onProgress?, onWarning? }`；校验 `.png` 输出；预处理（远端头像缓存、背景图选择、宽度/面积预检）；`runWorkerExport` 执行 worker snapshot；父进程原子替换产物（`replaceExportOutput`）并清理 `.part` 与测高临时 PNG；支持 `AbortSignal`，取消抛 `ExportCancelledError`（`code:'EXPORT_CANCELLED'`，与 render/still 同一契约）。
  - 结果字段：`success, outputPath, width, height, snapshotWidth, snapshotHeight, exportScale, contentWidth, canvasWidth, subtitleCount, subtitles[{index,start,end,speaker,isAnnotation}], range, limit, style, backgroundImageSrc, elapsedMs, workerElapsedMs, browserGl, message, warnings`。
- **安全限制**：
  - 字幕数 ≤ 100（`SNAPSHOT_TOO_MANY_SUBTITLES` / `SNAPSHOT_INVALID_LIMIT`）；
  - 输出任一边 ≤ 16384px（`SNAPSHOT_MAX_OUTPUT_SIDE`，宽在 fork 前预检，高在测高后、终稿渲染前检查）；
  - 总像素 ≤ 64,000,000（`SNAPSHOT_MAX_OUTPUT_PIXELS`，约 256MB RGBA）；超限抛 `SNAPSHOT_TOO_LARGE`，不进入大图渲染，避免 Chromium/PNG 内存峰值；
  - 测高 PNG 仅 `round(snapshotWidth) × 16` 像素并立即删除；不把大图加载进 Node 内存。
- **错误码**：`SNAPSHOT_INVALID_OUTPUT` / `SNAPSHOT_EMPTY` / `SNAPSHOT_INVALID_RANGE` / `SNAPSHOT_INVALID_LIMIT` / `SNAPSHOT_TOO_MANY_SUBTITLES` / `SNAPSHOT_INVALID_STYLE` / `SNAPSHOT_TOO_LARGE` / `SNAPSHOT_HEIGHT_MEASURE_FAILED` / `SNAPSHOT_RENDER_FAILED`；CLI 用法错误 `CLI_USAGE`；取消 `EXPORT_CANCELLED`。
- **字体缺失**：`buildFontFaceCss` 引用不存在的字体文件时浏览器回退到 `withCjkFontFallback` 栈；`project.ts` 仍把缺失字体记入 warnings；不阻塞长图渲染。

## C. 样式目录与命令

- domain `snapshot` 10 项（key 为完整字段名，path 模板 `ui.<key>`）：
  `bubbleSnapshotBackgroundMode`（enum `project|transparent|solid|custom-image`，默认 `project`）、`bubbleSnapshotBackgroundColor`（color，`#0F172A`）、`bubbleSnapshotCustomBackgroundImage`（string，`''`）、`bubbleSnapshotBackgroundImageSizing`（`fit-width|tile`，`fit-width`）、`bubbleSnapshotTileAlign`（`left|center|right`，`center`）、`bubbleSnapshotBackgroundBlur`（0–50，8）、`bubbleSnapshotBackgroundBrightness`（0.1–2.0，1）、`bubbleSnapshotSidePadding`（0–160，40）、`bubbleSnapshotBubbleWidthPercent`（30–95，70）、`bubbleSnapshotExportScale`（0.5–3，1）。全部 `affectsRender: true`（仅影响 snapshot，`scopeNotes` 说明不影响视频）。
- `style-catalog` 字段总数 131 → **141**（8/35/27/7/48/6/10）；目录版本保持 `1.0.0`；`STYLE_DOMAIN_ORDER` 末尾加 `snapshot`。
- `project-schema.ts`：`ui.properties` 增加 10 个字段（类型/枚举/范围/颜色 pattern/默认/中文说明由目录生成）；顶层 24 props / 11 `$defs` 不变，`ui.additionalProperties: true` 不变。
- `validate.ts`：`ui.bubbleSnapshot*` 按目录校验（类型/范围/枚举/颜色），从 `UI_ONLY_KEYS` 移除（不再报 `PROJECT_UI_ONLY_FIELD`）；`ui.bubbleSnapshotCustomBackgroundImage` 本地文件缺失报 `PROJECT_MISSING_ASSET` warning；`ui.` 下以 `bubbleSnapshot` 开头的未知键报 `PROJECT_UNKNOWN_STYLE_FIELD`（带 didYouMean），其余未知 `ui` 键保持静默。
- `core/style.ts`：路径根 `ui` 可仅解析 `ui.bubbleSnapshot*`（`ALL_ROOTS` 加 `ui`）；`list <project> --domain snapshot` 返回 10 项 `explicit/value/default/effective/source/affectsRender`；`get --effective`、`set`、`set-batch`、`reset` 均可用，`set` 自动创建 `ui` 容器、写前校验并保留文件格式/未知字段；错误建议如 `ui.bubbleSnapshotBackgroundColr` → didYouMean `ui.bubbleSnapshotBackgroundColor`。
- `scripts/test-style.mjs` 更新计数/域/validate 注入与断言（22 项通过）；`scripts/generate-style-reference.mjs` 的 `domainOrder` 已加入 `snapshot`、排除句改为仅排除 ASS 样式映射/反向导出，`docs/STYLE_REFERENCE.md` 已重新生成并含 `ui.bubbleSnapshot*` 10 行表（141 字段）；`scripts/qa-style-acceptance.mjs` 已更新为 141 字段 + snapshot 域预期（47 PASS / 0 FAIL / 0 KNOWN，约 81s）。

## D. 命令契约（`src/cli/snapshot-commands.ts`，已注册到 `src/cli/index.ts`）

- 自包含入口：`runSnapshotCli(argv, io?) => Promise<number>`，接受原始参数（可带/不带前导 `snapshot`），自行解析全部选项、输出 JSON/人类摘要、返回退出码（0 成功、1 运行/工程错误、2 用法错误），**不会抛出预期 CLI 错误**，可直接被 `bin/pomchat.mjs` 使用。
- 接线（已在 `src/cli/index.ts` 的通用 `parseArgs` 之前早退到 `runSnapshotCli`，并补充 `HELP_TEXT`）：
  ```ts
  import { runSnapshotCli } from './snapshot-commands.js';
  // main()/run() 开头、parseArgs 之前：
  const rawArgv = process.argv.slice(2);
  const firstPositional = rawArgv.find((arg) => !arg.startsWith('-'));
  if (firstPositional === 'snapshot') {
    process.exitCode = await runSnapshotCli(rawArgv);
    return;
  }
  ```
- 用法：`pomchat snapshot <project.pomchat> -o <out.png> [--range s-e] [--limit n] [--exclude-annotations] [--background-mode project|transparent|solid|custom-image] [--background-color <css>] [--custom-background <path|url>] [--background-sizing fit-width|tile] [--tile-align left|center|right] [--background-blur <0-50>] [--background-brightness <0.1-2>] [--side-padding <0-160>] [--bubble-width <30-95>] [--scale <0.5-3>] [--json] [--help]`。
- `--limit <n>` 边界：整数越界（`0` / `101`）在 `--limit` 语法解析通过后由核心 `normalizeLimit` 拒绝 → 退出 1 `SNAPSHOT_INVALID_LIMIT`；非整数（`1.5` / `abc`）在 CLI 参数解析阶段拒绝 → 退出 2 `CLI_USAGE`。负数为已知边界：`--limit=-1` 报 `CLI_USAGE`（退出 2），空格写法 `--limit -1` 目前由 Node `parseArgs` 报参数歧义提示（退出 2）。
- `--json` 成功：`{ ok:true, command:"snapshot", project, ...SnapshotRenderResult }`；失败：`{ ok:false, command:"snapshot", error:{ code, message, path?, value?, selectedCount?, limit?, maxLimit? } }`。非 JSON 模式下进度写 stderr、摘要写 stdout，warning 列在摘要末尾。
- 不传样式覆盖参数时读取工程 `ui.bubbleSnapshot*`（缺失用默认）；覆盖参数不写回工程。`snapshot` 不需要音频：内部 `loadProject(project, { requireAudio: false })`，缺失音频不阻塞长图。

## E. 与桌面版的差异与限制

1. **字幕选择**：桌面手动多选字幕 id；CLI 按 `--range` 重叠 + `visible !== false` 自动筛选（`--limit` 仅作上限与安全校验），无按 id 选择/拖拽排序。
2. **注释气泡**：桌面选择器过滤 annotation（模态内有渲染分支）；CLI 默认包含注释，`--exclude-annotations` 可对齐桌面选择器行为。
3. **深/浅底色**：桌面取当前 UI 的 `isDarkMode`；CLI 取工程 `ui.isDarkMode`（若显式 false 用 `#f8fafc`），否则默认深色 `#0f172a`。
4. **头像/内联图片失败**：桌面保留破图/空白；CLI 头像回退 `AVATAR_PLACEHOLDER`、内联图片替换透明像素以保证 delayRender 正常结束。
5. **视频头像**：桌面 `<video currentTime=start+1s>`；CLI `<OffthreadVideo trimBefore=round((start+1)*30)>`（最多 1/30s 偏差）。GIF 头像/内联 GIF 在静态 PNG 中只捕获单帧（桌面的 canvas 克隆同样只能捕获当前帧）。
6. **渲染路径**：桌面 Electron 离屏 `capturePage` + Windows 超高切片；CLI 用 Remotion 两遍 `renderStill` + CSS transform 缩放，单张 PNG 尺寸上限 16384px / 64MP，超出报 `SNAPSHOT_TOO_LARGE`（桌面理论可切片更大）。
7. **高度取整**：桌面 `Math.ceil(node.offsetHeight)`；CLI `Math.ceil(getBoundingClientRect().height)`，二者可能因亚像素差 1px。
8. **UI 交互不移植**：预览缩放/拖拽、剪贴板复制、保存对话框、滑块实时刷新。
9. **工程外 `ui`**：桌面保存 `.pomchat` 会剥离 `ui`（含 `ui.bubbleSnapshot*`），CLI 工程文件若含这些字段会被读取；用 `style set ui.bubbleSnapshot*` 写入的工程回到桌面时可能被桌面保存时丢弃（桌面行为）。

## F. 验证证据

- `npm run typecheck`、`npm run build` 通过。
- `node --test scripts/test-style.mjs`：22/22 通过（catalog 141 字段 / schema / validate / style list/get/set/set-batch/reset / `ui.bubbleSnapshot*` 读写与非法值拒绝）。
- `node --test scripts/test-snapshot.mjs`（约 38s，5 项通过；`fixtures/snapshot/mini.pomchat` 480×270、5 条字幕、无音频）：
  - 真实渲染 10 张 PNG：project（512 宽，基线高）、solid（角像素精确 `#112233`）、solid + scale 1.5（宽 768、高 `round(base*1.5)`）、transparent（RGBA、alphaMin 0、透明像素 >20%、角/底 padding alpha=0）、custom-image tile-left / fit-width / tile-center（像素与哈希互不相同）、blur 24 vs 默认 8（哈希不同）、brightness 0.4 vs 1.8（avgRgb 明显不同）、range 0-1（2 条字幕，高度更小）。
  - 快速错误路径：`.jpg` 输出 `SNAPSHOT_INVALID_OUTPUT`、空 content / 无重叠 range `SNAPSHOT_EMPTY`、limit 3/150 `SNAPSHOT_TOO_MANY_SUBTITLES`/`SNAPSHOT_INVALID_LIMIT`、未知背景模式 `SNAPSHOT_INVALID_STYLE`（path `ui.bubbleSnapshotBackgroundMode`）、6000 宽 × scale 3 超限 `SNAPSHOT_TOO_LARGE`（无 fork、无残留）；预取消 `AbortSignal` 抛 `ExportCancelledError`。
  - CLI handler：缺 `-o`/坏 `--range`/未知选项 → 退出 2 `CLI_USAGE`；`--background-mode bogus` / `--scale 9` → 退出 1 `SNAPSHOT_INVALID_STYLE`；`--limit 2` 选 5 条 → `SNAPSHOT_TOO_MANY_SUBTITLES`（含 selectedCount/limit）；`--help` 正常。`--limit` 边界已定：整数越界（`0` / `101`）→ 退出 1 `SNAPSHOT_INVALID_LIMIT`；非整数（`1.5` / `abc`）→ 退出 2 `CLI_USAGE`；`--limit=-1` → 退出 2 `CLI_USAGE`，空格写法 `--limit -1` 目前由 Node `parseArgs` 报歧义提示（退出 2），作为已知边界记录（见 D 节）。
- `node scripts/smoke-snapshot.mjs`（约 18s，`.tmp/snapshot-smoke/`，demo 项目副本 1280×720，6 条字幕）：
  - project（默认、blur 8、背景图）：1280×568 RGB，耗时 3.17s；
  - `style set ui.bubbleSnapshotBackgroundMode transparent` 后：1280×568 **RGBA**，透明像素 **58.19%**、不透明 7.36%、alpha 0..255，耗时 3.26s；
  - `style set-batch`（solid `#0F766E` + scale 1.5 + sidePadding 60）：快照宽 1320 → 输出 **1980×852**，角像素 `#0f766e`，耗时 3.19s；
  - custom-image tile-left vs fit-width（`--range 0-2`）：均 1280×252、2 条字幕、sha256 不同；
  - 错误：`--limit 2`（6 条）退出 1 `SNAPSHOT_TOO_MANY_SUBTITLES`；`.jpg` 输出退出 1 `SNAPSHOT_INVALID_OUTPUT`；无 `.part` 残留。
  - 缓存命中后单张长图约 3.1–3.3s（含测高 + 终稿两次 renderStill；首次冷启动需构建 snapshot bundle，约多 8–12s）。
- `package.json` 已登记 `"test:snapshot": "node --test scripts/test-snapshot.mjs"`、`"smoke:snapshot": "node scripts/smoke-snapshot.mjs"`、`qa:style`、`qa:snapshot`，并把 `scripts/test-snapshot.mjs` 并入 `npm test`（4 文件 72 项 = 35 CLI + 22 style + 10 ASS + 5 snapshot）。

## G. 已完成集成（commit `733ed34`）

- `scripts/generate-style-reference.mjs`：`domainOrder` 已加入 `snapshot`，排除句改为仅排除 ASS 样式映射/反向导出；`docs/STYLE_REFERENCE.md` 已重新生成并含 10 个 `ui.bubbleSnapshot*` 表格（141 字段）。
- `scripts/qa-style-acceptance.mjs`：已更新为 141 字段 + snapshot 域预期（`47 PASS / 0 FAIL / 0 KNOWN`，约 81s）；新增独立 `scripts/qa-snapshot-acceptance.mjs`（`11 PASS / 0 FAIL`，约 62s）；`package.json` 已登记 `qa:style` / `qa:snapshot`。
- `NOTICE.md`：已补 `src/snapshot/BubbleSnapshotComposition.tsx` 来源说明（上游 `BubbleSnapshotModal.tsx`，MIT，commit `6c0fe5e`；`render-html-to-png` 导出尺寸规则参考 `electron/main.ts`）。
- `src/cli/index.ts`：已注册 `runSnapshotCli` 与 `HELP_TEXT`（见 D 节）；`README.md` / `docs/AGENT_GUIDE.md` / `docs/DEVELOPMENT.md` 已同步 `pomchat snapshot` 用法、错误码、限制与 141 字段说明。
- `package.json`：已登记 `test:snapshot` / `smoke:snapshot`，`npm test` 已并入 `test-snapshot.mjs`（见 F、H 节与 DEVELOPMENT 验证记录）。

## H. 风险与后续

- 只实测 Windows x64 + NVENC/ANGLE；Linux/macOS 未实测（Linux Chrome 启动参数由 Remotion 默认带 `--no-sandbox`）。
- 未做 100 条字幕的真实超大图渲染（受 16384px/64MP 上限保护；超出会在测高后立即报错）。接近上限的渲染耗时/Chromium 内存未压测。
- 字体加载依赖 `document.fonts.load/ready`；网络字体 URL 慢或不可达时回退系统字体；版本中未引入字体预加载超时（Remotion 默认 delayRender 超时会终止并报错）。
- 若桌面 `BubbleSnapshotModal` 后续调整背景/头像规则，需同步 `src/snapshot/BubbleSnapshotComposition.tsx` 并更新本决策。
