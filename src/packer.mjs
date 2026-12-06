import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  copyDirDereferenced,
  createDirLink,
  ensureDir,
  entryExists,
  inspectEntry,
  isSubPath,
  moveRealDir,
  readJsonSafe,
  removeLinkOnly,
  samePath,
  writeJson,
} from './fs-safe.mjs';
import { PACKER_MARKER_FILE, scanEnvironment } from './scanner.mjs';
import { slugifyPluginName } from './planner.mjs';
import { rollbackRun } from './rollback.mjs';

function makeRunId(historyDir) {
  const now = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const base = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '-',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
    '-',
    pad(now.getMilliseconds(), 3),
  ].join('');
  let candidate = base;
  let seq = 1;
  while (fs.existsSync(path.join(historyDir, `${candidate}.json`))) {
    candidate = `${base}-${seq++}`;
  }
  return candidate;
}

function writePackerMarker(pluginRoot) {
  const markerPath = path.join(pluginRoot, PACKER_MARKER_FILE);
  if (!fs.existsSync(markerPath)) {
    writeJson(markerPath, {
      managedBy: 'agy-skill-packer',
      createdAt: new Date().toISOString(),
    });
  }
}

/**
 * Execute a built pack plan safely with backups, crash-safe auto-rollback on error,
 * cross-agent link repair, optional --sync-agent mirroring, and verification.
 */
