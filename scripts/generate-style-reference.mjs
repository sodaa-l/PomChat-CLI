// Generate docs/STYLE_REFERENCE.md from the style catalog + built-in presets.
// Run after `npm run build`: node scripts/generate-style-reference.mjs (npm run docs:style)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'bin', 'pomchat.mjs');
const outFile = path.join(root, 'docs', 'STYLE_REFERENCE.md');

const runCliJson = (args) => {
  const result = spawnSync(process.execPath, [cli, ...args, '--json'], { cwd: root, encoding: 'utf8', timeout: 60000 });
  if (result.status !== 0) {
    throw new Error(`pomchat ${args.join(' ')} failed (${result.status}):\n${result.stdout}\n${result.stderr}`);
  }
  return JSON.parse(result.stdout);
};

const catalog = runCliJson(['style', 'list']);
const presetList = runCliJson(['style', 'preset', 'list']);

const escapeCell = (value) => String(value ?? '')
  .replace(/\r?\n/g, ' ')
  .replace(/\|/g, '\\|');

const formatDefault = (field) => {
  if (field.default === null || field.default === undefined) {
    return field.defaultNote ? `（${escapeCell(field.defaultNote)}）` : '—';
  }
  const value = JSON.stringify(field.default);
  return field.defaultNote ? `\`${value}\`（${escapeCell(field.defaultNote)}）` : `\`${value}\``;
};

const formatConstraints = (field) => {
  const parts = [];
  if (field.type === 'enum') parts.push(`enum: ${field.enum.map((value) => `\`${value}\``).join(' / ')}`);
  else if (field.type === 'color') parts.push('CSS 颜色（hex / rgb()/rgba()/hsl()/hsla() / 35 个小写命名色）');
  else if (field.type === 'colorArray') {
    parts.push(`CSS 颜色数组，${field.minItems ?? 0}–${field.maxItems ?? '∞'} 个`);
  } else {
    parts.push(`\`${field.type}\``);
    if (field.exclusiveMin !== undefined) parts.push(`> ${field.exclusiveMin}`);
    if (field.min !== undefined) parts.push(`≥ ${field.min}`);
    if (field.max !== undefined) parts.push(`≤ ${field.max}`);
  }
  return parts.join('；');
};

