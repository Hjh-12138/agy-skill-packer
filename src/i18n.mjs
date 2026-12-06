/**
 * Lightweight zero-dependency i18n (Chinese + English), auto-detected from locale
 * and overridable with `--lang zh|en` or `AGY_PACKER_LANG=zh|en`.
 */
export function resolveLang(flagLang) {
  const raw = (
    flagLang ||
    process.env.AGY_PACKER_LANG ||
    process.env.LC_ALL ||
    process.env.LANG ||
    Intl.DateTimeFormat().resolvedOptions().locale ||
    'en'
  ).toLowerCase();
  return raw.startsWith('zh') ? 'zh' : 'en';
}

const MESSAGES = {
  zh: {
    envHeader: '1. 环境识别',
    osNode: '系统 / Node',
    homeDir: '用户目录',
    antigravity: 'Antigravity',
    detected: '已检测到',
    notDetected: '尚未检测到（打包时将自动初始化 ~/.gemini/config/plugins）',
    agyCli: 'agy CLI',
    agyNotInPath: '未在 PATH 中（仍可在反重力 UI 面板开关插件）',
    globalDirs: '全局 Skill 目录：',
    exists: '存在',
    missing: '不存在',
    companionAgents: '已检测到的其他 AI 编程客户端：',
    noneDetected: '无',
    directScanTag: '（可能直接扫描 ~/.agents/skills）',

    scanHeader: '2. 全局 Skill 与起手上下文体检',
    looseGlobal: '全局散装 Skill',
    installedPlugins: '本地插件总数',
    enabledWord: '已开启',
    disabledWord: '已关闭',
    builtinSkills: '内置 Skills',
    activeSkillsTotal: '当前生效 Skill 总数',
    globalRules: '全局常驻 Rules',
    globalMcp: '全局 MCP 服务',
    customBaseline: '预估自定义起手上下文',
    uiConfigNote: '（已结合 config.json 真实 UI 开关状态）',
    warnBudget: '当前生效 Skill 已达 {n} 个，极可能触发反重力上下文预算截断，导致部分 Skill 静默失效！',
    tipPack: '建议把全局散装 Skill 打包进本地插件开关，大幅降低起手上下文消耗。',
    warnDuplicates: '发现 {n} 个跨目录重复 Skill（打包时自动去重）。',
    warnCollisions: '发现 {n} 个同 YAML name 冲突目录（打包时自动备份保留较完整的一份）：',
    warnWinLinks: '发现 {n} 个 Windows 链接目录——打包时默认转为本地实体目录，确保反重力稳定加载且不动原仓库。',
    infoCompanionLinks: '检测到 {n} 个伴生客户端软链接指向全局目录，打包时会自动改指到新路径。',
    warnDirectScanners: '提醒：{agents} 通常直接扫描 ~/.agents/skills；如需保留给它们使用，打包时可加 `--sync-agent {ids}`。',
    warnBrokenLinks: '检测到其他客户端存在 {n} 个断链，可运行 `agy-skill-packer repair-links` 一键修复。',
    localPluginsTitle: '本地插件列表 (~/.gemini/config/plugins)：',
    externalTag: '[外部/官方]',
    uiTag: '(UI)',

    planHeader: '3. 打包方案预览',
    nothingToPack: '无需打包！没有匹配到全局散装 Skill 或待绑定的 MCP。',
    defaultOn: '默认: 开启',
    defaultOff: '默认: 关闭',
    kindMerge: '合并',
    kindNew: '新建',
    planSummary: '汇总：{skills} 个 Skill -> {plugins} 个插件（外链模式: {linkMode}）',
    collisionsBackup: '将安全备份的冲突目录',
    linksToRepair: '将自动修复的伴生链接',
    syncAgentsPlan: '将额外同步软链的客户端',
    mcpsToBundle: '将迁入插件的全局 MCP',
    warnMarketplaceAvoided: '已自动避让同名外部/官方插件：{items}',

    doneHeader: '4. 打包完成与调用指南',
    runId: '执行编号',
    skillsPacked: '已打包 Skill',
    mcpsBundled: '已绑定 MCP',
    linksRepaired: '已修复跨客户端链接',
    linksSynced: '已同步伴生客户端链接',
    verification: '校验结果',
    verifPassed: '通过（0 问题）',
    verifFailed: '失败（{n} 个问题）',
    rollbackManifest: '回滚清单',
    howToUseTitle: '如何在 Antigravity 中开关与调用：',
    howToStep1: '1. 重启 Antigravity（或新开一个会话窗口）。',
    howToStep2: '2. 在左侧栏打开 Customizations -> Installed。',
    howToStep3: '3. 按需一键点击各套件插件的 Enable / Disable。',
    howToStep4Cli: '4. 也可以用 CLI：`agy plugin enable <名称>` / `agy plugin disable <名称>`。',
    howToRollback: '* 如需撤销本次迁移，执行：',

    dryRunDone: '[dry-run] 预览结束，未修改任何文件。去掉 --dry-run 即可实际执行。',
    cancelled: '已取消，未修改任何文件。',
    promptEnable: '\n默认开启哪些插件（逗号分隔，填 none 全部关闭）[{def}]：',
    promptRename: '需要给某个插件改名吗？格式 `旧名=新名`（逗号分隔，直接回车跳过）：',
    promptMcp: '是否顺便把全局 MCP 迁入插件？格式 `服务名=插件名`（逗号分隔，直接回车跳过）：',
    promptConfirm: '\n确认按以上方案执行打包？(y/N)：',
    detectedMcps: '\n检测到全局 MCP 服务：{list}',
  },

  en: {
    envHeader: '1. Environment Detection',
    osNode: 'OS / Node',
    homeDir: 'Home Dir',
    antigravity: 'Antigravity',
    detected: 'Detected',
    notDetected: 'Not detected yet (will initialize ~/.gemini/config/plugins)',
    agyCli: 'agy CLI',
    agyNotInPath: 'Not in PATH (UI toggle in Antigravity still works)',
    globalDirs: 'Global Skill Directories:',
    exists: 'exists',
    missing: 'missing',
    companionAgents: 'Detected Companion AI Coding Agents:',
    noneDetected: 'None detected',
    directScanTag: '(may read ~/.agents/skills directly)',

    scanHeader: '2. Global Skill & Context Audit',
    looseGlobal: 'Loose Global Skills',
    installedPlugins: 'Installed Plugins',
    enabledWord: 'enabled',
    disabledWord: 'disabled',
    builtinSkills: 'Built-in Skills',
    activeSkillsTotal: 'Total Active Skills',
    globalRules: 'Global Always-On Rules',
    globalMcp: 'Global MCP Servers',
    customBaseline: 'Est. Custom Context Cost',
    uiConfigNote: '(reflecting real UI states from config.json)',
    warnBudget: '{n} active skills likely exceeds Antigravity\'s context budget and may truncate skills silently!',
    tipPack: 'Pack loose global skills into toggleable local plugins to reduce baseline prompt tokens.',
    warnDuplicates: '{n} skill(s) appear in multiple global directories (will be deduplicated).',
    warnCollisions: '{n} duplicate folder(s) share the same SKILL.md name (will be backed up safely):',
    warnWinLinks: '{n} linked skill(s) on Windows — copied as real plugin dirs by default so Antigravity always loads them (source repos untouched).',
    infoCompanionLinks: '{n} symlink/junction(s) in companion agents point into global skills and will be auto-repointed.',
    warnDirectScanners: 'Note: {agents} may scan ~/.agents/skills directly. Pass `--sync-agent {ids}` if you want packed skills mirrored there.',
    warnBrokenLinks: '{n} broken link(s) detected in companion agents. Run `agy-skill-packer repair-links` to fix.',
    localPluginsTitle: 'Local Plugins (~/.gemini/config/plugins):',
    externalTag: '[external]',
    uiTag: '(UI)',

    planHeader: '3. Proposed Plugin Pack Plan',
    nothingToPack: 'Nothing to pack! No loose global skills or MCP servers matched.',
    defaultOn: 'default: ON ',
    defaultOff: 'default: OFF',
    kindMerge: 'merge',
    kindNew: 'new  ',
    planSummary: 'Summary: {skills} skill(s) -> {plugins} plugin(s) (link mode: {linkMode})',
    collisionsBackup: 'Collisions to back up safely',
    linksToRepair: 'Companion links to repoint',
    syncAgentsPlan: 'Agents to mirror links into',
    mcpsToBundle: 'Global MCPs to bundle',
    warnMarketplaceAvoided: 'Avoided collision with external/marketplace plugin(s): {items}',

    doneHeader: '4. Done & How to Toggle',
    runId: 'Run ID',
    skillsPacked: 'Skills Packed',
    mcpsBundled: 'MCPs Bundled',
    linksRepaired: 'Links Repointed',
    linksSynced: 'Links Synced',
    verification: 'Verification',
    verifPassed: 'PASSED (0 issues)',
    verifFailed: 'FAILED ({n} issues)',
    rollbackManifest: 'Rollback Manifest',
    howToUseTitle: 'How to toggle & invoke in Antigravity:',
    howToStep1: '1. Restart Antigravity (or open a fresh conversation).',
    howToStep2: '2. Open Left Sidebar -> Customizations -> Installed.',
    howToStep3: '3. Toggle any suite plugin Enable / Disable on demand.',
    howToStep4Cli: '4. Or via CLI: `agy plugin enable <name>` / `agy plugin disable <name>`.',
    howToRollback: '* Need to undo? Run:',

    dryRunDone: '[dry-run] No files were modified. Re-run without --dry-run to apply.',
    cancelled: 'Cancelled. No files were modified.',
    promptEnable: '\nPlugins enabled by default (comma-separated, "none" for all OFF) [{def}]: ',
    promptRename: 'Rename any proposed plugin? Format `old=new` (comma-separated, Enter to skip): ',
    promptMcp: 'Bundle any global MCP into a plugin? Format `server=plugin` (comma-separated, Enter to skip): ',
    promptConfirm: '\nProceed with packing? (y/N): ',
    detectedMcps: '\nDetected global MCP server(s): {list}',
  },
};

export function createTranslator(lang) {
  const dict = MESSAGES[lang] || MESSAGES.en;
  return (key, vars = {}) => {
    let str = dict[key] ?? MESSAGES.en[key] ?? key;
    for (const [k, v] of Object.entries(vars)) {
      str = str.replaceAll(`{${k}}`, String(v));
    }
    return str;
  };
}