export function executePackPlan(env, plan, options = {}) {
  const autoRollbackOnError = options.autoRollbackOnError !== false;
  const linkMode = plan.linkMode || options.linkMode || 'auto';
  const effectiveLinkMode =
    linkMode === 'auto' ? (env.platform === 'win32' ? 'copy' : 'symlink') : linkMode;

  ensureDir(env.paths.pluginsDir);
  ensureDir(env.paths.historyDir);
  const runId = makeRunId(env.paths.historyDir);
  const runBackupDir = path.join(env.paths.backupsDir, runId);
  const manifestPath = path.join(env.paths.historyDir, `${runId}.json`);
  ensureDir(runBackupDir);

  const manifest = {
    schemaVersion: 2,
    runId,
    createdAt: new Date().toISOString(),
    platform: env.platform,
    homeDir: env.homeDir,
    linkMode: effectiveLinkMode,
    createdPlugins: [],
    skillOps: [],
    duplicateCleanups: [],
    collisionBackups: [],
    mcpOps: [],
    repairedLinks: [],
    syncedLinks: [],
  };

  const finalSkillPaths = new Map();

  try {
    // 1. Create or update plugin directories & plugin.json manifests
    for (const group of plan.groups) {
      const pRoot = path.join(env.paths.pluginsDir, group.pluginDir);
      const pSkills = path.join(pRoot, 'skills');
      const pjPath = path.join(pRoot, 'plugin.json');
      const existed = fs.existsSync(pjPath);

      ensureDir(pSkills);
      if (!existed) {
        manifest.createdPlugins.push({ dirName: group.pluginDir, path: pRoot });
        const pj = {
          name: group.pluginDir,
          displayName: group.displayName,
          description: group.description,
        };
        if (group.disabled) {
          pj.disabled = true;
        }
        writeJson(pjPath, pj);
        writePackerMarker(pRoot);
      } else {
        const existingPj = readJsonSafe(pjPath) || { name: group.pluginDir };
        if (group.disabled) {
          existingPj.disabled = true;
        } else {
          delete existingPj.disabled;
        }
        writeJson(pjPath, existingPj);
        writePackerMarker(pRoot);
      }

      // 2. Migrate each skill into this plugin
      for (const skill of group.skills) {
        // Optional hook for testing crash-safety mid-run
        if (typeof options._onBeforeSkill === 'function') {
          options._onBeforeSkill(skill);
        }

        const dst = path.join(pSkills, skill.folderName);
        let replacedBackupPath = null;

        if (entryExists(dst)) {
          replacedBackupPath = path.join(runBackupDir, 'replaced', group.pluginDir, skill.folderName);
          const dstInfo = inspectEntry(dst);
          if (dstInfo.isLink) {
            removeLinkOnly(dst);
          } else {
            moveRealDir(dst, replacedBackupPath);
          }
        }

        let action;
        if (skill.isLink) {
          if (effectiveLinkMode === 'symlink') {
            createDirLink(dst, skill.resolvedTarget);
            if (!fs.existsSync(path.join(dst, 'SKILL.md'))) {
              throw new Error(`Symlink verification failed (missing SKILL.md): ${dst}`);
            }
            removeLinkOnly(skill.fullPath);
            action = 'recreated-symlink-and-unlinked';
          } else {
            copyDirDereferenced(skill.resolvedTarget, dst);
            if (!fs.existsSync(path.join(dst, 'SKILL.md'))) {
              throw new Error(`Copy verification failed (missing SKILL.md): ${dst}`);
            }
            removeLinkOnly(skill.fullPath);
            action = 'copied-link-target-and-unlinked';
          }
        } else {
          moveRealDir(skill.fullPath, dst);
          if (!fs.existsSync(path.join(dst, 'SKILL.md'))) {
            throw new Error(`Move verification failed (missing SKILL.md): ${dst}`);
          }
          action = 'moved-real-dir';
        }

        finalSkillPaths.set(skill.folderName, dst);
        manifest.skillOps.push({
          folderName: skill.folderName,
          skillName: skill.skillName,
          pluginDir: group.pluginDir,
          action,
          srcPath: skill.fullPath,
          wasLink: skill.isLink,
          originalLinkTarget: skill.linkTarget,
          dstPath: dst,
          replacedBackupPath,
        });

        // Clean up cross-directory duplicates
        for (const dup of skill.duplicates || []) {
          if (!entryExists(dup.fullPath)) continue;
          if (dup.isLink) {
            removeLinkOnly(dup.fullPath);
            manifest.duplicateCleanups.push({
              folderName: dup.folderName,
              path: dup.fullPath,
              wasLink: true,
              originalLinkTarget: dup.linkTarget,
              backupPath: null,
            });
          } else {
            const dupBackup = path.join(runBackupDir, 'duplicates', `${dup.sourceDirId}_${dup.folderName}`);
            moveRealDir(dup.fullPath, dupBackup);
            manifest.duplicateCleanups.push({
              folderName: dup.folderName,
              path: dup.fullPath,
              wasLink: false,
              originalLinkTarget: null,
              backupPath: dupBackup,
            });
          }
        }
      }

      // 3. Bundle requested MCP server(s) into this plugin's mcp_config.json
      if (group.mcps.length > 0) {
        const globalMcpPath = env.paths.mcpConfigFile;
        const globalMcp = readJsonSafe(globalMcpPath) || { mcpServers: {} };
        const globalMcpBackup = path.join(runBackupDir, 'global_mcp_config.json');
        if (!fs.existsSync(globalMcpBackup) && fs.existsSync(globalMcpPath)) {
          writeJson(globalMcpBackup, globalMcp);
        }

        const pluginMcpPath = path.join(pRoot, 'mcp_config.json');
        const pluginMcp = readJsonSafe(pluginMcpPath) || { mcpServers: {} };
        if (!pluginMcp.mcpServers) pluginMcp.mcpServers = {};

        for (const mcp of group.mcps) {
          if (!globalMcp.mcpServers || !(mcp.name in globalMcp.mcpServers)) continue;
          pluginMcp.mcpServers[mcp.name] = globalMcp.mcpServers[mcp.name];
          delete globalMcp.mcpServers[mcp.name];
          manifest.mcpOps.push({
            serverName: mcp.name,
            pluginDir: group.pluginDir,
            pluginMcpPath,
            globalMcpPath,
            globalMcpBackup,
          });
        }

        writeJson(pluginMcpPath, pluginMcp);
        writeJson(globalMcpPath, globalMcp);
      }
    }

    // 4. Back up YAML name-collision duplicates
    for (const col of plan.collisionsToBackup) {
      const dup = col.duplicate;
      if (!entryExists(dup.fullPath)) continue;
      if (dup.isLink) {
        removeLinkOnly(dup.fullPath);
        manifest.collisionBackups.push({
          folderName: dup.folderName,
          skillName: col.skillName,
          srcPath: dup.fullPath,
          wasLink: true,
          originalLinkTarget: dup.linkTarget,
          backupPath: null,
        });
      } else {
        const bakPath = path.join(runBackupDir, 'collisions', dup.folderName);
        moveRealDir(dup.fullPath, bakPath);
        manifest.collisionBackups.push({
          folderName: dup.folderName,
          skillName: col.skillName,
          srcPath: dup.fullPath,
          wasLink: false,
          originalLinkTarget: null,
          backupPath: bakPath,
        });
      }
    }

    // 5. Automatically repair companion agent links pointing to moved skills
    for (const link of plan.linksToRepair) {
      const newDest = finalSkillPaths.get(link.targetFolderName);
      if (!newDest || !fs.existsSync(path.join(newDest, 'SKILL.md'))) continue;
      if (!entryExists(link.linkPath)) continue;

      removeLinkOnly(link.linkPath);
      createDirLink(link.linkPath, newDest);

      if (!fs.existsSync(path.join(link.linkPath, 'SKILL.md'))) {
        throw new Error(`Repaired link verification failed: ${link.linkPath} -> ${newDest}`);
      }

      manifest.repairedLinks.push({
        agentName: link.agentName,
        linkPath: link.linkPath,
        oldTarget: link.target,
        newTarget: newDest,
      });
    }

    // 6. Optional --sync-agent mirroring (for agents like Codex/OpenCode that directly read ~/.agents/skills)
    for (const agent of plan.syncAgents || []) {
      ensureDir(agent.skillsDir);
      for (const [folderName, dstPath] of finalSkillPaths.entries()) {
        const mirrorLink = path.join(agent.skillsDir, folderName);
        if (entryExists(mirrorLink)) continue; // Don't clobber existing skill/link in that agent
        createDirLink(mirrorLink, dstPath);
        manifest.syncedLinks.push({
          agentId: agent.id,
          agentName: agent.name,
          linkPath: mirrorLink,
          target: dstPath,
        });
      }
    }

    // 7. Persist manifest & verify
    writeJson(manifestPath, manifest);
    const verification = verifyPackResult(env, manifest);

    return {
      runId,
      manifestPath,
      manifest,
      verification,
    };
  } catch (err) {
    // Crash safety: persist partial manifest immediately so nothing is orphaned
    manifest.partialFailure = true;
    manifest.error = err.message;
    writeJson(manifestPath, manifest);

    if (autoRollbackOnError) {
      try {
        rollbackRun(env, runId);
        const wrapped = new Error(
          `Pack failed mid-run ("${err.message}"). Automatically rolled back all partial changes (runId: ${runId}).`
        );
        wrapped.runId = runId;
        wrapped.rolledBack = true;
        wrapped.cause = err;
        throw wrapped;
      } catch (rbErr) {
        if (rbErr.rolledBack) throw rbErr;
        const wrapped = new Error(
          `Pack failed mid-run ("${err.message}") and auto-rollback failed ("${rbErr.message}"). Manual recovery manifest saved at: ${manifestPath}`
        );
        wrapped.runId = runId;
        wrapped.rolledBack = false;
        throw wrapped;
      }
    }

    const wrapped = new Error(
      `Pack failed mid-run ("${err.message}"). Partial manifest saved; run \`agy-skill-packer rollback ${runId}\` to restore.`
    );
    wrapped.runId = runId;
    wrapped.rolledBack = false;
    throw wrapped;
  }
}

