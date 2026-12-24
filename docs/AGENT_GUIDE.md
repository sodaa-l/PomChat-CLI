# pomchat-cli Agent 指南

面向需要独立出片的 AI agent 的浓缩操作手册。完整命令与行为见 [`../README.md`](../README.md)，样式字段/默认/配方见
[`STYLE_REFERENCE.md`](STYLE_REFERENCE.md)，契约细节见 [`decisions/07-agent-cli-schema.md`](decisions/07-agent-cli-schema.md)、
[`decisions/09-subtitle-import.md`](decisions/09-subtitle-import.md)、[`decisions/10-style-control.md`](decisions/10-style-control.md)，
架构与坑见 [`DEVELOPMENT.md`](DEVELOPMENT.md)。

## 1. 固定工作流

```text
schema → 写/改 .pomchat（或 style set / style preset apply）→ validate --json（修到 valid:true）→ info --json → still --frame 抽帧 → render --json
```

所有命令都加 `--json`（可放在子命令前或后）：stdout 只有一个 JSON 对象；退出码 0 成功、1 运行/校验错误、
2 用法错误（`CLI_USAGE`）、130 导出被取消（`EXPORT_CANCELLED`）。

```bash
node bin/pomchat.mjs schema > pomchat.schema.json
node bin/pomchat.mjs init my-video --name "My Video" --audio examples/demo/assets/demo-audio.m4a --json
node bin/pomchat.mjs style list my-video/project.pomchat --domain style --json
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

# 带 ASS 样式：映射 [V4+ Styles] 到 speaker.style（仅 .ass；注释样式 → annotation）
node bin/pomchat.mjs from-subs styled.ass --ass-styles -o styled-video --title "Styled" --json
node bin/pomchat.mjs import-subs my-video/project.pomchat styled.ass --replace --ass-styles --json

# 反向导出 ASS（上游格式；-o 必填；--range 只导出区间内字幕并裁剪平移到 0）
node bin/pomchat.mjs export-ass my-video/project.pomchat -o out.ass --json
node bin/pomchat.mjs export-ass my-video/project.pomchat -o clip.ass --range 1-2.5 --json

# 之后照常 validate → info → still --frame → render
node bin/pomchat.mjs validate my-video/project.pomchat --json
node bin/pomchat.mjs info my-video/project.pomchat --json
```

- **`--ass-styles`（仅 `.ass`；`.srt`/`.lrc` 报 `CLI_USAGE` 退出 2）**：按上游映射
  `OutlineColour.hex`→`bgColor`（缺省 `#2563eb`/注释 `#111827`）、`PrimaryColour.hex`→`textColor/nameColor`、
  `OutlineColour.hex`→`avatarBorderColor/nameStrokeColor`、`Outline`→`nameStrokeWidth/borderWidth`（round，>0）、
  `BackColour.hex`/透明度→`borderColor/borderOpacity`、`OutlineColour` 透明度（ASS alpha 反转，缺省 0.9）→
  `opacity`、`Fontname`→`fontFamily`。已有 speaker 的 style 浅合并（映射字段覆盖，其余保留）；新 speaker 只写
  映射字段；样式名/标签含 `注释` → annotation（新建 id `ANNOTATION`，side center）。多学样取最频繁并 warning
  `SUBS_MULTIPLE_ASS_STYLES`；未知样式回退默认 + `SUBS_UNKNOWN_ASS_STYLE`；无样式表 → `SUBS_NO_STYLES`（退出 1）。
  `Fontsize/Bold/Shadow/Alignment/Margins` 只解析不映射（上游行为）；不写 `ui.presets` 的 `ASS:<Style>:<epoch>`。
  JSON 追加 `stylesMapped`/`assStylesParsed`/`styleMappings`（不带该选项时不出现）。不带选项行为与旧版完全一致。
