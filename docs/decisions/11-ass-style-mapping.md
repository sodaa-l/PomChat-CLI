# 11 ASS 样式映射与 export-ass

- 状态：已采纳（第二阶段样式/ASS 闭环）
- 日期：2026-12-25
- 相关：决策 04（工程 JSON）、07（CLI/Schema 契约）、09（字幕导入）、10（样式目录与 `style` 命令）、
  `src/cli/ass-styles.ts`、`src/cli/ass-export.ts`、`src/cli/subtitles.ts`、`src/cli/subtitle-commands.ts`、`src/cli/index.ts`
- 上游来源：`AlanWanco/PomChat` commit `6c0fe5e0bf851916520bb36eb3742564678f2af3`（MIT）的
  `src/components/AssImportModal.tsx`（`parseAssColor` / `getImportedSpeakerStyle` / 注释判定）与
  `src/assExport.ts`（`buildAssContent` 及其全部辅助函数）。移植说明已同步写入 [`NOTICE.md`](../../NOTICE.md)。

## 背景

此前 `import-subs` / `from-subs` 只把字幕文本/时间/说话人写入 `content[]`/`speakers`，不读取 ASS 的
`[V4+ Styles]`；`pomchat` 也没有把工程样式导出回 ASS 的能力（桌面版两者都有）。本决策补齐 ASS 样式闭环：
`--ass-styles` 导入映射 + `pomchat export-ass` 反向导出。**零新增依赖**，不安装 `ass-compiler`；不修改
`style-catalog.ts`/`validate.ts`/`project-schema.ts`/`src/remotion/**`。解析与映射逐条对齐上游源码，不自行
发明字段。

## A. `--ass-styles`（import-subs / from-subs）

```text
pomchat import-subs <project.pomchat> <subtitle.ass> --ass-styles [--replace] ... [--json]
pomchat from-subs <subtitle.ass> --ass-styles [-o <target>] [--audio <path>] ... [--json]
```

- **仅 `.ass`**：与 `.srt`/`.lrc` 同用 → `CLI_USAGE`（退出 2，消息 `--ass-styles is only valid for .ass subtitles`）。
- **不带 `--ass-styles`**：行为与 JSON 输出完全不变（不写 speaker.style、不输出 `stylesMapped`/`styleMappings`/
  `assStylesParsed`；`注释` 说话人仍按决策 09 的普通规则分配 id）。
- **解析**：解析 `[V4+ Styles]` 和旧版 `[V4 Styles]` 的 `Format:` / `Style:`（按列名索引，缺省用标准 V4+
  23 列；V4 的 `TertiaryColour` 作为 `OutlineColour` 回退）。读取 `Fontname/Fontsize/PrimaryColour/
  SecondaryColour/OutlineColour/BackColour/Bold/Italic/Underline/StrikeOut/ScaleX/ScaleY/Spacing/Angle/
  BorderStyle/Outline/Shadow/Alignment/MarginL/MarginR/MarginV/Encoding`。
- **无样式表**：ASS 文件没有 `[V4+ Styles]`/`[V4 Styles]` 的任何 `Style:` 行 → `SUBS_NO_STYLES`（退出 1，
  不写工程/不复制音频）。`import-subs` 在读取工程并做 `--replace` 检查之后、写文件之前校验；`from-subs` 在
  解析字幕之后、目标/音频操作之前校验（无副作用）。

### 映射表（逐字段对齐上游 `AssImportModal.tsx` `getImportedSpeakerStyle`）

颜色解析 `parseAssColor` 与上游完全一致：`&H[AABBGGRR]` / `&HAABBGGRR` / 十进制整数；**ASS 字节序是
BBGGRR**，**alpha 00=不透明、FF=透明** → `opacity = round(clamp(1 - alpha/255, 0, 1), 2)`；有效颜色输出大写
`#RRGGBB`，缺省/回退字面量保持上游小写。