const lines = [];
lines.push('# PomChat CLI 样式参考（`docs/STYLE_REFERENCE.md`）');
lines.push('');
lines.push('> 本文件由 `npm run docs:style`（`scripts/generate-style-reference.mjs`）从 `src/schema/style-catalog.ts` 生成的 `pomchat style list --json` 与内置预设生成，请勿手工修改；字段/默认值/范围变更后重新生成。');
lines.push(`> 目录版本：\`${catalog.catalogVersion}\`；样式字段 ${catalog.fieldCount} 项 + Markdown 语法 ${catalog.markdownCount} 条。`);
lines.push('');
lines.push('## 快速工作流');
lines.push('');
lines.push('```bash');
lines.push('# 1) 查看全部可调项（字段/默认/范围/说明/是否影响渲染）');
lines.push('node bin/pomchat.mjs style list --json');
lines.push('node bin/pomchat.mjs style list --domain style --json');
lines.push('node bin/pomchat.mjs style list --domain markdown --json');
lines.push('');
lines.push('# 2) 查看当前工程的显式值/默认值/生效值');
lines.push('node bin/pomchat.mjs style list my-video/project.pomchat --json');
lines.push('node bin/pomchat.mjs style get my-video/project.pomchat speakers.A.style.bgColor --effective --json');
lines.push('');
lines.push('# 3) 安全逐项修改（写前按 validate 规则校验；失败不写；原子替换）');
lines.push('node bin/pomchat.mjs style set my-video/project.pomchat speakers.A.style.bgColor "#e11d48" --json');
lines.push('node bin/pomchat.mjs style set my-video/project.pomchat chatLayout.bubbleScale 1.25 --dry-run --json');
lines.push('node bin/pomchat.mjs style set-batch my-video/project.pomchat --json-patch \'{"speakers.A.style.bgColor":"#e11d48","chatLayout.bubbleScale":1.25}\' --json');
lines.push('node bin/pomchat.mjs style reset my-video/project.pomchat speakers.A.style.bgColor --json');
lines.push('');
lines.push('# 4) 预设：发现 → 查看 → 应用（写入展开后的具体样式值）');
lines.push('node bin/pomchat.mjs style preset list --json');
lines.push('node bin/pomchat.mjs style preset show dark-glass --json');
lines.push('node bin/pomchat.mjs style preset apply my-video/project.pomchat dark-glass --speaker A --with-layout --json');
lines.push('node bin/pomchat.mjs style preset apply my-video/project.pomchat top-annotation --annotation --json');
lines.push('');
lines.push('# 5) 校验 + 抽帧确认');
lines.push('node bin/pomchat.mjs validate my-video/project.pomchat --json');
lines.push('node bin/pomchat.mjs still my-video/project.pomchat -o .tmp/check.png --frame 30 --json');
lines.push('');
lines.push('# 6) 气泡长图（ui.bubbleSnapshot* 样式；可用 style set/get 读写或在 snapshot 命令行覆盖）');
lines.push('node bin/pomchat.mjs style list my-video/project.pomchat --domain snapshot --json');
lines.push('node bin/pomchat.mjs style set my-video/project.pomchat ui.bubbleSnapshotBackgroundMode transparent --json');
lines.push('node bin/pomchat.mjs snapshot my-video/project.pomchat -o .tmp/snapshot.png --json');
lines.push('```');
lines.push('');
lines.push(catalog.notes.map((note) => `- ${note}`).join('\n'));
lines.push('');
lines.push('## 通用约定');
lines.push('');
lines.push('- 路径语法：点号 + 可选 `[i]`，如 `speakers.A.style.bgColor`、`background.slides[0].audioVizBars`、`fontPresets.jetbrains.family`。');
lines.push('- 值解析：字符串字段（`string`/`enum`/`color`）允许裸值（`#ff0000`、`dark`、`"Segoe UI", sans-serif`）；数字/布尔/数组使用 JSON 字面量（如 `1.25`、`true`、`[\"#111111\",\"#222222\"]`）。负数可直接写（如 `-30`）。');
lines.push('- `style set` / `set-batch` 只允许修改已存在的父对象：不会凭空创建 speaker、slide 或 fontPreset；会保留未知字段、缩进/换行/末尾换行/BOM（读取工程/预设时先剥离前导 UTF-8 BOM 再解析，写回时保留原 BOM；`validate`/`info`/`style`/`still`/`render` 均可读 BOM 工程）；写前用与 `validate` 相同的规则校验，任一字段失败则整批不写。');
lines.push('- 退出码：0 成功；1 路径/字段校验/文件错误；2 用法错误（`CLI_USAGE`）；`--json` 始终输出单个 JSON 对象。未知路径错误为 `STYLE_UNKNOWN_FIELD`（`error.didYouMean` 给出建议），父对象不存在/路径非法为 `STYLE_INVALID_PATH`，无效值为 `PROJECT_INVALID_TYPE` / `PROJECT_INVALID_VALUE` / `PROJECT_INVALID_RANGE`。');
lines.push('- `validate` 对已知样式命名空间中的未知键给 warning `PROJECT_UNKNOWN_STYLE_FIELD`（带 didYouMean），不会升级为 error（仍保持 `additionalProperties: true`）；顶层未知字段不告警。');
lines.push('- 无效果/限作用域字段仍可写入，但 `validate` / `style set` 会给出 `PROJECT_STYLE_FIELD_NO_EFFECT`、`PROJECT_STYLE_FIELD_LIMITED_SCOPE` 等 warning；设置前请核对 `affectsRender` 与 `scopeNotes`。`PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS` 仅在 `validate` 对工程中已有的正整数（疑似毫秒）值发出（同时报范围 error）；`style set ... 40` 直接返回 `PROJECT_INVALID_VALUE` 且不写文件。`speakers.<id>.style.margin` 的普通说话人 no-op 提示仅在 `style set` 输出；`slides[].fit/position` 的 `validate` 告警仅针对非 overlay 的 image/缺省图层（`style set` 对所有图层提示），以避免上游示例/QA 样例噪声。`style list/get/set` 只展开工程中实际存在的 speakers：隐式 `ANNOTATION` 需先 `style preset apply ... --annotation` 或写入 speaker 后才能按路径查看/修改。');
lines.push('- 字体预设引用：`@font-face` family 名必须与样式引用一致，写作 `"<family>", sans-serif`（`withCjkFontFallback` 会自动追加中文回退）；`family` 缺失时会自动派生 `PomChat_Font_<id>` 并由 validate 给 `PROJECT_FONT_FAMILY_MISSING` warning（本地字体文件也缺失时只报 `PROJECT_MISSING_ASSET`）。');
lines.push('- 桌面 `.pomchat` 保存时会剥离 `ui`（含 `ui.presets`/`ui.annotationPresets`/`ui.fontPresets`）；CLI 渲染只读取 `speakers.*.style` 等已展开的值。`ui.presets` / `ui.annotationPresets` 仅用于预设导入/保存/应用，`ui.themeColor` 等 UI-only 字段不影响视频渲染（validate 给 `PROJECT_UI_ONLY_FIELD` warning）。');
lines.push('- **能力范围与剩余限制**：气泡长图已支持：`pomchat snapshot <project> -o <out.png>` 使用 `ui.bubbleSnapshot*`（下方 snapshot 域 10 个字段，只影响长图、不影响 `render`/`still`；可用 `style list/get/set/set-batch/reset` 读写或在 `snapshot` 命令行覆盖）。ASS 样式映射/导出已支持：`pomchat import-subs` / `from-subs --ass-styles` 与 `pomchat export-ass`（`assPath`/`subtitleFormat` 仍只是元数据，不改变本样式目录字段）。仍不在样式命令范围：桌面编辑/预览 UI 交互、`still --transparent`（透明静帧请用 `snapshot --background-mode transparent` 或 `render -o *.mov|*.webm`）。');
lines.push('');