function verifyPackResult(env, manifest) {
  const issues = [];

  for (const op of manifest.skillOps) {
    if (!fs.existsSync(path.join(op.dstPath, 'SKILL.md'))) {
      issues.push(`Missing SKILL.md after migration: ${op.dstPath}`);
    }
  }

  for (const link of [...manifest.repairedLinks, ...(manifest.syncedLinks || [])]) {
    const info = inspectEntry(link.linkPath);
    if (!info.exists || info.broken || !fs.existsSync(path.join(link.linkPath, 'SKILL.md'))) {
      issues.push(`Broken companion link: ${link.linkPath}`);
    }
  }

  for (const mcp of manifest.mcpOps) {
    try {
      const pm = readJsonSafe(mcp.pluginMcpPath);
      if (!pm?.mcpServers?.[mcp.serverName]) {
        issues.push(`MCP server ${mcp.serverName} missing in ${mcp.pluginMcpPath}`);
      }
    } catch (err) {
      issues.push(err.message);
    }
  }

  const touchedPlugins = new Set(manifest.skillOps.map((o) => o.pluginDir));
  for (const m of manifest.mcpOps) touchedPlugins.add(m.pluginDir);
  for (const pDir of touchedPlugins) {
    const pjPath = path.join(env.paths.pluginsDir, pDir, 'plugin.json');
    try {
      const pj = readJsonSafe(pjPath);
      if (!pj?.name) issues.push(`Invalid plugin.json (no name): ${pjPath}`);
    } catch (err) {
      issues.push(err.message);
    }
  }

  return { ok: issues.length === 0, issues };
}

