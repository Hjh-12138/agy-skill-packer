import fs from 'node:fs';
import path from 'node:path';
import {
  inspectEntry,
  isSubPath,
  readJsonSafe,
  readUtf8,
  samePath,
} from './fs-safe.mjs';

export const PACKER_MARKER_FILE = '.agy-packer.json';

/**
 * Parse YAML frontmatter and leading body lines from a SKILL.md file (zero dependencies).
 */
export function parseSkillFrontmatter(skillMdPath) {
  if (!fs.existsSync(skillMdPath)) {
    return {
      name: null,
      description: '',
      version: null,
      fields: {},
      rawFrontmatter: '',
      headSnippet: '',
      bytes: 0,
    };
  }
  const stat = fs.statSync(skillMdPath);
  const full = readUtf8(skillMdPath);
  const headSnippet = full.split(/\r?\n/).slice(0, 35).join('\n');
  const match = full.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) {
    return {
      name: null,
      description: '',
      version: null,
      fields: {},
      rawFrontmatter: '',
      headSnippet,
      bytes: stat.size,
    };
  }

  const fm = match[1];
  const lines = fm.split(/\r?\n/);
  const fields = {};
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) {
      i++;
      continue;
    }
    const key = kv[1];
    let val = kv[2].trim();

    if (val === '|' || val === '|-' || val === '>' || val === '>-' || val === '') {
      const blockLines = [];
      i++;
      while (i < lines.length && (/^\s+/.test(lines[i]) || lines[i].trim() === '')) {
        if (lines[i].trim() !== '') {
          blockLines.push(lines[i].trim());
        }
        i++;
      }
      fields[key] = blockLines.join(' ').trim();
      continue;
    }

    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    fields[key] = val;
    i++;
  }

  return {
    name: fields.name || null,
    description: fields.description || '',
    version: fields.version || null,
    fields,
    rawFrontmatter: fm,
    headSnippet,
    bytes: stat.size,
  };
}

/**
 * Rough token estimate for text (handles mixed CJK & Latin/ASCII).
 */
export function estimateTextTokens(text) {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk++;
    } else {
      other++;
    }
  }
  return Math.ceil(cjk * 0.85 + other * 0.25);
}

/**
 * Rough token estimate for a skill's system-prompt index line (`- name (path): description`).
 */
export function estimateIndexTokens(name, skillPath, description) {
  return estimateTextTokens(`- ${name || ''} (${skillPath || ''}): ${description || ''}`) + 6;
}

/**
 * Read ~/.agents/.skill-lock.json if present.
 */
export function readSkillLock(lockPath) {
  const map = new Map();
  const data = readJsonSafe(lockPath);
  if (!data || typeof data !== 'object' || !data.skills || typeof data.skills !== 'object') {
    return map;
  }
  for (const [skillName, info] of Object.entries(data.skills)) {
    const source = typeof info?.source === 'string' ? info.source : '';
    const parts = source.split('/').filter(Boolean);
    const owner = parts.length >= 2 ? parts[0] : null;
    const repo = parts.length >= 2 ? parts[1] : parts[0] || null;
    map.set(skillName, {
      source,
      owner,
      repo,
      sourceUrl: info?.sourceUrl || null,
    });
  }
  return map;
}

/**
 * Read ~/.gemini/config/config.json (read-only, graceful fallback on permission or syntax error)
 * to discover real UI plugin enable/disable overrides.
 */
export function readUiPluginOverrides(configPath) {
  const overrides = new Map();
  let readable = false;
  try {
    const cfg = readJsonSafe(configPath);
    if (cfg && typeof cfg === 'object') {
      readable = true;
      if (cfg.plugins && typeof cfg.plugins === 'object') {
        for (const [dirName, entry] of Object.entries(cfg.plugins)) {
          if (typeof entry?.enabled === 'boolean') {
            overrides.set(dirName, entry.enabled);
          }
        }
      }
    }
  } catch {
    readable = false;
  }
  return { readable, overrides };
}