- **`export-ass`**：`[Script Info]` + 23 列 `[V4+ Styles]` + `[Events]`（UTF-8 BOM + CRLF）。`Fontname`←
  `fontFamily` 首字体、`Fontsize`←`fontSize`、`Primary/Secondary`←`textColor`、`OutlineColour`←`bgColor`+`opacity`、
  `BackColour`←`borderColor`+`borderOpacity`、`Bold`←`fontWeight`、`Outline`←`borderWidth`、`Shadow`←`shadowSize`、
  `Alignment`←普通 `side`（1/2/3）或注释 `annotationAlign`（`annotationPosition:top` 时 +6）、`MarginL/R`←
  `margin`、`MarginV`←`paddingY`。同名不同样式加 `_2`；空文本跳过；`visible:false` 输出 `Comment:`；
  Markdown 原样保留（换行→`\N`）。`--range s-e` 只导出重叠字幕并裁剪平移到 0；`-o` 必填、原子写、自动建父目录。
  JSON：`outputPath/title/dimensions/range/styles/styleNames/dialogues/comments/events/bytes/warnings`。

- **时间**：毫秒精度；`--offset <sec>` 整体平移（可负；start<0 夹到 0 并 `SUBS_TIME_CLAMPED` warning，end<=0
  丢弃）；LRC 最后一条持续 `--tail <sec>`（默认 3s），同一开始时间的多行（原文+译文）合并为一条。
- **说话人**：ASS 优先 Name（空/`Default`/纯数字回退 Style），SRT/LRC 用 `--speaker` 或默认 `Speaker A`（id `A`）；
  同名合并；新说话人 id 取 ASCII 标签或 `S1/S2…`，不写 style 用组合默认样式，side 按新增顺序 left/right 交替。
- **文本**：去掉 ASS `{...}` 标签、`\N`/`\n`→换行、`\h`→空格；SRT 去掉 `<i>/<b>/<font>` 等标签并保留多行；
  保留 `**Markdown**`。不加 `--ass-styles` 时 ASS 样式/定位/特效、SRT 颜色、LRC 逐字高亮**不保留**；加了
  `--ass-styles` 只映射上述颜色/透明度/描边/字体字段，字号/粗体/阴影/对齐/边距仍不映射。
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

## 3. 样式调整（`style` 命令）

像桌面版设置面板一样：**先发现/查询 → 再安全逐项设置或套用预设 → validate → still 抽帧确认**。
141 个样式字段的完整表、默认值、范围、作用域与 Markdown 语法见 [`STYLE_REFERENCE.md`](STYLE_REFERENCE.md)；
目录的机器可读版本用 `style list --json`。**不要凭空猜字段名**——拼错会被 `style set` 拒绝并给 `didYouMean`，
直接写 JSON 时 `validate` 也会给 `PROJECT_UNKNOWN_STYLE_FIELD` warning。

```bash
# 1) 发现：全部可调项（目录，不需工程）；字段按域分组
node bin/pomchat.mjs style list --json
node bin/pomchat.mjs style list --domain style --json         # speaker|style|layout|background|slide|font|snapshot|markdown|all
node bin/pomchat.mjs style list --domain markdown --json      # 7 条气泡内联 Markdown 语法
# 2) 查询：当前工程的显式值/默认值/生效值（配 --speaker <id> / --slide <n> 可过滤）
node bin/pomchat.mjs style list my-video/project.pomchat --json
node bin/pomchat.mjs style get my-video/project.pomchat speakers.A.style.bgColor --effective --json
# 3) 安全逐项修改（写前按 validate 规则校验；失败不写；原子替换；保留格式/未知字段）
node bin/pomchat.mjs style set my-video/project.pomchat speakers.A.style.bgColor "#e11d48" --json
node bin/pomchat.mjs style set my-video/project.pomchat chatLayout.bubbleScale 1.25 --dry-run --json
node bin/pomchat.mjs style set my-video/project.pomchat background.slides[0].audioVizColors '["#38bdf8","#818cf8"]' --json
node bin/pomchat.mjs style set-batch my-video/project.pomchat --json-patch '{"speakers.A.style.bgColor":"#e11d48","chatLayout.bubbleScale":1.25}' --json
node bin/pomchat.mjs style reset my-video/project.pomchat speakers.A.style.bgColor --json
# 4) 预设：发现 → 查看 → 应用（写入展开后的具体值，不依赖 ui.presets）
node bin/pomchat.mjs style preset list --json
node bin/pomchat.mjs style preset show dark-glass --json
node bin/pomchat.mjs style preset apply my-video/project.pomchat dark-glass --speaker A --with-layout --json
node bin/pomchat.mjs style preset apply my-video/project.pomchat top-annotation --annotation --json
# 5) 预设保存/导入/导出（兼容桌面 {speakers, annotations} 格式）
node bin/pomchat.mjs style preset save my-video/project.pomchat my-style --speaker A --json
node bin/pomchat.mjs style preset export my-video/project.pomchat -o presets.json --json
node bin/pomchat.mjs style preset import my-video/project.pomchat presets.json --json
```

