#!/bin/zsh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

echo "🛑 正在停止 AlertApp 後端與 PostgreSQL..."

if lsof -ti :3000 >/dev/null 2>&1; then
  lsof -ti :3000 | xargs kill 2>/dev/null || true
  echo "✅ 已停止後端服務 (Port 3000)"
fi

if docker info >/dev/null 2>&1; then
  docker compose stop
  echo "✅ 已停止 PostgreSQL 容器"
fi

echo "🎉 全部已安全停止。"
