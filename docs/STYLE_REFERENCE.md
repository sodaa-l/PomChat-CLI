# PomChat CLI 样式参考（`docs/STYLE_REFERENCE.md`）

> 本文件由 `npm run docs:style`（`scripts/generate-style-reference.mjs`）从 `src/schema/style-catalog.ts` 生成的 `pomchat style list --json` 与内置预设生成，请勿手工修改；字段/默认值/范围变更后重新生成。
> 目录版本：`1.0.0`；样式字段 141 项 + Markdown 语法 7 条。

## 快速工作流

```bash
# 1) 查看全部可调项（字段/默认/范围/说明/是否影响渲染）
node bin/pomchat.mjs style list --json
node bin/pomchat.mjs style list --domain style --json
node bin/pomchat.mjs style list --domain markdown --json

# 2) 查看当前工程的显式值/默认值/生效值
node bin/pomchat.mjs style list my-video/project.pomchat --json
node bin/pomchat.mjs style get my-video/project.pomchat speakers.A.style.bgColor --effective --json

# 3) 安全逐项修改（写前按 validate 规则校验；失败不写；原子替换）
node bin/pomchat.mjs style set my-video/project.pomchat speakers.A.style.bgColor "#e11d48" --json
node bin/pomchat.mjs style set my-video/project.pomchat chatLayout.bubbleScale 1.25 --dry-run --json
node bin/pomchat.mjs style set-batch my-video/project.pomchat --json-patch '{"speakers.A.style.bgColor":"#e11d48","chatLayout.bubbleScale":1.25}' --json
node bin/pomchat.mjs style reset my-video/project.pomchat speakers.A.style.bgColor --json

# 4) 预设：发现 → 查看 → 应用（写入展开后的具体样式值）
node bin/pomchat.mjs style preset list --json
node bin/pomchat.mjs style preset show dark-glass --json
node bin/pomchat.mjs style preset apply my-video/project.pomchat dark-glass --speaker A --with-layout --json
node bin/pomchat.mjs style preset apply my-video/project.pomchat top-annotation --annotation --json

# 5) 校验 + 抽帧确认
node bin/pomchat.mjs validate my-video/project.pomchat --json
node bin/pomchat.mjs still my-video/project.pomchat -o .tmp/check.png --frame 30 --json

# 6) 气泡长图（ui.bubbleSnapshot* 样式；可用 style set/get 读写或在 snapshot 命令行覆盖）
node bin/pomchat.mjs style list my-video/project.pomchat --domain snapshot --json
node bin/pomchat.mjs style set my-video/project.pomchat ui.bubbleSnapshotBackgroundMode transparent --json
node bin/pomchat.mjs snapshot my-video/project.pomchat -o .tmp/snapshot.png --json
```

- ui.themeColor / ui.secondaryThemeColor / ui.isDarkMode / ui.uiFontScale 等仅影响桌面 UI，不参与 CLI 渲染；ui.bubbleSnapshot* 为气泡长图（pomchat snapshot）样式字段，不参与视频 render/still，但会被 validate 校验并可用 style get/set/reset 读写（桌面保存 .pomchat 通常会剥离 ui 节点）。
- 气泡长图（pomchat snapshot）使用专门的 Remotion 组合：选中的字幕按时间顺序竖排渲染气泡/头像/名字/时间戳/注释，背景模式、圆角/留白/宽度百分比/导出倍率由 ui.bubbleSnapshot* 控制；详见 docs/decisions/12-bubble-snapshot.md。
- CLI 背景默认与桌面版不同：省略 background 字段时 CLI 默认纯色底 #1f2937 / image="" / blur=0 / fit="cover"；桌面 DEFAULT_PROJECT_CONFIG 默认 Unsplash 背景图 / blur=8 / fit="contain"。
- 显式定义的 type="annotation" 说话人会合并注释默认样式（bgColor #111827 / fontSize 24 / paddingX 24 / maxWidth 720 / annotationPosition bottom 等），不再是普通气泡默认。
- 气泡文本支持 7 条内联 Markdown 语法与 ASS 内联覆盖标签，详见 `pomchat style list --domain markdown --json`。
- 预设集合存在 ui.presets / ui.annotationPresets；桌面保存 .pomchat 会剥离 ui，但导入/导出预设文件格式为 { "speakers": {...}, "annotations": {...} }。

## 通用约定

- 路径语法：点号 + 可选 `[i]`，如 `speakers.A.style.bgColor`、`background.slides[0].audioVizBars`、`fontPresets.jetbrains.family`。
- 值解析：字符串字段（`string`/`enum`/`color`）允许裸值（`#ff0000`、`dark`、`"Segoe UI", sans-serif`）；数字/布尔/数组使用 JSON 字面量（如 `1.25`、`true`、`["#111111","#222222"]`）。负数可直接写（如 `-30`）。
- `style set` / `set-batch` 只允许修改已存在的父对象：不会凭空创建 speaker、slide 或 fontPreset；会保留未知字段、缩进/换行/末尾换行/BOM（读取工程/预设时先剥离前导 UTF-8 BOM 再解析，写回时保留原 BOM；`validate`/`info`/`style`/`still`/`render` 均可读 BOM 工程）；写前用与 `validate` 相同的规则校验，任一字段失败则整批不写。
- 退出码：0 成功；1 路径/字段校验/文件错误；2 用法错误（`CLI_USAGE`）；`--json` 始终输出单个 JSON 对象。未知路径错误为 `STYLE_UNKNOWN_FIELD`（`error.didYouMean` 给出建议），父对象不存在/路径非法为 `STYLE_INVALID_PATH`，无效值为 `PROJECT_INVALID_TYPE` / `PROJECT_INVALID_VALUE` / `PROJECT_INVALID_RANGE`。
- `validate` 对已知样式命名空间中的未知键给 warning `PROJECT_UNKNOWN_STYLE_FIELD`（带 didYouMean），不会升级为 error（仍保持 `additionalProperties: true`）；顶层未知字段不告警。
- 无效果/限作用域字段仍可写入，但 `validate` / `style set` 会给出 `PROJECT_STYLE_FIELD_NO_EFFECT`、`PROJECT_STYLE_FIELD_LIMITED_SCOPE` 等 warning；设置前请核对 `affectsRender` 与 `scopeNotes`。`PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS` 仅在 `validate` 对工程中已有的正整数（疑似毫秒）值发出（同时报范围 error）；`style set ... 40` 直接返回 `PROJECT_INVALID_VALUE` 且不写文件。`speakers.<id>.style.margin` 的普通说话人 no-op 提示仅在 `style set` 输出；`slides[].fit/position` 的 `validate` 告警仅针对非 overlay 的 image/缺省图层（`style set` 对所有图层提示），以避免上游示例/QA 样例噪声。`style list/get/set` 只展开工程中实际存在的 speakers：隐式 `ANNOTATION` 需先 `style preset apply ... --annotation` 或写入 speaker 后才能按路径查看/修改。
- 字体预设引用：`@font-face` family 名必须与样式引用一致，写作 `"<family>", sans-serif`（`withCjkFontFallback` 会自动追加中文回退）；`family` 缺失时会自动派生 `PomChat_Font_<id>` 并由 validate 给 `PROJECT_FONT_FAMILY_MISSING` warning（本地字体文件也缺失时只报 `PROJECT_MISSING_ASSET`）。
- 桌面 `.pomchat` 保存时会剥离 `ui`（含 `ui.presets`/`ui.annotationPresets`/`ui.fontPresets`）；CLI 渲染只读取 `speakers.*.style` 等已展开的值。`ui.presets` / `ui.annotationPresets` 仅用于预设导入/保存/应用，`ui.themeColor` 等 UI-only 字段不影响视频渲染（validate 给 `PROJECT_UI_ONLY_FIELD` warning）。
- **能力范围与剩余限制**：气泡长图已支持：`pomchat snapshot <project> -o <out.png>` 使用 `ui.bubbleSnapshot*`（下方 snapshot 域 10 个字段，只影响长图、不影响 `render`/`still`；可用 `style list/get/set/set-batch/reset` 读写或在 `snapshot` 命令行覆盖）。ASS 样式映射/导出已支持：`pomchat import-subs` / `from-subs --ass-styles` 与 `pomchat export-ass`（`assPath`/`subtitleFormat` 仍只是元数据，不改变本样式目录字段）。仍不在样式命令范围：桌面编辑/预览 UI 交互、`still --transparent`（透明静帧请用 `snapshot --background-mode transparent` 或 `render -o *.mov|*.webm`）。