- **路径与值**：路径 `speakers.<id>.style.<field>`、`speakers.<id>.<field>`、`chatLayout.<field>`、`background.<field>`、
  `background.slides[i].<field>`、`fontPresets.<id>.<field>`。字符串字段允许裸值（`#ff0000`、`dark`、`"Segoe UI", sans-serif`）；
  数字/布尔/数组用 JSON 字面量（`1.25`、`true`、`["#111","#222"]`）；负数可直接写（`-30`）。
  `style set` 只改已存在父对象（不创建 speaker/slide/fontPreset；可创建已有 speaker 的 `style` 或工程的 `chatLayout`/`background`）。
  `style list/get/set` 只展开工程里实际写出的 speakers：隐式 `ANNOTATION`（如 `init` 模板只有 A/B）不会出现在 `style list` 中，
  此时 `style get speakers.ANNOTATION...` 报 `STYLE_INVALID_PATH`；先 `style preset apply ... --annotation`（会创建
  `speakers.ANNOTATION`）或手写该 speaker 后再按路径查看/修改。
  `set-batch --json-patch` 支持路径映射 `{"path":value}` 或嵌套片段 `{"chatLayout":{"bubbleScale":1.2}}`，
  多字段**原子**（任一失败整批不写）；`--dry-run` 校验并报告但不写。
  读取工程/预设文件时会剥离前导 UTF-8 BOM（`validate`/`info`/`style`/`still`/`render` 均可读 BOM 工程）；`style` 写回时保留原 BOM 与缩进/换行/末尾换行。
- **输出/错误/退出码**：`--json` 单对象；退出码 0 成功、1 运行/字段/校验错误、2 用法错误。
  路径/字段错误：`STYLE_UNKNOWN_FIELD`（附 `error.didYouMean`）、`STYLE_INVALID_PATH`（父对象不存在/路径非法）；
  无效值：`PROJECT_INVALID_TYPE` / `PROJECT_INVALID_VALUE` / `PROJECT_INVALID_RANGE`（带 `path`/`errors`）；
  预设错误：`STYLE_UNKNOWN_PRESET`、`STYLE_PRESET_SCOPE`（如 `top-annotation` 用于普通说话人）、`STYLE_INVALID_TARGET`、
  `STYLE_PRESET_FILE_INVALID`、`STYLE_INVALID_PRESET_NAME`。
  输出字段按命令：`style set` 有 `previousValue/value/changed/dryRun/valid/errors/warnings/affectedRender`；
  `set-batch` 有 `changes/changed/dryRun/valid/errors/warnings/affectedRender`；`reset` 有
  `previousValue/removed/changed/explicit/value/defaultValue/effectiveValue/valid/errors/warnings/affectedRender`
  （**无 `dryRun`，也不支持 `--dry-run`**）；`preset apply` 有 `changed/valid/errors/warnings`（无 `dryRun/affectedRender`，
  另有 `source/target/appliedPaths/appliedLayoutPaths`）；`preset save` 有 `overwritten/valid/errors/warnings`；
  `preset export` 无 `valid/warnings`；`preset import` 有 `imported/valid/errors/warnings`。
- **目录字段分布（141 项 + 7 Markdown）**：speaker 顶层 8、speaker.style 35、chatLayout 27、background 7、
  slides[] 48（image/text/audio-viz 共用）、fontPresets 6。`style list --json` 每项给 `affectsRender/scopeNotes/defaultNote`。
