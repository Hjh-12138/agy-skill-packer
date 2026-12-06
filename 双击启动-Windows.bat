@echo off
chcp 65001 >nul
title Antigravity Skill 开关助手 (agy-skill-packer)
cd /d "%~dp0"

where node >nul 2>nul
if %errorlevel% neq 0 (
  echo.
  echo [提示] 未检测到 Node.js 运行环境。
  echo 请下载免安装单文件版 agy-skill-packer.exe，或前往 https://nodejs.org 安装 Node.js 18+ 后重试。
  echo.
  pause
  exit /b 1
)

node "%~dp0bin\agy-skill-packer.mjs" ui
if %errorlevel% neq 0 (
  echo.
  echo 程序异常退出，按任意键关闭窗口...
  pause
)
