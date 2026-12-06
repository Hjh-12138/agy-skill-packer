import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { detectEnvironment } from './env.mjs';
import { scanEnvironment } from './scanner.mjs';
import { buildPackPlan, slugifyPluginName } from './planner.mjs';
import {
  executePackPlan,
  moveSkill,
  renamePlugin,
  repairBrokenCompanionLinks,
  setPluginEnabled,
  unpackPlugin,
} from './packer.mjs';
import { listHistory, rollbackRun } from './rollback.mjs';
import { resolveLang } from './i18n.mjs';

function loadUiHtml() {
  // When bundled as a Single Executable Application (SEA), the HTML is inlined into globalThis
  if (typeof globalThis.__AGY_EMBEDDED_UI_HTML__ === 'string') {
    return globalThis.__AGY_EMBEDDED_UI_HTML__;
  }
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  return fs.readFileSync(path.join(__dirname, 'web', 'index.html'), 'utf8');
}

export function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd.exe', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // Non-fatal; URL is also printed in console
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 2 * 1024 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

/**
 * Start the secure localhost-only Web UI server for agy-skill-packer.
 * Returns { server, url, port, token, close }.
 */
export async function startWebServer(options = {}) {
  const homeDir = options.homeDir;
  const lang = resolveLang(options.lang);
  const token = crypto.randomBytes(24).toString('hex');
  const rawHtml = loadUiHtml();

  const buildSnapshot = () => {
    const env = detectEnvironment({ homeDir });
    const scan = scanEnvironment(env);
    const plan = buildPackPlan(scan);
    const history = listHistory(env);
    return { env, scan, plan, history, lang };
  };

  let listeningPort = 0;

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || '/', `http://127.0.0.1:${listeningPort}`);
      const pathname = urlObj.pathname;

      // Serve main HTML page (with ephemeral CSRF token injected)
      if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
        const html = rawHtml
          .replace('__AGY_CSRF_TOKEN__', token)
          .replace('__AGY_INITIAL_LANG__', lang);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(html);
        return;
      }

      // Read-only state endpoint (also verifies token)
      const headerToken = req.headers['x-agy-token'];
      const origin = req.headers.origin;
      const expectedOrigin = `http://127.0.0.1:${listeningPort}`;
      if (origin && origin !== expectedOrigin) {
        sendJson(res, 403, { ok: false, error: 'Cross-origin request blocked' });
        return;
      }
      if (pathname.startsWith('/api/') && headerToken !== token) {
        sendJson(res, 403, { ok: false, error: 'Missing or invalid session token' });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/state') {
        sendJson(res, 200, { ok: true, data: buildSnapshot() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/pack') {
        const body = await readJsonBody(req);
        const env = detectEnvironment({ homeDir });
        const scan = scanEnvironment(env);

        const bundleMcps = Array.isArray(body.bundleMcps) ? body.bundleMcps : [];
        const syncAgents = Array.isArray(body.syncAgents) ? body.syncAgents : [];
        const linkMode = typeof body.linkMode === 'string' ? body.linkMode : 'auto';
        const plan = buildPackPlan(scan, { bundleMcps, syncAgents, linkMode });

        // Apply user per-group overrides from the visual editor (custom rename / enabled toggle)
        if (body.groupOverrides && typeof body.groupOverrides === 'object') {
          for (const g of plan.groups) {
            const ov = body.groupOverrides[g.pluginDir];
            if (!ov) continue;
            if (typeof ov.disabled === 'boolean') {
              g.disabled = ov.disabled;
            }
            if (!g.isExisting && typeof ov.newName === 'string' && ov.newName.trim()) {
              g.pluginDir = slugifyPluginName(ov.newName);
              g.displayName = ov.newName.trim();
            }
          }
          // Merge groups if two groups were renamed to the same pluginDir
          const merged = new Map();
          for (const g of plan.groups) {
            if (!merged.has(g.pluginDir)) {
              merged.set(g.pluginDir, g);
            } else {
              const target = merged.get(g.pluginDir);
              target.skills.push(...g.skills);
              target.mcps.push(...g.mcps);
              if (!g.disabled) target.disabled = false;
            }
          }
          plan.groups = [...merged.values()];
        }

        if (plan.groups.length === 0) {
          sendJson(res, 200, { ok: true, result: null, state: buildSnapshot() });
          return;
        }

        const result = executePackPlan(env, plan, {
          autoRollbackOnError: body.autoRollbackOnError !== false,
          linkMode,
        });
        sendJson(res, 200, { ok: true, result, state: buildSnapshot() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/toggle') {
        const body = await readJsonBody(req);
        const env = detectEnvironment({ homeDir });
        const result = setPluginEnabled(env, body.pluginDir, Boolean(body.enabled));
        sendJson(res, 200, { ok: true, result, state: buildSnapshot() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/rename') {
        const body = await readJsonBody(req);
        const env = detectEnvironment({ homeDir });
        const result = renamePlugin(env, body.oldName, body.newName, {
          displayName: body.displayName,
        });
        sendJson(res, 200, { ok: true, result, state: buildSnapshot() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/move') {
        const body = await readJsonBody(req);
        const env = detectEnvironment({ homeDir });
        const result = moveSkill(env, body.skillName, body.targetPlugin);
        sendJson(res, 200, { ok: true, result, state: buildSnapshot() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/unpack') {
        const body = await readJsonBody(req);
        const env = detectEnvironment({ homeDir });
        const result = unpackPlugin(env, body.pluginDir);
        sendJson(res, 200, { ok: true, result, state: buildSnapshot() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/repair-links') {
        const env = detectEnvironment({ homeDir });
        const scan = scanEnvironment(env);
        const result = repairBrokenCompanionLinks(env, scan);
        sendJson(res, 200, { ok: true, result, state: buildSnapshot() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/rollback') {
        const body = await readJsonBody(req);
        const env = detectEnvironment({ homeDir });
        const result = rollbackRun(env, body.runId || 'latest');
        sendJson(res, 200, { ok: true, result, state: buildSnapshot() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/shutdown') {
        sendJson(res, 200, { ok: true });
        setTimeout(() => {
          server.close(() => {
            if (options.exitOnShutdown) process.exit(0);
          });
        }, 120);
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port || 0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  listeningPort = server.address().port;
  const url = `http://127.0.0.1:${listeningPort}`;

  if (options.open !== false) {
    openBrowser(url);
  }

  return {
    server,
    url,
    port: listeningPort,
    token,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