## 注释默认值（`annotationDefaults`）

显式定义 `type: "annotation"` 的说话人（例如 `speakers.ANNOTATION`）在 `loadProject` 中合并注释默认样式，而不是普通气泡默认样式：

```json
{
  "speaker": {
    "name": "Annotation",
    "side": "center",
    "type": "annotation",
    "style": {
      "bgColor": "#111827",
      "textColor": "#ffffff",
      "nameColor": "#ffffff",
      "nameStrokeWidth": 0,
      "nameStrokeColor": "#000000",
      "borderRadius": 28,
      "opacity": 0.9,
      "borderWidth": 0,
      "avatarBorderColor": "#ffffff",
      "avatarBorderWidth": 4,
      "borderColor": "#ffffff",
      "borderOpacity": 1,
      "margin": 14,
      "paddingX": 24,
      "paddingY": 12,
      "shadowSize": 1,
      "fontFamily": "system-ui",
      "fontSize": 24,
      "fontWeight": "normal",
      "nameFontFamily": "system-ui",
      "nameFontWeight": "700",
      "bubbleShadow": true,
      "textShadow": true,
      "trackIndex": 1,
      "trackPaddingLeft": 5,
      "trackPaddingRight": 5,
      "annotationBorderRadius": 28,
      "maxWidth": 720,
      "annotationPosition": "bottom",
      "annotationAlign": "center",
      "annotationTextAlign": "center",
      "annotationMarginX": 0,
      "annotationFollowGlobalPadding": true
    }
  }
}
```

普通说话人默认样式为上游 `DEFAULT_BUBBLE_STYLE`（`bgColor #2563eb`、`fontSize 30`、`paddingX 20`、`radius 28` 等）；全局布局默认见 `chatLayout` 表。

## 内置预设

| 预设 | scope | 说明 | 建议 layout（`--with-layout` 才应用） |
| --- | --- | --- | --- |
| `default` | both | 上游桌面默认：蓝底白字气泡（#2563eb/圆角 28/透明度 0.9）+ 深灰注释气泡（#111827/字号 24/maxWidth 720）。 | （无） |
| `default-light` | both | 浅色气泡：白底深字（#f8fafc/#0f172a）+ 浅灰边框；注释为白底深字。 | （无） |
| `dark-glass` | both | 深色半透明玻璃气泡：深蓝黑底（#0f172a，透明度 0.82）+ 浅蓝描边与柔光阴影，适合游戏/视频背景；注释同色系。 | `{"topFadeEnabled":true,"topFadeHeight":100}` |
| `neon` | both | 霓虹高对比气泡：深紫底 + 粉紫文字 + 青色描边 + 粗名字描边与较强阴影；注释同色系。 | `{"animationStyle":"pop","animationDuration":0.25}` |
| `minimal-mono` | both | 极简等宽风格：白底黑字、细边框、无阴影、小圆角、等宽字体；建议配合紧凑模式与较小间距。 | `{"compactMode":true,"compactSpacing":8}` |
| `top-annotation` | annotation | 顶部注释样式：注释出现在画布上方、居中、加宽到 840px、带细白边与阴影（仅用于注释说话人/ANNOTATION）。 | （无） |

- `style preset apply <project> <name> (--speaker <id> | --annotation)` 会把预设样式与上下文默认值合并后的**具体键值**写入 `speakers.<id>.style`，并写 `preset: "<name>"`、`lockPreset: true`（`--no-lock` 可关闭）；`--annotation` 会创建/更新 `speakers.ANNOTATION`。
- `--with-layout` 才会把预设建议的 `chatLayout` 键值合并进工程；不传则布局不变。
- `style preset list [<project>]` 不带工程列 6 个内置预设；带 `<project>` 时追加工程 `ui.presets`/`ui.annotationPresets` 中的项目预设（`source:"project"`）。**`style preset show <name>` 只解析内置预设**（无工程参数，传 `<project>` 视为用法错误退出 2）；查看项目预设请用 `style preset list <project>`，应用用 `style preset apply`（项目同名预设优先于内置）。
- `style preset save <project> <name> (--speaker <id> | --annotation)` 写入 `ui.presets` / `ui.annotationPresets`（样式与目录对齐，含 `bubbleShadow/textShadow/nameFontWeight/nameFontFamily` 等默认键）；`export` 输出桌面格式 `{ "speakers": {...}, "annotations": {...} }`（还包含被说话人引用 `preset` 的内置预设，合并上下文默认后展开）；`import` 兼容该导出格式、`ui.presets`/`ui.annotationPresets`、顶层 `annotations`、以及工程 `speakers`/扁平预设 map，重名自动追加 ` (2)`。
- `top-annotation` 的 scope 为 `annotation`，不能应用到普通说话人（`STYLE_PRESET_SCOPE`，退出 1，文件不变）。

## 气泡内联样式（Markdown 语法）

以下语法全部写在 `content[].text` 中（渲染器与上游 `SharedChatBubbles.tsx` 一致）：