- **无效果/限作用域字段会 warning 但允许写**：
  - `PROJECT_STYLE_FIELD_NO_EFFECT`：`style.scale`（上游保留字段，渲染器不读）、`speaker.theme`（被默认样式遮蔽）、
    `preset`/`lockPreset` 无对应预设（请用 `style preset apply`）、`chatLayout.showMeta:false` 单独设置（被默认
    `showSpeakerName/showTimestamp:true` 遮蔽）、image 图层的 `slides[].fit/position`（渲染器不读，用
    `intrinsicWidth/intrinsicHeight/scale/offsetX/offsetY`）。
  - `PROJECT_STYLE_FIELD_LIMITED_SCOPE`：普通说话人上的注释专属字段（`margin/maxWidth/animationStyle/annotation*`；
    普通气泡间距用 `chatLayout.compactSpacing`，最大宽度用 `chatLayout.bubbleMaxWidthPercent`）；slide 跨类型字段
    （`audioViz*` 仅 audio-viz、`text*/font*` 仅 text、`image*/intrinsic*` 仅 image）；非 `ANNOTATION` id 的注释的
    `annotationFollowGlobalPadding` 无效。
  - `PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS`（**仅 validate 输出**）：`audioVizSmoothing` JSON 单位是**秒**（0–0.18，默认 0.04），
    桌面 UI 显示毫秒（0–180ms）；工程里已有 40 之类正整数时 `validate` 同时报范围 error + 该 warning；
    `style set ... 40` 直接报 `PROJECT_INVALID_VALUE` 且不写文件（不附该 warning）。
  - **噪声取舍**：普通说话人 `style.margin` 的 no-op 提示只在 `style set` 返回，不在 `validate` 里告警（上游示例/QA 工程都带该字段）；
    `slides[].fit/position` 的 validate 告警只针对非 overlay 的 image/缺省类型，`style set` 对所有图层类型都会提示。
- **注释气泡**：`speakers.ANNOTATION` 用于注释（`content[].speaker = "ANNOTATION"`；有普通说话人时自动存在隐式默认注释）。
  显式 `type:"annotation"` 的说话人在 `loadProject` 中合并**注释默认样式**（`bgColor:#111827`、`fontSize:24`、
  `paddingX:24`、`paddingY:12`、`maxWidth:720`、`annotationBorderRadius:28`、`annotationPosition:bottom`、
  `annotationAlign/TextAlign:center`、`annotationFollowGlobalPadding:true`），不是普通气泡默认（蓝色/字号 30）。
  注释字段：`annotationPosition(top|bottom)/annotationAlign/annotationTextAlign/annotationMarginX/
  annotationBorderRadius/annotationFollowGlobalPadding/maxWidth/margin/animationStyle`；其中 `annotationFollowGlobalPadding`
  只读 `speakers.ANNOTATION`。`style preset apply ... --annotation` 会自动创建/更新 `speakers.ANNOTATION`。
- **多轨**：先设置 `chatLayout.independentTracksEnabled:true` 与 `chatLayout.trackCount`，再按说话人设
  `speakers.<id>.style.trackIndex`（1 起，夹取到 `1..trackCount`）与 `trackPaddingLeft/trackPaddingRight`；开启多轨后
  `bubbleMaxWidthPercent` 被忽略（用轨道宽度）。
- **字体预设**：`fontPresets.<id>` 必填 `filePath`（ttf/otf/woff/woff2，相对 `.pomchat`）；`family` 缺失时自动派生
  `PomChat_Font_<id>` 并给 warning `PROJECT_FONT_FAMILY_MISSING`（本地文件也缺失时只报 `PROJECT_MISSING_ASSET`）。
  在 `speaker.style.fontFamily/nameFontFamily`、`chatLayout.timestampFontFamily`、`slide.fontFamily` 里写成
  `"<family>", sans-serif`（如 `"PomChat_Font_f1", sans-serif`）引用，运行时会自动追加 CJK 回退。顶层 `fontPresets`
  优先于旧版 `ui.fontPresets`；桌面保存 `.pomchat` 会剥离 `ui`（桌面导出渲染 payload 用顶层 `fontPresets`）。
- **气泡内联 Markdown（7 条，写在 `content[].text`）**：`**粗体**`、`*斜体*`、`~~删除线~~`、
  `<color=#ff0000>文字</color>`、`<size=45>文字</size>`（纯数字按 `/30*当前字号` 缩放，支持 em/rem/%）、
  `<font=Georgia>文字</font>`、`![alt](path-or-url)`（本地路径相对工程目录，缺失 warning）；另兼容 ASS 内联覆盖
  `{...}`（`\b \i \u \s \fn \fs \c/\1c \alpha/\1a`、`\N`）。`style list --domain markdown --json` 可查。
