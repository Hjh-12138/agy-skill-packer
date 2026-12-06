import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { createTranslator } from './i18n.mjs';
import { slugifyPluginName } from './planner.mjs';

const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;

function displayWidth(str) {
  let w = 0;
  for (const ch of String(str)) {
    const code = ch.codePointAt(0);
    w +=
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
        ? 2
        : 1;
  }
  return w;
}

function padDisplay(str, targetWidth) {
  const gap = Math.max(0, targetWidth - displayWidth(str));
  return String(str) + ' '.repeat(gap);
}

export const c = {
  bold: (s) => (useColor ? `\x1b[1m${s}\x1b[0m` : s),
  dim: (s) => (useColor ? `\x1b[2m${s}\x1b[0m` : s),
  green: (s) => (useColor ? `\x1b[32m${s}\x1b[0m` : s),
  yellow: (s) => (useColor ? `\x1b[33m${s}\x1b[0m` : s),
  red: (s) => (useColor ? `\x1b[31m${s}\x1b[0m` : s),
  cyan: (s) => (useColor ? `\x1b[36m${s}\x1b[0m` : s),
};

export function printHeader(title) {
  console.log('');
  console.log(c.bold(c.cyan(`=== ${title} ===`)));
}

export function printEnvReport(env, lang = 'en') {
  const t = createTranslator(lang);
  printHeader(t('envHeader'));
  console.log(`  ${padDisplay(t('osNode'), 16)}: ${env.platform} / ${env.nodeVersion}`);
  console.log(`  ${padDisplay(t('homeDir'), 16)}: ${env.homeDir}`);
  console.log(
    `  ${padDisplay(t('antigravity'), 16)}: ${env.antigravityDetected ? c.green(t('detected')) : c.yellow(t('notDetected'))}`
  );
  console.log(
    `  ${padDisplay(t('agyCli'), 16)}: ${env.agyCli.available ? c.green(env.agyCli.path) : c.dim(t('agyNotInPath'))}`
  );

  console.log('');
  console.log(`  ${t('globalDirs')}`);
  for (const d of env.globalSkillDirs) {
    const status = d.exists ? c.green(t('exists')) : c.dim(t('missing'));
    console.log(`    - ${d.label.padEnd(28)} [${status}] ${c.dim(d.path)}`);
  }

  const activeCompanions = env.companionAgents.filter((a) => a.exists);
  console.log('');
  console.log(`  ${t('companionAgents')}`);
  if (activeCompanions.length === 0) {
    console.log(`    ${c.dim(t('noneDetected'))}`);
  } else {
    for (const a of activeCompanions) {
      const note = a.directAgentsScanner ? c.dim(` ${t('directScanTag')}`) : '';
      console.log(`    - ${a.name.padEnd(14)} ${c.dim(a.skillsDir)}${note}`);
    }
  }
}