/**
 * Determine whether an existing plugin directory looks externally managed
 * (e.g. Marketplace / git clone) so we never silently inject loose skills into it.
 */
function detectPluginOwnership(pRoot, manifest) {
  if (fs.existsSync(path.join(pRoot, PACKER_MARKER_FILE))) {
    return { managedByPacker: true, externalManaged: false, reason: 'packer-marker' };
  }
  if (fs.existsSync(path.join(pRoot, '.git'))) {
    return { managedByPacker: false, externalManaged: true, reason: 'git-repo' };
  }
  // Real official Antigravity Marketplace plugin files (e.g., gdrive, figma, etc.)
  if (
    fs.existsSync(path.join(pRoot, 'auth.json')) ||
    fs.existsSync(path.join(pRoot, 'binaries.json')) ||
    fs.existsSync(path.join(pRoot, 'policy.json'))
  ) {
    return { managedByPacker: false, externalManaged: true, reason: 'official-plugin-bundle' };
  }
  if (
    manifest &&
    (manifest.$schema ||
      manifest.extensions ||
      manifest.suggestedPrompts ||
      manifest.logo ||
      manifest.version ||
      manifest.catalogId ||
      manifest.marketplaceId ||
      manifest.marketplace ||
      manifest.publisher ||
      manifest.author ||
      manifest.homepage ||
      manifest.repository)
  ) {
    return { managedByPacker: false, externalManaged: true, reason: 'marketplace-metadata' };
  }
  return { managedByPacker: false, externalManaged: false, reason: 'local-plugin' };
}

/**
 * Scan cached MCP tool schemas under ~/.gemini/antigravity/mcp/<server>/.
 */
function scanMcpCacheInfo(mcpCacheDir, serverName) {
  const dir = path.join(mcpCacheDir, serverName);
  if (!fs.existsSync(dir)) {
    return { cachedToolCount: 0, schemaBytes: 0, estimatedLazyTokens: 0 };
  }
  try {
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    let schemaBytes = 0;
    let nameTokens = 0;
    for (const f of files) {
      const full = path.join(dir, f);
      try {
        schemaBytes += fs.statSync(full).size;
      } catch {
        // ignore unreadable file
      }
      nameTokens += Math.max(3, Math.ceil(f.length / 4));
    }
    return {
      cachedToolCount: files.length,
      schemaBytes,
      estimatedLazyTokens: nameTokens,
    };
  } catch {
    return { cachedToolCount: 0, schemaBytes: 0, estimatedLazyTokens: 0 };
  }
}

/**
 * Scan global always-on rules (~/.gemini/config/GEMINI.md, AGENTS.md, rules/*.md).
 */
function scanGlobalRules(env) {
  const files = [];
  const candidates = [
    path.join(env.paths.geminiConfigDir, 'GEMINI.md'),
    path.join(env.paths.geminiConfigDir, 'AGENTS.md'),
  ];
  if (fs.existsSync(env.paths.globalRulesDir)) {
    try {
      for (const f of fs.readdirSync(env.paths.globalRulesDir).sort()) {
        if (f.endsWith('.md')) {
          candidates.push(path.join(env.paths.globalRulesDir, f));
        }
      }
    } catch {
      // ignore
    }
  }

  let totalTokens = 0;
  let totalBytes = 0;
  for (const fp of candidates) {
    if (!fs.existsSync(fp)) continue;
    try {
      const content = readUtf8(fp);
      const bytes = Buffer.byteLength(content, 'utf8');
      const tokens = estimateTextTokens(content);
      totalBytes += bytes;
      totalTokens += tokens;
      files.push({ path: fp, name: path.basename(fp), bytes, estimatedTokens: tokens });
    } catch {
      // ignore
    }
  }
  return { files, totalBytes, estimatedTokens: totalTokens };
}

/**
 * Scan the entire Antigravity environment: global skills, existing plugins (with UI config.json state),
 * global rules, global MCP servers, companion agent links, duplicates, and context overhead.
 */