| 语法 | 说明 | 示例 |
| --- | --- | --- |
| `**text**` | 加粗文字（渲染为 <strong>）。 | `Hello **world**` |
| `*text*` | 斜体文字（渲染为 <em>）；星号前后不能紧贴星号。 | `This is *important*` |
| `~~text~~` | 删除线文字（渲染为 <del>）。 | `Old ~~price~~ new` |
| `<color=VALUE>text</color>` | 自定义文字颜色；VALUE 为 CSS 颜色字符串（可写 #hex / rgb() / 命名色，渲染器不校验）。标签可嵌套其他内联语法。 | `<color=#ff0000>红色</color>` |
| `<size=VALUE>text</size>` | 自定义字号；纯数字按 "数值 / 30 × 当前气泡字号" 缩放（例如 <size=45> 约为 1.5 倍），也可用 em/rem/% 单位；无法解析时回退当前字号。 | `<size=45>大号文字</size>` |
| `<font=FAMILY>text</font>` | 自定义字体族（CSS font-family 名称）；运行时自动追加 CJK 回退字体。 | `<font=Georgia>Serif text</font>` |
| `![alt](path-or-url)` | 气泡内联图片/GIF（支持本地相对路径、绝对路径、http(s)、data:；本地路径相对 .pomchat 目录解析，缺失会由 validate 报 PROJECT_MISSING_ASSET）。 | `![inline](assets/logo.png)` |

