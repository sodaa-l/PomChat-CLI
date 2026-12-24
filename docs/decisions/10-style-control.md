# 10 样式目录与 `pomchat style` 命令面

- 状态：已采纳（第二阶段样式控制）
- 日期：2026-12-24
- 相关：决策 04（工程 JSON 与资源路径）、07（CLI/Schema 契约）、09（字幕导入）、`src/schema/style-catalog.ts`、`src/schema/style-presets.ts`、`src/schema/project-schema.ts`、`src/core/style.ts`、`src/cli/style-commands.ts`、`src/cli/errors.ts`、`src/core/validate.ts`、`src/core/project.ts`、`src/core/media-prep.ts`
- 后续更新（2026-12-25）：本决策中"不实现气泡长图 snapshot / ASS 样式自动映射与反向导出"的排除说明已被**决策 12**（`pomchat snapshot` + `ui.bubbleSnapshot*` 10 字段，样式目录扩到 **141** 字段，域 `snapshot`）与**决策 11**（`--ass-styles` / `export-ass`）实现；下文保留为当时设计/验收记录。`docs/STYLE_REFERENCE.md` 已由更新后的生成器重新生成（含 snapshot 域）。

## 背景

桌面 PomChat 的样式全部通过 UI 控件暴露（角色/气泡样式 35 项、角色顶层 8 项、chatLayout 27 项、背景 7 项、图层 48 项、字体预设 6 项，合计 131 个原子字段，另有 7 条气泡内联 Markdown 语法）。此前 CLI 只有一份巨大的 JSON Schema 和忽略未知字段的 validate，agent 只能凭字段名手写/猜样式，拼错不报错，也无法像桌面用户一样查询默认值、逐项调整或套用预设。

本决策新增统一的样式目录与 `pomchat style` 命令面，并修正审计发现的默认值/渲染偏差。**不安装任何新依赖、不下载外部素材、不改 `src/remotion/**` 与 `examples/**`**。

## A. 单一事实来源：`src/schema/style-catalog.ts`

- 定位：`project-schema.ts`、`validate.ts`、`style` 命令与 `docs/STYLE_REFERENCE.md` 的唯一元数据来源。
- 覆盖 131 个字段：
  - `speaker` 8：`name/avatar/showAvatar/side/type/theme/preset/lockPreset`
  - `style` 35：`SpeakerStyle` 全部字段
  - `layout` 27：`chatLayout` 全部字段（含 `topFadeEnabled/topFadeHeight`）
  - `background` 7：`image/blur/brightness/fit/position/duration/renderStartsAtZero`
  - `slide` 48：`BackgroundSlideItem` 全部字段（image/text/audio-viz 共用）
  - `font` 6：`id/name/family/filePath/weight/style`
- 每项包含：`domain/key/path` 模板、`type`、`enum`/`min`/`max`/`exclusiveMin`/`minItems`/`maxItems`、完整 `default`（无固定默认时为 `null` + `defaultNote`）、中文 `description`（含单位）、`affectsRender`、`scopeNotes`、`deprecated`。
- 补齐原审计 24 处缺失/不完整默认（以源码为准）：`bubbleShadow/textShadow=true`、`annotationBorderRadius=28`、`maxWidth=720`、`nameFontFamily='system-ui'`（渲染器在字段完全缺失时回退 `style.fontFamily`，目录/归一化默认 system-ui）、`nameFontWeight='700'`、`animationStyle='rise'`（仅注释）、`audioVizBars=48` 且为整数、`audioVizGain=5`、`audioVizSmoothing=0.04`（秒）、`fontPreset.weight='normal'`、`background.renderStartsAtZero=false` 等；`slides[].fit/position` 明确标注渲染器不读取；`style.scale` 标为 `deprecated` + `affectsRender:false`；`audioVizSmoothing` 在 description 明确 JSON 秒 vs 桌面 UI 毫秒。`DEFAULT_BUBBLE_STYLE`/`DEFAULT_ANNOTATION_STYLE` 已与目录对齐（含 `nameFontFamily/nameFontWeight/bubbleShadow/textShadow`），内置预设仍保持 QA 断言的 26/31 个键形状。
- 同时导出：
  - `ANNOTATION_DEFAULTS`：`speaker`（name/side/type/showAvatar）+ `style`（`DEFAULT_ANNOTATION_STYLE`）+ `layout`（`DEFAULT_CHAT_LAYOUT`）。
  - `MARKDOWN_SYNTAX` 7 条：`**bold**`、`*italic*`、`~~strike~~`、`<color=VALUE>`、`<size=VALUE>`（纯数字按 `/30*当前字号` 缩放，支持 em/rem/%）、`<font=FAMILY>`、`![alt](src)`；`MARKDOWN_NOTES` 说明 ASS 内联覆盖标签 `{...}`（`\b \i \u \s \r \fn \fs \c/\1c \alpha/\1a`、`\N`）与本地图片校验规则。
  - `STYLE_LIST_NOTES`：UI-only 字段、CLI/桌面背景默认差异、注释默认合并、Markdown/ASS 语法、预设集合格式。
  - `deriveFontPresetFamily(id)`：与上游 `createFontPresetFamilyName` 一致（`PomChat_Font_<id>`）。
