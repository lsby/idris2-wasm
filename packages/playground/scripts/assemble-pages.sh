#!/usr/bin/env bash
# 拼出 GitHub Pages 站点：
#   /main/  最新正式 Release 附带的游乐场（idris2-wasm-playground-<版本>.zip）
#   /dev/   dev 分支最近一次通过 CI 的游乐场构建
#   /       跳转到 /main/
# 缺少某一边时，那个目录放一个说明页。
#
#   bash assemble-pages.sh <输出目录> [--main <游乐场 zip>] [--dev <构建目录>]
set -euo pipefail

usage='Usage: assemble-pages.sh <out> [--main <playground.zip>] [--dev <site-directory>]'
out=${1:-}
[[ -n "$out" ]] || { printf '%s\n' "$usage" >&2; exit 2; }
shift
main_zip=''
dev_dir=''
while [[ $# -gt 0 ]]; do
  case "$1" in
    --main) main_zip=${2:-}; shift 2 ;;
    --dev) dev_dir=${2:-}; shift 2 ;;
    *) printf '%s\n' "$usage" >&2; exit 2 ;;
  esac
done

rm -rf "$out"
mkdir -p "$out"

# 说明页：标题、一句说明、指向另一边的链接。
placeholder() {
  local dir=$1 title=$2 text=$3 other=$4
  mkdir -p "$dir"
  cat > "$dir/index.html" <<HTML
<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>idris2-wasm playground</title>
<style>body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;background:#1e1e1e;color:#ccc;font:14px system-ui,sans-serif}a{color:#3794ff}</style></head>
<body><h2>$title</h2><p>$text</p><p><a href="../$other/">打开 $other 版游乐场</a></p></body>
</html>
HTML
}

if [[ -n "$main_zip" ]]; then
  unpacked=$(mktemp -d)
  unzip -q "$main_zip" -d "$unpacked"
  # zip 里只有一个顶层目录 idris2-wasm-playground-<版本>/。
  top=("$unpacked"/*)
  [[ ${#top[@]} -eq 1 && -f "${top[0]}/index.html" ]] || { printf 'Unexpected layout in %s\n' "$main_zip" >&2; exit 1; }
  mv "${top[0]}" "$out/main"
  rm -rf "$unpacked"
else
  placeholder "$out/main" '还没有正式版本' 'main 分支发布第一个版本后，这里会显示它的游乐场。' dev
fi

if [[ -n "$dev_dir" ]]; then
  [[ -f "$dev_dir/index.html" ]] || { printf 'No index.html in %s\n' "$dev_dir" >&2; exit 1; }
  cp -r "$dev_dir" "$out/dev"
else
  placeholder "$out/dev" '暂无开发版' 'dev 分支最近没有通过 CI 的构建（构建保留 90 天）。' main
fi

# 根地址跳转到 /main/，保留查询参数和锚点，旧链接继续可用。
cat > "$out/index.html" <<'HTML'
<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>idris2-wasm playground</title>
<script>location.replace('main/' + location.search + location.hash)</script></head>
<body><a href="main/">打开 idris2-wasm 游乐场</a></body>
</html>
HTML

printf 'main: %s\ndev: %s\n' "${main_zip:-placeholder}" "${dev_dir:-placeholder}"
