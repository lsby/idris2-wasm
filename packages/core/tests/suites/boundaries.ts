import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { check } from '../../lib/index.js'

let 正例 = 'module Main\nvalue : (2 + 2 = 4)\nvalue = Refl\n'
let 反例 = 'module Main\nvalue : (2 + 2 = 5)\nvalue = Refl\n'
export let 接口边界结果: string[] = []
let 运行错误: string | null = null
try {
  await assert.rejects(check({ files: { '../Main.idr': 正例 }, entry: '../Main.idr' }), /Invalid virtual path/)
  接口边界结果.push('拒绝入口路径越界')
  await assert.rejects(
    check({
      files: { 'Main.idr': 正例, '../Extra.idr': 正例 },
      entry: 'Main.idr',
    }),
    /Invalid virtual path/,
  )
  接口边界结果.push('拒绝源文件路径越界')
  await assert.rejects(check({ files: {}, entry: 'Main.idr' }), /entry.*\.idr/i)
  接口边界结果.push('拒绝缺失入口')
  await assert.rejects(check({ files: { 'Main.idr': 正例 }, entry: 'Main.idr', timeoutMs: 0 }), /timeoutMs/)
  接口边界结果.push('拒绝非法超时配置')
  await assert.rejects(check({ files: { 'Main.idr': 正例 }, entry: 'Main.idr', timeoutMs: 1 }), /exceeded 1 ms/)
  接口边界结果.push('超时检查终止并拒绝')
  let 初始退出码 = process.exitCode
  let [接受结果, 拒绝结果] = await Promise.all([
    check({ files: { 'Main.idr': 正例 }, entry: 'Main.idr' }),
    check({ files: { 'Main.idr': 反例 }, entry: 'Main.idr' }),
  ])
  assert.equal(接受结果?.accepted, true)
  assert.equal(接受结果?.exitCode, 0)
  assert.equal(拒绝结果?.accepted, false)
  assert.equal(拒绝结果?.exitCode, 1)
  assert.equal(process.exitCode, 初始退出码)
  接口边界结果.push('并发检查相互隔离且保留宿主退出码')
  console.log(JSON.stringify({ 接口边界结果 }))
} catch (错误: unknown) {
  运行错误 = 错误 instanceof Error ? (错误.stack ?? 错误.message) : String(错误)
  throw 错误
} finally {
  await mkdir('results', { recursive: true })
  await writeFile('results/boundaries.json', JSON.stringify({ 接口边界结果, 运行错误 }, null, 2))
}
