// 原生 Chez 会话的测试：与 Wasm 会话逐例对照检查结论，核对运行时完整性，再用原生会话跑完整的会话用例。
import assert from 'node:assert/strict'
import { chmod, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createNativeSession, findNativeRuntime } from '@lsby/idris2-wasm/node/native-session'
import { 创建Node会话 } from '@lsby/idris2-wasm/node/session'
import { 验证案例列表 } from './helpers/cases.js'

let 运行时 = findNativeRuntime()
if (运行时 === null)
  throw new Error('当前平台没有原生运行时（dist/chez-native/<机器类型>），请先运行 scripts/build-native-checker.sh')

// 检查器运行时的原语决定证明中的计算结果：字符串按码点计长、Int 是 64 位、BitsN 按位宽回绕。
// 换成其他后端（Node、RefC）时这些结论会变，原生 Chez 必须与 Wasm 中的 Chez 一致。
let 语义案例 = [
  { 名称: 'StrLenCodepoints', 正文: 't : Prelude.String.length "你好" = 2\nt = Refl', 接受: true },
  { 名称: 'StrLenBytes', 正文: 't : Prelude.String.length "你好" = 6\nt = Refl', 接受: false },
  { 名称: 'StrLenEmoji', 正文: 't : Prelude.String.length "😀" = 1\nt = Refl', 接受: true },
  { 名称: 'StrLenUtf16', 正文: 't : Prelude.String.length "😀" = 2\nt = Refl', 接受: false },
  { 名称: 'IntNot32', 正文: 't : the Int (2147483647 + 1) = 2147483648\nt = Refl', 接受: true },
  { 名称: 'IntWrap32', 正文: 't : the Int (2147483647 + 1) = -2147483648\nt = Refl', 接受: false },
  {
    名称: 'IntWrap64',
    正文: 't : the Int (9223372036854775807 + 1) = -9223372036854775808\nt = Refl',
    接受: true,
  },
  {
    名称: 'IntegerBig',
    正文: 't : the Integer (9223372036854775807 + 1) = 9223372036854775808\nt = Refl',
    接受: true,
  },
  { 名称: 'Bits8Wrap', 正文: 't : the Bits8 (255 + 1) = 0\nt = Refl', 接受: true },
  { 名称: 'SubstrEmoji', 正文: 't : substr 1 1 "a😀b" = "😀"\nt = Refl', 接受: true },
  { 名称: 'UnpackChinese', 正文: "t : unpack \"你好\" = ['你', '好']\nt = Refl", 接受: true },
]

let 原生会话 = createNativeSession({ timeoutMs: 120000 })
let Wasm会话 = 创建Node会话({ timeoutMs: 120000 })
let 文件: Record<string, string> = {}
for (let 案例 of [...验证案例列表, ...语义案例]) 文件[`${案例.名称}.idr`] = `module ${案例.名称}\n${案例.正文}\n`
await 原生会话.setFiles(文件)
await Wasm会话.setFiles(文件)
let 对照: { 名称: string; 原生毫秒: number; Wasm毫秒: number }[] = []
for (let 案例 of [...验证案例列表, ...语义案例]) {
  let 计时加载 = async (会话: typeof 原生会话): Promise<{ 接受: boolean; 毫秒: number }> => {
    let 开始 = performance.now()
    let 结果 = await 会话.load(`${案例.名称}.idr`)
    return {
      接受: 结果.diagnostics.every((诊断): boolean => 诊断.severity !== 'error'),
      毫秒: Math.round(performance.now() - 开始),
    }
  }
  let 原生 = await 计时加载(原生会话)
  let Wasm = await 计时加载(Wasm会话)
  assert.equal(原生.接受, Wasm.接受, `${案例.名称}: 原生与 Wasm 的结论不同`)
  assert.equal(原生.接受, 案例.接受, `${案例.名称}: 结论与预期不符`)
  对照.push({ 名称: 案例.名称, 原生毫秒: 原生.毫秒, Wasm毫秒: Wasm.毫秒 })
}
await 原生会话.dispose()
await Wasm会话.dispose()
console.log(JSON.stringify({ 对照案例数: 对照.length, 对照 }))

