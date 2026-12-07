#!/usr/bin/env bash
# 用原生 Chez 编译同一份 Checker.idr，生成供 Node 常驻会话使用的原生检查器。
#
# 输入是一套与 Wasm 构建固定版本完全相同的原生工具链（Idris 2 与 Chez Scheme 的提交见 versions.sh）：
#   AXIOM_NATIVE_IDRIS_PREFIX  Idris 安装前缀，含 bin/idris2_app/idris2.so 与 idris2-0.8.0/
#                              （完整构建的 $AXIOM_BUILD_ROOT/idris-install，或 portable-idris2 的 idris2/）
#   AXIOM_NATIVE_CHEZ_HOME     Chez 安装目录，含 bin/scheme 与 lib/csv10.4.1/<机器类型>/
#   AXIOM_SOURCE_CACHE         可选，含 Idris2/ 的本地 Git 仓库；未设置时从 GitHub 浅克隆
# 输出到 ${AXIOM_DIST_DIR:-dist}/chez-native/<机器类型>/，目录必须尚不存在。
#
# Idris 的 chez-sep 后端把每个模块生成一个 Chez 库，但它固定用 optimize-level 3（不安全）编译，
# 并且在一条管道里编译全部库、不检查结果，内存不足时会留下空文件。这里只让 Idris 生成 Scheme 源码，
# 再用与 Wasm 构建相同的 optimize-level 2 自行编译，并逐个核对产物。
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
project_dir=$(cd -- "${AXIOM_PROJECT_ROOT:-$script_dir/..}" && pwd -P)
source "$script_dir/versions.sh"
source "$script_dir/log-helper.sh"

idris_prefix=$(cd -- "${AXIOM_NATIVE_IDRIS_PREFIX:?请设置 AXIOM_NATIVE_IDRIS_PREFIX}" && pwd -P)
chez_home=$(cd -- "${AXIOM_NATIVE_CHEZ_HOME:?请设置 AXIOM_NATIVE_CHEZ_HOME}" && pwd -P)
dist_dir=${AXIOM_DIST_DIR:-$project_dir/dist}
scheme="$chez_home/bin/scheme"
idris_app="$idris_prefix/bin/idris2_app"
idris_lib="$idris_prefix/idris2-0.8.0"

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

[[ -x "$scheme" ]] || fail "找不到 Chez：$scheme"
[[ -f "$idris_app/idris2.so" ]] || fail "找不到 Idris 编译器：$idris_app/idris2.so"
[[ -d "$idris_lib/prelude-0.8.0" && -d "$idris_lib/base-0.8.0" ]] || fail "Idris 前缀中没有 0.8.0 标准库：$idris_lib"