- Schema 生成：`project-schema.ts` 的 `speaker/speakerStyle/chatLayout/background/slide/fontPreset` 属性、默认、范围、枚举、颜色 pattern、中文描述全部来自目录；`ui.presets` / `ui.annotationPresets` 补上内联 schema；保持顶层 24 props、11 个 `$defs`、`$id` 0.2.0、`additionalProperties: true` 不变。
- Validate 生成：`validate.ts` 的样式字段类型/范围/枚举/颜色/数组校验改为遍历目录生成；会员测试断言目录字段集合 == schema 属性集合（仅排除容器/非样式键）且对 131 字段逐一注入非法值都在精确路径产生 error。

## B. `pomchat style` 命令契约

所有命令支持 `--json`（stdout 单个 JSON 对象；成功 `ok:true`、失败 `{ok:false,command:"style",error:{code,message,...}}`），退出码沿用 0/1/2。`command` 在错误信封中为 `"style"`。

### 1. `style list [<project>] [--domain <name>|all] [--speaker <id>] [--slide <index>] [--json]`

- 无工程：返回目录，按 domain 分组（`speaker/style/layout/background/slide/font/markdown`），每项含目录元数据；`--domain markdown` 返回 7 条语法表；`notes` 列出 UI-only、背景默认差异等。
- 传工程：增加 `items[]`，按实际 `speakers.<id>`、`background.slides[i]`、`fontPresets.<id>` 展开；每项 `{path,templatePath,domain,key,type,explicit,value,default,effective,source,affectsRender,scopeNotes}`；`source` 为 `explicit|default`，`value` 为显式值或 `null`，`default/effective` 为合并默认后的值（注释说话人使用 `ANNOTATION_DEFAULTS.style`；`paddingLeft/Right` 的 `default` 恒为目录默认 48，仅在未显式设置且 `paddingX` 存在时 `effective` 回退到 `paddingX`；slide 动态默认按 index/画布计算；字体 `family` 缺失时 effective 为派生值）。
- 过滤：`--domain` 限制目录与 items；`--speaker <id>` / `--slide <index>` 需传工程，分别限制到该说话人/图层（不存在报 `STYLE_UNKNOWN_FIELD`/`STYLE_INVALID_PATH`）；非法 domain/非负整数 slide 为 `CLI_USAGE`（退出 2）。
- 顶层 `fieldCount:131`、`markdownCount:7`、`catalogVersion`；在 speaker/style/all 域返回 `annotationDefaults`。

### 2. `style get <project> <path> [--effective] [--json]`

- 路径：点号 + `[i]`（`speakers.A.style.bgColor`、`background.slides[0].audioVizBars`、`fontPresets.jetbrains.family`）。
- 返回 `{ok,command:"style",action:"get",project,path,exists:true,explicit,value,defaultValue,effectiveValue,source,field}`；`--effective` 时 `value` 取生效值并附 `explicitValue`/`requestedEffective:true`。
- 未知字段/根/形状：退出 1 `STYLE_UNKNOWN_FIELD` + `error.didYouMean`（如 `speakers.A.style.bgcolor` → `speakers.A.style.bgColor`；缺 `.style` 时给 `speakers.A.style.bgColor`；未知 root 给最近 root）。父对象（speaker/slide/fontPreset）不存在：`STYLE_INVALID_PATH`。只读不写。

