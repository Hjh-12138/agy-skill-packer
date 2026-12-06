import fs from 'node:fs';
import path from 'node:path';
import {
  createDirLink,
  ensureDir,
  entryExists,
  inspectEntry,
  moveRealDir,
  readJsonSafe,
  removeLinkOnly,
  writeJson,
} from './fs-safe.mjs';

/**
 * List available rollback manifests newest-first.
 */
export function listHistory(env) {
  if (!fs.existsSync(env.paths.historyDir)) return [];
  return fs
    .readdirSync(env.paths.historyDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .reverse()
    .map((file) => {
      const fullPath = path.join(env.paths.historyDir, file);
      const data = readJsonSafe(fullPath);
      return {
        runId: data?.runId || file.replace(/\.json$/, ''),
        createdAt: data?.createdAt || '',
        file: fullPath,
        skillCount: data?.skillOps?.length || 0,
        mcpCount: data?.mcpOps?.length || 0,
        linkCount: (data?.repairedLinks?.length || 0) + (data?.syncedLinks?.length || 0),
        partialFailure: Boolean(data?.partialFailure),
        rolledBack: Boolean(data?.rolledBackAt),
      };
    });
}

/**
 * Roll back a recorded pack run (defaults to latest non-rolled-back run).
 */
export function rollbackRun(env, runId = 'latest') {
  const history = listHistory(env);
  if (history.length === 0) {
    throw new Error('No migration history found to roll back.');
  }

  let chosen;
  if (!runId || runId === 'latest') {
    chosen = history.find((h) => !h.rolledBack) || history[0];
  } else {
    chosen = history.find((h) => h.runId === runId);
  }
  if (!chosen) {
    throw new Error(`Migration run not found: ${runId}`);
  }

  const manifest = readJsonSafe(chosen.file);
  if (manifest.rolledBackAt) {
    throw new Error(`Run ${manifest.runId} was already rolled back at ${manifest.rolledBackAt}.`);
  }

  const restored = {
    skills: 0,
    duplicates: 0,
    collisions: 0,
    mcps: 0,
    links: 0,
    syncedLinksRemoved: 0,
    removedPlugins: 0,
  };

  // 1. Remove any newly created --sync-agent mirror links
  for (const syncLink of manifest.syncedLinks || []) {
    if (!entryExists(syncLink.linkPath)) continue;
    const info = inspectEntry(syncLink.linkPath);
    if (info.isLink) {
      removeLinkOnly(syncLink.linkPath);
      restored.syncedLinksRemoved++;
    }
  }

  // 2. Restore skills back to their original global locations
  for (const op of [...(manifest.skillOps || [])].reverse()) {
    ensureDir(path.dirname(op.srcPath));
    if (op.wasLink) {
      if (entryExists(op.dstPath)) {
        const dstInfo = inspectEntry(op.dstPath);
        if (dstInfo.isLink) {
          removeLinkOnly(op.dstPath);
        } else {
          fs.rmSync(op.dstPath, { recursive: true, force: true });
        }
      }
      if (!entryExists(op.srcPath) && op.originalLinkTarget) {
        createDirLink(op.srcPath, op.originalLinkTarget);
      }
    } else {
      if (entryExists(op.dstPath) && !entryExists(op.srcPath)) {
        moveRealDir(op.dstPath, op.srcPath);
      }
    }

    if (op.replacedBackupPath && entryExists(op.replacedBackupPath) && !entryExists(op.dstPath)) {
      moveRealDir(op.replacedBackupPath, op.dstPath);
    }
    restored.skills++;
  }

  // 3. Restore cross-dir duplicates
  for (const dup of manifest.duplicateCleanups || []) {
    if (entryExists(dup.path)) continue;
    if (dup.wasLink && dup.originalLinkTarget) {
      createDirLink(dup.path, dup.originalLinkTarget);
      restored.duplicates++;
    } else if (dup.backupPath && entryExists(dup.backupPath)) {
      moveRealDir(dup.backupPath, dup.path);
      restored.duplicates++;
    }
  }

  // 4. Restore collision backups
  for (const col of manifest.collisionBackups || []) {
    if (entryExists(col.srcPath)) continue;
    if (col.wasLink && col.originalLinkTarget) {
      createDirLink(col.srcPath, col.originalLinkTarget);
      restored.collisions++;
    } else if (col.backupPath && entryExists(col.backupPath)) {
      moveRealDir(col.backupPath, col.srcPath);
      restored.collisions++;
    }
  }

  // 5. Restore bundled MCP configs back to global mcp_config.json
  for (const mcp of manifest.mcpOps || []) {
    const pluginMcp = readJsonSafe(mcp.pluginMcpPath);
    const globalMcp = readJsonSafe(mcp.globalMcpPath) || { mcpServers: {} };
    if (!globalMcp.mcpServers) globalMcp.mcpServers = {};

    if (pluginMcp?.mcpServers?.[mcp.serverName]) {
      globalMcp.mcpServers[mcp.serverName] = pluginMcp.mcpServers[mcp.serverName];
      delete pluginMcp.mcpServers[mcp.serverName];
      writeJson(mcp.globalMcpPath, globalMcp);
      if (Object.keys(pluginMcp.mcpServers).length === 0) {
        fs.rmSync(mcp.pluginMcpPath, { force: true });
      } else {
        writeJson(mcp.pluginMcpPath, pluginMcp);
      }
      restored.mcps++;
    }
  }

  // 6. Repoint companion agent links back to their old targets
  for (const link of manifest.repairedLinks || []) {
    if (!entryExists(link.linkPath)) continue;
    const info = inspectEntry(link.linkPath);
    if (info.isLink) {
      removeLinkOnly(link.linkPath);
      createDirLink(link.linkPath, link.oldTarget);
      restored.links++;
    }
  }

  // 7. Remove newly created plugins that are now empty
  for (const created of manifest.createdPlugins || []) {
    const pSkills = path.join(created.path, 'skills');
    const remainingSkills = fs.existsSync(pSkills) ? fs.readdirSync(pSkills).length : 0;
    const hasMcp = fs.existsSync(path.join(created.path, 'mcp_config.json'));
    if (remainingSkills === 0 && !hasMcp && fs.existsSync(created.path)) {
      fs.rmSync(created.path, { recursive: true, force: true });
      restored.removedPlugins++;
    }
  }

  manifest.rolledBackAt = new Date().toISOString();
  writeJson(chosen.file, manifest);

  return {
    runId: manifest.runId,
    restored,
  };
}
