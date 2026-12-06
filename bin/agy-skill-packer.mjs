#!/usr/bin/env node
import { detectEnvironment } from '../src/env.mjs';
import { scanEnvironment } from '../src/scanner.mjs';
import { buildPackPlan } from '../src/planner.mjs';
import {
  executePackPlan,
  moveSkill,
  renamePlugin,
  repairBrokenCompanionLinks,
  setPluginEnabled,
  unpackPlugin,
} from '../src/packer.mjs';
import { listHistory, rollbackRun } from '../src/rollback.mjs';
import { createTranslator, resolveLang } from '../src/i18n.mjs';
import { startWebServer } from '../src/server.mjs';
import {
  c,
  printEnvReport,
  printHeader,
  printInvocationGuide,
  printPlanReport,
  printScanReport,
  promptInteractivePack,
} from '../src/ui.mjs';

function parseArgs(argv) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      flags.help = true;
    } else if (arg === '--dry-run' || arg === '-n') {
      flags.dryRun = true;
    } else if (arg === '--yes' || arg === '-y') {
      flags.yes = true;
    } else if (arg === '--json') {
      flags.json = true;
    } else if (arg === '--force') {
      flags.force = true;
    } else if (arg === '--all-disabled') {
      flags.allDisabled = true;
    } else if (arg === '--no-auto-rollback') {
      flags.noAutoRollback = true;
    } else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 0) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('-')) {
          flags[key] = next;
          i++;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positionals.push(arg);
    }
  }

  return { command: positionals[0] || (flags.help ? 'help' : 'ui'), args: positionals.slice(1), flags };
}

function parseList(val) {
  if (!val || typeof val !== 'string') return [];
  return val.split(',').map((s) => s.trim()).filter(Boolean);
}

function parseBundleMcp(val) {
  return parseList(val).map((pair) => {
    const [serverName, pluginName] = pair.split('=').map((x) => x.trim());
    if (!serverName || !pluginName) {
      throw new Error(`Invalid --bundle-mcp entry "${pair}". Expected format: server=plugin`);
    }
    return { serverName, pluginName };
  });
}

