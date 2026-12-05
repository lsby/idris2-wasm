import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { runInNewContext } from 'node:vm'
import { check, type CheckResult } from '../../lib/index.js'

export let 功能结果: string[] = []

// 浏览器目标的 putStr 交给 console.log，每次调用一条记录。
function 运行生成代码(代码: string): unknown[][] {
  let 记录: unknown[][] = []
  runInNewContext(代码, { console: { log: (...参数: unknown[]): number => 记录.push(参数) } }, { timeout: 30000 })
  return 记录
}

function 唯一诊断(结果: CheckResult): CheckResult['diagnostics'][number] {
  assert.equal(结果.accepted, false)
  assert.ok(结果.diagnostics.length >= 1, '缺少结构化诊断')
  let [诊断] = 结果.diagnostics
  assert.ok(诊断 !== undefined)
  return 诊断
}

let 运行错误: string | null = null
try {
  let 类型错误 = await check({
    entry: 'Mismatch.idr',
    files: { 'Mismatch.idr': 'module Mismatch\nimport Data.Vect\n\nvalue : Vect 3 Integer\nvalue = [1, 2]\n' },
  })
  let 诊断 = 唯一诊断(类型错误)
  assert.equal(诊断.phase, 'check')
  assert.equal(诊断.severity, 'error')
  assert.ok(诊断.location !== null)
  assert.equal(诊断.location.file, 'Mismatch.idr')
  assert.equal(诊断.location.line, 5)
  assert.ok(诊断.location.column >= 1 && 诊断.location.endLine >= 诊断.location.line)
  assert.doesNotMatch(诊断.message, /^Error:/)
  assert.doesNotMatch(类型错误.stdout, /AXIOM_DIAGNOSTIC/)
  assert.match(类型错误.stdout, /Error:/)
  功能结果.push('类型错误给出文件与 1 起始行号')

  let 依赖错误 = await check({
    entry: 'Main.idr',
    files: {
      'Lib/Helper.idr': 'module Lib.Helper\n\npublic export\nbroken : Nat\nbroken = "text"\n',
      'Main.idr': 'module Main\nimport Lib.Helper\n\nvalue : Nat\nvalue = broken\n',
    },
  })
  assert.equal(唯一诊断(依赖错误).location?.file, 'Lib/Helper.idr')
  功能结果.push('依赖模块错误定位到对应虚拟文件')

  let 中文名称 = await check({
    entry: 'Names.idr',
    files: { 'Names.idr': 'module Names\n\nvalue : Nat\nvalue = 未定义的值\n' },
  })
  assert.match(唯一诊断(中文名称).message, /未定义的值/)
  功能结果.push('诊断消息保留非 ASCII 字符')

  let 语法错误 = await check({
    entry: 'Syntax.idr',
    files: { 'Syntax.idr': 'module Syntax\nvalue : Nat\nvalue = )\n' },
  })
  assert.equal(唯一诊断(语法错误).location?.line, 3)
  功能结果.push('语法错误带位置')

  let 有警告 = await check({ entry: 'Warn.idr', files: { 'Warn.idr': 'module Warn\n\ncount : List elem -> Nat\ncount xs = length xs\n' } })
  assert.equal(有警告.accepted, true)
  assert.deepEqual(
    有警告.diagnostics.map((项) => [项.severity, 项.location?.file, 项.location?.line]),
    [['warning', 'Warn.idr', 3]],
  )
  功能结果.push('警告作为结构化诊断返回，不影响通过')

  let 程序 = 'module Main\n\nmain : IO ()\nmain = do\n  putStrLn "你好, Idris 😀"\n  printLn (sum [1 .. 10])\n'
  for (let 目标 of ['javascript', 'node'] as const) {
    let 编译 = await check({ entry: 'Main.idr', files: { 'Main.idr': 程序 }, emit: 目标 })
    assert.equal(编译.accepted, true, 编译.stdout)
    assert.deepEqual(编译.diagnostics, [])
    assert.equal(typeof 编译.javascript, 'string')
    let 源码 = 编译.javascript ?? ''
    if (目标 === 'node') {
      assert.match(源码, /^#!/)
      let 目录 = await mkdtemp(path.join(tmpdir(), 'idris2-wasm-emit-'))
      try {
        let 文件 = path.join(目录, 'main.js')
        await writeFile(文件, 源码)
        assert.equal(
          execFileSync(process.execPath, [文件], { encoding: 'utf8', timeout: 30000 }),
          '你好, Idris 😀\n55\n',
        )
      } finally {
        await rm(目录, { recursive: true, force: true })
      }
    } else assert.deepEqual(运行生成代码(源码), [['你好, Idris 😀\n'], ['55\n']])
  }
  功能结果.push('生成的 JavaScript 与 Node 代码可运行')

  let 只检查 = await check({ entry: 'Main.idr', files: { 'Main.idr': 程序 } })
  assert.equal(只检查.accepted, true)
  assert.equal(只检查.javascript, undefined)
  功能结果.push('未请求时不生成代码')

  let 缺少主函数 = await check({
    entry: 'NoMain.idr',
    files: { 'NoMain.idr': 'module NoMain\n\nvalue : Nat\nvalue = 1\n' },
    emit: 'javascript',
  })
  assert.equal(唯一诊断(缺少主函数).phase, 'codegen')
  assert.equal(缺少主函数.javascript, undefined)
  assert.match(缺少主函数.stdout, /Error:/)
  功能结果.push('缺少 main 时报告代码生成诊断')

  let 检查失败 = await check({
    entry: 'Main.idr',
    files: { 'Main.idr': 'module Main\n\nmain : IO ()\nmain = putStrLn 1\n' },
    emit: 'javascript',
  })
  assert.equal(唯一诊断(检查失败).phase, 'check')
  assert.equal(检查失败.javascript, undefined)
  功能结果.push('检查失败时不进入代码生成')

  // @ts-expect-error 运行时校验非法目标
  await assert.rejects(check({ entry: 'Main.idr', files: { 'Main.idr': 程序 }, emit: 'wasm' }), /emit must be/)
  功能结果.push('拒绝未知的生成目标')
  console.log(JSON.stringify({ 功能结果 }))
} catch (错误: unknown) {
  运行错误 = 错误 instanceof Error ? (错误.stack ?? 错误.message) : String(错误)
  throw 错误
} finally {
  await mkdir('results', { recursive: true })
  await writeFile('results/features.json', JSON.stringify({ 功能结果, 运行错误 }, null, 2))
}