### 3. `style set <project> <path> <value> [--dry-run] [--json]`

- 值解析：`string/enum/color` 允许裸值（`#ff0000`、`dark`、`"Segoe UI", sans-serif`，也支持单引号包裹）；`number/integer/boolean/colorArray` 必须 JSON 字面量（`1.25`、`true`、`["#111111","#222222"]`）；负数可直接作为位置参数（CLI 预处理避免被 parseArgs 当短选项）。
- 只允许修改已存在父对象：speaker/slide/fontPreset 必须存在（不凭空创建）；允许为已有 speaker 创建 `style` 对象、为工程创建 `chatLayout`/`background` 对象。
- 写前校验：把修改应用到副本后运行与 `validate` 相同的规则；只要产生新 error 就退出 1、不写文件（错误码 `PROJECT_INVALID_TYPE/VALUE/RANGE`，`error.path`/`error.errors` 定位）。
- 原子写：写同目录临时文件后 `replaceExportOutput` 原子替换；保留其他字段、未知字段、缩进（2/4/tab）、CRLF/LF、末尾换行与 BOM（**读取工程/预设文件时剥离前导 UTF-8 BOM 再 `JSON.parse`，写回时保留原 BOM 与其余格式**；`validate`/`info`/`style`/`still`/`render` 均走剥离 BOM 的读取路径）；`changed:false` 不重写。
- 输出：`{ok,command:"style",action:"set",project,path,previousValue,value,changed,dryRun,valid,errors,warnings,affectedRender}`。
- 无效果/限作用域字段允许写但带 warning：`PROJECT_STYLE_FIELD_NO_EFFECT`（`style.scale`、`speaker.theme`、未解析预设的 `preset/lockPreset`、`showMeta:false` 被遮蔽、slide `fit/position`）、`PROJECT_STYLE_FIELD_LIMITED_SCOPE`（普通说话人的注释字段含 `margin/maxWidth/animationStyle/annotation*`；slide 跨类型字段；非 `ANNOTATION` id 的 `annotationFollowGlobalPadding`）。`PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS` 是 **validate 专属 warning**：工程已有整数 > 0（如 40）时 `validate` 同时报范围 error + 该 warning；`style set ... 40` 会直接返回 `PROJECT_INVALID_VALUE` 且不写文件（不附该 warning）。
- `--dry-run`：校验并返回 `changed/value/...`，不写文件。

### 4. `style set-batch <project> --json-patch '<json>' [--dry-run] [--json]`

- 支持两种 patch：
  - 路径映射：`{"speakers.A.style.bgColor":"#112233","chatLayout.bubbleScale":1.33}`；
  - 嵌套工程片段：`{"chatLayout":{"compactMode":true},"speakers":{"A":{"style":{"bgColor":"#445566"}}}}`（数组作为叶子值）。
- 所有字段在内存副本上一次性应用；任一路径未知/父对象缺失/值非法/产生新 validate error → 整批失败退出 1，文件不变（全成或全不成）。
- 输出 `{ok,command:"style",action:"set-batch",project,changes:[{path,previousValue,value,changed,affectedRender}],changed,dryRun,valid,errors,warnings,affectedRender}`。
- `--json-patch` 缺失/非法 JSON/非对象 → `CLI_USAGE`（退出 2）。

### 5. `style reset <project> <path> [--json]`

- 删除显式值回落默认；输出 `previousValue/removed/changed/explicit/value(null)/defaultValue/effectiveValue/valid/errors/warnings/affectedRender`；字段未设置时 `changed:false` 不写。未知字段 `STYLE_UNKNOWN_FIELD`（含 didYouMean）。

### 6. 预设命令

```text
style preset list [<project>] [--json]
style preset show <name> [--json]
style preset apply <project> <name> (--speaker <id> | --annotation) [--no-lock] [--with-layout] [--json]
style preset save <project> <name> (--speaker <id> | --annotation) [--json]
style preset export <project> -o <file.json> [--json]
style preset import <project> <file.json> [--json]
```

