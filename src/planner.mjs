import path from 'node:path';
import { readJsonSafe } from './fs-safe.mjs';

/**
 * Sanitize a plugin directory slug: lowercase alphanumeric + hyphens, <= 48 chars.
 */
export function slugifyPluginName(raw) {
  const cleaned = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'custom-kit';
}

/**
 * Load user custom grouping rules from ~/.gemini/config/.skill-packer/rules.json if present.
 * Format: { skillMap: { "skill-folder": "plugin-dir" }, renameMap: { "repo-slug": "custom-slug" } }
 */
export function loadCustomRules(rulesPath) {
  try {
    const raw = readJsonSafe(rulesPath);
    if (raw && typeof raw === 'object') {
      return {
        skillMap: raw.skillMap && typeof raw.skillMap === 'object' ? raw.skillMap : {},
        renameMap: raw.renameMap && typeof raw.renameMap === 'object' ? raw.renameMap : {},
      };
    }
  } catch {
    // ignore malformed rules file gracefully
  }
  return { skillMap: {}, renameMap: {} };
}

/**
 * Build a deterministic, human-readable migration plan for loose global skills
 * (and optional global MCP servers) into Antigravity local plugins.
 */
export function buildPackPlan(scan, options = {}) {
  const {
    onlySkills = null,        // string[] | null
    targetPlugin = null,      // string | null (force all matched skills into one plugin)
    enablePlugins = null,     // Set<string> | null
    allDisabled = false,      // boolean
    bundleMcps = [],          // Array<{ serverName, pluginName }>
    syncAgents = [],          // string[] (companion agent IDs to mirror packed skills into)
    linkMode = 'auto',        // 'auto' | 'copy' | 'symlink'
    minSuiteSize = 2,         // minimum skills from same repo/prefix to auto-form a dedicated plugin
  } = options;

  const customRules = loadCustomRules(scan.env.paths.rulesFile);

  const existingByDir = new Map(scan.plugins.map((p) => [p.dirName, p]));
  const existingSkillToPlugin = new Map();
  for (const p of scan.plugins) {
    // Never auto-route loose skills into externally managed Marketplace/git plugins
    if (p.externalManaged) continue;
    for (const s of p.skills) {
      existingSkillToPlugin.set(s.folderName, p.dirName);
    }
  }

  // Filter loose skills if --skill was specified
  let skillsToPack = scan.uniqueGlobalSkills;
  if (onlySkills && onlySkills.length > 0) {
    const wanted = new Set(onlySkills.map((s) => s.toLowerCase()));
    skillsToPack = skillsToPack.filter(
      (s) => wanted.has(s.folderName.toLowerCase()) || wanted.has(s.skillName.toLowerCase())
    );
  }

  // Pre-count lockfile repo frequencies, external link repo frequencies, and hyphen prefix frequencies
  const repoCounts = new Map();
  const extRepoCounts = new Map();
  const prefixCounts = new Map();

  for (const s of skillsToPack) {
    if (s.lockInfo?.repo) {
      const slug = slugifyPluginName(s.lockInfo.repo);
      repoCounts.set(slug, (repoCounts.get(slug) || 0) + 1);
    }
    const extRepo = inferRepoFromExternalLink(s);
    if (extRepo) {
      extRepoCounts.set(extRepo, (extRepoCounts.get(extRepo) || 0) + 1);
    }
    const prefix = extractPrefix(s.folderName);
    if (prefix) {
      prefixCounts.set(prefix, (prefixCounts.get(prefix) || 0) + 1);
    }
  }

  const groups = new Map();
  const marketplaceCollisionsAvoided = [];

  const resolveSafePluginDir = (rawSlug) => {
    let slug = slugifyPluginName(rawSlug);
    if (customRules.renameMap[slug]) {
      slug = slugifyPluginName(customRules.renameMap[slug]);
    }
    const existing = existingByDir.get(slug);
    if (existing && existing.externalManaged) {
      const safeSlug = slugifyPluginName(`local-${slug}`);
      if (!marketplaceCollisionsAvoided.some((c) => c.original === slug)) {
        marketplaceCollisionsAvoided.push({
          original: slug,
          redirectedTo: safeSlug,
          reason: existing.ownershipReason,
        });
      }
      return safeSlug;
    }
    return slug;
  };

  const ensureGroup = (rawPluginDir, displayName, reasonHint) => {
    const slug = resolveSafePluginDir(rawPluginDir);
    if (!groups.has(slug)) {
      const existing = existingByDir.get(slug);
      let disabled;
      if (enablePlugins && enablePlugins.has(slug)) {
        disabled = false;
      } else if (existing) {
        disabled = existing.manifestDisabled;
      } else if (allDisabled) {
        disabled = true;
      } else {
        disabled = slug !== 'core-kit';
      }

      groups.set(slug, {
        pluginDir: slug,
        displayName: existing?.displayName || (slug !== slugifyPluginName(rawPluginDir) ? slug : displayName || slug),
        description: existing?.description || reasonHint || '',
        isExisting: Boolean(existing),
        existingSkillCount: existing ? existing.skills.length : 0,
        disabled,
        skills: [],
        mcps: [],
      });
    }
    return groups.get(slug);
  };

  for (const skill of skillsToPack) {
    const assigned = assignSkillToPlugin(skill, {
      targetPlugin,
      customRules,
      existingSkillToPlugin,
      existingByDir,
      repoCounts,
      extRepoCounts,
      prefixCounts,
      minSuiteSize,
    });
    const group = ensureGroup(assigned.pluginDir, assigned.displayName, assigned.descriptionHint);
    group.skills.push({
      ...skill,
      assignReason: assigned.reason,
    });
  }

  // Attach requested MCP servers to target plugins
  const globalMcpByName = new Map(scan.globalMcpServers.map((m) => [m.name, m]));
  for (const { serverName, pluginName } of bundleMcps) {
    const mcp = globalMcpByName.get(serverName);
    if (!mcp) {
      throw new Error(`Global MCP server not found in mcp_config.json: ${serverName}`);
    }
    const group = ensureGroup(pluginName, pluginName, `Bundled MCP server: ${serverName}`);
    group.mcps.push(mcp);
  }

  // Auto-populate clean descriptions for brand-new plugins
  for (const g of groups.values()) {
    if (!g.isExisting && !g.description) {
      const names = g.skills.slice(0, 5).map((s) => s.skillName);
      const more = g.skills.length > 5 ? ` (+${g.skills.length - 5} more, ${g.skills.length} skills)` : ` (${g.skills.length} skills)`;
      const mcpNote = g.mcps.length > 0 ? ` + MCP[${g.mcps.map((m) => m.name).join(', ')}]` : '';
      g.description = `${g.displayName}: ${names.join(', ')}${more}${mcpNote}`;
    }
  }

  // Validate requested syncAgents
  const agentMap = new Map(scan.env.companionAgents.map((a) => [a.id, a]));
  const resolvedSyncAgents = [];
  for (const agentId of syncAgents) {
    const normalized = agentId.toLowerCase().trim();
    const agent = agentMap.get(normalized);
    if (!agent) {
      throw new Error(
        `Unknown companion agent for --sync-agent: "${agentId}". Supported: ${[...agentMap.keys()].join(', ')}`
      );
    }
    resolvedSyncAgents.push(agent);
  }

  const plannedFolderSet = new Set(skillsToPack.map((s) => s.folderName));
  const collisionsToBackup = scan.nameCollisions.filter((c) =>
    plannedFolderSet.has(c.primary.folderName)
  );
  const linksToRepair = scan.companionLinks.filter((l) =>
    plannedFolderSet.has(l.targetFolderName)
  );

  const sortedGroups = [...groups.values()].sort((a, b) => {
    if (a.disabled !== b.disabled) return a.disabled ? 1 : -1;
    return b.skills.length - a.skills.length || a.pluginDir.localeCompare(b.pluginDir);
  });

  return {
    groups: sortedGroups,
    totalSkillsToPack: skillsToPack.length,
    collisionsToBackup,
    linksToRepair,
    marketplaceCollisionsAvoided,
    syncAgents: resolvedSyncAgents,
    linkMode,
    mcpsToBundle: bundleMcps.map((b) => ({ ...b, exists: globalMcpByName.has(b.serverName) })),
  };
}

