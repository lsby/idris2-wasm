import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { check } from '@lsby/idris2-wasm'
import { 验证案例列表, 预编译案例 } from './helpers/cases.js'
import { 验证缓冲区 } from './suites/buffer.js'
import { 接口边界结果 } from './suites/boundaries.js'
import { 功能结果 } from './suites/features.js'
import { 会话结果, 会话耗时 } from './suites/session.js'
import { LSP结果 } from './suites/lsp.js'

let 检查记录: {
  名称: string
  接受: boolean
  返回码: number
  毫秒: number
  stdout: string
  stderr: string
}[] = []
let 运行错误: string | null = null
let 缓冲区结果: Awaited<ReturnType<typeof 验证缓冲区>> | null = null
await mkdir('results', { recursive: true })
try {
  let 原生TTC = await readFile('dist/native/NativeLemma.ttc')
  for (let 案例 of [...验证案例列表, ...预编译案例]) {
    let 开始 = performance.now()
    let 文件名 = `${案例.名称}.idr`
    let 结果 = await check({
      files: { [文件名]: `module ${案例.名称}\n${案例.正文}\n` },
      entry: 文件名,
      libraries: 预编译案例.includes(案例) === true ? { 'base-0.8.0/2025081600/NativeLemma.ttc': 原生TTC } : {},
    })
    let 记录 = {
      名称: 案例.名称,
      接受: 结果.accepted,
      返回码: 结果.exitCode,
      毫秒: Math.round(performance.now() - 开始),
      stdout: 结果.stdout,
      stderr: 结果.stderr,
    }
    检查记录.push(记录)
    assert.equal(结果.accepted, 案例.接受, `${案例.名称}: ${结果.stdout}\n${结果.stderr}`)
    assert.equal(结果.exitCode, 案例.接受 === true ? 0 : 1, 案例.名称)
    let 错误数 = 结果.diagnostics.filter((项): boolean => 项.severity === 'error').length
    assert.equal(错误数 === 0, 案例.接受, `${案例.名称}: 诊断数量与结果不符`)
    for (let 诊断 of 结果.diagnostics) {
      assert.equal(诊断.phase, 'check', 案例.名称)
      assert.ok(诊断.message.length > 0, 案例.名称)
      if (诊断.location !== null && 诊断.location.file !== null) assert.equal(诊断.location.file, 文件名, 案例.名称)
    }
    if (案例.接受 === false && 案例.名称 !== 'SyntaxBad') {
      assert.match(
        结果.stdout,
        /While processing|Error:|not total|Mismatch|unifying/i,
        `${案例.名称}: 未得到类型检查错误`,
      )
    }
    console.log(JSON.stringify({ 名称: 记录.名称, 接受: 记录.接受, 毫秒: 记录.毫秒 }))
  }
  缓冲区结果 = await 验证缓冲区()
} catch (错误: unknown) {
  运行错误 = 错误 instanceof Error ? (错误.stack ?? 错误.message) : String(错误)
  throw 错误
} finally {
  await writeFile(
    'results/node.json',
    JSON.stringify(
      { Node: process.version, 接口边界结果, 功能结果, 会话结果, 会话耗时, LSP结果, 检查记录, 缓冲区结果, 运行错误 },
      null,
      2,
    ),
  )
}