- 内置 **6** 套（`src/schema/style-presets.ts`），每套含中文说明、`scope`、完整 `style`/`annotationStyle` 具体值、建议 `layout`：
  - `default`（both，上游默认蓝白气泡 + 深灰注释）
  - `default-light`（both，白底深字/浅边框）
  - `dark-glass`（both，深蓝黑半透明 + 浅蓝描边；layout `{topFadeEnabled:true,topFadeHeight:100}`）
  - `neon`（both，深紫/粉紫/青色霓虹 + 名字描边/阴影；layout `{animationStyle:"pop",animationDuration:0.25}`）
  - `minimal-mono`（both，白底黑字/等宽/细边框/无阴影；layout `{compactMode:true,compactSpacing:8}`）
  - `top-annotation`（annotation only，顶部注释/maxWidth 840/细白边；layout `{}`）
- `list` 返回完整预设数据（不带工程时 6 个内置；带 `<project>` 时追加 `ui.presets`/`ui.annotationPresets` 中的项目预设，`source:"project"`）；`show <name>` 仅解析内置预设（无工程参数，传 `<project>` 为用法错误退出 2），未知名退出 1 `STYLE_UNKNOWN_PRESET` + didYouMean；项目预设用 `list <project>` 查看、用 `apply` 应用。
- `apply`：
  - 目标 `--speaker <id>` 必须存在；目标若 `type==="annotation"` 按注释样式处理；`--annotation` 目标 `speakers.ANNOTATION`，不存在时按 `ANNOTATION_DEFAULTS.speaker` 创建（`type:"annotation"`、`showAvatar:false`），并确保现有 `ANNOTATION` 的 type 为 annotation；两者必须且只能给一个。
  - 解析顺序：项目 `ui.presets`/`ui.annotationPresets` 中同名预设（`source:"project"`）优先，否则内置（`source:"builtin"`）。
  - scope 不匹配（如 `top-annotation` 用于普通 speaker）→ 退出 1 `STYLE_PRESET_SCOPE`，文件不变。
  - 写入**展开后的具体键值**：`speaker.style = {...contextDefaults, ...existingStyle, ...presetStyle}`（`contextDefaults` 为与目录对齐的 `DEFAULT_BUBBLE_STYLE`/`DEFAULT_ANNOTATION_STYLE`，包含 `bubbleShadow/textShadow=true`、`nameFontWeight='700'`、`nameFontFamily='system-ui'` 等默认键），`preset=name`、`lockPreset=true`（`--no-lock` 为 false）；不依赖 `ui.presets`，不创建 `ui`（除非目标工程已有）。项目预设的 `avatar/side`（存在时）一并写入。
  - `--with-layout` 时把预设建议 `layout` 覆盖到 `chatLayout`，否则不动布局；输出 `appliedPaths`/`appliedLayoutPaths`。
  - 写前校验与 set 相同（新 error 拒绝写）；输出 `changed/valid/errors/warnings`。
- `save`：把目标说话人当前样式（合并与目录对齐的上下文默认并克隆，因此包含 `bubbleShadow/textShadow/nameFontWeight/nameFontFamily` 等全部默认键）写入 `ui.presets`（普通）或 `ui.annotationPresets`（注释；`ANNOTATION` 不存在时用注释默认样式）为 `{style, avatar, side}`；同名覆盖并返回 `overwritten:true`；`--annotation` 不会创建 speaker 本身。
- `export`：输出桌面格式 `{ "speakers": {...}, "annotations": {...} }`；来源 = 工程 `ui.presets`/`ui.annotationPresets` + 被说话人 `preset` 引用的内置预设（内置样式与上下文默认合并后展开为完整的 `{style, avatar, side}`），保证 `apply → export → import` 往返。
- `import`：兼容桌面导出文件、带 `ui.presets`/`ui.annotationPresets` 的 `.pomchat`/JSON、顶层 `annotations`、工程 `speakers`（`ANNOTATION`/`type:"annotation"` 归入注释预设）、无结构字段的扁平预设 map；payload 归一化与桌面 `normalizeImportedPresetValue` 一致（有 `style` 键取 `style/avatar/side`；否则整个对象作为 style，`avatar:""/side:"left"`）；重名自动追加 ` (2)`；非对象/空文件报 `STYLE_PRESET_FILE_INVALID`，读不到 `PROJECT_NOT_FOUND`，JSON 非法 `PROJECT_INVALID_JSON`；写前校验新 error 拒绝写；导入成功写 `ui.presets`/`ui.annotationPresets` 并返回 `imported:{speakers:[],annotations:[]}`。
- 明确不做：气泡长图 snapshot（`ui.bubbleSnapshot*` 仅桌面长图导出）、ASS 样式自动映射/反向导出（`assPath/subtitleFormat` 仍为元数据），后续另立决策。