# Chez：只能有一种机器类型，修订号必须与固定提交一致。
shopt -s nullglob
machine_dirs=("$chez_home"/lib/csv10.4.1/*/)
shopt -u nullglob
[[ ${#machine_dirs[@]} -eq 1 ]] || fail "期望 $chez_home/lib/csv10.4.1 下恰好一种机器类型，实际 ${#machine_dirs[@]} 种"
machine=$(basename -- "${machine_dirs[0]}")
boot_dir="$chez_home/lib/csv10.4.1/$machine"
for boot in petite.boot scheme.boot revision; do
  [[ -f "$boot_dir/$boot" ]] || fail "Chez 缺少 $boot_dir/$boot"
done
chez_revision=$(head -n 1 "$boot_dir/revision" | tr -d "[:space:]")
[[ "$chez_revision" == "$CHEZ_REVISION" ]] || fail "Chez 修订号 $chez_revision 与固定的 $CHEZ_REVISION 不一致"
chez_version=$(printf '(display (scheme-version))' | "$scheme" -q)
[[ "$chez_version" == *'10.4.1'* ]] || fail "Chez 版本不是 10.4.1：$chez_version"

# 直接用这套 Chez 运行 Idris 编译器，不经过各发行版自带的启动脚本（它们可能固定 CHEZ 等变量）。
# CHEZ 指向 true：Idris 只生成 Scheme 源码，不调用 Chez 编译（见文件开头的说明）。
run_idris() {
  env IDRIS2_PREFIX="$idris_prefix" LD_LIBRARY_PATH="$idris_app${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
    CHEZ="$(command -v true)" "$scheme" --program "$idris_app/idris2.so" "$@"
}
idris_version=$(run_idris --version)
[[ "$idris_version" == 'Idris 2, version 0.8.0' ]] || fail "Idris 版本不是 0.8.0：$idris_version"

dest="$dist_dir/chez-native/$machine"
[[ ! -e "$dest" ]] || fail "输出目录已存在，请先删除：$dest"

work=$(mktemp -d "${TMPDIR:-/tmp}/idris2-native-checker.XXXXXX")
trap 'printf "构建失败，日志与中间文件保留在 %s\n" "$work" >&2' ERR

# Idris 源码：Checker 直接组合编译器的公开模块，需要与工具链同一提交的源码。
if [[ -n ${AXIOM_SOURCE_CACHE:-} ]]; then
  git -C "$AXIOM_SOURCE_CACHE/Idris2" worktree add --detach "$work/idris" "$IDRIS_REVISION" > "$work/source.log" 2>&1
else
  git clone --quiet --depth 1 --branch v0.8.0 https://github.com/idris-lang/Idris2.git "$work/idris"
fi
source_revision=$(git -C "$work/idris" rev-parse HEAD)
[[ "$source_revision" == "$IDRIS_REVISION" ]] || fail "Idris 源码提交 $source_revision 与固定的 $IDRIS_REVISION 不一致"

src="$work/idris/src"
{
  printf -- '-- @generated\nmodule IdrisPaths\n'
  printf 'export idrisVersion : ((Nat,Nat,Nat), String); idrisVersion = ((0,8,0), "")\n'
  printf 'export yprefix : String; yprefix="%s"\n' "$idris_prefix"
} > "$src/IdrisPaths.idr"
cp "$project_dir/checker/Checker.idr" "$src/Checker.idr"

(
  cd "$src"
  run_logged "$work/idris-checker.log" "用 Idris 生成检查器的 Scheme 源码" \
    run_idris -p network --cg chez-sep \
    --build-dir "$work/build" --output-dir "$work/out" -o checker Checker.idr
)
if grep -E 'Error:|compiling hole' "$work/idris-checker.log"; then
  fail "生成检查器失败，见 $work/idris-checker.log"
fi
app="$work/out/checker_app"
[[ -s "$app/mainprog.ss" && -s "$app/support.ss" && -s "$app/libidris2_support.so" ]] || fail "Idris 没有生成完整的检查器源码：$app"
find "$app" -name '*.so' ! -name 'libidris2_support.so' -delete

cat > "$work/compile.ss" <<'EOF'
(parameterize ([optimize-level 2] [compile-imported-libraries #t] [compile-file-message #f])
  (compile-program "mainprog.ss"))
EOF
(
  cd "$app"
  run_logged "$work/chez-compile.log" "用 Chez 编译检查器 ($machine, optimize-level 2)" \
    "$scheme" -q --libdirs . --script "$work/compile.ss"
)
for source_file in "$app"/*.ss; do
  object="${source_file%.ss}.so"
  [[ -s "$object" ]] || fail "缺少编译产物或为空：$object"
done

mkdir -p "$dest/chez/bin" "$dest/chez/lib/csv10.4.1/$machine" "$dest/checker"
cp "$scheme" "$dest/chez/bin/scheme"
cp "$boot_dir/petite.boot" "$boot_dir/scheme.boot" "$dest/chez/lib/csv10.4.1/$machine/"
cp "$app"/*.so "$dest/checker/"

python3 - "$dest" "$machine" "$IDRIS_REVISION" "$CHEZ_REVISION" <<'EOF'
import hashlib, json, os, sys
dest, machine, idris_revision, chez_revision = sys.argv[1:5]
files = {}
for directory, _, names in os.walk(dest):
    for name in sorted(names):
        path = os.path.join(directory, name)
        relative = os.path.relpath(path, dest).replace(os.sep, '/')
        with open(path, 'rb') as handle:
            files[relative] = hashlib.sha256(handle.read()).hexdigest()
info = {
    'machine': machine,
    'idris': {'version': '0.8.0', 'revision': idris_revision},
    'chez': {'version': '10.4.1', 'revision': chez_revision},
    'optimizeLevel': 2,
    'files': dict(sorted(files.items())),
}
with open(os.path.join(dest, 'build-info.json'), 'w') as handle:
    json.dump(info, handle, indent=2)
    handle.write('\n')
EOF

trap - ERR
rm -rf "$work"
printf '原生检查器已生成：%s\n' "$dest"