- **背景默认差异**：CLI 省略 `background` 字段默认**纯色底** `#1f2937` / `image:""` / `blur:0` / `fit:"cover"` /
  `brightness:1` / `position:"center"` / `renderStartsAtZero:false`；桌面 `DEFAULT_PROJECT_CONFIG` 默认 Unsplash 图（联网）/
  `blur:8` / `fit:"contain"`。需要桌面观感请显式设字段。背景视频 `background.renderStartsAtZero` 在 CLI 保留并生效
  （false 按 `exportRange.start` 偏移；并行裁剪自动置 true）。
- **UI-only 字段**：`ui.themeColor`（13 组主题色）/`secondaryThemeColor`/`isDarkMode`/`uiFontScale`/`exportPreferences`/
  `ui.bubbleSnapshot*` 只影响桌面 UI 或桌面“气泡长图”导出，**不参与视频渲染**，通常不保存进 `.pomchat`；validate 对它们给
  `PROJECT_UI_ONLY_FIELD` warning。`ui.presets`/`ui.annotationPresets` 仅用于预设保存/导入/应用（desktop 保存会剥离），
  CLI 渲染只读 `speakers.*.style` 等已展开值。
- **内置预设**：`default`、`default-light`、`dark-glass`（`--with-layout` 建议顶部渐隐 100px）、`neon`
  （建议 pop 0.25s）、`minimal-mono`（建议紧凑模式/间距 8）、`top-annotation`（仅注释）。`preset show <name>` 只解析
  **内置预设**（不支持工程参数）；项目预设（`ui.presets`/`ui.annotationPresets`）用 `style preset list <project>` 查看、
  `style preset apply` 应用（项目同名预设优先于内置）。`apply` 写具体样式键值（含 `bubbleShadow/textShadow/nameFontWeight/
  nameFontFamily` 等默认键）+ `preset`/`lockPreset:true`（`--no-lock` 关）；`--with-layout` 才改 `chatLayout`。
  `save` 写 `ui.presets`/`ui.annotationPresets`（同样合并全部默认键）；`export` 输出
  `{"speakers":{...},"annotations":{...}}`；`import` 兼容该格式、`ui.presets`/`ui.annotationPresets`、顶层
  `annotations`、工程 `speakers`/扁平 map，重名加 ` (2)`。
- **能力范围**：气泡长图 snapshot 已支持（`ui.bubbleSnapshot*` 10 字段，`style list --domain snapshot`，`pomchat snapshot`）；
  ASS 样式映射/导出已支持（`--ass-styles`、`export-ass`；`assPath`/`subtitleFormat` 仍只是元数据）。剩余范围外：
  桌面 UI 交互、`still --transparent`。
- **常见配方**：深色玻璃 `preset apply dark-glass --speaker A --with-layout`；顶部注释 `preset apply top-annotation --annotation`；
  等宽紧凑 `preset apply minimal-mono --speaker A --with-layout`；多轨见上；更多见 `STYLE_REFERENCE.md` 的“常见配方”。

## 4. 校验与修复循环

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

## 5. 静帧与成片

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

## 4.5 气泡长图（`snapshot`，PNG 长图，不是视频抽帧）

`still` 是视频某一帧；`snapshot` 把 `content[]` 中选中字幕的气泡竖排成一张 PNG 长图（背景、头像、注释、
Markdown/内联图片），使用两遍渲染（测高 + 按 `--scale` 终稿绘制），不需要音频。

```bash
# 默认 project 背景 + 全部可见字幕（≤100 条）
node bin/pomchat.mjs snapshot examples/demo/demo.pomchat -o .tmp/snap.png --json

# 透明 PNG（RGBA）+ 缩放
node bin/pomchat.mjs snapshot my-video/project.pomchat -o .tmp/snap-t.png --background-mode transparent --scale 1.5 --json

# 区间/数量/跳过注释/纯色背景（命令行覆盖，不写工程）
node bin/pomchat.mjs snapshot my-video/project.pomchat -o .tmp/snap-s.png \
  --range 0-2 --limit 20 --exclude-annotations \
  --background-mode solid --background-color "#112233" --json

# 持久化长图样式（ui.bubbleSnapshot* 10 字段，可用 style list/get/set/set-batch/reset）
node bin/pomchat.mjs style list my-video/project.pomchat --domain snapshot --json
node bin/pomchat.mjs style set my-video/project.pomchat ui.bubbleSnapshotBackgroundMode transparent --json
```