// 运行时文件被改动时拒绝启动，不退回其他运行时。
let 篡改目录 = await mkdtemp(path.join(tmpdir(), 'idris2-native-tamper-'))
try {
  let 副本 = path.join(篡改目录, path.basename(运行时))
  await cp(运行时, 副本, { recursive: true })
  await writeFile(path.join(副本, 'checker', 'support.so'), 'tampered')
  assert.throws(() => createNativeSession({ runtimeDirectory: 副本 }), /was modified: checker\/support\.so/)
} finally {
  await rm(篡改目录, { recursive: true, force: true })
}
// 包管理器打包时可能去掉可执行位（pnpm pack 会），会话不能依赖它。
if (process.platform !== 'win32') {
  let 无执行位目录 = await mkdtemp(path.join(tmpdir(), 'idris2-native-mode-'))
  try {
    let 副本 = path.join(无执行位目录, path.basename(运行时))
    await cp(运行时, 副本, { recursive: true })
    await chmod(path.join(副本, 'chez', 'bin', 'scheme'), 0o644)
    let 会话 = createNativeSession({ runtimeDirectory: 副本 })
    await 会话.setFiles({ 'A.idr': 'module A\n\nx : Nat\nx = 1\n' })
    assert.deepEqual((await 会话.load('A.idr')).diagnostics, [])
    await 会话.dispose()
  } finally {
    await rm(无执行位目录, { recursive: true, force: true })
  }
}
console.log(JSON.stringify({ 完整性: '改动的运行时被拒绝，没有可执行位时照常启动' }))

// 非 ASCII 路径：运行时目录、会话临时目录与模块路径含中文和空格。Windows 上 Chez 与 Idris 支持库
// 必须正确处理这些路径，用户名或项目路径含中文时才能工作。运行时与临时目录分开测，失败时能看出是哪一处。
async function 检查中文项目(运行时目录: string, 临时目录: string | null): Promise<void> {
  let 原临时目录 = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP, TMP: process.env.TMP }
  try {
    if (临时目录 !== null) for (let 名称 of ['TMPDIR', 'TEMP', 'TMP'] as const) process.env[名称] = 临时目录
    let 会话 = createNativeSession({ runtimeDirectory: 运行时目录 })
    await 会话.setFiles({
      '领域/颜色.idr': 'module 领域.颜色\n\npublic export\ndata 颜色 = 红 | 绿\n',
      '用户.idr': 'module 用户\n\nimport 领域.颜色\n\n默认 : 颜色\n默认 = 红\n',
    })
    assert.deepEqual((await 会话.load('用户.idr')).diagnostics, [])
    assert.equal((await 会话.typeAt('用户.idr', { line: 6, column: 1 }))?.name, '用户.默认')
    await 会话.setFiles({ '用户.idr': 'module 用户\n\nimport 领域.颜色\n\n默认 : 颜色\n默认 = "红"\n' })
    let 错误 = await 会话.load('用户.idr')
    assert.equal(错误.diagnostics[0]?.location?.file, '用户.idr')
    assert.equal(错误.diagnostics[0]?.location?.line, 6)
    await 会话.dispose()
  } finally {
    for (let [名称, 值] of Object.entries(原临时目录)) {
      if (值 === undefined) delete process.env[名称]
      else process.env[名称] = 值
    }
  }
}
let 中文根目录 = await mkdtemp(path.join(tmpdir(), 'idris2-native-中文 '))
try {
  await 检查中文项目(运行时, null)
  console.log(JSON.stringify({ 非ASCII路径: '模块路径含中文' }))
  let 临时 = path.join(中文根目录, '临时 文件')
  await mkdir(临时)
  await 检查中文项目(运行时, 临时)
  console.log(JSON.stringify({ 非ASCII路径: '会话临时目录含中文和空格' }))
  let 副本 = path.join(中文根目录, '运行时 目录')
  await cp(运行时, 副本, { recursive: true })
  await 检查中文项目(副本, null)
  console.log(JSON.stringify({ 非ASCII路径: '运行时目录含中文和空格' }))
} finally {
  await rm(中文根目录, { recursive: true, force: true })
}

process.env.IDRIS2_TEST_RUNTIME = 'native'
await import('./suites/session.js')