/**
 * Toggle a local plugin enabled or disabled.
 */
export function setPluginEnabled(env, pluginDirName, enabled) {
  const pRoot = path.join(env.paths.pluginsDir, pluginDirName);
  const pjPath = path.join(pRoot, 'plugin.json');
  if (!fs.existsSync(pjPath)) {
    throw new Error(`Plugin not found: ${pluginDirName} (expected ${pjPath})`);
  }

  const pj = readJsonSafe(pjPath);
  if (enabled) {
    delete pj.disabled;
  } else {
    pj.disabled = true;
  }
  writeJson(pjPath, pj);

  let agySynced = false;
  if (env.agyCli.available) {
    try {
      execFileSync(env.agyCli.path, ['plugin', enabled ? 'enable' : 'disable', pluginDirName], {
        stdio: 'ignore',
        timeout: 5000,
      });
      agySynced = true;
    } catch {
      agySynced = false;
    }
  }

  return { pluginDirName, enabled, pjPath, agySynced };
}

/**
 * Helper: repoint any companion agent links pointing to `oldTargetPath` (or subpaths of `oldDirPrefix`).
 */
function repointCompanionLinks(env, matcher) {
  const repointed = [];
  for (const agent of env.companionAgents) {
    if (!fs.existsSync(agent.skillsDir)) continue;
    let names;
    try {
      names = fs.readdirSync(agent.skillsDir);
    } catch {
      continue;
    }
    for (const entryName of names) {
      const linkPath = path.join(agent.skillsDir, entryName);
      const info = inspectEntry(linkPath);
      if (!info.isLink || !info.resolvedTarget) continue;

      const newTarget = matcher(info.resolvedTarget, entryName);
      if (!newTarget || samePath(newTarget, info.resolvedTarget)) continue;
      if (!fs.existsSync(path.join(newTarget, 'SKILL.md'))) continue;

      removeLinkOnly(linkPath);
      createDirLink(linkPath, newTarget);
      repointed.push({
        agent: agent.name,
        linkPath,
        oldTarget: info.resolvedTarget,
        newTarget,
      });
    }
  }
  return repointed;
}

/**
 * Day-2 operation: rename a local plugin directory & update plugin.json + all companion agent links.
 */
export function renamePlugin(env, oldDirName, newName, options = {}) {
  const scan = scanEnvironment(env);
  const existing = scan.plugins.find((p) => p.dirName === oldDirName);
  if (!existing) {
    throw new Error(`Plugin not found: ${oldDirName}`);
  }
  if (existing.externalManaged && !options.force) {
    throw new Error(
      `Refusing to rename externally managed plugin "${oldDirName}" (${existing.ownershipReason}). Pass --force to override.`
    );
  }

  const newDirName = slugifyPluginName(newName);
  if (newDirName === oldDirName && !options.displayName) {
    throw new Error(`Plugin is already named "${newDirName}".`);
  }

  const oldPath = existing.path;
  const newPath = path.join(env.paths.pluginsDir, newDirName);
  if (newDirName !== oldDirName && entryExists(newPath)) {
    throw new Error(`Target plugin already exists: ${newDirName}`);
  }

  if (newDirName !== oldDirName) {
    moveRealDir(oldPath, newPath);
  }

  const pjPath = path.join(newPath, 'plugin.json');
  const pj = readJsonSafe(pjPath) || {};
  const oldDisplay = pj.displayName;
  pj.name = newDirName;
  pj.displayName = options.displayName || (oldDisplay === oldDirName ? newDirName : newName);
  writeJson(pjPath, pj);

  const oldSkillsDir = path.join(oldPath, 'skills');
  const newSkillsDir = path.join(newPath, 'skills');
  const repointed =
    newDirName !== oldDirName
      ? repointCompanionLinks(env, (target) => {
          if (isSubPath(oldSkillsDir, target)) {
            const rel = path.relative(oldSkillsDir, target);
            return path.join(newSkillsDir, rel);
          }
          return null;
        })
      : [];

  return {
    oldDirName,
    newDirName,
    displayName: pj.displayName,
    repointedLinks: repointed,
  };
}

