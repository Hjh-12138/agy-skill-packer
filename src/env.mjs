import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Detect Antigravity installation paths, global skill roots, companion agents,
 * and CLI availability for the given home directory.
 */
export function detectEnvironment(options = {}) {
  const homeDir = path.resolve(options.homeDir || process.env.AGY_PACKER_HOME || os.homedir());
  const platform = process.platform;

  const geminiConfigDir = path.join(homeDir, '.gemini', 'config');
  const antigravityDir = path.join(homeDir, '.gemini', 'antigravity');

  const globalSkillDirs = [
    {
      id: 'agents-global',
      label: '~/.agents/skills',
      path: path.join(homeDir, '.agents', 'skills'),
      exists: fs.existsSync(path.join(homeDir, '.agents', 'skills')),
      primary: true,
    },
    {
      id: 'gemini-config-skills',
      label: '~/.gemini/config/skills',
      path: path.join(geminiConfigDir, 'skills'),
      exists: fs.existsSync(path.join(geminiConfigDir, 'skills')),
      primary: true,
    },
    {
      id: 'antigravity-legacy-skills',
      label: '~/.gemini/antigravity/skills',
      path: path.join(antigravityDir, 'skills'),
      exists: fs.existsSync(path.join(antigravityDir, 'skills')),
      primary: false,
    },
  ];

  // directAgentsScanner: agents that often read ~/.agents/skills directly (without symlinks)
  const companionAgents = [
    { id: 'claude', name: 'Claude Code', skillsDir: path.join(homeDir, '.claude', 'skills'), directAgentsScanner: false },
    { id: 'codex', name: 'Codex CLI', skillsDir: path.join(homeDir, '.codex', 'skills'), directAgentsScanner: true },
    { id: 'cursor', name: 'Cursor', skillsDir: path.join(homeDir, '.cursor', 'skills'), directAgentsScanner: false },
    { id: 'windsurf', name: 'Windsurf', skillsDir: path.join(homeDir, '.codeium', 'windsurf', 'skills'), directAgentsScanner: false },
    { id: 'opencode', name: 'OpenCode', skillsDir: path.join(homeDir, '.config', 'opencode', 'skills'), directAgentsScanner: true },
    { id: 'cline', name: 'Cline', skillsDir: path.join(homeDir, '.cline', 'skills'), directAgentsScanner: false },
    { id: 'kiro', name: 'Kiro', skillsDir: path.join(homeDir, '.kiro', 'skills'), directAgentsScanner: false },
    { id: 'trae', name: 'Trae', skillsDir: path.join(homeDir, '.trae', 'skills'), directAgentsScanner: false },
    { id: 'qwen', name: 'Qwen Code', skillsDir: path.join(homeDir, '.qwen', 'skills'), directAgentsScanner: false },
  ].map((agent) => ({
    ...agent,
    exists: fs.existsSync(agent.skillsDir),
  }));

  const agyCli = detectBinary('agy');

  return {
    platform,
    nodeVersion: process.version,
    homeDir,
    antigravityDetected: fs.existsSync(geminiConfigDir) || fs.existsSync(antigravityDir),
    paths: {
      geminiConfigDir,
      antigravityDir,
      configFile: path.join(geminiConfigDir, 'config.json'),
      pluginsDir: path.join(geminiConfigDir, 'plugins'),
      mcpConfigFile: path.join(geminiConfigDir, 'mcp_config.json'),
      mcpCacheDir: path.join(antigravityDir, 'mcp'),
      globalRulesDir: path.join(geminiConfigDir, 'rules'),
      builtinSkillsDir: path.join(antigravityDir, 'builtin', 'skills'),
      skillLockFile: path.join(homeDir, '.agents', '.skill-lock.json'),
      stateDir: path.join(geminiConfigDir, '.skill-packer'),
      rulesFile: path.join(geminiConfigDir, '.skill-packer', 'rules.json'),
      historyDir: path.join(geminiConfigDir, '.skill-packer', 'history'),
      backupsDir: path.join(geminiConfigDir, '.skill-packer', 'backups'),
    },
    globalSkillDirs,
    companionAgents,
    agyCli,
  };
}

function detectBinary(name) {
  try {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    const out = execFileSync(cmd, [name], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    });
    const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return first ? { available: true, path: first } : { available: false, path: null };
  } catch {
    return { available: false, path: null };
  }
}
