#!/usr/bin/env bash
# 拼出 GitHub Pages 站点：
#   /main/  最新正式 Release 附带的游乐场（idris2-wasm-playground-<版本>.zip）
#   /dev/   prepare-dev.mjs 选出的开发版游乐场（dev.zip，记录在 dev.json）
#   /       跳转到 /main/
#   /preview-builds/<部署编号>.json 和 dev-<sha256>.zip
#           这次部署用的开发版和它的记录，下次部署时 prepare-dev.mjs 从这里原样取回
# 缺少某一边时，那个目录放一个说明页。
#
#   bash assemble-pages.sh <输出目录> --deployment <运行号-重跑次数> [--main <游乐场 zip>] [--dev <prepare-dev.mjs 的输出目录>]
set -euo pipefail

usage='Usage: assemble-pages.sh <out> --deployment <run-attempt> [--main <playground.zip>] [--dev <prepared-directory>]'
out=${1:-}
[[ -n "$out" ]] || { printf '%s\n' "$usage" >&2; exit 2; }
shift
main_zip=''
dev_dir=''
deployment=''
while [[ $# -gt 0 ]]; do
  case "$1" in
    --main) main_zip=${2:-}; shift 2 ;;
    --dev) dev_dir=${2:-}; shift 2 ;;
    --deployment) deployment=${2:-}; shift 2 ;;
    *) printf '%s\n' "$usage" >&2; exit 2 ;;
  esac
done

[[ "$deployment" =~ ^[0-9]+-[0-9]+$ ]] || { printf '%s\n' "$usage" >&2; exit 2; }

rm -rf "$out"
mkdir -p "$out/preview-builds"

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

record='{}'
if [[ -n "$dev_dir" && -f "$dev_dir/dev.zip" ]]; then
  digest=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).digest' "$dev_dir/dev.json")
  [[ "$digest" =~ ^[0-9a-f]{64}$ && $(sha256sum < "$dev_dir/dev.zip") == "$digest  -" ]] || { printf 'dev.zip does not match dev.json\n' >&2; exit 1; }
  mkdir -p "$out/dev"
  unzip -q "$dev_dir/dev.zip" -d "$out/dev"
  [[ -f "$out/dev/index.html" ]] || { printf 'No index.html in %s/dev.zip\n' "$dev_dir" >&2; exit 1; }
  cp "$dev_dir/dev.zip" "$out/preview-builds/dev-$digest.zip"
  record=$(node -p '"{\"dev\":" + JSON.stringify(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))) + "}"' "$dev_dir/dev.json")
else
  placeholder "$out/dev" '暂无开发版' 'dev 分支还没有通过 CI 的构建。' main
fi
printf '%s\n' "$record" > "$out/preview-builds/$deployment.json"

# 根地址跳转到 /main/，保留查询参数和锚点，旧链接继续可用。
cat > "$out/index.html" <<'HTML'
<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>idris2-wasm playground</title>
<script>location.replace('main/' + location.search + location.hash)</script></head>
<body><a href="main/">打开 idris2-wasm 游乐场</a></body>
</html>
HTML

printf 'main: %s\ndev: %s\n' "${main_zip:-placeholder}" "$record"