## C. 正确性修复与 validate 增强

1. **`background.renderStartsAtZero` 保留并生效**：`loadProject` 重新构造 `config.background` 时加入 `renderStartsAtZero: parsed.background?.renderStartsAtZero === true`；`media-prep.ts` 不再无条件用裁剪标志覆盖它，改为 `normalizedBackground.trimmedToExportRange || config.background?.renderStartsAtZero === true`。smoke 实测动画背景视频 `exportRange.start=1` 时 false/true 首帧 md5 不同。
2. **注释默认合并**：`loadProject` 对显式 `type === 'annotation'` 说话人合并 `DEFAULT_ANNOTATION_STYLE`（原先只合并 `DEFAULT_BUBBLE_STYLE` 导致手写注释变蓝底 `#2563eb`/fontSize 30/paddingX 20）。显式 `{type:"annotation", style:{textColor}}` 与隐式 `ANNOTATION` 渲染帧 md5 完全一致（smoke 实测），而显式 `bgColor:#2563eb` 帧不同。
3. **字体 family 派生**：`loadProject.normalizeFontPresets` 在 `family` 缺失/空白时按 `deriveFontPresetFamily(key)` 派生 `PomChat_Font_<id>`；validate 对 family 缺失且字体可用（存在本地文件或远程 URL）给 warning `PROJECT_FONT_FAMILY_MISSING`（路径 `fontPresets.<id>.family` / `ui.fontPresets.<id>.family`）；若本地字体文件也缺失则只报 `PROJECT_MISSING_ASSET`，避免叠加噪声。
4. **validate 增强**（保持 `additionalProperties: true`，未知键只 warning）：
   - 已知样式命名空间（`speakers.*`、`speakers.*.style`、`chatLayout`、`background`、`background.slides[i]`、`fontPresets.*`、`ui.presets.*`/`ui.annotationPresets.*` 的 style 字段）未知键 → warning `PROJECT_UNKNOWN_STYLE_FIELD` + message 含 `Did you mean "<key>"?`；顶层未知字段不告警，`ui` 未知键不告警（仅下列已知 UI-only 键告警）。
   - 无效果/限作用域 warning：`PROJECT_STYLE_FIELD_NO_EFFECT`（`speakers.*.theme`、`style.scale`、未解析预设的 `preset` 或 `lockPreset:true`、`chatLayout.showMeta:false` 且未关 showSpeakerName/showTimestamp、background 层 image/缺省图层的 `slides[].fit/position`）；`PROJECT_STYLE_FIELD_LIMITED_SCOPE`（普通说话人的 `annotationBorderRadius/maxWidth/annotationPosition/annotationAlign/annotationTextAlign/annotationMarginX/annotationFollowGlobalPadding/animationStyle`；非 `ANNOTATION` id 的 `annotationFollowGlobalPadding`）；`PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS`（整数 >0 疑似毫秒）；`PROJECT_UI_ONLY_FIELD`（`ui.themeColor/secondaryThemeColor/isDarkMode/uiFontScale/exportPreferences/bubbleSnapshot*` 等已知 UI-only 键）。
   - **噪声控制取舍**：`speakers.*.style.margin`（普通说话人 no-op）不在 validate 中告警（上游 `examples/demo`、`fixtures/render/tiny` 与现有 QA 合成工程均带普通 speaker margin，且 QA 断言 0 warning）；`slides[].fit/position` 在 validate 仅对 `layer !== "overlay"` 的 `type:"image"`/缺省类型告警（现有 examples/QA 的 text/audio-viz 与 overlay 图层带 position 字段）。这两类在 `style set` 输出中始终给 `PROJECT_STYLE_FIELD_*` warning，并在目录 `scopeNotes` 与参考文档注明。
   - `ui.presets` / `ui.annotationPresets` 校验：集合为对象；每项为对象；有 `style` 键时校验 `style` 为对象并按 speakerStyle 目录字段校验/未知键告警，`avatar` string、`side` enum、`name` string；无 `style` 键时按桌面裸 style 对象校验。
   - 兼容性：`examples/**`、`fixtures/render/tiny.pomchat`、`fixtures/valid/minimal.pomchat` 继续 0 warning；`missing-assets` 仍恰好 4 条 `PROJECT_MISSING_ASSET`；`audio-viz-no-audio` 仍仅 `PROJECT_AUDIO_VIZ_NO_AUDIO`；既有 35 项 CLI 测试与 QA 41 项不回归。