| speaker.style 字段 | 来源（ASS Style） | 缺省/回退 |
| --- | --- | --- |
| `bgColor` | `OutlineColour.hex` | 普通 `#2563eb`，注释 `#111827` |
| `textColor` | `PrimaryColour.hex` | `#ffffff` |
| `nameColor` | `PrimaryColour.hex` | `#ffffff` |
| `avatarBorderColor` | `OutlineColour.hex` | `#ffffff` |
| `nameStrokeColor` | `OutlineColour.hex` | `#000000` |
| `nameStrokeWidth` | `Outline` 四舍五入取整（仅 >0） | `0` |
| `borderColor` | `BackColour.hex` | `#ffffff` |
| `borderOpacity` | `BackColour.opacity` | `1` |
| `opacity` | `OutlineColour.opacity`（alpha 反转） | `0.9` |
| `borderWidth` | `Outline` 四舍五入取整（仅 >0） | `0` |
| `fontFamily` | `Fontname.trim()` | 不写该键（组合默认 `system-ui`） |

- 上游 `AssImportModal` **不映射** `Fontsize`/`Bold`/`Shadow`/`Alignment`/`Margins` 到 `speaker.style`；这些列
  仍被解析保存于样式定义中，但 `--ass-styles` 不写入 `fontSize/fontWeight/shadowSize/annotationPosition/
  margin/paddingY/side`（已有值保留；新说话人用组合默认值）。因此 ASS→project→ASS 往返只保证上表字段、
  文本与时间；字号/粗体/阴影/对齐/边距属于已知差异（文档与限制）。
- **尾部未见字体等缺失颜色**：`parseAssColor` 返回 null 时按上表 fallback；普通样式 `opacity` fallback 0.9；
  注释样式（见下）`bgColor` fallback `#111827`。

### 注释判定

- 选中样式名或说话人标签包含 `注释`（子串匹配，如 `注释`、`注释2`）→ 该说话人按 annotation 处理：
  - 新建：`type: "annotation"`、`side: "center"`、`showAvatar: false`，id 优先 `ANNOTATION`（若已占用则
    `ANNOTATION_2`、`ANNOTATION_3`…）。
  - 复用已有说话人：只把 `type` 设为 `annotation` 并覆盖映射字段，保留 `name/avatar/side/showAvatar` 及其他
    style 键；已在工程里 `type: "annotation"` 的说话人也按注释回退（`#111827`）。
  - 注释样式名含 `注释` 时，即使 Dialogue 的 Name 非空也归为注释（上游 `AssImportModal` 对 Style 名同样判定）。

### 样式选择、合并与覆盖

- 一个说话人在字幕中可能使用多个 ASS 样式：按该说话人所有字幕条数统计，取出现次数最多的样式；并列取
  首次出现者；发出的 warning：`SUBS_MULTIPLE_ASS_STYLES`（`path: "speakers.<id>"`，消息列出所用样式）。
- Dialogue 引用的样式名在样式表中不存在：warning `SUBS_UNKNOWN_ASS_STYLE`（`path: "speakers.<id>"`），
  仍按上游 `getImportedSpeakerStyle(undefined, isAnnotation)` 写入 fallback 映射（普通 bg `#2563eb`/注释
  `#111827` 等）。
- **已有说话人**（按决策 09 的 id/name 复用规则命中）：`speaker.style = { ...existingStyle, ...mappedFields }`
  ——上表映射字段覆盖同名旧值，**其余 style 键原样保留**（例如 `borderRadius/fontSize/paddingX` 不被抹掉）。
- **新说话人**：只写映射字段（不展开 `DEFAULT_BUBBLE_STYLE` 其余键，由组合默认值兜底）；非注释新说话人
  `side` 仍按新增顺序 `left/right` 交替。已有的无关说话人完全不动。
- 仅对本次字幕引用到的说话人应用样式；样式表里未被任何 Dialogue 引用的样式不会额外创建说话人。

### JSON 摘要（仅 `--ass-styles` 时新增字段）

