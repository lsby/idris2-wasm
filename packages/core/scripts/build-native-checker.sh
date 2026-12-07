#!/usr/bin/env bash
# 用原生 Chez 编译同一份 Checker.idr，生成供 Node 常驻会话使用的原生检查器。Linux 与 Windows（Git Bash）通用。
#
# 输入是一套与 Wasm 构建固定版本完全相同的原生工具链（Idris 2 与 Chez Scheme 的提交见 versions.sh）：
#   AXIOM_NATIVE_IDRIS_PREFIX  Idris 安装前缀，含 bin/idris2_app/idris2.so 与 idris2-0.8.0/
#                              （完整构建的 $AXIOM_BUILD_ROOT/idris-install，或 portable-idris2 的 idris2/）
#   AXIOM_NATIVE_CHEZ_HOME     Chez 目录：安装布局（bin/scheme 与 lib/csv10.4.1/<机器类型>/），
#                              或构建目录布局（bin/<机器类型>/scheme.exe 与 boot/<机器类型>/，portable-idris2 的 Windows 包）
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

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*) windows=true ;;
  *) windows=false ;;
esac
# 交给原生程序（Chez、Idris）的路径：Windows 上换成 C:/... 形式，Linux 上原样。
native_path() {
  if [[ $windows == true ]]; then cygpath -m "$1"; else printf '%s' "$1"; fi
}

idris_prefix=$(cd -- "${AXIOM_NATIVE_IDRIS_PREFIX:?请设置 AXIOM_NATIVE_IDRIS_PREFIX}" && pwd -P)
chez_home=$(cd -- "${AXIOM_NATIVE_CHEZ_HOME:?请设置 AXIOM_NATIVE_CHEZ_HOME}" && pwd -P)
dist_dir=${AXIOM_DIST_DIR:-$project_dir/dist}
idris_app="$idris_prefix/bin/idris2_app"
idris_lib="$idris_prefix/idris2-0.8.0"
if [[ $windows == true ]]; then
  exe_suffix=.exe
  support_library=libidris2_support.dll
else
  exe_suffix=
  support_library=libidris2_support.so
fi

[[ -f "$idris_app/idris2.so" ]] || fail "找不到 Idris 编译器：$idris_app/idris2.so"
[[ -d "$idris_lib/prelude-0.8.0" && -d "$idris_lib/base-0.8.0" ]] || fail "Idris 前缀中没有 0.8.0 标准库：$idris_lib"

# Chez：只能有一种机器类型，修订号必须与固定提交一致。
shopt -s nullglob
if [[ -f "$chez_home/bin/scheme$exe_suffix" ]]; then
  machine_dirs=("$chez_home"/lib/csv10.4.1/*/)
  layout_root="$chez_home/lib/csv10.4.1"
else
  machine_dirs=("$chez_home"/bin/*/)
  layout_root="$chez_home/bin"