export function scanEnvironment(env) {
  const lockMap = readSkillLock(env.paths.skillLockFile);
  const { readable: uiConfigReadable, overrides: uiOverrides } = readUiPluginOverrides(env.paths.configFile);

  // 1. Scan all loose global skill entries across every existing global skill directory
  const rawEntries = [];
  for (const dirInfo of env.globalSkillDirs) {
    if (!fs.existsSync(dirInfo.path)) continue;
    let names;
    try {
      names = fs.readdirSync(dirInfo.path);
    } catch {
      continue;
    }

    for (const folderName of names.sort()) {
      if (folderName.startsWith('.')) continue;
      const fullPath = path.join(dirInfo.path, folderName);
      const entry = inspectEntry(fullPath);
      if (!entry.isDir && !entry.broken) continue;

      const skillMdPath = path.join(fullPath, 'SKILL.md');
      const hasSkillMd = !entry.broken && fs.existsSync(skillMdPath);
      const meta = hasSkillMd
        ? parseSkillFrontmatter(skillMdPath)
        : { name: null, description: '', version: null, fields: {}, rawFrontmatter: '', headSnippet: '', bytes: 0 };

      rawEntries.push({
        folderName,
        sourceDirId: dirInfo.id,
        sourceDirLabel: dirInfo.label,
        sourceDirPath: dirInfo.path,
        fullPath,
        isLink: entry.isLink,
        linkTarget: entry.target,
        resolvedTarget: entry.resolvedTarget,
        broken: entry.broken,
        hasSkillMd,
        skillMdBytes: meta.bytes,
        skillName: meta.name || folderName,
        description: meta.description,
        version: meta.version,
        frontmatterFields: meta.fields,
        headSnippet: meta.headSnippet,
        lockInfo: lockMap.get(folderName) || lockMap.get(meta.name) || null,
        estimatedTokens: hasSkillMd
          ? estimateIndexTokens(meta.name || folderName, fullPath, meta.description)
          : 0,
      });
    }
  }

  // 2. Deduplicate by folderName
  const byFolder = new Map();
  for (const item of rawEntries) {
    if (!byFolder.has(item.folderName)) {
      byFolder.set(item.folderName, []);
    }
    byFolder.get(item.folderName).push(item);
  }

  const canonicalGlobalSkills = [];
  const crossDirDuplicates = [];
  const brokenEntries = [];

  for (const [, copies] of byFolder.entries()) {
    const validCopies = copies.filter((c) => !c.broken && c.hasSkillMd);
    const brokenCopies = copies.filter((c) => c.broken);
    brokenEntries.push(...brokenCopies);
    if (validCopies.length === 0) continue;

    validCopies.sort((a, b) => {
      if (a.isLink !== b.isLink) return a.isLink ? 1 : -1;
      if (a.sourceDirId !== b.sourceDirId) {
        return a.sourceDirId === 'agents-global' ? -1 : 1;
      }
      return b.skillMdBytes - a.skillMdBytes;
    });

    const primary = { ...validCopies[0], duplicates: validCopies.slice(1) };
    canonicalGlobalSkills.push(primary);
    for (const dup of validCopies.slice(1)) {
      crossDirDuplicates.push({ kind: 'same-folder', primary, duplicate: dup });
    }
  }

  // 3. Detect YAML `name` collisions across different folder names
  const bySkillName = new Map();
  for (const skill of canonicalGlobalSkills) {
    if (!bySkillName.has(skill.skillName)) {
      bySkillName.set(skill.skillName, []);
    }
    bySkillName.get(skill.skillName).push(skill);
  }

  const nameCollisions = [];
  const duplicateFolderSet = new Set();
  for (const [skillName, list] of bySkillName.entries()) {
    if (list.length <= 1) continue;
    list.sort((a, b) => {
      const aExact = a.folderName === skillName ? 0 : 1;
      const bExact = b.folderName === skillName ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      return b.skillMdBytes - a.skillMdBytes;
    });
    const winner = list[0];
    for (const loser of list.slice(1)) {
      duplicateFolderSet.add(loser.folderName);
      nameCollisions.push({
        kind: 'yaml-name-collision',
        skillName,
        primary: winner,
        duplicate: loser,
      });
    }
  }

  const uniqueGlobalSkills = canonicalGlobalSkills.filter((s) => !duplicateFolderSet.has(s.folderName));

  // 4. Scan existing local plugins in ~/.gemini/config/plugins (incorporating UI config.json overrides)
  const plugins = [];
  if (fs.existsSync(env.paths.pluginsDir)) {
    for (const dirName of fs.readdirSync(env.paths.pluginsDir).sort()) {
      const pRoot = path.join(env.paths.pluginsDir, dirName);
      const pEntry = inspectEntry(pRoot);
      if (!pEntry.isDir) continue;
      const pjPath = path.join(pRoot, 'plugin.json');
      if (!fs.existsSync(pjPath)) continue;

      let manifest;
      try {
        manifest = readJsonSafe(pjPath);
      } catch {
        manifest = { name: dirName, parseError: true };
      }

      const ownership = detectPluginOwnership(pRoot, manifest);

      const skillsDir = path.join(pRoot, 'skills');
      const pluginSkills = [];
      let pluginTokens = 0;
      if (fs.existsSync(skillsDir)) {
        for (const sName of fs.readdirSync(skillsDir).sort()) {
          const sPath = path.join(skillsDir, sName);
          const sEntry = inspectEntry(sPath);
          if (!sEntry.isDir) continue;
          const smPath = path.join(sPath, 'SKILL.md');
          if (!fs.existsSync(smPath)) continue;
          const meta = parseSkillFrontmatter(smPath);
          const tokens = estimateIndexTokens(meta.name || sName, smPath, meta.description);
          pluginTokens += tokens;
          pluginSkills.push({
            folderName: sName,
            skillName: meta.name || sName,
            path: sPath,
            estimatedTokens: tokens,
          });
        }
      }

      const mcpFile = path.join(pRoot, 'mcp_config.json');
      const mcpJson = fs.existsSync(mcpFile) ? readJsonSafe(mcpFile) : null;
      const mcpServers = mcpJson?.mcpServers
        ? Object.keys(mcpJson.mcpServers).map((name) => ({
            name,
            ...scanMcpCacheInfo(env.paths.mcpCacheDir, name),
          }))
        : [];

      const manifestDisabled = manifest?.disabled === true;
      const hasUiOverride = uiOverrides.has(dirName);
      const effectiveDisabled = hasUiOverride ? !uiOverrides.get(dirName) : manifestDisabled;

      plugins.push({
        dirName,
        path: pRoot,
        name: manifest?.name || dirName,
        displayName: manifest?.displayName || manifest?.name || dirName,
        description: manifest?.description || '',
        manifestDisabled,
        disabled: effectiveDisabled,
        uiOverride: hasUiOverride,
        managedByPacker: ownership.managedByPacker,
        externalManaged: ownership.externalManaged,
        ownershipReason: ownership.reason,
        parseError: Boolean(manifest?.parseError),
        skills: pluginSkills,
        estimatedTokens: pluginTokens,
        mcpServers: mcpServers.map((m) => m.name),
        mcpDetails: mcpServers,
      });
    }
  }

  // 5. Scan global MCP config (+ cached tool count from ~/.gemini/antigravity/mcp/)
  const globalMcpServers = [];
  if (fs.existsSync(env.paths.mcpConfigFile)) {
    try {
      const mcpJson = readJsonSafe(env.paths.mcpConfigFile);
      if (mcpJson?.mcpServers && typeof mcpJson.mcpServers === 'object') {
        for (const [serverName, cfg] of Object.entries(mcpJson.mcpServers)) {
          globalMcpServers.push({
            name: serverName,
            transport: cfg?.url || cfg?.serverUrl ? 'http' : 'stdio',
            command: cfg?.command || cfg?.url || cfg?.serverUrl || '',
            config: cfg,
            ...scanMcpCacheInfo(env.paths.mcpCacheDir, serverName),
          });
        }
      }
    } catch {
      // Ignore invalid global MCP JSON gracefully
    }
  }

  // 6. Scan global always-on rules
  const globalRules = scanGlobalRules(env);

  // 7. Scan built-in skills count
  let builtinSkillCount = 0;
  if (fs.existsSync(env.paths.builtinSkillsDir)) {
    try {
      builtinSkillCount = fs
        .readdirSync(env.paths.builtinSkillsDir)
        .filter((n) => fs.existsSync(path.join(env.paths.builtinSkillsDir, n, 'SKILL.md'))).length;
    } catch {
      builtinSkillCount = 0;
    }
  }

  // 8. Audit companion agents for links pointing into global dirs or plugins, plus broken links
  const globalDirPaths = env.globalSkillDirs
    .filter((d) => fs.existsSync(d.path))
    .map((d) => d.path);
  const companionLinks = [];
  const companionBrokenLinks = [];
  const directAgentsScannersPresent = env.companionAgents.filter(
    (a) => fs.existsSync(a.skillsDir) && a.directAgentsScanner
  );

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
      if (info.broken) {
        companionBrokenLinks.push({ agent: agent.name, agentId: agent.id, linkPath, target: info.target });
        continue;
      }
      if (!info.isLink || !info.resolvedTarget) continue;

      const matchedGlobalDir = globalDirPaths.find(
        (gd) => isSubPath(gd, info.resolvedTarget) || samePath(gd, path.dirname(info.resolvedTarget))
      );
      if (matchedGlobalDir) {
        companionLinks.push({
          agentId: agent.id,
          agentName: agent.name,
          linkName: entryName,
          linkPath,
          target: info.resolvedTarget,
          targetFolderName: path.basename(info.resolvedTarget),
          sourceGlobalDir: matchedGlobalDir,
        });
      }
    }
  }

  // 9. Calculate active context estimates
  const globalSkillTokens = uniqueGlobalSkills.reduce((sum, s) => sum + s.estimatedTokens, 0);
  const enabledPluginSkills = plugins
    .filter((p) => !p.disabled)
    .reduce((sum, p) => sum + p.skills.length, 0);
  const enabledPluginTokens = plugins
    .filter((p) => !p.disabled)
    .reduce((sum, p) => sum + p.estimatedTokens, 0);
  const activeMcpLazyTokens =
    globalMcpServers.reduce((sum, m) => sum + m.estimatedLazyTokens, 0) +
    plugins
      .filter((p) => !p.disabled)
      .reduce((sum, p) => sum + p.mcpDetails.reduce((s, m) => s + m.estimatedLazyTokens, 0), 0);

  const windowsJunctionWarnings = uniqueGlobalSkills.filter(
    (s) => env.platform === 'win32' && s.isLink
  );

  return {
    env,
    uiConfigReadable,
    rawGlobalCount: rawEntries.length,
    uniqueGlobalSkills,
    crossDirDuplicates,
    nameCollisions,
    brokenEntries,
    windowsJunctionWarnings,
    plugins,
    globalMcpServers,
    globalRules,
    builtinSkillCount,
    companionLinks,
    companionBrokenLinks,
    directAgentsScannersPresent,
    summary: {
      looseGlobalCount: uniqueGlobalSkills.length,
      pluginCount: plugins.length,
      enabledPluginCount: plugins.filter((p) => !p.disabled).length,
      totalActiveSkills: builtinSkillCount + uniqueGlobalSkills.length + enabledPluginSkills,
      estimatedGlobalSkillTokens: globalSkillTokens,
      estimatedEnabledPluginTokens: enabledPluginTokens,
      estimatedTotalSkillTokens: globalSkillTokens + enabledPluginTokens,
      estimatedGlobalRulesTokens: globalRules.estimatedTokens,
      estimatedActiveMcpTokens: activeMcpLazyTokens,
      estimatedCustomBaselineTokens:
        globalSkillTokens + enabledPluginTokens + globalRules.estimatedTokens + activeMcpLazyTokens,
      globalMcpCount: globalMcpServers.length,
      companionLinksAtRisk: companionLinks.length,
    },
  };
}
