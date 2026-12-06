import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { detectEnvironment } from '../src/env.mjs';
import { createDirLink, inspectEntry, readJsonSafe, writeJson, writeUtf8NoBom } from '../src/fs-safe.mjs';
import { scanEnvironment } from '../src/scanner.mjs';
import { buildPackPlan, loadCustomRules } from '../src/planner.mjs';
import {
  executePackPlan,
  moveSkill,
  renamePlugin,
  repairBrokenCompanionLinks,
  setPluginEnabled,
  unpackPlugin,
} from '../src/packer.mjs';
import { listHistory, rollbackRun } from '../src/rollback.mjs';
import { startWebServer } from '../src/server.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '..', 'bin', 'agy-skill-packer.mjs');

function makeSkill(dir, name, description, extraFrontmatter = '', extraContent = '') {
  fs.mkdirSync(dir, { recursive: true });
  const fmExtra = extraFrontmatter ? `${extraFrontmatter.trim()}\n` : '';
  writeUtf8NoBom(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\n${fmExtra}description: >-\n  ${description}\n---\n\n# ${name}\n${extraContent}\n`
  );
}

function createSandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-skill-packer-test-'));
  const fakeHome = path.join(root, 'home');
  const externalRepo = path.join(root, 'external-repos');

  const agentsSkills = path.join(fakeHome, '.agents', 'skills');
  const geminiSkills = path.join(fakeHome, '.gemini', 'config', 'skills');
  const claudeSkills = path.join(fakeHome, '.claude', 'skills');
  const codexSkills = path.join(fakeHome, '.codex', 'skills');
  fs.mkdirSync(agentsSkills, { recursive: true });
  fs.mkdirSync(geminiSkills, { recursive: true });
  fs.mkdirSync(claudeSkills, { recursive: true });
  fs.mkdirSync(codexSkills, { recursive: true });

  // 1. Suite A from .skill-lock.json: dbskill
  makeSkill(path.join(agentsSkills, 'dbs'), 'dbs', 'dontbesilent 商业工具箱总入口', '', 'v1');
  makeSkill(path.join(agentsSkills, 'dbs-goal'), 'dbs-goal', '目标澄清工具', '', 'v1');
  createDirLink(path.join(geminiSkills, 'dbs'), path.join(agentsSkills, 'dbs'));
  createDirLink(path.join(claudeSkills, 'dbs'), path.join(agentsSkills, 'dbs'));

  // 2. Suite B from external linked repo (Windows Junction / POSIX symlink safety test)
  const extOm1 = path.join(externalRepo, 'openmotion', 'skills', 'openmotion');
  const extOm2 = path.join(externalRepo, 'openmotion', 'skills', 'openmotion-director');
  makeSkill(extOm1, 'openmotion', 'Create and edit videos with OpenMotion');
  makeSkill(extOm2, 'openmotion-director', 'Plan and create motion videos with OpenMotion');
  createDirLink(path.join(agentsSkills, 'openmotion'), extOm1);
  createDirLink(path.join(agentsSkills, 'openmotion-director'), extOm2);
  createDirLink(path.join(geminiSkills, 'openmotion'), extOm1);

  // 3. Suite C: gstack (including `ship` detected via preamble-tier without `(gstack)` in description, plus YAML collision CuDdxlOR)
  makeSkill(path.join(agentsSkills, 'open-gstack-browser'), 'open-gstack-browser', 'Launch GStack Browser (gstack)');
  makeSkill(path.join(agentsSkills, 'CuDdxlOR'), 'open-gstack-browser', 'Launch GStack Browser (gstack)');
  makeSkill(path.join(agentsSkills, 'ship'), 'ship', 'Create PR and run release workflow.', 'preamble-tier: 2');

  // 4. Reverse skill + global MCP + cached MCP tool schemas
  makeSkill(path.join(agentsSkills, 'reverse-engineer-anything'), 'reverse-engineer-anything', 'Reverse engineer binaries with REA.');
  makeSkill(path.join(geminiSkills, 'reverse-engineer-anything'), 'reverse-engineer-anything', 'Reverse engineer binaries with REA.');
  createDirLink(path.join(claudeSkills, 'reverse-engineer-anything'), path.join(agentsSkills, 'reverse-engineer-anything'));

  const reaCache = path.join(fakeHome, '.gemini', 'antigravity', 'mcp', 'rea');
  fs.mkdirSync(reaCache, { recursive: true });
  writeJson(path.join(reaCache, 'decompile_function.json'), { name: 'decompile_function' });
  writeJson(path.join(reaCache, 'list_exports.json'), { name: 'list_exports' });

  // 5. Standalone skill -> core-kit
  makeSkill(path.join(agentsSkills, 'humanizer'), 'humanizer', 'Rewrite AI-sounding text naturally.');

  // 6. Global always-on rule GEMINI.md
  writeUtf8NoBom(path.join(fakeHome, '.gemini', 'config', 'GEMINI.md'), '# Global Rules\nAlways write tests.\n');

  // Lockfile
  writeJson(path.join(fakeHome, '.agents', '.skill-lock.json'), {
    skills: {
      dbs: { source: 'dontbesilent2025/dbskill', sourceUrl: 'https://github.com/dontbesilent2025/dbskill.git' },
      'dbs-goal': { source: 'dontbesilent2025/dbskill', sourceUrl: 'https://github.com/dontbesilent2025/dbskill.git' },
      humanizer: { source: 'someone/humanizer', sourceUrl: 'https://github.com/someone/humanizer.git' },
    },
  });

  // Global MCP config (one to bundle, one to keep global)
  writeJson(path.join(fakeHome, '.gemini', 'config', 'mcp_config.json'), {
    mcpServers: {
      rea: { command: 'node', args: ['rea.mjs', 'mcp'] },
      'keep-global': { url: 'https://example.com/mcp' },
    },
  });

  return { root, fakeHome, externalRepo, agentsSkills, geminiSkills, claudeSkills, codexSkills, extOm1, extOm2 };
}

