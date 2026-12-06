#!/usr/bin/env node
/**
 * Build a standalone zero-runtime executable (Windows .exe / macOS / Linux)
 * using Node.js native Single Executable Application (SEA) + esbuild + postject.
 *
 * Usage:
 *   node ./scripts/build-exe.mjs [--out dist/agy-skill-packer.exe]
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const buildDir = path.join(distDir, '.build');

const defaultBinaryName =
  process.platform === 'win32'
    ? 'agy-skill-packer.exe'
    : `agy-skill-packer-${process.platform}-${process.arch}`;

const outIdx = process.argv.indexOf('--out');
const outputPath = path.resolve(
  rootDir,
  outIdx >= 0 && process.argv[outIdx + 1] ? process.argv[outIdx + 1] : path.join('dist', defaultBinaryName)
);

function run(cmd, args, opts = {}) {
  console.log(`> ${cmd} ${args.join(' ')}`);
  execFileSync(cmd, args, { stdio: 'inherit', cwd: rootDir, ...opts });
}

function runNpx(pkgAndArgs) {
  if (process.platform === 'win32') {
    run('cmd.exe', ['/c', 'npx', '--yes', ...pkgAndArgs]);
  } else {
    run('npx', ['--yes', ...pkgAndArgs]);
  }
}

console.log('=== Building standalone agy-skill-packer binary (Node SEA) ===');
fs.mkdirSync(buildDir, { recursive: true });
fs.mkdirSync(path.dirname(outputPath), { recursive: true });

// 1. Embed Web UI HTML into a JS module so zero external files are needed at runtime
const htmlPath = path.join(rootDir, 'src', 'web', 'index.html');
const htmlContent = fs.readFileSync(htmlPath, 'utf8');
const embedModulePath = path.join(buildDir, 'embed-html.mjs');
fs.writeFileSync(
  embedModulePath,
  `globalThis.__AGY_EMBEDDED_UI_HTML__ = ${JSON.stringify(htmlContent)};\n`,
  'utf8'
);

// Create SEA entry wrapper (imports embedded HTML before CLI/server executes)
const seaEntryPath = path.join(buildDir, 'sea-entry.mjs');
fs.writeFileSync(
  seaEntryPath,
  `import './embed-html.mjs';\nimport '../../bin/agy-skill-packer.mjs';\n`,
  'utf8'
);

// 2. Bundle entire app into a single CommonJS file using esbuild
const bundlePath = path.join(buildDir, 'bundle.cjs');
runNpx([
  'esbuild',
  seaEntryPath,
  '--bundle',
  '--platform=node',
  '--format=cjs',
  '--target=node18',
  '--log-level=warning',
  `--outfile=${bundlePath}`,
]);

// 3. Generate Node SEA preparation blob
const blobPath = path.join(buildDir, 'sea-prep.blob');
const seaConfigPath = path.join(buildDir, 'sea-config.json');
fs.writeFileSync(
  seaConfigPath,
  JSON.stringify(
    {
      main: bundlePath,
      output: blobPath,
      disableExperimentalSEAWarning: true,
      useCodeCache: false,
    },
    null,
    2
  ) + '\n',
  'utf8'
);
run(process.execPath, ['--experimental-sea-config', seaConfigPath]);

// 4. Copy the Node binary and inject the SEA blob with postject
fs.copyFileSync(process.execPath, outputPath);

if (process.platform === 'darwin') {
  run('codesign', ['--remove-signature', outputPath]);
}

const postjectArgs = [
  'postject',
  outputPath,
  'NODE_SEA_BLOB',
  blobPath,
  '--sentinel-fuse',
  'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  '--overwrite',
];
if (process.platform === 'darwin') {
  postjectArgs.push('--macho-segment-name', 'NODE_SEA');
}
runNpx(postjectArgs);

if (process.platform === 'darwin') {
  run('codesign', ['--sign', '-', outputPath]);
} else if (process.platform !== 'win32') {
  fs.chmodSync(outputPath, 0o755);
}

const sizeMb = (fs.statSync(outputPath).size / (1024 * 1024)).toFixed(1);
console.log(`\nStandalone binary created successfully!`);
console.log(`  Output : ${outputPath} (${sizeMb} MB)`);
console.log(`  Tip    : Double-click it directly — no Node.js installation required!`);
