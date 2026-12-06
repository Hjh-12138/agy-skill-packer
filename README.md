# agy-skill-packer（Antigravity Skill 开关助手）

[English](./README.en.md)

**把 Google Antigravity（反重力）全局散装的 Skills 和 MCP 服务，一键整理成可开关的原生本地 Plugin。**

* **小白模式（推荐）**：下载单文件可执行程序，**不用装 Node.js、不用敲一行命令**，双击自动弹出中文可视化管理页面，全靠鼠标点选完成体检、改名、打包、开关和一键回滚。
* **开发者模式**：零依赖纯 Node.js（ESM >= 18.17）全功能 CLI，支持脚本化参数、JSON 输出与沙盒演练。

---

## 小白快速使用（双击即用）

### 方式一：下载免安装单文件版（无需 Node.js）
1. 前往本仓库右侧 **Releases** 下载对应系统的单文件程序：
   * Windows：`agy-skill-packer-win-x64.exe`
   * macOS：`agy-skill-packer-macos-arm64`
   * Linux：`agy-skill-packer-linux-x64`
2. **直接双击运行**，浏览器会自动打开本地管理页面（仅本机 `127.0.0.1` 访问，不联网、不上传任何数据）。
3. 在网页里点 **「一键打包成插件开关」**（打包前可直接改插件名、切换默认开/关、勾选是否把全局 MCP 一并收进开关）。
4. 重启 Antigravity，在左侧栏 **Customizations → Installed** 里就能按需开关整套 Skill。
5. 如果想恢复原样，切到网页里的 **「环境与一键回滚」** 点一下 **「一键撤销回滚」** 即可。

### 方式二：下载源码包双击启动（需已装 Node.js 18+）
* Windows：直接双击项目根目录的 **`双击启动-Windows.bat`**
* macOS：直接双击项目根目录的 **`双击启动-macOS.command`**

---

## 为什么需要它？

在 Antigravity 里装多了 Skill（尤其是成套的 Skill 合集）之后，会出现两个常见问题：

1. **每次开新对话都吃掉一大截上下文**：虽然 Antigravity 对 Skill 做了渐进式披露（只注入 `name + 路径 + description`），但全局堆到 100+ 个 Skill 时，起手发一句「你好」就会吃掉上万 token。
2. **撞到预算上限导致部分 Skill 静默失效**：超过 Antigravity 的 Skill 上下文预算后，多出来的 Skill 会被系统直接截断排除，模型根本看不到。

Antigravity 原生 Plugin 系统（`~/.gemini/config/plugins/`）自带完整的开关 UI（**Customizations → Installed**）——关掉的插件不会删除文件，且里面的 Skill 和 MCP 完全不占上下文、不拉起后台进程。

---

## 完整能力一览

```text
1. 环境识别      识别 OS、Antigravity 目录、其他 AI 客户端（Claude/Codex/Cursor/Windsurf/Kiro/Trae 等）及 agy CLI
      ↓
2. 全面体检      扫描全局散装 Skill、常驻 Rules、MCP 缓存工具数与 config.json 真实 UI 开关状态，估算起手 Token
      ↓
3. 自动打包      按 .skill-lock.json 原仓库名 / 外部链接来源 / 套件特征自动分组，避让官方插件，可选绑定全局 MCP
      ↓
4. 跨端护航      自动把 Claude Code / Windsurf / Kiro / Trae / Qwen Code 等客户端里的软链接改指到新路径
      ↓
5. 维护 & 回滚   图形化 & CLI 均支持 rename / move / unpack；中途异常自动回滚，随时支持一键撤销
```

---

## 开发者 CLI 用法

需要 **Node.js >= 18.17**，无需 `npm install`（零第三方依赖）：

```bash
git clone https://github.com/Hjh-12138/agy-skill-packer.git
cd agy-skill-packer

# 启动本地可视化网页（等价于直接双击）
node ./bin/agy-skill-packer.mjs ui

# 纯命令行模式
node ./bin/agy-skill-packer.mjs scan                  # 环境识别 + 体检（只读）
node ./bin/agy-skill-packer.mjs pack --dry-run        # 预览分组方案（只读）
node ./bin/agy-skill-packer.mjs pack                  # 交互式打包
node ./bin/agy-skill-packer.mjs status                # 查看插件真实开关状态
node ./bin/agy-skill-packer.mjs rename <旧名> <新名>   # 改名并自动更新所有客户端链接
node ./bin/agy-skill-packer.mjs move <skill> <插件>    # 移动单个 Skill 并记住偏好
node ./bin/agy-skill-packer.mjs unpack <插件>          # 拆回全局并还原 MCP
node ./bin/agy-skill-packer.mjs repair-links          # 一键修复跨客户端断链
node ./bin/agy-skill-packer.mjs rollback              # 一键撤销上次迁移
```

### 本地自己打包单文件 `.exe`
```bash
npm run build:exe
# 生成 dist/agy-skill-packer.exe（Windows）或对应平台单文件可执行程序
```

> 推送 `v*` 标签（如 `git tag v0.1.0 && git push --tags`）时，[.github/workflows/release.yml](.github/workflows/release.yml) 会自动编译并发布 Windows / macOS / Linux 三端单文件到 GitHub Releases。

---

## 安全设计

* **纯本地防 CSRF**：Web UI 仅监听 `127.0.0.1` 随机空闲端口，每次启动生成独立随机 Session Token 并校验 `Origin`，杜绝外部网页跨站调用。
* **中途失败自动回滚**：Windows 上遇到文件锁（`EBUSY/EPERM`）等中途异常时，自动落盘部分清单并立即回滚已移动的文件，不留半成品现场。
* **绝不误伤外部仓库与官方插件**：Windows Junction 只复制目标并安全移除链接节点本身，绝不删除外部原仓库；自动识别官方市场插件（如 `gdrive` 等含 `auth.json` / `binaries.json` / `extensions` / `.git` 的目录）并标记受保护，拒绝改写或拆包。
* **零破坏性备份 + UTF-8 无 BOM**：重复目录、冲突目录、增量更新旧版本及原 `mcp_config.json` 均备份在 `~/.gemini/config/.skill-packer/backups/`。

---

## 运行测试

```bash
npm test
```

## License

MIT