test('full end-to-end pipeline: detect -> scan -> plan -> pack -> repair -> toggle -> update -> rollback', () => {
  const sb = createSandbox();
  try {
    const env = detectEnvironment({ homeDir: sb.fakeHome });
    assert.equal(env.antigravityDetected, true);
    assert.equal(env.companionAgents.find((a) => a.id === 'claude').exists, true);

    // Scan checks global skills, rules, MCP cache tools, duplicates, collisions, companion links
    const scan1 = scanEnvironment(env);
    assert.equal(scan1.summary.looseGlobalCount, 8);
    assert.equal(scan1.crossDirDuplicates.length, 3);
    assert.equal(scan1.nameCollisions.length, 1);
    assert.equal(scan1.companionLinks.length, 2);
    assert.equal(scan1.globalRules.files.length, 1);
    assert.ok(scan1.summary.estimatedGlobalRulesTokens > 0);
    assert.equal(scan1.globalMcpServers.find((m) => m.name === 'rea').cachedToolCount, 2);
    assert.ok(scan1.directAgentsScannersPresent.some((a) => a.id === 'codex'));

    // Build plan with --bundle-mcp and --link-mode copy
    const plan1 = buildPackPlan(scan1, {
      bundleMcps: [{ serverName: 'rea', pluginName: 'rea' }],
      linkMode: 'copy',
    });
    const byPlugin = new Map(plan1.groups.map((g) => [g.pluginDir, g]));

    // `ship` (preamble-tier: 2) should be accurately grouped into gstack alongside open-gstack-browser
    assert.equal(byPlugin.get('gstack').skills.length, 2);
    assert.deepEqual(byPlugin.get('gstack').skills.map((s) => s.folderName).sort(), ['open-gstack-browser', 'ship']);
    assert.equal(byPlugin.get('core-kit').disabled, false);
    assert.equal(byPlugin.get('dbskill').disabled, true);
    assert.equal(byPlugin.get('openmotion').disabled, true);

    // Execute pack
    const res1 = executePackPlan(env, plan1);
    assert.equal(res1.verification.ok, true, `Issues: ${res1.verification.issues.join('; ')}`);
    assert.equal(fs.readdirSync(sb.agentsSkills).length, 0);
    assert.equal(fs.readdirSync(sb.geminiSkills).length, 0);

    // External repo MUST be 100% untouched
    assert.equal(fs.existsSync(path.join(sb.extOm1, 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(sb.extOm2, 'SKILL.md')), true);

    // plugin.json strictly without UTF-8 BOM
    const pjBytes = fs.readFileSync(path.join(env.paths.pluginsDir, 'dbskill', 'plugin.json'));
    assert.notEqual(pjBytes[0], 0xef);

    // Companion Claude Code junction repointed
    const claudeDbs = inspectEntry(path.join(sb.claudeSkills, 'dbs'));
    assert.equal(claudeDbs.broken, false);
    assert.ok(claudeDbs.resolvedTarget.includes(path.join('plugins', 'dbskill', 'skills', 'dbs')));

    // Test repairBrokenCompanionLinks (simulating a stray broken Windsurf link)
    const windsurfDir = path.join(sb.fakeHome, '.codeium', 'windsurf', 'skills');
    fs.mkdirSync(windsurfDir, { recursive: true });
    createDirLink(path.join(windsurfDir, 'dbs'), path.join(sb.agentsSkills, 'dbs'));
    const envWithWindsurf = detectEnvironment({ homeDir: sb.fakeHome });
    const scanBroken = scanEnvironment(envWithWindsurf);
    assert.equal(scanBroken.companionBrokenLinks.length, 1);
    const rep = repairBrokenCompanionLinks(envWithWindsurf, scanBroken);
    assert.equal(rep.repaired.length, 1);
    assert.equal(fs.existsSync(path.join(windsurfDir, 'dbs', 'SKILL.md')), true);

    // Test config.json UI override detection
    writeJson(env.paths.configFile, {
      plugins: { dbskill: { enabled: true } },
    });
    const scanWithUi = scanEnvironment(env);
    const dbsPlugin = scanWithUi.plugins.find((p) => p.dirName === 'dbskill');
    assert.equal(dbsPlugin.manifestDisabled, true);
    assert.equal(dbsPlugin.disabled, false);
    assert.equal(dbsPlugin.uiOverride, true);

    // Test enable / disable
    setPluginEnabled(env, 'dbskill', true);
    assert.equal(readJsonSafe(path.join(env.paths.pluginsDir, 'dbskill', 'plugin.json')).disabled, undefined);
    setPluginEnabled(env, 'dbskill', false);
    assert.equal(readJsonSafe(path.join(env.paths.pluginsDir, 'dbskill', 'plugin.json')).disabled, true);

    // Test incremental update
    makeSkill(path.join(sb.agentsSkills, 'dbs'), 'dbs', 'dontbesilent 商业工具箱总入口', '', 'v2-updated');
    const scan2 = scanEnvironment(env);
    const plan2 = buildPackPlan(scan2);
    assert.equal(plan2.groups[0].pluginDir, 'dbskill');
    assert.equal(plan2.groups[0].isExisting, true);
    const res2 = executePackPlan(env, plan2);
    const dbsDst = path.join(env.paths.pluginsDir, 'dbskill', 'skills', 'dbs', 'SKILL.md');
    assert.match(fs.readFileSync(dbsDst, 'utf8'), /v2-updated/);

    // Rollback incremental update -> restores v1
    rollbackRun(env, res2.runId);
    assert.match(fs.readFileSync(dbsDst, 'utf8'), /v1/);
    fs.rmSync(path.join(sb.agentsSkills, 'dbs'), { recursive: true, force: true });

    // Rollback initial migration -> full restoration
    const rb1 = rollbackRun(env, res1.runId);
    assert.equal(rb1.restored.skills, 8);
    assert.equal(rb1.restored.mcps, 1);
    assert.equal(fs.existsSync(path.join(sb.agentsSkills, 'dbs', 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(sb.agentsSkills, 'CuDdxlOR', 'SKILL.md')), true);
    assert.deepEqual(Object.keys(readJsonSafe(env.paths.mcpConfigFile).mcpServers).sort(), ['keep-global', 'rea']);
  } finally {
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test('crash-safety: mid-run failure triggers automatic rollback cleanly', () => {
  const sb = createSandbox();
  try {
    const env = detectEnvironment({ homeDir: sb.fakeHome });
    const scan = scanEnvironment(env);
    const plan = buildPackPlan(scan, { bundleMcps: [{ serverName: 'rea', pluginName: 'rea' }] });

    let seen = 0;
    assert.throws(
      () => {
        executePackPlan(env, plan, {
          _onBeforeSkill: () => {
            seen++;
            if (seen === 3) {
              const e = new Error('EBUSY: resource busy or locked');
              e.code = 'EBUSY';
              throw e;
            }
          },
        });
      },
      /Automatically rolled back all partial changes/
    );

    // Every single skill must be back in ~/.agents/skills, and no empty plugin left behind
    assert.equal(fs.existsSync(path.join(sb.agentsSkills, 'dbs', 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(sb.agentsSkills, 'humanizer', 'SKILL.md')), true);
    assert.equal(fs.readdirSync(env.paths.pluginsDir).length, 0);

    const hist = listHistory(env);
    assert.equal(hist.length, 1);
    assert.equal(hist[0].partialFailure, true);
    assert.equal(hist[0].rolledBack, true);
  } finally {
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test('marketplace collision guard prevents writing into external/git plugins', () => {
  const sb = createSandbox();
  try {
    const env = detectEnvironment({ homeDir: sb.fakeHome });
    // Simulate a pre-existing official Marketplace plugin named `dbskill`
    const extPluginRoot = path.join(env.paths.pluginsDir, 'dbskill');
    fs.mkdirSync(path.join(extPluginRoot, 'skills'), { recursive: true });
    writeJson(path.join(extPluginRoot, 'plugin.json'), {
      name: 'dbskill',
      catalogId: 'official-marketplace/plugin/dbskill',
      description: 'Official marketplace plugin',
    });

    const scan = scanEnvironment(env);
    const ext = scan.plugins.find((p) => p.dirName === 'dbskill');
    assert.equal(ext.externalManaged, true);

    const plan = buildPackPlan(scan);
    assert.equal(plan.marketplaceCollisionsAvoided.length, 1);
    assert.equal(plan.marketplaceCollisionsAvoided[0].redirectedTo, 'local-dbskill');
    assert.ok(plan.groups.some((g) => g.pluginDir === 'local-dbskill'));
    assert.ok(!plan.groups.some((g) => g.pluginDir === 'dbskill'));

    // rename & unpack must refuse external plugins
    assert.throws(() => renamePlugin(env, 'dbskill', 'renamed'), /externally managed/);
    assert.throws(() => unpackPlugin(env, 'dbskill'), /externally managed/);
  } finally {
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test('day-2 maintenance: --sync-agent, rename, move (+ rules.json), and unpack', () => {
  const sb = createSandbox();
  try {
    const env = detectEnvironment({ homeDir: sb.fakeHome });
    const scan = scanEnvironment(env);
    const plan = buildPackPlan(scan, {
      bundleMcps: [{ serverName: 'rea', pluginName: 'rea' }],
      syncAgents: ['codex'],
    });
    const res = executePackPlan(env, plan);
    assert.equal(res.manifest.syncedLinks.length, 8);
    assert.equal(fs.existsSync(path.join(sb.codexSkills, 'dbs', 'SKILL.md')), true);

    // 1. Rename plugin -> repoints BOTH Claude Code and Codex links
    const rn = renamePlugin(env, 'dbskill', 'my-dbs', { displayName: 'My DBS' });
    assert.equal(rn.newDirName, 'my-dbs');
    assert.ok(rn.repointedLinks.length >= 3); // claude(dbs) + codex(dbs, dbs-goal)
    assert.equal(fs.existsSync(path.join(sb.claudeSkills, 'dbs', 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(sb.codexSkills, 'dbs', 'SKILL.md')), true);
    assert.ok(inspectEntry(path.join(sb.claudeSkills, 'dbs')).resolvedTarget.includes('my-dbs'));

    // 2. Move skill into another plugin -> updates rules.json & links
    const mv = moveSkill(env, 'humanizer', 'my-dbs');
    assert.equal(mv.to, 'my-dbs');
    assert.equal(fs.existsSync(path.join(env.paths.pluginsDir, 'my-dbs', 'skills', 'humanizer', 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(sb.codexSkills, 'humanizer', 'SKILL.md')), true);
    assert.equal(loadCustomRules(env.paths.rulesFile).skillMap.humanizer, 'my-dbs');

    // 3. Unpack plugin -> restores skills to ~/.agents/skills, restores MCP to global, repoints links
    const up = unpackPlugin(env, 'rea');
    assert.equal(up.unpackedSkills, 1);
    assert.deepEqual(up.restoredMcps, ['rea']);
    assert.equal(fs.existsSync(path.join(sb.agentsSkills, 'reverse-engineer-anything', 'SKILL.md')), true);
    assert.equal(fs.existsSync(path.join(env.paths.pluginsDir, 'rea')), false);
    assert.ok(readJsonSafe(env.paths.mcpConfigFile).mcpServers.rea);
    assert.ok(inspectEntry(path.join(sb.claudeSkills, 'reverse-engineer-anything')).resolvedTarget.includes('.agents'));
  } finally {
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test('CLI smoke test: bilingual --help, doctor, scan --json, pack --dry-run', () => {
  const sb = createSandbox();
  try {
    const helpZh = execFileSync(process.execPath, [CLI_PATH, '--help', '--lang', 'zh'], { encoding: 'utf8' });
    assert.match(helpZh, /核心命令/);

    const helpEn = execFileSync(process.execPath, [CLI_PATH, '--help', '--lang', 'en'], { encoding: 'utf8' });
    assert.match(helpEn, /Commands:/);

    const scanJson = execFileSync(process.execPath, [CLI_PATH, 'scan', '--home', sb.fakeHome, '--json'], {
      encoding: 'utf8',
    });
    const parsed = JSON.parse(scanJson);
    assert.equal(parsed.summary.looseGlobalCount, 8);
    assert.equal(parsed.globalRules.files.length, 1);

    const dryOut = execFileSync(process.execPath, [CLI_PATH, 'pack', '--home', sb.fakeHome, '--dry-run', '--lang', 'en'], {
      encoding: 'utf8',
    });
    assert.match(dryOut, /\[dry-run\]/);
    assert.equal(fs.existsSync(path.join(sb.agentsSkills, 'dbs', 'SKILL.md')), true);
  } finally {
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

test('Web UI server: CSRF protection, state API, visual pack, rename, and rollback', async () => {
  const sb = createSandbox();
  const srv = await startWebServer({ homeDir: sb.fakeHome, lang: 'zh', open: false });
  try {
    // 1. HTML serves cleanly with token injected
    const htmlRes = await fetch(`${srv.url}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /Antigravity Skill 开关助手/);
    assert.ok(html.includes(srv.token));

    // 2. Requests without session token or with foreign Origin are blocked (403)
    const noTokenRes = await fetch(`${srv.url}/api/state`);
    assert.equal(noTokenRes.status, 403);

    const evilOriginRes = await fetch(`${srv.url}/api/state`, {
      headers: { 'X-Agy-Token': srv.token, Origin: 'https://evil.example' },
    });
    assert.equal(evilOriginRes.status, 403);

    // 3. Authorized GET /api/state returns full live scan & plan
    const stateRes = await fetch(`${srv.url}/api/state`, {
      headers: { 'X-Agy-Token': srv.token },
    });
    assert.equal(stateRes.status, 200);
    const stateJson = await stateRes.json();
    assert.equal(stateJson.ok, true);
    assert.equal(stateJson.data.scan.summary.looseGlobalCount, 8);

    // 4. POST /api/pack with UI custom rename + MCP bundling
    const packRes = await fetch(`${srv.url}/api/pack`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Agy-Token': srv.token },
      body: JSON.stringify({
        groupOverrides: { dbskill: { newName: 'my-dbs', disabled: false } },
        bundleMcps: [{ serverName: 'rea', pluginName: 'rea' }],
      }),
    });
    assert.equal(packRes.status, 200);
    const packJson = await packRes.json();
    assert.equal(packJson.ok, true);
    assert.equal(packJson.state.scan.summary.looseGlobalCount, 0);
    assert.ok(packJson.state.scan.plugins.some((p) => p.dirName === 'my-dbs' && p.disabled === false));

    // 5. POST /api/rollback restores everything
    const rbRes = await fetch(`${srv.url}/api/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Agy-Token': srv.token },
      body: JSON.stringify({ runId: packJson.result.runId }),
    });
    assert.equal(rbRes.status, 200);
    const rbJson = await rbRes.json();
    assert.equal(rbJson.ok, true);
    assert.equal(rbJson.state.scan.summary.looseGlobalCount, 8);
  } finally {
    await srv.close();
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});
