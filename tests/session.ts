import assert from 'node:assert/strict'
import { getSession } from '../lib/index.js'
import { 创建Node会话 } from '../lib/node-session.js'

export let 会话结果: string[] = []
export let 会话耗时: Record<string, number> = {}

async function 计时<T>(名称: string, 任务: () => Promise<T>): Promise<T> {
  let 开始 = performance.now()
  let 结果 = await 任务()
  会话耗时[名称] = Math.round(performance.now() - 开始)
  return 结果
}

let 辅助 = (增量: number): string => `module Lib.Helper\n\npublic export\nhelper : Nat -> Nat\nhelper n = n + ${增量}\n`
let 主模块 = (长度: number): string =>
  `module Main\nimport Lib.Helper\nimport Data.Vect\n\nvalue : Vect ${长度} Nat\nvalue = [helper 1, 2]\n`

let 会话 = getSession()
assert.equal(getSession(), 会话, 'getSession 应返回同一个实例')
await 计时('启动', (): Promise<void> => 会话.start())
await 会话.setFiles({ 'Lib/Helper.idr': 辅助(1), 'Main.idr': 主模块(2) })

let 首次 = await 计时('首次加载', (): ReturnType<typeof 会话.load> => 会话.load('Main.idr'))
assert.deepEqual(首次.diagnostics, [])
assert.match(首次.output, /Building Lib\.Helper/)
会话结果.push('加载多模块项目')

let 再次 = await 计时('再次加载', (): ReturnType<typeof 会话.load> => 会话.load('Main.idr'))
assert.deepEqual(再次.diagnostics, [])
assert.doesNotMatch(再次.output, /Building Lib\.Helper/, '未改动的依赖不应重建')
会话结果.push('未改动的依赖复用 TTC')

await 会话.setFiles({ 'Main.idr': 主模块(3) })
let 类型错误 = await 计时('入口有错', (): ReturnType<typeof 会话.load> => 会话.load('Main.idr'))
assert.equal(类型错误.diagnostics.length, 1)
assert.equal(类型错误.diagnostics[0]?.location?.file, 'Main.idr')
assert.equal(类型错误.diagnostics[0]?.location?.line, 6)
assert.match(类型错误.output, /Error:/)
会话结果.push('入口错误带位置')

await 会话.setFiles({
  'Main.idr': 主模块(2),
  'Lib/Helper.idr': 'module Lib.Helper\n\npublic export\nhelper : Nat -> Nat\nhelper n = "x"\n',
})
let 依赖错误 = await 会话.load('Main.idr')
assert.equal(依赖错误.diagnostics[0]?.location?.file, 'Lib/Helper.idr')
会话结果.push('依赖错误定位到依赖文件')

await 会话.setFiles({ 'Lib/Helper.idr': 辅助(2) })
let 修复 = await 计时('修复依赖后加载', (): ReturnType<typeof 会话.load> => 会话.load('Main.idr'))
assert.deepEqual(修复.diagnostics, [])
assert.match(修复.output, /Building Lib\.Helper/)
会话结果.push('依赖改动后重建')

await 会话.setFiles({ '中文/模块.idr': 'module 中文.模块\n\n值 : String\n值 = "你好 😀"\n' })
assert.deepEqual((await 会话.load('中文/模块.idr')).diagnostics, [])
会话结果.push('非 ASCII 路径与内容')

await 会话.removeFiles(['Lib/Helper.idr'])
let 缺少依赖 = await 会话.load('Main.idr')
assert.ok(缺少依赖.diagnostics.length > 0, '删除依赖后应报错')
会话结果.push('删除文件生效')

await assert.rejects(会话.load('Missing.idr'), /Unknown source file/)
await assert.rejects(会话.setFiles({ '../x.idr': '' }), /Invalid virtual path/)
await assert.rejects(会话.setFiles({ 'x.txt': '' }), /Invalid source file/)
会话结果.push('拒绝非法请求')

await 会话.setFiles({ 'Lib/Helper.idr': 辅助(1) })
await 会话.restart()
assert.deepEqual((await 计时('重启后加载', (): ReturnType<typeof 会话.load> => 会话.load('Main.idr'))).diagnostics, [])
会话结果.push('重启后自动恢复文件')

// 并发请求按顺序执行，结果各自对应。
await 会话.setFiles({ 'A.idr': 'module A\n\nx : Nat\nx = 1\n', 'B.idr': 'module B\n\nx : Nat\nx = "b"\n' })
let [甲, 乙] = await Promise.all([会话.load('A.idr'), 会话.load('B.idr')])
assert.equal(甲.diagnostics.length, 0)
assert.equal(乙.diagnostics[0]?.location?.file, 'B.idr')
会话结果.push('并发请求排队执行')

// 超时会丢弃实例，下一个请求重新启动。
let 限时会话 = 创建Node会话({ timeoutMs: 1 })
await 限时会话.start()
await 限时会话.setFiles({ 'A.idr': 'module A\n\nx : Nat\nx = 1\n' })
await assert.rejects(限时会话.load('A.idr'), /exceeded 1 ms/)
await 限时会话.dispose()
await assert.rejects(限时会话.load('A.idr'), /disposed/)
会话结果.push('超时丢弃实例，关闭后拒绝请求')

console.log(JSON.stringify({ 会话结果, 会话耗时 }))
