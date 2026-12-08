#!/bin/zsh
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"

OUT_DIR="$SCRIPT_DIR/dist-package"
mkdir -p "$OUT_DIR"
OUT_FILE="$OUT_DIR/AlertApp_MacMini.tar.gz"

echo "🛑 先暫停服務以確保資料庫檔案完整..."
if lsof -ti :3000 >/dev/null 2>&1; then
  lsof -ti :3000 | xargs kill 2>/dev/null || true
fi
if docker info >/dev/null 2>&1; then
  docker compose stop || true
fi

echo "📦 正在打包可移轉安裝檔至 $OUT_FILE ..."
tar -czf "$OUT_FILE" \
  --exclude='backend/node_modules' \
  --exclude='ios/AlertApp/build' \
  --exclude='dist-package' \
  --exclude='.DS_Store' \
  .

echo "✅ 打包完成：$OUT_FILE"
ls -lh "$OUT_FILE"