## D. 测试与渲染证据

- `scripts/test-style.mjs`（21 项 node:test，接入 `npm test`；`npm run test:style` 可单跑）：
  - 目录 131 字段 + 7 Markdown；字段默认/中文说明/affectsRender/deprecated；
  - `DEFAULT_BUBBLE_STYLE`/`DEFAULT_ANNOTATION_STYLE`/`DEFAULT_CHAT_LAYOUT` 与目录默认对齐（含 `bubbleShadow/textShadow/nameFontWeight/nameFontFamily`）；预设 save/export/apply 展开包含全部默认键；
  - BOM 工程 validate/info/style/list/get/loadProject 可读，`style set` 写回保留前导 BOM/CRLF/缩进/末尾换行；BOM 预设文件可 import；
  - 目录↔schema 一致性（除明确列出的容器 `speaker.style`/`background.slides` 等；24 props/11 defs/`additionalProperties` 保持）；
  - 目录↔validate 覆盖：对 131 字段逐一注入非法值，断言精确路径错误全覆盖；
  - `style list` 目录/工程/过滤；`get`/`--effective`/didYouMean；`set` 值解析/格式与未知字段保留/dry-run/错误不写/no-op warning；`set-batch` 原子回滚/嵌套 patch/usage；`reset`；预设 list/show/apply/no-lock/with-layout/annotation/scope/save/export/import 桌面格式/去重/顶层 `.pomchat`/扁平格式；loadProject 三项修复；validate 新 warning 与示例/夹具 0 噪声；UI 预设校验；CLI 单 JSON 信封/退出码/负数位置参数/help。
- `scripts/smoke-style.mjs`（`npm run smoke:style`，实测约 40.6s（缓存冷启动约 44.8s），输出在 `.tmp/style/smoke/`，11 张 still + 1 个短片）：
  - 5 个域经 `style set` + `still --frame 6` 帧 md5 全部变化：`speakers.A.style.bgColor`、`chatLayout.bubbleScale`、`background.blur`、`background.slides[0].audioVizColor`、`fontPresets.smoke.family`（基线 `1d72ddc4757d0a2c447b86233fc0c146`；分别变为 `f869b4c2…`、`f5370fdf…`、`a09332e3…`、`4c573ed3…`、`b1cfe86c…`）。
  - 注释默认：隐式 vs 显式仅 `textColor` 均 `81b51bbb6bc3966b5c3ff4d61ecca0fa`；显式蓝底 `5e459bc236b5efb90cc0818a82fd6559`（不同）。
  - `renderStartsAtZero`：false `01769165465d48cdaf60670955890432` vs true `7de1bc4739213fe7e0c1567cb90ae76a`。
  - 预设 neon apply 后短 MP4 render（160x90/5fps/0.6s/CPU）成功，h264，3027 字节，约 2.9s。

## E. 验收标准（后续回归）

1. `npm run typecheck && npm run build && npm test`（35+21）、`npm run smoke`、`npm run smoke:style`、`node scripts/qa-acceptance.mjs`（41 PASS/0 FAIL/0 KNOWN）、`node scripts/qa-style-acceptance.mjs`（独立 QA 样式验收；当前 47 PASS/0 FAIL/0 KNOWN）全通过。
2. 修改 `style-catalog.ts` 字段/默认/范围后，必须同步生成 `docs/STYLE_REFERENCE.md`（`npm run docs:style`），并保证目录↔schema↔validate 测试通过。
3. 任何 `affectsRender:true` 字段经 `style set` 后应能被渲染读取；无效果/限作用域字段必须保留 `affectsRender:false` 或 `scopeNotes` 并给对应 warning。