`import-subs` 与 `from-subs` 的结果在原有字段基础上追加：

```jsonc
{
  "stylesMapped": 3,              // 应用了样式的说话人数
  "assStylesParsed": 3,           // 解析到的 Style 定义条数
  "styleMappings": [              // 按说话人首次出现顺序
    { "speakerId": "Alice", "speakerName": "Alice", "styleName": "Alice", "annotation": false,
      "fields": ["bgColor","textColor","nameColor","avatarBorderColor","nameStrokeColor","nameStrokeWidth","borderColor","borderOpacity","opacity","borderWidth","fontFamily"] }
  ]
}
```

`warnings` 增加 `SUBS_MULTIPLE_ASS_STYLES` / `SUBS_UNKNOWN_ASS_STYLE`（结构化 `{code,path,message}`）；
无 `--ass-styles` 时不输出上述三个字段。人类可读摘要追加 `ASS styles: N mapped (speaker<-style ...)`。

### 与上游的已知差异（明确选择）

- **不写 `ui.presets` / `ui.annotationPresets` 的 `ASS:<StyleName>:<epoch>` 预设**：上游桌面在导入对话框里
  同时生成带时间戳的预设 key；CLI 直接把映射结果写入 `speakers.*.style`，不依赖/不生成预设集合（确定性、
  不引入 epoch 非确定输出；且桌面保存 `.pomchat` 会剥离 `ui`）。`style preset import` 仍兼容带
  `ASS:<Style>:<epoch>` 键的外部预设文件（按普通项目预设名处理）。
- 上游导入弹窗可多选 Name/Style 并生成多说话人变体；CLI 自动按字幕中的 Name/Style 关系与最频繁样式映射，
  不做交互选择。
- 上游会给新非注释说话人写 dicebear 头像 URL；CLI 不写 `avatar`（保持离线、无外部资源）。

## B. `pomchat export-ass`

```text
pomchat export-ass <project.pomchat> -o <out.ass> [--range <start-end>] [--json]
```

- 读取工程（`readProjectDocument`，支持 BOM）；`speakers` 必须对象、`content` 必须数组，否则
  `PROJECT_INVALID_TYPE`（退出 1）。不要求工程完全通过 `validate`（缺失音频/背景资源不影响文本样式导出）。
