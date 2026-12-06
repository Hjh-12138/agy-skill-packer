#!/usr/bin/env bash
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "[提示] 未检测到 Node.js，请前往 https://nodejs.org 安装 Node.js 18+，或直接下载 Releases 里的独立可执行文件。"
  echo ""
  read -r -p "按回车键退出..."
  exit 1
fi

node "./bin/agy-skill-packer.mjs" ui