fi
shopt -u nullglob
[[ ${#machine_dirs[@]} -eq 1 ]] || fail "期望 $layout_root 下恰好一种机器类型，实际 ${#machine_dirs[@]} 种"
machine=$(basename -- "${machine_dirs[0]}")
if [[ -f "$chez_home/bin/scheme$exe_suffix" ]]; then
  scheme="$chez_home/bin/scheme$exe_suffix"
  boot_dir="$chez_home/lib/csv10.4.1/$machine"
else
  scheme="$chez_home/bin/$machine/scheme$exe_suffix"
  boot_dir="$chez_home/boot/$machine"
fi
[[ -f "$scheme" ]] || fail "找不到 Chez：$scheme"
for boot in petite.boot scheme.boot revision; do
  [[ -f "$boot_dir/$boot" ]] || fail "Chez 缺少 $boot_dir/$boot"
done
chez_revision=$(head -n 1 "$boot_dir/revision" | tr -d '[:space:]')
[[ "$chez_revision" == "$CHEZ_REVISION" ]] || fail "Chez 修订号 $chez_revision 与固定的 $CHEZ_REVISION 不一致"
chez_version=$(printf '(display (scheme-version))' | "$scheme" -q -b "$(native_path "$boot_dir/petite.boot")" -b "$(native_path "$boot_dir/scheme.boot")" | tr -d '\r')
[[ "$chez_version" == *'10.4.1'* ]] || fail "Chez 版本不是 10.4.1：$chez_version"

work=$(mktemp -d "${TMPDIR:-/tmp}/idris2-native-checker.XXXXXX")
trap 'printf "构建失败，日志与中间文件保留在 %s\n" "$work" >&2' ERR

# 直接用这套 Chez 运行 Idris 编译器，不经过各发行版自带的启动脚本（它们可能固定 CHEZ 等变量）。
# CHEZ 指向什么也不做的命令：Idris 只生成 Scheme 源码，不调用 Chez 编译（见文件开头的说明）。
# Windows 上 Idris 经 cmd 调用它，所以用一个空的 .cmd。
if [[ $windows == true ]]; then
  printf '@exit /b 0\r\n' > "$work/noop.cmd"
  noop=$(cygpath -w "$work/noop.cmd")
else
  noop=$(command -v true)
fi
run_idris() {
  env IDRIS2_PREFIX="$(native_path "$idris_prefix")" \
    LD_LIBRARY_PATH="$idris_app${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" PATH="$idris_app:$PATH" CHEZ="$noop" \
    "$scheme" -b "$(native_path "$boot_dir/petite.boot")" -b "$(native_path "$boot_dir/scheme.boot")" \
    --program "$(native_path "$idris_app/idris2.so")" "$@"
}
idris_version=$(run_idris --version | tr -d '\r')
[[ "$idris_version" == 'Idris 2, version 0.8.0' ]] || fail "Idris 版本不是 0.8.0：$idris_version"

dest="$dist_dir/chez-native/$machine"
[[ ! -e "$dest" ]] || fail "输出目录已存在，请先删除：$dest"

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
  printf 'export yprefix : String; yprefix="%s"\n' "$(native_path "$idris_prefix")"
} > "$src/IdrisPaths.idr"
cp "$project_dir/checker/Checker.idr" "$src/Checker.idr"

(
  cd "$src"
  run_logged "$work/idris-checker.log" "用 Idris 生成检查器的 Scheme 源码" \
    run_idris -p network --cg chez-sep \
    --build-dir "$(native_path "$work/build")" --output-dir "$(native_path "$work/out")" -o checker Checker.idr
)
if grep -E 'Error:|compiling hole' "$work/idris-checker.log"; then
  fail "生成检查器失败，见 $work/idris-checker.log"
fi
app="$work/out/checker_app"
[[ -s "$app/mainprog.ss" && -s "$app/support.ss" && -s "$app/$support_library" ]] || fail "Idris 没有生成完整的检查器源码：$app"
find "$app" -name '*.so' ! -name 'libidris2_support.so' -delete

cat > "$work/compile.ss" <<'EOF'
(parameterize ([optimize-level 2] [compile-imported-libraries #t] [compile-file-message #f])
  (compile-program "mainprog.ss"))
EOF
(
  cd "$app"
  run_logged "$work/chez-compile.log" "用 Chez 编译检查器 ($machine, optimize-level 2)" \
    "$scheme" -q -b "$(native_path "$boot_dir/petite.boot")" -b "$(native_path "$boot_dir/scheme.boot")" \
    --libdirs . --script "$(native_path "$work/compile.ss")"
)
for source_file in "$app"/*.ss; do
  object="${source_file%.ss}.so"
  [[ -s "$object" ]] || fail "缺少编译产物或为空：$object"
done

mkdir -p "$dest/chez/bin" "$dest/chez/lib/csv10.4.1/$machine" "$dest/checker"
cp "$scheme" "$dest/chez/bin/scheme$exe_suffix"
cp "$boot_dir/petite.boot" "$boot_dir/scheme.boot" "$dest/chez/lib/csv10.4.1/$machine/"
cp "$app"/*.so "$dest/checker/"
[[ $windows == false ]] || cp "$app/$support_library" "$dest/checker/"

# Windows：Idris 0.8.0 的支持库打开文件时把 UTF-8 路径转成宽字符，但建目录、切换目录、列目录、删文件
# 用的是窄字符 C 函数（mkdir、chdir、opendir、remove），按系统代码页解释路径，中文模块名的 TTC 目录因此建错。
# 给随包的 scheme.exe 换上声明 activeCodePage=UTF-8 的清单（Windows 10 1903 起支持），这些函数便按 UTF-8
# 解释路径，与 Linux 一致。清单其余部分与 MinGW 默认清单相同；只改随包的副本，之后再记录文件摘要。
if [[ $windows == true ]]; then
  shopt -s nullglob
  mt_candidates=("/c/Program Files (x86)/Windows Kits/10/bin/"*/x64/mt.exe)
  shopt -u nullglob
  [[ ${#mt_candidates[@]} -gt 0 ]] || fail "需要 Windows SDK 中的 mt.exe 来设置 scheme.exe 的清单"
  mt=$(printf '%s\n' "${mt_candidates[@]}" | sort -V | tail -n 1)
  cat > "$work/utf8.manifest" <<'EOF'
<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security><requestedPrivileges><requestedExecutionLevel level="asInvoker"/></requestedPrivileges></security>
  </trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{e2011457-1546-43c5-a5fe-008deee3d3f0}"/>
      <supportedOS Id="{35138b9a-5d96-4fbd-8e2d-a2440225f93a}"/>
      <supportedOS Id="{4a2f28e3-53b9-4441-ba9c-d69d4a4a6e38}"/>
      <supportedOS Id="{1f676c76-80e1-4239-95bb-83d0f6d0da78}"/>
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
    </application>
  </compatibility>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage>
    </windowsSettings>
  </application>
</assembly>
EOF
  MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' "$mt" -nologo -manifest "$(cygpath -w "$work/utf8.manifest")" \
    "-outputresource:$(cygpath -w "$dest/chez/bin/scheme.exe");#1"
  grep -q 'activeCodePage' "$dest/chez/bin/scheme.exe" || fail "scheme.exe 的清单没有写入 activeCodePage"
fi

node "$project_dir/tools/native-build-info.mjs" "$(native_path "$dest")" "$machine" "$IDRIS_REVISION" "$CHEZ_REVISION"

trap - ERR
rm -rf "$work"
printf '原生检查器已生成：%s\n' "$dest"
