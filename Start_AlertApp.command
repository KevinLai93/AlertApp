#!/bin/zsh
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

echo "🚀 正在啟動 AlertApp 與幣安網格分析資料庫..."

# 1. 確保 Docker Desktop 已啟動
if ! docker info >/dev/null 2>&1; then
  echo "🐳 正在啟動 Docker Desktop，請稍候..."
  open -a Docker
  for i in {1..30}; do
    if docker info >/dev/null 2>&1; then
      break
    fi
    sleep 2
  done
fi

if ! docker info >/dev/null 2>&1; then
  echo "❌ Docker 尚未就緒，請確認這台 Mac 已安裝並開啟 Docker Desktop。"
  read -k 1 "?按任意鍵結束..."
  exit 1
fi

# 2. 啟動 PostgreSQL 分析資料庫
echo "🐘 啟動 PostgreSQL 資料庫 (Port 5433)..."
docker compose up -d

# 3. 安裝與編譯後端（若首次在新電腦啟動）
cd "$SCRIPT_DIR/backend"
if [ ! -d "node_modules" ]; then
  echo "📦 首次啟動，正在安裝後端套件 (npm install)..."
  npm install
fi

if [ ! -d "dist" ]; then
  echo "🔨 正在編譯後端 (npm run build)..."
  npm run build
fi

# 若 Port 3000 已有舊程序則先結束
if lsof -ti :3000 >/dev/null 2>&1; then
  echo "♻️  發現 Port 3000 已有服務，正在重新啟動..."
  lsof -ti :3000 | xargs kill 2>/dev/null || true
  sleep 1
fi

echo "✅ 服務啟動中！即將開啟主控台 http://localhost:3000"
(sleep 2 && open "http://localhost:3000") &

exec npm run start