lines.push('## 注释默认值（`annotationDefaults`）');
lines.push('');
lines.push('显式定义 `type: "annotation"` 的说话人（例如 `speakers.ANNOTATION`）在 `loadProject` 中合并注释默认样式，而不是普通气泡默认样式：');
lines.push('');
lines.push('```json');
lines.push(JSON.stringify({
  speaker: {
    name: catalog.annotationDefaults.speaker.name,
    side: catalog.annotationDefaults.speaker.side,
    type: catalog.annotationDefaults.speaker.type,
    style: catalog.annotationDefaults.style,
  },
}, null, 2));
lines.push('```');
lines.push('');
lines.push('普通说话人默认样式为上游 `DEFAULT_BUBBLE_STYLE`（`bgColor #2563eb`、`fontSize 30`、`paddingX 20`、`radius 28` 等）；全局布局默认见 `chatLayout` 表。');
lines.push('');

lines.push('## 内置预设');
lines.push('');
lines.push('| 预设 | scope | 说明 | 建议 layout（`--with-layout` 才应用） |');
lines.push('| --- | --- | --- | --- |');
for (const preset of presetList.presets) {
  const layoutText = Object.keys(preset.layout || {}).length
    ? `\`${JSON.stringify(preset.layout)}\``
    : '（无）';
  lines.push(`| \`${escapeCell(preset.name)}\` | ${preset.scope} | ${escapeCell(preset.description)} | ${layoutText} |`);
}
lines.push('');
lines.push('- `style preset apply <project> <name> (--speaker <id> | --annotation)` 会把预设样式与上下文默认值合并后的**具体键值**写入 `speakers.<id>.style`，并写 `preset: "<name>"`、`lockPreset: true`（`--no-lock` 可关闭）；`--annotation` 会创建/更新 `speakers.ANNOTATION`。');
lines.push('- `--with-layout` 才会把预设建议的 `chatLayout` 键值合并进工程；不传则布局不变。');
lines.push('- `style preset list [<project>]` 不带工程列 6 个内置预设；带 `<project>` 时追加工程 `ui.presets`/`ui.annotationPresets` 中的项目预设（`source:"project"`）。**`style preset show <name>` 只解析内置预设**（无工程参数，传 `<project>` 视为用法错误退出 2）；查看项目预设请用 `style preset list <project>`，应用用 `style preset apply`（项目同名预设优先于内置）。');
lines.push('- `style preset save <project> <name> (--speaker <id> | --annotation)` 写入 `ui.presets` / `ui.annotationPresets`（样式与目录对齐，含 `bubbleShadow/textShadow/nameFontWeight/nameFontFamily` 等默认键）；`export` 输出桌面格式 `{ "speakers": {...}, "annotations": {...} }`（还包含被说话人引用 `preset` 的内置预设，合并上下文默认后展开）；`import` 兼容该导出格式、`ui.presets`/`ui.annotationPresets`、顶层 `annotations`、以及工程 `speakers`/扁平预设 map，重名自动追加 ` (2)`。');
lines.push('- `top-annotation` 的 scope 为 `annotation`，不能应用到普通说话人（`STYLE_PRESET_SCOPE`，退出 1，文件不变）。');
lines.push('');

lines.push('## 气泡内联样式（Markdown 语法）');
lines.push('');
lines.push('以下语法全部写在 `content[].text` 中（渲染器与上游 `SharedChatBubbles.tsx` 一致）：');
lines.push('');
lines.push('| 语法 | 说明 | 示例 |');
lines.push('| --- | --- | --- |');
for (const entry of catalog.domains.markdown.syntax) {
  lines.push(`| \`${escapeCell(entry.syntax)}\` | ${escapeCell(entry.description)} | \`${escapeCell(entry.example)}\` |`);
}
lines.push('');
for (const note of catalog.domains.markdown.notes) lines.push(`- ${note}`);
lines.push('');