- **移植自上游 `src/assExport.ts`** 的 `buildAssContent` 全部逻辑：
  - Script Info：`Title`（`projectTitle` 以逗号/换行清洗，缺省 `PomChat Studio`）、`ScriptType: v4.00+`、
    `PlayResX/PlayResY`（`dimensions`，缺省 1920x1080）。
  - `[V4+ Styles]` 固定 23 列 `Format`；每个 speaker 生成一个 `Style:`（完全相同的样式签名共享同名；同名但
    样式不同追加 `_2`、`_3`…；样式名取 `assStyleName || assStyleNames[0] || name || speakerId`，清洗逗号/
    换行；`speakers` 为空时上游回退生成默认 `A` 样式）。
  - 样式映射（上游反向规则）：

    | ASS Style 列 | 来源（`speaker.style`，先与上游 `DEFAULT_SPEAKER_STYLE` 合并） |
    | --- | --- |
    | `Fontname` | `fontFamily` 第一个字体（去引号），缺省 `Arial` |
    | `Fontsize` | `fontSize` 四舍五入取整、最小 1（缺省 30） |
    | `PrimaryColour` / `SecondaryColour` | `textColor`（alpha 不透明） |
    | `OutlineColour` | `bgColor` + `opacity`（alpha = `round((1 - alpha×opacity)×255)`，ASS alpha 0 为不透明） |
    | `BackColour` | `borderColor` + `borderOpacity` |
    | `Bold` | `fontWeight` 为 `bold`/`semibold`/`600..900` 或数值 ≥600 → `-1`，否则 `0` |
    | `Outline` | `borderWidth` 四舍五入、最小 0 |
    | `Shadow` | `shadowSize` 四舍五入、最小 0 |
    | `Alignment` | 普通说话人按 `side`：`left`→1、`center`→2（组合对齐，不写死默认）、`right`→3；注释按 `annotationAlign`：`left`→1、`center`→2、`right`→3，且 `annotationPosition === "top"` 时 **+6**（左上 7 / 中上 8 / 右上 9） |
    | `MarginL/MarginR` | `margin` 四舍五入（缺省 14） |
    | `MarginV` | `paddingY` 四舍五入（缺省 12） |
    | `Italic/Underline/StrikeOut` | 0；`ScaleX/ScaleY=100`；`Spacing/Angle=0`；`BorderStyle=1`；`Encoding=1` |

    CSS 颜色接受 `#RGB/#RRGGBB/#RRGGBBAA`、`&HAABBGGRR`、`rgb()/rgba()`，非法回退上游默认色。
    注释说话人识别还保留上游对 `assActorName/name` 为 `注释`/`annotation` 的判定。
  - `[Events]` 固定 11 列 `Format`；按 `start,end` 排序；空文本条目跳过；`visible === false` 输出
    `Comment:`，否则 `Dialogue:`；演员名取 `assActorName || name || speakerId`（清洗逗号/换行）；工程中
    `content[].speaker` 不存在时上游回退到第一个说话人样式；时间格式 `H:MM:SS.cc`（百分秒四舍五入）；
    文本处理按上游：**Markdown 标记原样保留**（如 `**bold**` 不做转换），只把 `\r\n?` 归一为 `\n` 并把换行
    转为 `\N`（内联 ASS 覆盖 `{...}` 原样保留）。
  - 输出文件带 UTF-8 BOM（`\uFEFF`）与 CRLF 行尾（与上游一致）。
- **`--range <start-end>`**（可选）：只保留与区间重叠的 `content` 项（`end > start && start < end`），把
  `start/end` 裁剪到区间并**平移到 0**（与 `render --range` 导出的片段对齐）；`range` 写入 JSON 摘要。
  非法格式/`end <= start` → `CLI_USAGE`（退出 2）。
- **原子写**：`-o` 必填；自动创建父目录；写同目录临时文件 `.<name>.<pid>.<ts>.part<ext>` 后用
  `replaceExportOutput` 原子替换；失败清理临时文件并报 `CLI_OUTPUT_WRITE_FAILED`（退出 1）。
- **容错**：`content` 中非对象、`start/end` 非有限或 `end <= start` 的条目跳过并 warning
  `EXPORT_ASS_SKIPPED_CONTENT`（`path: "content[i]"`）。
- **JSON 摘要**：

```jsonc
{
  "ok": true, "command": "export-ass",
  "project": "D:\\...\\project.pomchat", "outputPath": "D:\\...\\out.ass",
  "title": "My Video", "dimensions": { "width": 1280, "height": 720 },
  "range": null,                         // 或 { "start": 1, "end": 2.5 }
  "styles": 3,                           // [V4+ Styles] Style 行数
  "styleNames": ["Alice", "Bob", "注释"],
  "dialogues": 6, "comments": 0, "events": 6, // Dialogue / Comment / 总事件数
  "bytes": 1551,
  "warnings": []
}
```

- 人类可读：`Exported ASS: <path>`、标题/PlayRes/样式列表、事件统计、range（如有）、字节数、警告。
- 退出码：成功 0；`-o` 缺失/空、未知选项、多位置参数、非法 `--range` → `CLI_USAGE` 2；工程不可读/非法 JSON/
  非对象 `PROJECT_NOT_FOUND`/`PROJECT_INVALID_JSON`/`PROJECT_INVALID_SHAPE`、容器类型错
  `PROJECT_INVALID_TYPE`、写失败 `CLI_OUTPUT_WRITE_FAILED` → 1。

## C. 测试与实证