export function printScanReport(scan, lang = 'en') {
  const t = createTranslator(lang);
  printHeader(t('scanHeader'));
  const s = scan.summary;
  const uiNote = scan.uiConfigReadable ? ` ${c.dim(t('uiConfigNote'))}` : '';

  console.log(`  ${padDisplay(t('looseGlobal'), 24)}: ${s.looseGlobalCount > 0 ? c.yellow(String(s.looseGlobalCount)) : c.green('0')} (~${s.estimatedGlobalSkillTokens.toLocaleString()} tok)`);
  console.log(`  ${padDisplay(t('installedPlugins'), 24)}: ${s.pluginCount} (${s.enabledPluginCount} ${t('enabledWord')}, ${s.pluginCount - s.enabledPluginCount} ${t('disabledWord')})${uiNote}`);
  console.log(`  ${padDisplay(t('builtinSkills'), 24)}: ${scan.builtinSkillCount}`);
  console.log(`  ${padDisplay(t('activeSkillsTotal'), 24)}: ${s.totalActiveSkills}`);
  console.log(
    `  ${padDisplay(t('globalRules'), 24)}: ${scan.globalRules.files.length} file(s) (~${s.estimatedGlobalRulesTokens.toLocaleString()} tok)`
  );

  const mcpSummary = scan.globalMcpServers
    .map((m) => (m.cachedToolCount > 0 ? `${m.name} (${m.cachedToolCount} tools, lazy ~${m.estimatedLazyTokens} tok)` : m.name))
    .join(', ');
  console.log(`  ${padDisplay(t('globalMcp'), 24)}: ${s.globalMcpCount}${mcpSummary ? ` [${mcpSummary}]` : ''}`);
  console.log(
    `  ${padDisplay(t('customBaseline'), 24)}: ${c.bold(`~${s.estimatedCustomBaselineTokens.toLocaleString()} tokens/chat`)} ${c.dim(`(skills ${s.estimatedTotalSkillTokens} + rules ${s.estimatedGlobalRulesTokens} + mcp ${s.estimatedActiveMcpTokens})`)}`
  );

  if (s.totalActiveSkills >= 100) {
    console.log(`  ${c.red('!')} ${t('warnBudget', { n: s.totalActiveSkills })}`);
  } else if (s.looseGlobalCount > 20) {
    console.log(`  ${c.yellow('!')} ${t('tipPack')}`);
  }

  if (scan.crossDirDuplicates.length > 0) {
    console.log(`  ${c.yellow('!')} ${t('warnDuplicates', { n: scan.crossDirDuplicates.length })}`);
  }
  if (scan.nameCollisions.length > 0) {
    console.log(`  ${c.yellow('!')} ${t('warnCollisions', { n: scan.nameCollisions.length })}`);
    for (const col of scan.nameCollisions) {
      console.log(`      - ${col.duplicate.folderName} <-> ${col.primary.folderName} (name: ${col.skillName})`);
    }
  }
  if (scan.windowsJunctionWarnings.length > 0) {
    console.log(`  ${c.yellow('!')} ${t('warnWinLinks', { n: scan.windowsJunctionWarnings.length })}`);
  }
  if (scan.companionLinks.length > 0) {
    console.log(`  ${c.cyan('i')} ${t('infoCompanionLinks', { n: scan.companionLinks.length })}`);
  }
  if (scan.summary.looseGlobalCount > 0 && scan.directAgentsScannersPresent.length > 0) {
    console.log(
      `  ${c.yellow('!')} ${t('warnDirectScanners', {
        agents: scan.directAgentsScannersPresent.map((a) => a.name).join(', '),
        ids: scan.directAgentsScannersPresent.map((a) => a.id).join(','),
      })}`
    );
  }
  if (scan.companionBrokenLinks.length > 0) {
    console.log(`  ${c.red('!')} ${t('warnBrokenLinks', { n: scan.companionBrokenLinks.length })}`);
  }

  if (scan.plugins.length > 0) {
    console.log('');
    console.log(`  ${t('localPluginsTitle')}`);
    for (const p of scan.plugins) {
      const badge = p.disabled ? c.dim('OFF') : c.green('ON ');
      const uiBadge = p.uiOverride ? c.cyan(` ${t('uiTag')}`) : '';
      const extBadge = p.externalManaged ? c.yellow(` ${t('externalTag')}`) : '';
      const mcp = p.mcpDetails.length > 0
        ? c.cyan(
            ` + MCP[${p.mcpDetails
              .map((m) => (m.cachedToolCount > 0 ? `${m.name}:${m.cachedToolCount}t` : m.name))
              .join(',')}]`
          )
        : '';
      console.log(
        `    [${badge}] ${p.dirName.padEnd(26)} ${String(p.skills.length).padStart(3)} skills  (~${p.estimatedTokens} tok)${mcp}${uiBadge}${extBadge}`
      );
    }
  }
}

export function printPlanReport(plan, lang = 'en') {
  const t = createTranslator(lang);
  printHeader(t('planHeader'));
  if (plan.groups.length === 0) {
    console.log(`  ${c.green(t('nothingToPack'))}`);
    return;
  }

  if (plan.marketplaceCollisionsAvoided?.length > 0) {
    const items = plan.marketplaceCollisionsAvoided
      .map((x) => `${x.original} -> ${x.redirectedTo}`)
      .join(', ');
    console.log(`  ${c.yellow('!')} ${t('warnMarketplaceAvoided', { items })}`);
    console.log('');
  }

  for (const g of plan.groups) {
    const state = g.disabled ? c.dim(t('defaultOff')) : c.green(t('defaultOn'));
    const kind = g.isExisting ? c.cyan(t('kindMerge')) : c.yellow(t('kindNew'));
    const mcp = g.mcps.length > 0 ? c.cyan(` + MCP[${g.mcps.map((m) => m.name).join(',')}]`) : '';
    console.log(`  [${kind}] [${state}] ${c.bold(g.pluginDir.padEnd(26))} +${g.skills.length} skills${mcp}`);
    const preview = g.skills.slice(0, 6).map((s) => s.folderName).join(', ');
    const suffix = g.skills.length > 6 ? `, ... (+${g.skills.length - 6})` : '';
    if (preview) {
      console.log(`         ${c.dim(preview + suffix)}`);
    }
  }

  console.log('');
  console.log(
    `  ${t('planSummary', {
      skills: plan.totalSkillsToPack,
      plugins: plan.groups.length,
      linkMode: plan.linkMode || 'auto',
    })}`
  );
  if (plan.collisionsToBackup.length > 0) {
    console.log(`  ${padDisplay(t('collisionsBackup'), 28)}: ${plan.collisionsToBackup.length}`);
  }
  if (plan.linksToRepair.length > 0) {
    console.log(`  ${padDisplay(t('linksToRepair'), 28)}: ${plan.linksToRepair.length}`);
  }
  if (plan.syncAgents?.length > 0) {
    console.log(`  ${padDisplay(t('syncAgentsPlan'), 28)}: ${plan.syncAgents.map((a) => a.name).join(', ')}`);
  }
  if (plan.mcpsToBundle.length > 0) {
    console.log(
      `  ${padDisplay(t('mcpsToBundle'), 28)}: ${plan.mcpsToBundle.map((m) => `${m.serverName} -> ${m.pluginName}`).join(', ')}`
    );
  }
}