function printHelp(lang) {
  if (lang === 'zh') {
    console.log(`
${c.bold('agy-skill-packer')} — 把 Antigravity 全局 Skills 与 MCP 整理成可开关的原生本地插件

${c.bold('用法：')}
  agy-skill-packer <命令> [选项]

${c.bold('核心命令：')}
  ui（默认 / 双击启动）          启动本地可视化网页界面并自动打开浏览器（小白推荐）
  doctor                        识别系统、Antigravity 目录、其他 AI 客户端与 agy CLI
  scan                          全面体检：全局散装 Skill、规则/MCP 上下文估算、重复与断链
  pack                          把全局散装 Skill 自动按原套件打包为本地插件（默认交互式）
  status                        查看本地插件开关状态（含 config.json UI 覆盖）与散装 Skill
  enable / disable <plugin>     切换本地插件默认开关状态
  rename <old> <new>            重命名本地插件并自动更新全部跨客户端软链接
  move <skill> <plugin>         把单个 Skill 移到指定插件（同时记住规则并更新软链接）
  unpack <plugin>               把本地插件拆回 ~/.agents/skills 并还原其附带的 MCP
  repair-links                  扫描并一键修复所有伴生 AI 客户端的断链
  history / rollback [id]       查看迁移历史 / 一键回滚到迁移前状态

${c.bold('常用选项：')}
  --dry-run, -n                 仅预览方案，不修改任何文件
  --yes, -y                     跳过交互确认直接执行
  --skill <a,b>                 只打包指定 Skill
  --plugin <name>               强制打包进指定插件名
  --enable <p1,p2>              指定默认开启的插件（其余默认关闭）
  --all-disabled                所有新建插件默认关闭
  --bundle-mcp <s=p,...>        把全局 MCP 迁入插件，例如 --bundle-mcp rea=rea
  --sync-agent <codex,...>      打包后额外给指定客户端建软链镜像（防止直扫目录丢失）
  --link-mode <auto|copy|symlink> 外部软链处理策略（auto: Win 复制 / POSIX 保留软链）
  --no-auto-rollback            中途报错时不自动回滚（保留部分清单手动排查）
  --lang <zh|en>                指定输出语言（默认按系统语言自动选择）
  --home <dir>                  指定沙盒家目录（用于安全演练）
  --json                        以 JSON 输出结果
`);
    return;
  }

  console.log(`
${c.bold('agy-skill-packer')} — Turn global Antigravity skills & MCPs into toggleable native plugins

${c.bold('Usage:')}
  agy-skill-packer <command> [options]

${c.bold('Commands:')}
  ui (default on double-click)  Launch local visual Web UI and open your browser automatically
  doctor                        Detect OS, Antigravity paths, companion AI agents, and agy CLI
  scan                          Full audit: global skills, rules/MCP tokens, duplicates & links
  pack                          Group loose global skills into toggleable local plugins
  status                        Show plugin states (with config.json UI overrides) & loose skills
  enable / disable <plugin>     Toggle a local plugin's default state
  rename <old> <new>            Rename a local plugin and repoint all companion agent links
  move <skill> <plugin>         Move a skill into another plugin (persists rule & updates links)
  unpack <plugin>               Move a local plugin's skills & MCP back to global directories
  repair-links                  Scan & repoint broken symlinks/junctions in companion agents
  history / rollback [id]       List migration history / restore from a recorded manifest

${c.bold('Options:')}
  --dry-run, -n                 Preview plan without modifying files
  --yes, -y                     Skip interactive prompts and execute directly
  --skill <a,b>                 Only pack specific skill folder(s)
  --plugin <name>               Force matched skills into a specific plugin name
  --enable <p1,p2>              Keep these plugins enabled by default (others disabled)
  --all-disabled                Ship all newly created plugins disabled by default
  --bundle-mcp <s=p,...>        Move global MCP server(s) into plugin(s), e.g. rea=rea
  --sync-agent <codex,...>      Mirror packed skill links into direct-scanning companion agents
  --link-mode <auto|copy|symlink> External link handling (auto: copy on Win, symlink on POSIX)
  --no-auto-rollback            Keep partial state on mid-run error instead of auto-rolling back
  --lang <zh|en>                Output language (auto-detected by default)
  --home <dir>                  Override home directory (sandbox testing)
  --json                        Output results as JSON
`);
}