/**
 * Day-2 operation: move a skill from one plugin (or global dir) into another plugin + update companion links.
 */
export function moveSkill(env, skillName, targetPluginRaw) {
  const scan = scanEnvironment(env);
  const targetDirName = slugifyPluginName(targetPluginRaw);

  const targetExisting = scan.plugins.find((p) => p.dirName === targetDirName);
  if (targetExisting && targetExisting.externalManaged) {
    throw new Error(
      `Refusing to move skill into externally managed plugin "${targetDirName}" (${targetExisting.ownershipReason}).`
    );
  }

  // Locate the skill in an existing local plugin or global skill directory
  let srcPath = null;
  let folderName = null;
  let fromLocation = null;

  for (const p of scan.plugins) {
    if (p.externalManaged) continue;
    const found = p.skills.find((s) => s.folderName === skillName || s.skillName === skillName);
    if (found) {
      if (p.dirName === targetDirName) {
        throw new Error(`Skill "${found.folderName}" is already inside plugin "${targetDirName}".`);
      }
      srcPath = found.path;
      folderName = found.folderName;
      fromLocation = `plugin:${p.dirName}`;
      break;
    }
  }

  if (!srcPath) {
    const foundGlobal = scan.uniqueGlobalSkills.find(
      (s) => s.folderName === skillName || s.skillName === skillName
    );
    if (foundGlobal) {
      srcPath = foundGlobal.fullPath;
      folderName = foundGlobal.folderName;
      fromLocation = foundGlobal.sourceDirLabel;
    }
  }

  if (!srcPath) {
    throw new Error(`Skill not found in any local plugin or global directory: ${skillName}`);
  }

  const targetRoot = path.join(env.paths.pluginsDir, targetDirName);
  const targetSkillsDir = path.join(targetRoot, 'skills');
  ensureDir(targetSkillsDir);

  if (!fs.existsSync(path.join(targetRoot, 'plugin.json'))) {
    writeJson(path.join(targetRoot, 'plugin.json'), {
      name: targetDirName,
      displayName: targetDirName,
      description: `Local skill plugin: ${targetDirName}`,
      disabled: targetDirName !== 'core-kit' ? true : undefined,
    });
    writePackerMarker(targetRoot);
  }

  const dstPath = path.join(targetSkillsDir, folderName);
  if (entryExists(dstPath)) {
    throw new Error(`Skill "${folderName}" already exists in plugin "${targetDirName}".`);
  }

  const srcInfo = inspectEntry(srcPath);
  if (srcInfo.isLink) {
    copyDirDereferenced(srcInfo.resolvedTarget, dstPath);
    removeLinkOnly(srcPath);
  } else {
    moveRealDir(srcPath, dstPath);
  }

  const repointed = repointCompanionLinks(env, (target) => {
    if (samePath(target, srcPath)) return dstPath;
    return null;
  });

  // Persist preference in rules.json so future updates follow this placement
  saveSkillRule(env.paths.rulesFile, folderName, targetDirName);

  return {
    skill: folderName,
    from: fromLocation,
    to: targetDirName,
    dstPath,
    repointedLinks: repointed,
  };
}

/**
 * Day-2 operation: unpack a local plugin back to ~/.agents/skills (and restore any bundled MCP to global).
 */