const domainOrder = ['speaker', 'style', 'layout', 'background', 'slide', 'font', 'snapshot'];
for (const domain of domainOrder) {
  const info = catalog.domains[domain];
  lines.push(`## ${info.label}`);
  lines.push('');
  lines.push('| 路径模板 | 类型/范围 | 默认值 | 影响渲染 | 作用域/备注 | 说明 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const field of info.fields) {
    const scope = [];
    if (field.scopeNotes) scope.push(field.scopeNotes);
    if (field.deprecated) scope.push('**deprecated**');
    lines.push([
      `\`${escapeCell(field.path)}\``,
      escapeCell(formatConstraints(field)),
      escapeCell(formatDefault(field)),
      field.affectsRender ? '是' : '否',
      escapeCell(scope.join('；') || '—'),
      escapeCell(field.description),
    ].join(' | ').replace(/^/, '| ').replace(/$/, ' |'));
  }
  lines.push('');
}

lines.push('## 常见配方');
lines.push('');
lines.push('```bash');
lines.push('# 深色玻璃气泡 + 顶部渐隐布局（再抽帧确认）');
lines.push('node bin/pomchat.mjs style preset apply my-video/project.pomchat dark-glass --speaker A --with-layout --json');
lines.push('node bin/pomchat.mjs style set my-video/project.pomchat speakers.B.style.bgColor "#0f172a" --json');
lines.push('');
lines.push('# 顶部注释（不存在 ANNOTATION 时自动创建）');
lines.push('node bin/pomchat.mjs style preset apply my-video/project.pomchat top-annotation --annotation --json');
lines.push('node bin/pomchat.mjs style set my-video/project.pomchat speakers.ANNOTATION.style.annotationPosition top --json');
lines.push('node bin/pomchat.mjs style set my-video/project.pomchat speakers.ANNOTATION.style.maxWidth 720 --json');
lines.push('');
lines.push('# 多轨布局：B 放第 2 轨、轨道数 2');
lines.push('node bin/pomchat.mjs style set-batch my-video/project.pomchat --json-patch \'{"chatLayout":{"independentTracksEnabled":true,"trackCount":2},"speakers.B.style.trackIndex":2}\' --json');
lines.push('');
lines.push('# 紧凑模式 + 小间距（风格预设也内置 minimal-mono）');
lines.push('node bin/pomchat.mjs style set-batch my-video/project.pomchat --json-patch \'{"chatLayout":{"compactMode":true,"compactSpacing":8}}\' --json');
lines.push('');
lines.push('# 背景视频从 0 秒开始播放（false 时按 exportRange.start 偏移）');
lines.push('node bin/pomchat.mjs style set my-video/project.pomchat background.renderStartsAtZero true --json');
lines.push('');
lines.push('# 字体预设引用：先定义文件/派生 family，再在样式里写 "PomChat_Font_xxx", sans-serif');
lines.push('node bin/pomchat.mjs style set my-video/project.pomchat fontPresets.jetbrains.family PomChat_Font_JetBrainsMono --json');
lines.push('node bin/pomchat.mjs style set my-video/project.pomchat speakers.A.style.fontFamily \'"PomChat_Font_JetBrainsMono", sans-serif\' --json');
lines.push('node bin/pomchat.mjs style set my-video/project.pomchat speakers.A.style.nameFontFamily \'"PomChat_Font_JetBrainsMono", sans-serif\' --json');
lines.push('```');
lines.push('');
lines.push('## 音频可视化单位陷阱');
lines.push('');
lines.push('- `background.slides[i].audioVizSmoothing` 在 JSON 中单位是**秒**（范围 `0–0.18`，默认 `0.04`）；桌面 UI 以毫秒显示/输入（`0–180ms`）。不要把 `40` 直接写进 JSON（validate 会报范围错误并给出 `PROJECT_AUDIO_VIZ_SMOOTHING_SUSPECTED_MS` 提示）。');
lines.push('- `audioVizBars` 为整数 `8–96`（默认 48）；`audioVizGain` `0.5–12`（默认 5）；`audioVizColors` 为 2–5 个颜色（默认 `["#ED7E96","#C3A6F3","#70C9DC"]`）。');
lines.push('');
lines.push('## 背景默认差异（CLI vs 桌面）');
lines.push('');
lines.push('- CLI 省略背景字段时默认：`image: ""`（纯色底 `#1f2937`）、`blur: 0`、`fit: "cover"`、`brightness: 1`、`position: "center"`、`renderStartsAtZero: false`。');
lines.push('- 桌面 `DEFAULT_PROJECT_CONFIG` 省略背景字段时默认：Unsplash 背景图（联网）、`blur: 8`、`fit: "contain"`、`brightness: 1`、`position: "center"`。');
lines.push('- 以上差异已写入 `style list --json` 的 `notes` 与字段说明；需要桌面观感时请显式设置对应字段。');
lines.push('');

fs.writeFileSync(outFile, `${lines.join('\n')}\n`, 'utf8');
process.stdout.write(`Wrote ${path.relative(root, outFile)} (${lines.length} lines, ${catalog.fieldCount} fields, ${presetList.presets.length} presets)\n`);