- `fixtures/ass/`：`styled.ass`（`[V4+ Styles]` 三说话人 Alice/BobStyle/注释，含颜色 alpha、Outline 2/1.5/1、
  注释样式与 Name 空行）、`fallback-v4.ass`（`[V4 Styles]` 用 `TertiaryColour` + 非法颜色回退）、
  `no-styles.ass`（无样式表）。
- `scripts/test-ass.mjs`（10 项，接入 `npm test` 与 `npm run test:ass`）：V4+ 映射/alpha 反转/宽度取整/字体/
  注释说话人；无 `--ass-styles` 行为不变；已有 speaker style 浅合并覆盖与无关 speaker 保留；V4 旧格式与
  fallback；注释样式名/多学样最频繁/未知样式 warning/无样式表 `SUBS_NO_STYLES`/SRT·LRC 用 `--ass-styles`
  报 `CLI_USAGE`；`export-ass` 上游格式（BOM/CRLF/23 列/Alignment 1/3/8/颜色计算公式/Markdown 保留/
  `Comment`/空文本跳过/同名样式 `_2`）；`--range` 裁剪重定位；错误路径与原子写无 `.part` 残留；
  `export-ass → from-subs --ass-styles` 往返（颜色/透明度/边框/字体/文本/注释类型）。
- 实证（Windows x64 / Node 24.22.1）：
  - `from-subs fixtures/ass/styled.ass --ass-styles -o .tmp/ass/evidence/styled --json`：退出 0，`imported:4`、
    `speakers:["Alice","Bob","ANNOTATION"]`、`stylesMapped:3`、`assStylesParsed:3`、`warnings:[]`、`exportRange
    {start:0,end:4.8}`；`style list --json` 可见 Alice/Bob/ANNOTATION 的显式映射字段；`still --frame 105` 出图
    （1280x720 PNG）。
  - `export-ass .tmp/ass/evidence/styled/project.pomchat -o .tmp/ass/evidence/exported.ass --json`：退出 0，
    `styles:3/styleNames:["Alice","Bob","注释"]/dialogues:4/bytes:1100`，Style 行包含
    `Style: Alice,Segoe UI,30,&H00FFFFFF,&H00FFFFFF,&H00EB6325,&H80FFFFFF,...`，Markdown 标记原样保留。
  - 测试现状：`test-snapshot.mjs`（5 项）已与 `test-cli`（35）、`test-style`（22）、`test-ass`（10）一并接入
    `npm test`，合计 **72 项**（35 + 22 + 10 + 5），全部通过；`npm run qa` **41 PASS / 0 FAIL / 0 KNOWN**；
    `node scripts/qa-style-acceptance.mjs`（`npm run qa:style`）**47 PASS / 0 FAIL / 0 KNOWN**（141 字段 + snapshot 域已更新，
    约 81s）；`node scripts/qa-snapshot-acceptance.mjs`（`npm run qa:snapshot`）**11 PASS / 0 FAIL**（约 62s）。详见
    `docs/DEVELOPMENT.md` 验证记录。

## 限制（未覆盖/不保留）

- 导入不映射字号/粗体/阴影/对齐/边距（上游 AssImportModal 即如此）；不保留 ASS 特效/绘图/动画/定位/
  karaoke；仅 UTF-8、仅 `.ass`（不含 `.ssa`/`.vtt`）。
- 导出不把 Markdown 转成 ASS 覆盖标签（上游行为）；不写 `assPath`/`subtitleFormat`；不修改工程文件。
- 不生成 `ui.presets`/`ui.annotationPresets` 的 `ASS:<Style>:<epoch>` 预设；不读取它们做样式映射。
- 导出时间精度为 ASS 百分秒（10ms）；`--range` 产生的裁剪边界按百分秒四舍五入。
- 未修改 `style-catalog.ts`/`project-schema.ts`/`validate.ts`（本能力不引入新的工程字段；`--ass-styles` 写入的
  style 键均为目录既有字段）。