export function printInvocationGuide(env, result, lang = 'en') {
  const t = createTranslator(lang);
  printHeader(t('doneHeader'));
  const { manifest, verification } = result;
  console.log(`  ${padDisplay(t('runId'), 22)}: ${result.runId}`);
  console.log(`  ${padDisplay(t('skillsPacked'), 22)}: ${manifest.skillOps.length}`);
  console.log(`  ${padDisplay(t('mcpsBundled'), 22)}: ${manifest.mcpOps.length}`);
  console.log(`  ${padDisplay(t('linksRepaired'), 22)}: ${manifest.repairedLinks.length}`);
  if (manifest.syncedLinks?.length > 0) {
    console.log(`  ${padDisplay(t('linksSynced'), 22)}: ${manifest.syncedLinks.length}`);
  }
  console.log(
    `  ${padDisplay(t('verification'), 22)}: ${
      verification.ok ? c.green(t('verifPassed')) : c.red(t('verifFailed', { n: verification.issues.length }))
    }`
  );
  for (const issue of verification.issues) {
    console.log(`    - ${c.red(issue)}`);
  }
  console.log(`  ${padDisplay(t('rollbackManifest'), 22)}: ${c.dim(result.manifestPath)}`);

  console.log('');
  console.log(c.bold(`  ${t('howToUseTitle')}`));
  console.log(`    ${t('howToStep1')}`);
  console.log(`    ${t('howToStep2')}`);
  console.log(`    ${t('howToStep3')}`);
  if (env.agyCli.available) {
    console.log(`    ${t('howToStep4Cli')}`);
  }
  console.log(`    ${t('howToRollback')} ${c.cyan('agy-skill-packer rollback')}`);
}

export async function promptInteractivePack(scan, plan, lang = 'en') {
  const t = createTranslator(lang);
  const rl = readline.createInterface({ input, output });
  try {
    // 1. Optional rename of proposed new plugins
    const ansRename = await rl.question(`\n${t('promptRename')}`);
    if (ansRename.trim()) {
      for (const pair of ansRename.split(',').map((s) => s.trim()).filter(Boolean)) {
        const [oldName, newName] = pair.split('=').map((x) => x.trim());
        if (!oldName || !newName) continue;
        const g = plan.groups.find((x) => x.pluginDir === oldName);
        if (g && !g.isExisting) {
          g.pluginDir = slugifyPluginName(newName);
          g.displayName = newName;
        }
      }
    }

    // 2. Choose which plugins start enabled
    const defaultEnabled = plan.groups.filter((g) => !g.disabled).map((g) => g.pluginDir);
    const ansEnable = await rl.question(t('promptEnable', { def: defaultEnabled.join(',') || 'none' }));
    const trimmed = ansEnable.trim();
    if (trimmed.toLowerCase() === 'none') {
      for (const g of plan.groups) g.disabled = true;
    } else if (trimmed !== '') {
      const chosen = new Set(trimmed.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
      for (const g of plan.groups) {
        g.disabled = !chosen.has(g.pluginDir.toLowerCase());
      }
    }

    // 3. Optional global MCP bundling
    if (scan.globalMcpServers.length > 0 && plan.mcpsToBundle.length === 0) {
      console.log(t('detectedMcps', { list: scan.globalMcpServers.map((m) => m.name).join(', ') }));
      const ansMcp = await rl.question(t('promptMcp'));
      if (ansMcp.trim()) {
        for (const pair of ansMcp.split(',').map((s) => s.trim()).filter(Boolean)) {
          const [serverName, pluginName] = pair.split('=').map((x) => x.trim());
          if (!serverName || !pluginName) continue;
          const mcp = scan.globalMcpServers.find((m) => m.name === serverName);
          if (!mcp) continue;
          const slug = slugifyPluginName(pluginName);
          let group = plan.groups.find((g) => g.pluginDir === slug);
          if (!group) {
            group = {
              pluginDir: slug,
              displayName: pluginName,
              description: `Bundled MCP server: ${serverName}`,
              isExisting: false,
              disabled: true,
              skills: [],
              mcps: [],
            };
            plan.groups.push(group);
          }
          group.mcps.push(mcp);
          plan.mcpsToBundle.push({ serverName, pluginName: slug, exists: true });
        }
      }
    }

    const confirm = await rl.question(t('promptConfirm'));
    return /^y(es)?$/i.test(confirm.trim());
  } finally {
    rl.close();
  }
}