- **选项**：`-o/--output <out.png>`（必填，自动建父目录，原子替换）；`--range s-e`（只选重叠字幕，不平移）；
  `--limit 1-100`（默认 100；选中数超过 limit 或上限 → `SNAPSHOT_TOO_MANY_SUBTITLES`）；`--exclude-annotations`；
  `--background-mode project|transparent|solid|custom-image`；`--background-color <css>`；
  `--custom-background <path|url>`；`--background-sizing fit-width|tile`；`--tile-align left|center|right`；
  `--background-blur 0-50`（默认 8）；`--background-brightness 0.1-2`（默认 1）；`--side-padding 0-160`（默认 40）；
  `--bubble-width 30-95`（默认 70）；`--scale 0.5-3`（默认 1）；`--json`；`--help`。不传覆盖时读取工程
  `ui.bubbleSnapshot*`（默认值见 `style list --domain snapshot`）。
- **背景模式**：`project`（工程背景图/默认深色 `#0f172a`，`ui.isDarkMode:false` 用浅色 `#f8fafc`；视频背景忽略）；
  `transparent`（透明 RGBA PNG，PNG colorType 6）；`solid`（纯色）；`custom-image`（自定义图片，支持 `fit-width`
  纵向重复或 `tile` 平铺 + 对齐 + blur/brightness）。背景图片缺失时 warning 并回退底色。
- **JSON**：成功 `{ok:true,command:"snapshot",project,success,outputPath,width,height,snapshotWidth,snapshotHeight,
  exportScale,contentWidth,canvasWidth,subtitleCount,subtitles:[{index,start,end,speaker,isAnnotation}],range,limit,
  style,backgroundImageSrc,elapsedMs,workerElapsedMs,browserGl,message,warnings}`；失败
  `{ok:false,command:"snapshot",error:{code,message,path?,value?,selectedCount?,limit?,maxLimit?}}`。退出码沿用
  0/1/2；`--json` 可前置/后置；`snapshot --help --json` 输出 `{ok:true,command:"help",help:"..."}`（与顶层 help
  契约一致）。非 JSON 进度写 stderr、摘要写 stdout。
- **错误码（退出 1）**：`SNAPSHOT_INVALID_OUTPUT`（非 `.png` 或缺 `-o` 为空等）、`SNAPSHOT_EMPTY`（无可见字幕/无重叠）、
  `SNAPSHOT_INVALID_RANGE`、`SNAPSHOT_INVALID_LIMIT`、`SNAPSHOT_TOO_MANY_SUBTITLES`（含 `selectedCount/limit/maxLimit`）、
  `SNAPSHOT_INVALID_STYLE`（含 `path:"ui.bubbleSnapshot..."`）、`SNAPSHOT_TOO_LARGE`、`SNAPSHOT_HEIGHT_MEASURE_FAILED`、
  `SNAPSHOT_RENDER_FAILED`；用法错误 `CLI_USAGE`（退出 2）；核心 API 取消 `EXPORT_CANCELLED`。
- **限制 / 与 still 区别**：只输出 PNG（无视频/HTML/剪贴板/交互式选择）；最多 100 条字幕；输出任一边 ≤16384px、
  总像素 ≤64,000,000（超限 `SNAPSHOT_TOO_LARGE`）；GIF/视频头像在静态长图中只取单帧（视频头像偏差约 ≤1/30s）；
  头像加载失败回退占位 SVG、内联图片失败替换透明像素；默认包含注释字幕（桌面选择器默认排除，可用
  `--exclude-annotations` 对齐）；不要求音频，缺失音频不阻塞。桌面保存 `.pomchat` 会剥离 `ui`（含
  `ui.bubbleSnapshot*`）。

