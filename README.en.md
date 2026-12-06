# agy-skill-packer

[中文文档](./README.md)

**Turn global Google Antigravity skills & MCP servers into toggleable native local plugins — available as both a double-click standalone desktop Web UI (zero Node.js required) and a zero-dependency CLI.**

---

## Quick Start (Double-Click — No Terminal Needed)

### Option 1: Standalone Single-File App (No Node.js Required)
1. Download the binary for your OS from **GitHub Releases**:
   * Windows: `agy-skill-packer-win-x64.exe`
   * macOS: `agy-skill-packer-macos-arm64`
   * Linux: `agy-skill-packer-linux-x64`
2. **Double-click it** — your browser opens automatically to a clean local dashboard (`127.0.0.1`, 100% offline).
3. Review auto-grouped skill suites, optionally rename/toggle defaults or attach global MCP servers, and click **Pack into Plugin Switches**.
4. Restart Antigravity and toggle any suite on/off under **Customizations → Installed**.
5. Changed your mind? Click **One-Click Rollback** in the History tab anytime.

### Option 2: Double-Click Launchers (from Source, requires Node.js 18+)
* Windows: double-click `双击启动-Windows.bat`
* macOS: double-click `双击启动-macOS.command`

---

## Developer CLI Usage

Requires **Node.js >= 18.17** (zero runtime npm dependencies):

```bash
git clone https://github.com/Hjh-12138/agy-skill-packer.git
cd agy-skill-packer

node ./bin/agy-skill-packer.mjs ui                    # Launch visual Web UI
node ./bin/agy-skill-packer.mjs scan                  # Audit global skills, rules, MCP & UI states
node ./bin/agy-skill-packer.mjs pack --dry-run        # Preview migration plan
node ./bin/agy-skill-packer.mjs pack                  # Interactive CLI wizard
node ./bin/agy-skill-packer.mjs rename <old> <new>    # Rename plugin + repoint companion links
node ./bin/agy-skill-packer.mjs move <skill> <plugin> # Move skill + persist rule + repoint links
node ./bin/agy-skill-packer.mjs unpack <plugin>       # Move plugin skills & MCP back to global
node ./bin/agy-skill-packer.mjs repair-links          # Repair broken links across 9+ AI agents
node ./bin/agy-skill-packer.mjs rollback              # Restore previous state
```

### Build Standalone Executable Locally (Node SEA)
```bash
npm run build:exe
```

Pushing a version tag (`v*`) automatically builds & attaches Windows, macOS, and Linux binaries via [.github/workflows/release.yml](.github/workflows/release.yml).

---

## Safety Guarantees

* **Localhost-only + Ephemeral CSRF Token**: Web UI binds strictly to `127.0.0.1` on an ephemeral port with per-session token & `Origin` checks.
* **Crash-safe automatic rollback**: Mid-run errors (e.g. Windows `EBUSY` locks) immediately flush the partial manifest and roll back automatically.
* **Official Marketplace & external repo protection**: Detects official plugin bundles (`auth.json`, `binaries.json`, `extensions`, `.git`, etc.) and refuses to inject into, rename, or unpack them. External linked repos are never modified or deleted.
* **Cross-agent link repair**: Keeps symlinks/junctions intact across Claude Code, Codex CLI, Cursor, Windsurf, OpenCode, Cline, Kiro, Trae, and Qwen Code.

---

## Tests

```bash
npm test
```

## License

MIT