export function unpackPlugin(env, pluginDirName) {
  const scan = scanEnvironment(env);
  const plugin = scan.plugins.find((p) => p.dirName === pluginDirName);
  if (!plugin) {
    throw new Error(`Plugin not found: ${pluginDirName}`);
  }
  if (plugin.externalManaged) {
    throw new Error(
      `Refusing to unpack externally managed plugin "${pluginDirName}" (${plugin.ownershipReason}).`
    );
  }

  const globalTargetDir = path.join(env.homeDir, '.agents', 'skills');
  ensureDir(globalTargetDir);

  const movedSkills = [];
  const repointedAll = [];

  for (const s of plugin.skills) {
    const dst = path.join(globalTargetDir, s.folderName);
    if (entryExists(dst)) {
      throw new Error(`Cannot unpack "${s.folderName}": already exists at ${dst}`);
    }
    const info = inspectEntry(s.path);
    if (info.isLink) {
      createDirLink(dst, info.resolvedTarget);
      removeLinkOnly(s.path);
    } else {
      moveRealDir(s.path, dst);
    }
    movedSkills.push({ folderName: s.folderName, dst });

    const repointed = repointCompanionLinks(env, (target) => {
      if (samePath(target, s.path)) return dst;
      return null;
    });
    repointedAll.push(...repointed);
  }

  // Restore bundled MCP servers back to global mcp_config.json
  const restoredMcps = [];
  const pluginMcpPath = path.join(plugin.path, 'mcp_config.json');
  if (fs.existsSync(pluginMcpPath)) {
    const pm = readJsonSafe(pluginMcpPath);
    if (pm?.mcpServers && Object.keys(pm.mcpServers).length > 0) {
      const gm = readJsonSafe(env.paths.mcpConfigFile) || { mcpServers: {} };
      if (!gm.mcpServers) gm.mcpServers = {};
      for (const [k, v] of Object.entries(pm.mcpServers)) {
        gm.mcpServers[k] = v;
        restoredMcps.push(k);
      }
      writeJson(env.paths.mcpConfigFile, gm);
    }
  }

  // Remove the unpacked plugin directory
  fs.rmSync(plugin.path, { recursive: true, force: true });

  return {
    pluginDirName,
    unpackedSkills: movedSkills.length,
    restoredMcps,
    repointedLinks: repointedAll,
  };
}

/**
 * Persist a custom skill -> plugin rule in ~/.gemini/config/.skill-packer/rules.json.
 */
export function saveSkillRule(rulesPath, skillFolderName, pluginDirName) {
  let data = { skillMap: {}, renameMap: {} };
  try {
    const existing = readJsonSafe(rulesPath);
    if (existing && typeof existing === 'object') {
      data = {
        skillMap: existing.skillMap && typeof existing.skillMap === 'object' ? existing.skillMap : {},
        renameMap: existing.renameMap && typeof existing.renameMap === 'object' ? existing.renameMap : {},
      };
    }
  } catch {
    // start fresh
  }
  data.skillMap[skillFolderName] = pluginDirName;
  writeJson(rulesPath, data);
}

/**
 * Scan all detected companion agents for broken symlinks/junctions and repoint them
 * to the skill's current location inside ~/.gemini/config/plugins/<plugin>/skills/<name>.
 */
export function repairBrokenCompanionLinks(env, scan, options = {}) {
  const dryRun = Boolean(options.dryRun);
  const pluginSkillMap = new Map();
  for (const p of scan.plugins) {
    for (const s of p.skills) {
      pluginSkillMap.set(s.folderName, s.path);
    }
  }

  const repaired = [];
  const unresolved = [];

  for (const broken of scan.companionBrokenLinks) {
    const folderName = broken.target ? path.basename(broken.target) : path.basename(broken.linkPath);
    const newTarget = pluginSkillMap.get(folderName);
    if (!newTarget || !fs.existsSync(path.join(newTarget, 'SKILL.md'))) {
      unresolved.push(broken);
      continue;
    }

    if (!dryRun) {
      removeLinkOnly(broken.linkPath);
      createDirLink(broken.linkPath, newTarget);
      if (!fs.existsSync(path.join(broken.linkPath, 'SKILL.md'))) {
        throw new Error(`Verification failed after repairing link: ${broken.linkPath} -> ${newTarget}`);
      }
    }

    repaired.push({
      agent: broken.agent,
      linkPath: broken.linkPath,
      oldTarget: broken.target,
      newTarget,
    });
  }

  return { dryRun, repaired, unresolved };
}