- 气泡文本还兼容 ASS 内联覆盖标签：{...} 中的 \b(粗体) \i(斜体) \u(下划线) \s(删除线) \fn(字体) \fs(字号) \c/\1c(颜色) \alpha/\1a(透明度) \r(重置)；\N 表示换行。
- 本地 Markdown 图片路径会在 loadProject 阶段解析为绝对路径；validate 只检查本地图片是否存在，不校验 <color>/<size>/<font> 取值。
- 反斜杠可转义 Markdown 特殊字符（\* \_ \[ 等）。

## 角色/说话人

| 路径模板 | 类型/范围 | 默认值 | 影响渲染 | 作用域/备注 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `speakers.<id>.name` | `string` | （无固定默认；省略时不显示名字） | 是 | — | 说话人显示名（普通模式下显示在气泡上方，紧凑模式下显示在最后一条气泡下方）。 |
| `speakers.<id>.avatar` | `string` | `""` | 是 | 受 chatLayout.showAvatar 与该角色 showAvatar 双重控制 | 头像图片/GIF/视频路径或 URL；空串不渲染头像（普通模式仍保留头像列占位）。本地缺失只记 warning 并回退占位图。 |
| `speakers.<id>.showAvatar` | `boolean` | `true` | 是 | 还需 chatLayout.showAvatar 为 true | 是否显示该说话人头像；false 时不渲染头像也不保留头像列。 |
| `speakers.<id>.side` | enum: `left` / `right` / `center` | `"left"` | 是 | 普通气泡仅 left/right 有差异；center 等同 left；注释气泡请用 style.annotationAlign | 说话人左右对齐（left/right/center）；普通气泡中 right 为右对齐，left 与 center 均按左对齐；注释气泡的对齐用 style.annotationAlign。 |
| `speakers.<id>.type` | enum: `speaker` / `annotation` | `"speaker"` | 是 | — | 说话人类型：speaker 普通气泡，annotation 注释气泡（使用 style.annotation* 与独立注释布局）。 |
| `speakers.<id>.theme` | enum: `dark` / `light` | （无默认；兼容字段） | 否 | 被 DEFAULT_BUBBLE_STYLE 遮蔽，无效果；桌面无控件 | 兼容字段（dark/light）。仅当 style.bgColor/textColor 均缺失时作为 fallback；loadProject 会合并默认气泡样式，故实际无渲染效果。 |
| `speakers.<id>.preset` | `string` | `""` | 否 | 元数据；若名称不在内置预设或 ui.presets 中，validate 会提示 no-effect | 预设名称元数据（桌面/预设管理器使用）。渲染只读取已展开的 speaker.style；CLI 请用 "style preset apply" 写入具体样式。 |
| `speakers.<id>.lockPreset` | `boolean` | `false` | 否 | 仅桌面 UI 锁定元数据，不影响渲染 | 桌面编辑器的预设锁定开关（只锁定 UI 编辑，不改变渲染值）。 |

## 角色气泡样式 (speaker.style.*)

| 路径模板 | 类型/范围 | 默认值 | 影响渲染 | 作用域/备注 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `speakers.<id>.style.bgColor` | CSS 颜色（hex / rgb()/rgba()/hsl()/hsla() / 35 个小写命名色） | `"#2563eb"` | 是 | — | 气泡背景色（CSS 颜色）；普通/注释气泡都生效。透明度请用 opacity 或 #RRGGBBAA。 |
| `speakers.<id>.style.textColor` | CSS 颜色（hex / rgb()/rgba()/hsl()/hsla() / 35 个小写命名色） | `"#ffffff"` | 是 | — | 气泡正文文字颜色；普通/注释气泡都生效。 |
| `speakers.<id>.style.nameColor` | CSS 颜色（hex / rgb()/rgba()/hsl()/hsla() / 35 个小写命名色） | `"#ffffff"` | 是 | 仅普通说话人名字行生效 | 说话人名字颜色（仅普通气泡显示名字行；注释气泡不显示名字行）。 |
| `speakers.<id>.style.nameStrokeWidth` | `number`；≥ 0 | `0` | 是 | 仅普通说话人名字行生效 | 说话人名字描边宽度（px，乘 bubbleScale）；0 关闭。桌面建议 0-12。 |
| `speakers.<id>.style.nameStrokeColor` | CSS 颜色（hex / rgb()/rgba()/hsl()/hsla() / 35 个小写命名色） | `"#000000"` | 是 | 仅普通说话人名字行生效 | 说话人名字描边颜色；nameStrokeWidth > 0 时生效。 |
| `speakers.<id>.style.borderRadius` | `number`；≥ 0 | `28` | 是 | 普通气泡生效；注释气泡回退使用 annotationBorderRadius ?? borderRadius | 普通气泡圆角（px，乘 bubbleScale）；桌面建议 0-64。注释圆角用 annotationBorderRadius。 |
| `speakers.<id>.style.opacity` | `number`；≥ 0；≤ 1 | `0.9` | 是 | — | 气泡背景不透明度 0-1（与 bgColor 叠加成 8 位 hex alpha）。 |
| `speakers.<id>.style.borderWidth` | `number`；≥ 0 | `0` | 是 | 普通气泡生效；注释气泡渲染器不使用 borderWidth | 气泡边框宽度（px）；桌面建议 0-10，0 关闭边框。 |
| `speakers.<id>.style.avatarBorderColor` | CSS 颜色（hex / rgb()/rgba()/hsl()/hsla() / 35 个小写命名色） | `"#ffffff"` | 是 | — | 头像外圈描边颜色。 |
| `speakers.<id>.style.avatarBorderWidth` | `number`；≥ 0 | `4` | 是 | — | 头像描边宽度（px，乘 bubbleScale）；桌面建议 0-10，0 关闭。 |
| `speakers.<id>.style.borderColor` | CSS 颜色（hex / rgb()/rgba()/hsl()/hsla() / 35 个小写命名色） | `"#ffffff"` | 是 | — | 气泡边框颜色（borderWidth > 0 时生效，配合 borderOpacity）。 |
| `speakers.<id>.style.borderOpacity` | `number`；≥ 0；≤ 1 | `1` | 是 | — | 气泡边框不透明度 0-1。 |
| `speakers.<id>.style.margin` | `number`；≥ 0 | `14` | 是 | 仅注释气泡生效；普通说话人设置无效果（普通气泡间距用 chatLayout.compactSpacing） | 注释气泡上下外边距（px，乘 bubbleScale）。普通气泡渲染器不读取该字段，普通气泡间距由 chatLayout.compactSpacing 控制。 |
| `speakers.<id>.style.paddingX` | `number`；≥ 0 | `20` | 是 | — | 气泡左右内边距（px，乘 bubbleScale）；注释默认 24，普通默认 20。 |
| `speakers.<id>.style.paddingY` | `number`；≥ 0 | `12` | 是 | — | 气泡上下内边距（px，乘 bubbleScale）；普通/注释默认均 12。 |
| `speakers.<id>.style.annotationBorderRadius` | `number`；≥ 0 | `28` | 是 | 仅注释气泡生效 | 注释气泡圆角（px，乘 bubbleScale）；未设置时回退 borderRadius（默认 28）。桌面注释默认 28。 |
| `speakers.<id>.style.shadowSize` | `number`；≥ 0 | `1` | 是 | — | 阴影尺寸（px，乘 bubbleScale）；同时驱动气泡阴影与文字/块阴影，0 关闭；桌面建议 0-64。 |
| `speakers.<id>.style.fontFamily` | `string` | `"system-ui"` | 是 | — | 气泡正文 CSS font-family；字体预设写成 "Family", sans-serif 形式（见 fontPresets.<id>.family），运行时会自动追加 CJK 回退字体。 |
| `speakers.<id>.style.fontSize` | `number`；> 0 | `30` | 是 | — | 气泡正文字号（px，乘 bubbleScale）；普通默认 30，注释默认 24；桌面输入下限 8。 |
| `speakers.<id>.style.fontWeight` | `string` | `"normal"` | 是 | — | 气泡正文字重（CSS 值：normal/bold/bolder/lighter/100..900 等字符串）。 |
| `speakers.<id>.style.nameFontFamily` | `string` | `"system-ui"`（目录/归一化默认 system-ui；渲染器在字段完全缺失时回退 style.fontFamily 再回退 system-ui） | 是 | 仅普通说话人名字行生效 | 说话人名字字体（CSS font-family）；loadProject 归一化默认写入 system-ui，原始渲染在字段缺失时回退 style.fontFamily 再回退 system-ui。 |
| `speakers.<id>.style.nameFontWeight` | `string` | `"700"`（渲染器未设置时回退 700；桌面下拉默认显示 700） | 是 | 仅普通说话人名字行生效 | 说话人名字字重；未设置时渲染回退 700。 |
| `speakers.<id>.style.scale` | `number`；> 0 | （无默认；字段未被渲染器读取（no-op）） | 否 | no-op：整个渲染链路不读取，建议不要使用；**deprecated** | 保留字段：上游类型存在但桌面 UI 与渲染器均未读取，设置无效果。 |
| `speakers.<id>.style.maxWidth` | `number`；> 0 | `720`（仅注释气泡默认 720；普通气泡忽略） | 是 | 仅注释气泡生效；普通说话人设置无效果（用 chatLayout.bubbleMaxWidthPercent） | 仅注释气泡的最大宽度（px，乘 bubbleScale），默认 720。普通气泡最大宽度请用 chatLayout.bubbleMaxWidthPercent。 |
| `speakers.<id>.style.trackIndex` | `integer`；≥ 1 | `1` | 是 | 仅 chatLayout.independentTracksEnabled=true 且 trackCount>1 时生效 | 多轨模式下该声音所属轨道编号（1 起，渲染夹取到 1..trackCount）。 |
| `speakers.<id>.style.trackPaddingLeft` | `number`；≥ 0 | `5` | 是 | 仅 chatLayout.independentTracksEnabled=true 时生效 | 多轨模式下气泡左侧轨道内边距（px）。 |
| `speakers.<id>.style.trackPaddingRight` | `number`；≥ 0 | `5` | 是 | 仅 chatLayout.independentTracksEnabled=true 时生效 | 多轨模式下气泡右侧轨道内边距（px）。 |
| `speakers.<id>.style.annotationPosition` | enum: `top` / `bottom` | `"bottom"` | 是 | 仅注释气泡生效 | 注释气泡出现位置：top（画布上方）/ bottom（画布下方）。 |
| `speakers.<id>.style.annotationAlign` | enum: `left` / `center` / `right` | `"center"` | 是 | 仅注释气泡生效 | 注释气泡在水平方向的容器对齐：left/center/right。 |
| `speakers.<id>.style.annotationTextAlign` | enum: `left` / `center` / `right` | `"center"` | 是 | 仅注释气泡生效 | 注释气泡内部文字对齐：left/center/right。 |
| `speakers.<id>.style.annotationMarginX` | `number` | `0` | 是 | 仅注释气泡生效 | 注释气泡左/右对齐时的水平外边距（px，乘 bubbleScale）；桌面 UI 下限 0，schema/validate 允许任意数字。 |
| `speakers.<id>.style.annotationFollowGlobalPadding` | `boolean` | `true` | 是 | 仅 speakers.ANNOTATION 读取该字段；自定义 id 的注释说话人设置无效 | 注释气泡是否跟随 chatLayout 的左右 padding；false 时注释层左右 padding 为 0。 |
| `speakers.<id>.style.bubbleShadow` | `boolean` | `true` | 是 | — | 是否绘制气泡/头像阴影（受 shadowSize 控制强度）。 |
| `speakers.<id>.style.textShadow` | `boolean` | `true` | 是 | — | 是否绘制文字/块阴影（受 shadowSize 控制强度）。 |
| `speakers.<id>.style.animationStyle` | enum: `none` / `fade` / `rise` / `pop` / `slide` / `blur` | `"rise"`（仅注释气泡使用；未设置时跟随 chatLayout.animationStyle（默认 rise）） | 是 | 仅注释气泡生效；普通说话人设置无效果（用 chatLayout.animationStyle） | 仅注释气泡的入场/退场动画 none/fade/rise/pop/slide/blur。普通气泡使用 chatLayout.animationStyle。 |

## 全局布局 (chatLayout.*)

| 路径模板 | 类型/范围 | 默认值 | 影响渲染 | 作用域/备注 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `chatLayout.paddingTop` | `number`；≥ 0 | `0` | 是 | — | 聊天内容区顶部内边距（px，乘画布缩放）。默认 0。 |
| `chatLayout.topFadeEnabled` | `boolean` | `false` | 是 | — | 气泡顶部渐隐遮罩开关（mask-image 线性透明→不透明）。 |
| `chatLayout.topFadeHeight` | `number`；≥ 0 | `120` | 是 | 需 topFadeEnabled=true | 顶部渐隐高度（px，乘画布缩放；渲染器下限 20px）。 |
| `chatLayout.paddingBottom` | `number`；≥ 0 | `40` | 是 | — | 聊天内容区底部内边距（px，乘画布缩放）。 |
| `chatLayout.paddingX` | `number`；≥ 0 | `48` | 是 | 旧版别名：paddingLeft/paddingRight 显式存在时不生效 | 旧版左右内边距别名（px）；仅当 paddingLeft/paddingRight 未显式设置时作为回退（paddingLeft/Right 的 effective 会回退到该值）。 |
| `chatLayout.paddingLeft` | `number`；≥ 0 | `48` | 是 | default 恒为目录默认 48；未显式设置且 paddingX 存在时 effective 回退到 paddingX（default 仍为 48） | 聊天内容区左内边距（px，乘画布缩放）。 |
| `chatLayout.paddingRight` | `number`；≥ 0 | `48` | 是 | default 恒为目录默认 48；未显式设置且 paddingX 存在时 effective 回退到 paddingX（default 仍为 48） | 聊天内容区右内边距（px，乘画布缩放）。 |
| `chatLayout.bubbleScale` | `number`；> 0 | `1.5` | 是 | — | 全局气泡缩放系数（同时缩放气泡、头像、字号、间距与阴影）；桌面滑块 0.5-5，默认 1.5。 |
| `chatLayout.bubbleMaxWidthPercent` | `number`；≥ 15；≤ 95 | `70` | 是 | independentTracksEnabled=true 时忽略（改用轨道宽度） | 气泡最大宽度百分比（相对聊天内容宽度，15-95，默认 70）。 |
| `chatLayout.bubbleLineHeight` | `number`；> 0 | `1.35` | 是 | — | 气泡正文行高（CSS line-height 倍数，默认 1.35；桌面滑块 0.8-2.5）。 |
| `chatLayout.avatarSize` | `number`；> 0 | `80` | 是 | — | 头像尺寸（逻辑 px，乘 bubbleScale/画布缩放，默认 80）。 |
| `chatLayout.speakerNameSize` | `number`；> 0 | `22` | 是 | — | 说话人名字字号（px，乘缩放，默认 22）。 |
| `chatLayout.timestampFontFamily` | `string` | `"ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"` | 是 | — | 时间戳字体（CSS font-family）；支持字体预设引用 "Family", sans-serif。 |
| `chatLayout.timestampSize` | `number`；> 0 | `16` | 是 | — | 时间戳字号（px，乘缩放，默认 16）。 |
| `chatLayout.timestampColor` | CSS 颜色（hex / rgb()/rgba()/hsl()/hsla() / 35 个小写命名色） | `"#FFFFFFA6"` | 是 | — | 时间戳颜色（CSS 颜色，默认 #FFFFFFA6）。 |
| `chatLayout.animationStyle` | enum: `none` / `fade` / `rise` / `pop` / `slide` / `blur` | `"rise"` | 是 | — | 全局气泡动画 none/fade/rise/pop/slide/blur（普通气泡使用；注释未设自身 animationStyle 时继承）。 |
| `chatLayout.animationDuration` | `number`；≥ 0 | `0.2` | 是 | — | 气泡动画时长（秒，默认 0.2；桌面滑块 0.01-0.5，0 关闭动画）。 |
| `chatLayout.maxVisibleBubbles` | `integer`；≥ 1 | `15` | 是 | — | 同时可见的最多气泡数（整数 ≥1，默认 15；桌面滑块 1-32）。 |
| `chatLayout.showAvatar` | `boolean` | `true` | 是 | — | 全局头像开关；false 时所有普通气泡都不显示头像。 |
| `chatLayout.showSpeakerName` | `boolean` | `true` | 是 | — | 全局说话人名字开关；默认 true（旧版 showMeta 仅在其缺失时回退）。 |
| `chatLayout.showTimestamp` | `boolean` | `true` | 是 | — | 全局时间戳开关；默认 true（旧版 showMeta 仅在其缺失时回退）。 |
| `chatLayout.interruptionEnabled` | `boolean` | `false` | 是 | — | 插话布局效果：true 时被包含的气泡插入宿主上方行，false 时按简单顺序行排列。默认 false。 |
| `chatLayout.showMeta` | `boolean` | `true` | 否 | 被遮蔽：仅当 showSpeakerName/showTimestamp 未设置时作回退；默认两者 true，单独设 false 无效 | 旧版统一 meta 开关。渲染只在 showSpeakerName/showTimestamp 缺失时回退到它；因默认两者为 true，单独设置 showMeta:false 通常无效。 |
| `chatLayout.compactMode` | `boolean` | `false` | 是 | — | 紧凑模式（Telegram 风格）：连发同说话人气泡合并、相邻角锐化、头像/名字仅在最后一条显示。 |
| `chatLayout.compactSpacing` | `number`；≥ 0 | `14` | 是 | 同时影响普通模式气泡间距（不是仅紧凑模式） | 相邻气泡垂直间距（px，乘 bubbleScale；普通模式与紧凑模式都使用该值，默认 14）。 |
| `chatLayout.independentTracksEnabled` | `boolean` | `false` | 是 | — | 多轨独立轨道模式：每个轨道独立排布自己的气泡，气泡宽度按轨道宽度计算。默认 false。 |
| `chatLayout.trackCount` | `integer`；≥ 1 | `1` | 是 | 需 independentTracksEnabled=true | 独立轨道数量（整数 ≥1，默认 1）；仅在 independentTracksEnabled=true 时生效。 |

## 背景基础 (background.*)

| 路径模板 | 类型/范围 | 默认值 | 影响渲染 | 作用域/备注 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `background.image` | `string` | `""` | 是 | CLI 默认空串纯色底；与桌面 DEFAULT_PROJECT_CONFIG 默认不同 | 背景图/GIF/视频路径或 URL；空串=CLI 默认纯色底 #1f2937。注意：桌面版省略背景字段时默认 Unsplash 图片+blur 8+fit contain，CLI 默认纯色底+blur 0+fit cover。 |
| `background.blur` | `number`；≥ 0 | `0` | 是 | CLI 默认 0（桌面默认 8） | 背景模糊半径（px，桌面滑块 0-50）；CLI 默认 0，桌面默认 8；slide 可设 inheritBackgroundFilters 关闭继承。 |
| `background.brightness` | `number`；≥ 0 | `1` | 是 | — | 背景亮度倍数（CSS brightness，1 为原始亮度；桌面滑块 0.1-2.0，默认 1）。 |
| `background.fit` | enum: `cover` / `contain` / `fill` | `"cover"` | 是 | CLI 默认 cover（桌面默认 contain） | 背景媒体适配方式 cover/contain/fill；CLI 默认 cover，桌面省略时默认 contain。 |
| `background.position` | enum: `center` / `top` / `bottom` / `left` / `right` / `top-left` / `top-right` / `bottom-left` / `bottom-right` | `"center"` | 是 | — | 背景焦点位置（center/top/bottom/left/right/四角），默认 center。 |
| `background.duration` | `number`；> 0 | （无固定默认；视频背景循环时长（秒），未设时按播放偏移直接播放） | 是 | 仅背景视频生效 | 背景视频循环时长（秒，>0）；设置后背景视频按该时长 Loop。 |
| `background.renderStartsAtZero` | `boolean` | `false`（默认 false；并行裁剪导出时会自动置 true） | 是 | 仅背景视频生效；并行裁剪会强制置 true | 背景视频是否从 0 秒开始播放（false 时按 exportRange.start 偏移定位）。CLI 会保留工程字段并在渲染中生效。 |

## 背景图层 (background.slides[i].*)

| 路径模板 | 类型/范围 | 默认值 | 影响渲染 | 作用域/备注 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `background.slides[i].id` | `string` | （默认 "slide-<index+1>"） | 否 | 元数据（渲染 key） | 图层唯一 id（React key / 桌面选择框关联）；默认 slide-<index+1>。 |
| `background.slides[i].type` | enum: `image` / `text` / `audio-viz` | `"image"` | 是 | — | 图层类型：image 图片/视频/GIF、text 文字、audio-viz 音频可视化。 |
| `background.slides[i].name` | `string` | （可选；默认按类型生成显示名） | 否 | 仅元数据/无障碍标签 | 图层显示名（桌面轨道标签/无障碍标签）；不影响画面。 |
| `background.slides[i].visible` | `boolean` | `true` | 是 | — | 是否显示该图层；false 时渲染跳过。 |
| `background.slides[i].isTemplate` | `boolean` | `false` | 否 | 桌面模板复用元数据 | 桌面“设为模板素材”标记，用于跨项目导入设置；不参与渲染。 |
| `background.slides[i].image` | `string` | `""` | 是 | 仅 image 类型生效 | 图片/GIF/视频路径或 URL（仅 image 类型渲染）；本地缺失只记 warning。 |
| `background.slides[i].text` | `string` | `""` | 是 | 仅 text 类型生效 | 文字内容（仅 text 类型渲染）；支持换行符分行，字号/描边/阴影等样式见其余字段。 |
| `background.slides[i].intrinsicWidth` | `number`；> 0 | （可选；未设时 image 图层 wrapper 使用画布宽度） | 是 | 仅 image 类型生效 | 图片/视频原始宽度（px）；桌面选文件时自动读取写入，决定渲染基准框宽度。 |
| `background.slides[i].intrinsicHeight` | `number`；> 0 | （可选；未设时 image 图层 wrapper 使用画布高度） | 是 | 仅 image 类型生效 | 图片/视频原始高度（px）；桌面选文件时自动读取写入，决定渲染基准框高度。 |
| `background.slides[i].start` | `number`；≥ 0 | `0` | 是 | — | 图层出现开始时间（秒，composition 时间，必填）；归一化缺省为 0。 |
| `background.slides[i].end` | `number`；> 0 | `3`（归一化默认 3；必填且必须大于 start） | 是 | — | 图层结束时间（秒，composition 时间，必填且 > start；归一化缺省 3）。 |
| `background.slides[i].fit` | enum: `cover` / `contain` / `fill` | `"cover"` | 否 | 渲染器不读取（桌面 render 也不读取；仅预览选框估算）；请用 intrinsicWidth/intrinsicHeight/scale 控制尺寸 | 兼容字段：桌面预览选框估算使用；视频/图片渲染器不读取 slide.fit（image 图层按 wrapper 尺寸 objectFit:fill 绘制）。 |
| `background.slides[i].position` | enum: `center` / `top` / `bottom` / `left` / `right` / `top-left` / `top-right` / `bottom-left` / `bottom-right` | `"center"` | 否 | no-op：渲染器不读取 | 兼容字段：渲染器与桌面预览均未读取，设置无效果。 |
| `background.slides[i].scale` | `number` | `1` | 是 | — | 图层缩放倍数（桌面 min 0.1，默认 1，围绕中心缩放）。 |
| `background.slides[i].offsetX` | `number` | `0` | 是 | — | 图层水平偏移（px，正值向右）。 |
| `background.slides[i].offsetY` | `number` | `0` | 是 | — | 图层垂直偏移（px，正值向下）。 |
| `background.slides[i].rotation` | `number` | `0` | 是 | — | 图层旋转角度（度，桌面滑块 -180..180，默认 0）。 |
| `background.slides[i].backgroundOrder` | `number` | （默认等于该图层在数组中的 index） | 是 | 仅 layer=background 生效 | background 层叠放顺序（升序绘制）；默认 slide index。 |
| `background.slides[i].overlayOrder` | `number` | （默认等于该图层在数组中的 index） | 是 | 仅 layer=overlay 生效 | overlay 层叠放顺序（升序绘制，位于聊天气泡上方）；默认 slide index。 |
| `background.slides[i].layer` | enum: `background` / `overlay` | `"background"` | 是 | — | 图层位置：background（聊天气泡下方）/ overlay（聊天气泡上方，透明导出时保留 overlay 层）。 |
| `background.slides[i].inheritBackgroundFilters` | `boolean` | `true` | 是 | 仅 background 层生效 | background 层是否继承全局 background.blur/brightness；overlay 层固定不继承。 |
| `background.slides[i].animationStyle` | enum: `none` / `fade` / `rise` / `pop` / `slide` / `blur` | `"none"` | 是 | — | 图层入场/退场动画 none/fade/rise/pop/slide/blur；归一化默认 none（渲染器读取非空值原有行为；缺省回退 fade 仅在绕过归一化时出现）。 |
| `background.slides[i].animationDuration` | `number`；≥ 0 | `0` | 是 | — | 图层动画时长（秒，0-2；0 关闭动画；归一化默认 0）。 |
| `background.slides[i].opacity` | `number`；≥ 0；≤ 1 | `1` | 是 | — | 图层不透明度 0-1（默认 1）。 |
| `background.slides[i].imageBorderColor` | CSS 颜色（hex / rgb()/rgba()/hsl()/hsla() / 35 个小写命名色） | `"#FFFFFF"` | 是 | 仅 image 类型生效 | image 图层内描边颜色（imageBorderWidth > 0 时生效）。 |
| `background.slides[i].imageBorderWidth` | `number`；≥ 0 | `0` | 是 | 仅 image 类型生效 | image 图层内描边宽度（px；桌面滑块 0-40，默认 0）。 |
| `background.slides[i].imageShadowColor` | CSS 颜色（hex / rgb()/rgba()/hsl()/hsla() / 35 个小写命名色） | `"#00000066"` | 是 | 仅 image 类型生效 | image 图层阴影颜色。 |
| `background.slides[i].imageShadowSize` | `number`；≥ 0 | `0` | 是 | 仅 image 类型生效 | image 图层阴影尺寸（px；桌面滑块 0-80，默认 0）。 |
| `background.slides[i].textColor` | CSS 颜色（hex / rgb()/rgba()/hsl()/hsla() / 35 个小写命名色） | `"#FFFFFF"` | 是 | 仅 text 类型生效 | text 图层文字颜色。 |
| `background.slides[i].textStrokeColor` | CSS 颜色（hex / rgb()/rgba()/hsl()/hsla() / 35 个小写命名色） | `"#000000"` | 是 | 仅 text 类型生效 | text 图层文字描边颜色（textStrokeWidth > 0 时生效）。 |
| `background.slides[i].textStrokeWidth` | `number`；≥ 0 | `0` | 是 | 仅 text 类型生效 | text 图层文字描边宽度（px；桌面 step 0.5，默认 0）。 |
| `background.slides[i].textShadowColor` | CSS 颜色（hex / rgb()/rgba()/hsl()/hsla() / 35 个小写命名色） | `"#00000088"` | 是 | 仅 text 类型生效 | text 图层文字阴影颜色。 |
| `background.slides[i].textShadowSize` | `number`；≥ 0 | `0` | 是 | 仅 text 类型生效 | text 图层文字阴影尺寸（px，默认 0）。 |
| `background.slides[i].fontFamily` | `string` | `"system-ui"` | 是 | 仅 text 类型生效 | text 图层字体（CSS font-family；支持字体预设引用 "Family", sans-serif，自动追加 CJK 回退）。 |
| `background.slides[i].fontSize` | `number`；> 0 | `96` | 是 | 仅 text 类型生效 | text 图层字号（px，桌面输入下限 8，默认 96）。 |
| `background.slides[i].fontWeight` | `string` | `"700"` | 是 | 仅 text 类型生效 | text 图层字重（CSS 值，默认 "700"；桌面选项 normal/bold/100..900）。 |
| `background.slides[i].textAlign` | enum: `left` / `center` / `right` | `"center"` | 是 | 仅 text 类型生效 | text 图层文字对齐 left/center/right（同时影响定位锚点与 SVG textAnchor）。 |
| `background.slides[i].audioVizMode` | enum: `energy` / `spectrum` | `"spectrum"` | 是 | 仅 audio-viz 类型生效 | 音频可视化模式：spectrum 频谱柱 / energy 滚动能量条（默认 spectrum）。 |
| `background.slides[i].audioVizColorMode` | enum: `solid` / `gradient` | `"solid"` | 是 | 仅 audio-viz 类型生效 | 音频可视化配色模式 solid 单色 / gradient 渐变（默认 solid；gradient 使用 audioVizColors）。 |
| `background.slides[i].audioVizColor` | CSS 颜色（hex / rgb()/rgba()/hsl()/hsla() / 35 个小写命名色） | `"#ED7E96"` | 是 | 仅 audio-viz 类型生效 | 音频可视化单色颜色（colorMode=solid 时使用，默认 #ED7E96）。 |
| `background.slides[i].audioVizColors` | CSS 颜色数组，2–5 个 | `["#ED7E96","#C3A6F3","#70C9DC"]` | 是 | 仅 audio-viz 类型生效；colorMode=gradient 时使用 | 音频可视化渐变色数组（2-5 个 CSS 颜色，默认 ["#ED7E96","#C3A6F3","#70C9DC"]；不足 2 个归一化回退默认）。 |
| `background.slides[i].audioVizCornerStyle` | enum: `rounded` / `square` | `"rounded"` | 是 | 仅 audio-viz 类型生效 | 音频可视化柱条圆角风格 rounded/square（默认 rounded）。 |
| `background.slides[i].audioVizAlignment` | enum: `center` / `bottom` | `"bottom"` | 是 | 仅 audio-viz 类型生效 | 音频可视化柱条对齐 center/bottom（默认 bottom）。 |
| `background.slides[i].audioVizBars` | `integer`；≥ 8；≤ 96 | `48` | 是 | 仅 audio-viz 类型生效 | 音频可视化柱条数量（整数 8-96，默认 48；桌面步进 4；归一化会 round 并 clamp）。 |
| `background.slides[i].audioVizGain` | `number`；≥ 0.5；≤ 12 | `5` | 是 | 仅 audio-viz 类型生效 | 音频可视化增益（0.5-12，默认 5；桌面步进 0.25；归一化会 clamp）。 |
| `background.slides[i].audioVizSmoothing` | `number`；≥ 0；≤ 0.18 | `0.04` | 是 | 仅 audio-viz 类型生效；JSON 单位是秒（桌面 UI 是毫秒） | 音频可视化平滑时间，单位为秒（0-0.18，默认 0.04）。注意：桌面 UI 以毫秒显示/输入（0-180ms，写入 JSON 时除以 1000）；不要填 40 这样的毫秒值。 |
| `background.slides[i].audioVizWidth` | `number`；> 0 | （默认 max(24, round(canvasWidth * 0.62)) px） | 是 | 仅 audio-viz 类型生效 | 音频可视化基准宽度（px，>0；桌面输入下限 24，默认画布宽度 62%）。 |
| `background.slides[i].audioVizHeight` | `number`；> 0 | （默认 max(16, round(width * 0.13)) px） | 是 | 仅 audio-viz 类型生效 | 音频可视化基准高度（px，>0；桌面输入下限 16，默认宽度的 13%）。 |

## 字体预设 (fontPresets.<id>.*)

| 路径模板 | 类型/范围 | 默认值 | 影响渲染 | 作用域/备注 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `fontPresets.<id>.id` | `string` | （默认取 map key；桌面新建形如 font-<base36>-<rand>） | 否 | 元数据 | 字体预设 id（元数据；桌面新建时生成）；不参与渲染。 |
| `fontPresets.<id>.name` | `string` | （默认取 map key） | 否 | 元数据 | 字体预设显示名（仅 UI 列表）；不参与渲染。 |
| `fontPresets.<id>.family` | `string` | （缺失时自动派生 PomChat_Font_<id>；validate 给 PROJECT_FONT_FAMILY_MISSING warning） | 是 | 示例引用："Family", sans-serif（注意引号与逗号） | @font-face 的 CSS font-family 名。在 speaker.style.fontFamily/nameFontFamily、chatLayout.timestampFontFamily 或 slide.fontFamily 中写作 "Family", sans-serif 引用（运行时自动追加 CJK 回退）。缺失时按桌面约定派生 PomChat_Font_<id>。 |
| `fontPresets.<id>.filePath` | `string` | （必填（schema required）；无默认） | 是 | — | 字体文件路径或 URL（ttf/otf/woff/woff2）；必填且非空白；相对路径相对 .pomchat 目录；本地缺失只记 warning。 |
| `fontPresets.<id>.weight` | `string` | `"normal"` | 是 | — | @font-face font-weight（如 normal/400/700；默认 normal）。 |
| `fontPresets.<id>.style` | enum: `normal` / `italic` | `"normal"` | 是 | — | @font-face font-style（normal/italic，默认 normal）。 |

## 气泡长图 (ui.bubbleSnapshot*)

| 路径模板 | 类型/范围 | 默认值 | 影响渲染 | 作用域/备注 | 说明 |
| --- | --- | --- | --- | --- | --- |
| `ui.bubbleSnapshotBackgroundMode` | enum: `project` / `transparent` / `solid` / `custom-image` | `"project"` | 是 | 仅影响 pomchat snapshot 气泡长图；不影响视频 render/still。桌面端为 ui 本地偏好，CLI 中通过 style set ui.bubbleSnapshot* 读写。 | 气泡长图背景模式：project=使用工程背景图/底色（视频背景会被忽略）；transparent=透明 PNG；solid=纯色；custom-image=使用自定义背景图（配合 ui.bubbleSnapshotCustomBackgroundImage）。 |
| `ui.bubbleSnapshotBackgroundColor` | CSS 颜色（hex / rgb()/rgba()/hsl()/hsla() / 35 个小写命名色） | `"#0F172A"` | 是 | 仅 snapshot solid 模式生效 | 气泡长图 solid 背景模式的纯色背景色（CSS 颜色）；transparent 模式忽略，project/custom-image 仅作图片加载前的底色。 |
| `ui.bubbleSnapshotCustomBackgroundImage` | `string` | `""` | 是 | 仅 snapshot custom-image 模式生效；视频文件不会作为静态背景图播放 | 气泡长图 custom-image 模式的自定义背景图片路径或 URL（相对路径相对 .pomchat 目录解析；本地缺失时 validate 给 warning，渲染回退底色）。 |
| `ui.bubbleSnapshotBackgroundImageSizing` | enum: `fit-width` / `tile` | `"fit-width"` | 是 | 仅 snapshot 使用图片背景（project/custom-image 且存在图片）时生效 | 有背景图片时的平铺方式：fit-width=宽度铺满、纵向重复（repeat-y）；tile=按图片原始尺寸平铺（repeat）。 |
| `ui.bubbleSnapshotTileAlign` | enum: `left` / `center` / `right` | `"center"` | 是 | 仅 snapshot + tile 模式生效 | 气泡长图 tile 平铺时背景图的水平对齐（left/center/right）；fit-width 模式始终居中。 |
| `ui.bubbleSnapshotBackgroundBlur` | `number`；≥ 0；≤ 50 | `8` | 是 | 仅 snapshot 使用图片背景时生效；transparent/solid 模式忽略 | 气泡长图背景图片的模糊半径（px，0–50，默认 8）；模糊时背景图向外扩 12px 并缩放 1.03 避免边缘透白。 |
| `ui.bubbleSnapshotBackgroundBrightness` | `number`；≥ 0.1；≤ 2 | `1` | 是 | 仅 snapshot 使用图片背景时生效 | 气泡长图背景图片的亮度倍率（0.1–2.0，默认 1，桌面滑块 step 0.05）。 |
| `ui.bubbleSnapshotSidePadding` | `number`；≥ 0；≤ 160 | `40` | 是 | 仅 snapshot 生效 | 气泡长图左右两侧留白（px，0–160，默认 40；桌面滑块 step 4）。长图宽度 = max(240, 画布宽 - chatLayout.paddingLeft - paddingRight) + 2 × sidePadding；上下内边距固定 28px。 |
| `ui.bubbleSnapshotBubbleWidthPercent` | `number`；≥ 30；≤ 95 | `70` | 是 | 仅 snapshot 生效 | 气泡长图中气泡最大宽度百分比（30–95，默认 70）；仅覆盖 chatLayout.bubbleMaxWidthPercent，不修改工程文件。 |
| `ui.bubbleSnapshotExportScale` | `number`；≥ 0.5；≤ 3 | `1` | 是 | 仅 snapshot 生效；过大尺寸会被 SNAPSHOT_TOO_LARGE 安全上限拦截 | 气泡长图导出缩放倍率（0.5–3，默认 1，桌面滑块 step 0.25）；输出宽高 = round(基础尺寸 × exportScale)。 |

## 常见配方

```bash
# 深色玻璃气泡 + 顶部渐隐布局（再抽帧确认）
node bin/pomchat.mjs style preset apply my-video/project.pomchat dark-glass --speaker A --with-layout --json
node bin/pomchat.mjs style set my-video/project.pomchat speakers.B.style.bgColor "#0f172a" --json

# 顶部注释（不存在 ANNOTATION 时自动创建）
node bin/pomchat.mjs style preset apply my-video/project.pomchat top-annotation --annotation --json
node bin/pomchat.mjs style set my-video/project.pomchat speakers.ANNOTATION.style.annotationPosition top --json
node bin/pomchat.mjs style set my-video/project.pomchat speakers.ANNOTATION.style.maxWidth 720 --json

# 多轨布局：B 放第 2 轨、轨道数 2
node bin/pomchat.mjs style set-batch my-video/project.pomchat --json-patch '{"chatLayout":{"independentTracksEnabled":true,"trackCount":2},"speakers.B.style.trackIndex":2}' --json

# 紧凑模式 + 小间距（风格预设也内置 minimal-mono）
node bin/pomchat.mjs style set-batch my-video/project.pomchat --json-patch '{"chatLayout":{"compactMode":true,"compactSpacing":8}}' --json

# 背景视频从 0 秒开始播放（false 时按 exportRange.start 偏移）
node bin/pomchat.mjs style set my-video/project.pomchat background.renderStartsAtZero true --json

# 字体预设引用：先定义文件/派生 family，再在样式里写 "PomChat_Font_xxx", sans-serif
node bin/pomchat.mjs style set my-video/project.pomchat fontPresets.jetbrains.family PomChat_Font_JetBrainsMono --json
node bin/pomchat.mjs style set my-video/project.pomchat speakers.A.style.fontFamily '"PomChat_Font_JetBrainsMono", sans-serif' --json
node bin/pomchat.mjs style set my-video/project.pomchat speakers.A.style.nameFontFamily '"PomChat_Font_JetBrainsMono", sans-serif' --json
```

## 音频可视化单位陷阱

- `background.slides[i].audioVizSmoothing` 在 JSON 中单位是**秒**（范围 `0–0.18`，默认 `0.04`）；桌面 UI 以毫秒显示/输入（`0–180ms`）。不要把 `40` 直接写进 JSON（validate 会报范围错误并给出 `PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS` 提示）。
- `audioVizBars` 为整数 `8–96`（默认 48）；`audioVizGain` `0.5–12`（默认 5）；`audioVizColors` 为 2–5 个颜色（默认 `["#ED7E96","#C3A6F3","#70C9DC"]`）。

## 背景默认差异（CLI vs 桌面）

- CLI 省略背景字段时默认：`image: ""`（纯色底 `#1f2937`）、`blur: 0`、`fit: "cover"`、`brightness: 1`、`position: "center"`、`renderStartsAtZero: false`。
- 桌面 `DEFAULT_PROJECT_CONFIG` 省略背景字段时默认：Unsplash 背景图（联网）、`blur: 8`、`fit: "contain"`、`brightness: 1`、`position: "center"`。
- 以上差异已写入 `style list --json` 的 `notes` 与字段说明；需要桌面观感时请显式设置对应字段。