## 6. 常见错误与排查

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
| 退出 1 `SUBS_NO_STYLES` | 对 ASS 用了 `--ass-styles` 但文件没有 `[V4+ Styles]`/`[V4 Styles]` 的 `Style:` 行；去掉选项或换带样式字幕 |
| warning `EXPORT_ASS_SKIPPED_CONTENT` | `export-ass` 跳过 `content` 中非对象或 `start/end` 非法的条目；检查对应 `path` |
| warning `SUBS_MULTIPLE_ASS_STYLES` / `SUBS_UNKNOWN_ASS_STYLE` | 同一说话人用了多个 ASS 样式（取最频繁）或引用样式未定义（回退默认映射） |
| 退出 1 `CLI_CONTENT_EXISTS` | `import-subs` 目标已有非空 content；加 `--replace` 或换工程 |
| 退出 1 `STYLE_UNKNOWN_FIELD` / `STYLE_INVALID_PATH` | `style` 路径拼错/父对象不存在；看 `error.didYouMean`，用 `style list --json` 查路径；不会凭空创建 speaker/slide/fontPreset |
| 退出 1 `STYLE_UNKNOWN_PRESET` / `STYLE_PRESET_SCOPE` | 预设名不存在（看 didYouMean）或 scope 不匹配（`top-annotation` 只能用于注释）；`style preset list [<project>]` 查看内置/项目预设（`show` 仅内置） |
| 退出 1 `STYLE_PRESET_FILE_INVALID` | 预设文件不是合法对象或没有可导入预设；检查格式 `{speakers, annotations}` / `ui.presets` |
| 退出 1 `PROJECT_INVALID_*`（来自 `style set`） | 值不符合目录/schema 规则，文件未修改；看 `error.path`/`error.errors`，`style list --json` 查范围/枚举/颜色规则 |
| warning `PROJECT_UNKNOWN_STYLE_FIELD` | 样式命名空间内字段拼错；按 message 的 didYouMean 修正（仍 valid，但该字段被忽略） |
| warning `PROJECT_STYLE_FIELD_NO_EFFECT` / `_LIMITED_SCOPE` | 字段无渲染效果/仅特定范围生效；核对 `affectsRender` 与 `scopeNotes`（如 `style.scale`、普通说话人 `margin/maxWidth/animationStyle`、`showMeta:false`、slide `fit/position`） |
| 退出 1 `PROJECT_SUBTITLES_NOT_IMPORTED` | `content[]` 为空但 `assPath` 非空；用 `import-subs` 导入字幕 |
| 退出 1 `SNAPSHOT_INVALID_OUTPUT` / `SNAPSHOT_EMPTY` | snapshot 输出不是 `.png`/无 -o / 无可选字幕（可用 `--range` 缩小或检查 `visible`） |
| 退出 1 `SNAPSHOT_TOO_MANY_SUBTITLES` / `SNAPSHOT_INVALID_LIMIT` | 选中字幕超过 100 或 `--limit`（看 `selectedCount/limit/maxLimit`）；用 `--range` 缩小或调大 `--limit`（≤100） |
| 退出 1 `SNAPSHOT_INVALID_STYLE` / `SNAPSHOT_TOO_LARGE` | 背景模式/颜色/范围/倍率非法（看 `error.path`）或输出超过 16384px/64MP；降低 `--scale`/留白/宽度 |
| 退出 1 `SNAPSHOT_INVALID_RANGE` / `SNAPSHOT_HEIGHT_MEASURE_FAILED` / `SNAPSHOT_RENDER_FAILED` | range 非法 / 测高失败 / 渲染失败（常含 worker 日志） |
| 退出 130 `EXPORT_CANCELLED` | 收到 SIGINT/SIGTERM；非故障 |
| 渲染失败 `RENDER_FAILED` | 看 `error.message`（常含 worker 日志）；先试 `still` 缩小问题，或 `--hardware cpu` |
| 无浏览器 / 首次很慢 | 运行 `doctor --ensure-browser` 预下载，或设置 `POMCHAT_BROWSER_EXECUTABLE` |
| 离线环境 | 预先准备浏览器；`POMCHAT_FFMPEG`/`POMCHAT_FFPROBE` 可覆盖二进制；缓存根用 `POMCHAT_CACHE_DIR` |

`doctor --json` 可确认版本、ffmpeg/ffprobe 来源、托管浏览器路径与缓存目录。