function assignSkillToPlugin(skill, ctx) {
  const {
    targetPlugin,
    customRules,
    existingSkillToPlugin,
    existingByDir,
    repoCounts,
    extRepoCounts,
    prefixCounts,
    minSuiteSize,
  } = ctx;

  // 1. Explicit CLI --plugin override
  if (targetPlugin) {
    return { pluginDir: targetPlugin, displayName: targetPlugin, reason: 'explicit --plugin' };
  }

  // 2. Saved user rule in .skill-packer/rules.json
  if (customRules.skillMap[skill.folderName]) {
    const p = customRules.skillMap[skill.folderName];
    return { pluginDir: p, displayName: p, reason: 'custom rules.json' };
  }

  // 3. Skill already lives in an existing local plugin (incremental update)
  if (existingSkillToPlugin.has(skill.folderName)) {
    const pDir = existingSkillToPlugin.get(skill.folderName);
    return {
      pluginDir: pDir,
      displayName: existingByDir.get(pDir)?.displayName || pDir,
      reason: 'matches existing plugin',
    };
  }

  // 4. Source repository recorded in ~/.agents/.skill-lock.json
  if (skill.lockInfo?.repo) {
    const repoSlug = slugifyPluginName(skill.lockInfo.repo);
    const existingLocal = existingByDir.get(repoSlug);
    if ((existingLocal && !existingLocal.externalManaged) || (repoCounts.get(repoSlug) || 0) >= minSuiteSize) {
      return {
        pluginDir: repoSlug,
        displayName: skill.lockInfo.repo,
        reason: `skill-lock repo (${skill.lockInfo.source})`,
      };
    }
  }

  // 5. External symlink/junction pointing into <repo>/skills/<skill>
  const extRepo = inferRepoFromExternalLink(skill);
  if (extRepo) {
    const existingLocal = existingByDir.get(extRepo);
    if ((existingLocal && !existingLocal.externalManaged) || (extRepoCounts.get(extRepo) || 0) >= minSuiteSize) {
      return { pluginDir: extRepo, displayName: extRepo, reason: `linked suite (${extRepo})` };
    }
  }

  // 6. Suite markers in SKILL.md frontmatter or leading lines (handles non-lockfile suites like gstack)
  const snippet = skill.headSnippet || '';
  const fmFields = skill.frontmatterFields || {};
  if (
    /\(gstack\)/i.test(skill.description) ||
    Boolean(fmFields['preamble-tier']) ||
    /AUTO-GENERATED from SKILL\.md\.tmpl/i.test(snippet) ||
    skill.folderName === '_gstack-command' ||
    skill.folderName === 'gstack-upgrade' ||
    skill.folderName === 'open-gstack-browser'
  ) {
    return { pluginDir: 'gstack', displayName: 'gstack', reason: 'gstack suite marker' };
  }
  if (/cheat-on-content/i.test(skill.description) || skill.folderName.startsWith('cheat-')) {
    return { pluginDir: 'cheat-on-content', displayName: 'cheat-on-content', reason: 'cheat-on-content suite' };
  }
  if (/dontbesilent|dbskill/i.test(skill.description) || skill.folderName === 'dbs' || skill.folderName.startsWith('dbs-')) {
    return { pluginDir: 'dbskill', displayName: 'dbskill', reason: 'dbskill suite marker' };
  }
  if (skill.folderName === 'reverse-engineer-anything' || /\bwith REA\b/.test(skill.description)) {
    return { pluginDir: 'rea', displayName: 'REA', reason: 'REA reverse-engineering suite' };
  }

  // 7. Generic prefix clustering (>= 3 skills sharing `<prefix>-*`)
  const prefix = extractPrefix(skill.folderName);
  if (prefix) {
    const existingLocal = existingByDir.get(prefix);
    if ((existingLocal && !existingLocal.externalManaged) || (prefixCounts.get(prefix) || 0) >= 3) {
      return { pluginDir: prefix, displayName: prefix, reason: `shared prefix (${prefix}-*)` };
    }
  }

  // 8. Standalone everyday skills -> core-kit (enabled by default)
  return { pluginDir: 'core-kit', displayName: 'core-kit', reason: 'standalone skill' };
}

function inferRepoFromExternalLink(skill) {
  if (!skill.isLink || !skill.resolvedTarget) return null;
  const parts = path.normalize(skill.resolvedTarget).split(path.sep).filter(Boolean);
  const skillsIdx = parts.lastIndexOf('skills');
  if (skillsIdx >= 1) {
    const parent = parts[skillsIdx - 1];
    if (!['.agents', '.codex', '.claude', '.cursor', 'config', 'antigravity'].includes(parent.toLowerCase())) {
      return slugifyPluginName(parent);
    }
  }
  return null;
}

function extractPrefix(folderName) {
  const idx = folderName.indexOf('-');
  if (idx <= 1) return null;
  const prefix = folderName.slice(0, idx).toLowerCase();
  const genericPrefixes = new Set([
    'create', 'update', 'setup', 'plan', 'design', 'make', 'find', 'open', 'run', 'test', 'my',
  ]);
  if (genericPrefixes.has(prefix)) return null;
  return prefix;
}