async function main() {
  const { command, args, flags } = parseArgs(process.argv.slice(2));
  const lang = resolveLang(flags.lang);
  const t = createTranslator(lang);

  if (flags.help || command === 'help') {
    printHelp(lang);
    return;
  }

  const env = detectEnvironment({ homeDir: flags.home });

  switch (command) {
    case 'ui': {
      const port = flags.port ? Number(flags.port) : 0;
      const open = !flags['no-open'];
      const srv = await startWebServer({
        homeDir: flags.home,
        lang,
        port: Number.isFinite(port) ? port : 0,
        open,
        exitOnShutdown: true,
      });
      if (lang === 'zh') {
        console.log(`\n${c.bold(c.cyan('agy-skill-packer 可视化管理界面已启动'))}`);
        console.log(`  访问地址 : ${c.green(srv.url)}`);
        console.log(`  关闭方式 : 点击网页右上角「退出程序」，或直接关闭本窗口 (Ctrl+C)\n`);
      } else {
        console.log(`\n${c.bold(c.cyan('agy-skill-packer Web UI is running'))}`);
        console.log(`  URL  : ${c.green(srv.url)}`);
        console.log(`  Stop : Click "Quit" in the browser, or close this window (Ctrl+C)\n`);
      }
      return;
    }

    case 'doctor': {
      if (flags.json) {
        console.log(JSON.stringify(env, null, 2));
      } else {
        printEnvReport(env, lang);
      }
      return;
    }

    case 'scan':
    case 'status': {
      const scan = scanEnvironment(env);
      if (flags.json) {
        console.log(JSON.stringify(scan, null, 2));
      } else {
        if (command === 'scan') printEnvReport(env, lang);
        printScanReport(scan, lang);
      }
      return;
    }

    case 'pack': {
      const scan = scanEnvironment(env);
      if (!flags.json) {
        printEnvReport(env, lang);
        printScanReport(scan, lang);
      }

      const linkMode = typeof flags['link-mode'] === 'string' ? flags['link-mode'] : 'auto';
      if (!['auto', 'copy', 'symlink'].includes(linkMode)) {
        throw new Error(`Invalid --link-mode "${linkMode}". Must be auto, copy, or symlink.`);
      }

      const enableList = parseList(flags.enable);
      const plan = buildPackPlan(scan, {
        onlySkills: parseList(flags.skill).length > 0 ? parseList(flags.skill) : null,
        targetPlugin: typeof flags.plugin === 'string' ? flags.plugin : null,
        enablePlugins: enableList.length > 0 ? new Set(enableList) : null,
        allDisabled: Boolean(flags.allDisabled),
        bundleMcps: parseBundleMcp(flags['bundle-mcp']),
        syncAgents: parseList(flags['sync-agent']),
        linkMode,
      });

      if (!flags.json) printPlanReport(plan, lang);

      if (plan.groups.length === 0) {
        if (flags.json) console.log(JSON.stringify({ packed: false, reason: 'nothing-to-pack', plan }, null, 2));
        return;
      }

      if (flags.dryRun) {
        if (flags.json) {
          console.log(JSON.stringify({ dryRun: true, plan }, null, 2));
        } else {
          console.log(`\n${c.cyan(t('dryRunDone'))}`);
        }
        return;
      }

      let proceed = Boolean(flags.yes);
      if (!proceed) {
        if (!process.stdin.isTTY) {
          throw new Error('Non-interactive terminal detected. Pass --yes to apply or --dry-run to preview.');
        }
        proceed = await promptInteractivePack(scan, plan, lang);
      }

      if (!proceed) {
        console.log(c.dim(t('cancelled')));
        return;
      }

      const result = executePackPlan(env, plan, {
        autoRollbackOnError: !flags.noAutoRollback,
        linkMode,
      });
      if (flags.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        printInvocationGuide(env, result, lang);
      }
      if (!result.verification.ok) {
        process.exitCode = 1;
      }
      return;
    }

    case 'enable':
    case 'disable': {
      const target = args[0];
      if (!target) {
        throw new Error(`Usage: agy-skill-packer ${command} <plugin-name>`);
      }
      const res = setPluginEnabled(env, target, command === 'enable');
      if (flags.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(
          `${c.green('Updated')} ${res.pluginDirName} -> ${res.enabled ? c.green('ENABLED') : c.dim('DISABLED')} (${res.pjPath})`
        );
        if (!res.agySynced) {
          console.log(
            c.dim(
              lang === 'zh'
                ? '提示：如果你之前在反重力 UI 里切换过该插件，config.json 优先级更高，请直接在 Customizations > Installed 中切换。'
                : 'Note: If you already toggled this plugin in Antigravity UI, config.json takes precedence — toggle it in Customizations > Installed.'
            )
          );
        }
      }
      return;
    }

    case 'rename': {
      const [oldName, newName] = args;
      if (!oldName || !newName) {
        throw new Error('Usage: agy-skill-packer rename <old-plugin> <new-plugin> [--display <label>]');
      }
      const res = renamePlugin(env, oldName, newName, {
        displayName: typeof flags.display === 'string' ? flags.display : undefined,
        force: Boolean(flags.force),
      });
      if (flags.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(
          `${c.green('Renamed')} ${res.oldDirName} -> ${c.bold(res.newDirName)} (display: ${res.displayName}, repointed links: ${res.repointedLinks.length})`
        );
      }
      return;
    }

    case 'move': {
      const [skillName, targetPlugin] = args;
      if (!skillName || !targetPlugin) {
        throw new Error('Usage: agy-skill-packer move <skill-name> <target-plugin>');
      }
      const res = moveSkill(env, skillName, targetPlugin);
      if (flags.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(
          `${c.green('Moved')} ${res.skill}: ${res.from} -> plugin:${c.bold(res.to)} (repointed links: ${res.repointedLinks.length})`
        );
      }
      return;
    }

    case 'unpack': {
      const [pluginName] = args;
      if (!pluginName) {
        throw new Error('Usage: agy-skill-packer unpack <plugin-name>');
      }
      const res = unpackPlugin(env, pluginName);
      if (flags.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(
          `${c.green('Unpacked')} ${res.pluginDirName} -> ~/.agents/skills (${res.unpackedSkills} skills, ${res.restoredMcps.length} MCPs restored, ${res.repointedLinks.length} links repointed)`
        );
      }
      return;
    }

    case 'repair-links': {
      const scan = scanEnvironment(env);
      const res = repairBrokenCompanionLinks(env, scan, { dryRun: Boolean(flags.dryRun) });
      if (flags.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        printHeader(lang === 'zh' ? '跨客户端断链修复' : 'Companion Link Repair');
        if (res.repaired.length === 0 && res.unresolved.length === 0) {
          console.log(`  ${c.green(lang === 'zh' ? '全部正常，未发现断链。' : 'All clean! No broken companion agent links found.')}`);
        } else {
          const verb = res.dryRun ? (lang === 'zh' ? '预计修复' : 'Would repair') : (lang === 'zh' ? '已修复' : 'Repaired');
          console.log(`  ${c.green(verb)} : ${res.repaired.length}`);
          for (const r of res.repaired.slice(0, 10)) {
            console.log(`    - [${r.agent}] ${r.linkPath} -> ${r.newTarget}`);
          }
          if (res.repaired.length > 10) {
            console.log(`    ${c.dim(`... (+${res.repaired.length - 10})`)}`);
          }
          if (res.unresolved.length > 0) {
            console.log(`  ${c.yellow(lang === 'zh' ? '未能自动匹配' : 'Unresolved')} : ${res.unresolved.length}`);
          }
        }
      }
      return;
    }

    case 'history': {
      const items = listHistory(env);
      if (flags.json) {
        console.log(JSON.stringify(items, null, 2));
      } else {
        printHeader(lang === 'zh' ? '迁移历史记录' : 'Migration History');
        if (items.length === 0) {
          console.log(`  ${c.dim(lang === 'zh' ? '暂无迁移记录。' : 'No history records found.')}`);
        } else {
          for (const item of items) {
            const tag = item.rolledBack
              ? c.dim('[rolled back]')
              : item.partialFailure
                ? c.yellow('[partial]    ')
                : c.green('[active]     ');
            console.log(
              `  ${tag} ${item.runId}  skills=${item.skillCount} mcps=${item.mcpCount} links=${item.linkCount}`
            );
          }
        }
      }
      return;
    }

    case 'rollback': {
      const targetId = args[0] || 'latest';
      const res = rollbackRun(env, targetId);
      if (flags.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        printHeader(lang === 'zh' ? '回滚完成' : 'Rollback Complete');
        console.log(`  Run ID               : ${res.runId}`);
        console.log(`  Skills Restored      : ${res.restored.skills}`);
        console.log(`  MCPs Restored        : ${res.restored.mcps}`);
        console.log(`  Links Restored       : ${res.restored.links}`);
        if (res.restored.syncedLinksRemoved > 0) {
          console.log(`  Sync Links Removed   : ${res.restored.syncedLinksRemoved}`);
        }
        console.log(`  Empty Plugins Removed: ${res.restored.removedPlugins}`);
      }
      return;
    }

    default:
      throw new Error(`Unknown command: ${command}. Run \`agy-skill-packer --help\` for usage.`);
  }
}

main().catch((err) => {
  console.error(`${c.red('Error:')} ${err.message}`);
  process.exit(1);
});
