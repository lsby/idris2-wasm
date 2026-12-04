// 浏览器常驻会话：通过包的 browser 入口（lib/browser.js）在 Web Worker 中运行 Idris。
import assert from 'node:assert/strict'
import { chromium, type Browser } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'

let 根目录 = path.resolve('.')
let 类型表: Record<string, string> = {
  '.js': 'text/javascript',
  '.cjs': 'text/javascript',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
}
let 页面 = `<!doctype html><meta charset="utf-8"><script type="module">
import { getSession } from '/lib/browser.js'
globalThis.运行 = async () => {
  let 记录 = {}
  let 计时 = async (名称, 任务) => { let 开始 = performance.now(); let 结果 = await 任务(); 记录[名称] = Math.round(performance.now() - 开始); return 结果 }
  let 会话 = getSession()
  if (getSession() !== 会话) throw new Error('getSession 应返回同一个实例')
  await 计时('启动', () => 会话.start())
  await 会话.setFiles({
    'Lib/Helper.idr': 'module Lib.Helper\\n\\npublic export\\nhelper : Nat -> Nat\\nhelper n = n + 1\\n',
    'Main.idr': 'module Main\\nimport Lib.Helper\\nimport Data.Vect\\n\\nvalue : Vect 2 Nat\\nvalue = [helper 1, 2]\\n',
  })
  let 首次 = await 计时('首次加载', () => 会话.load('Main.idr'))
  let 再次 = await 计时('再次加载', () => 会话.load('Main.idr'))
  await 会话.setFiles({ 'Main.idr': 'module Main\\nimport Lib.Helper\\nimport Data.Vect\\n\\nvalue : Vect 3 Nat\\nvalue = [helper 1, 2]\\n' })
  let 出错 = await 计时('入口有错', () => 会话.load('Main.idr'))
  await 会话.setFiles({ 'Query.idr': 'module Query\\n\\n||| 文档\\ndouble : Nat -> Nat\\ndouble k = k + ?rest\\n' })
  let 悬停 = await 计时('查询（含加载）', () => 会话.typeAt('Query.idr', { line: 4, column: 1 }))
  let 洞 = await 计时('洞', () => 会话.holes('Query.idr'))
  let 高亮 = await 会话.highlight('Query.idr')
  let 定义 = await 会话.definition('Query.idr', { line: 5, column: 1 })
  let 查询 = { 悬停, 洞名: 洞.map((项) => 项.name), 高亮数量: 高亮.length, 定义行: 定义.map((项) => 项.location?.line) }
  // 超过通道数据区（1 MiB）的文件需要分块传输。
  let 大文件 = 'module Big\\n\\n' + Array.from({ length: 40000 }, (_, i) => '-- 注释 ' + i + ' 😀 填充\\n').join('') + 'value : Nat\\nvalue = 1\\n'
  await 计时('写入大文件', () => 会话.setFiles({ 'Big.idr': 大文件 }))
  let 大文件结果 = await 计时('加载大文件', () => 会话.load('Big.idr'))
  return { 记录, 首次, 再次, 出错, 查询, 大文件长度: new TextEncoder().encode(大文件).length, 大文件诊断: 大文件结果.diagnostics }
}
</script>`

let 服务器 = createServer((请求, 响应): void => {
  响应.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  响应.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
  响应.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  let 地址 = new URL(请求.url ?? '/', 'http://localhost').pathname
  if (地址 === '/') {
    响应.setHeader('Content-Type', 'text/html; charset=utf-8')
    响应.end(页面)
    return
  }
  let 文件 = path.join(根目录, decodeURIComponent(地址))
  if (
    文件.startsWith(path.join(根目录, 'lib') + path.sep) === false &&
    文件.startsWith(path.join(根目录, 'dist') + path.sep) === false
  ) {
    响应.writeHead(404).end()
    return
  }
  readFile(文件).then(
    (内容): void => {
      响应.setHeader('Content-Type', 类型表[path.extname(文件)] ?? 'application/octet-stream')
      响应.end(内容)
    },
    (): void => {
      响应.writeHead(404).end()
    },
  )
})
await new Promise<void>((完成, 失败): void => {
  服务器.once('error', 失败)
  服务器.listen(0, '127.0.0.1', 完成)
})
let 端口 = 服务器.address()
if (端口 === null || typeof 端口 === 'string') throw new Error('本地服务器未获取端口')
let 来源 = `http://127.0.0.1:${端口.port}`

let 浏览器: Browser | undefined
let 浏览器错误: string[] = []
let 外部请求: string[] = []
let 结果: unknown = null
let 运行错误: string | null = null
await mkdir('results', { recursive: true })
try {
  浏览器 = await chromium.launch({
    headless: true,
    ...(process.env.CHROME_CHANNEL === undefined ? {} : { channel: process.env.CHROME_CHANNEL }),
  })
  let 上下文 = await 浏览器.newContext()
  await 上下文.route('**/*', async (路由): Promise<void> => {
    if (new URL(路由.request().url()).origin === 来源) await 路由.continue()
    else {
      外部请求.push(路由.request().url())
      await 路由.abort()
    }
  })
  let 标签页 = await 上下文.newPage()
  标签页.on('pageerror', (错误): void => {
    浏览器错误.push(错误.message)
  })
  await 标签页.goto(来源)
  assert.equal(await 标签页.evaluate('globalThis.crossOriginIsolated'), true)
  type 加载结果 = { diagnostics: { location: { file: string | null; line: number } | null }[]; output: string }
  let 返回 = await 标签页.evaluate<{
    记录: Record<string, number>
    首次: 加载结果
    再次: 加载结果
    出错: 加载结果
    大文件长度: number
    大文件诊断: unknown[]
    查询: {
      悬停: { name: string; type: { text: string }; docs: { text: string } | null } | null
      洞名: string[]
      高亮数量: number
      定义行: number[]
    }
  }>('globalThis.运行()')
  结果 = 返回
  assert.deepEqual(返回.首次.diagnostics, [])
  assert.match(返回.首次.output, /Building Lib\.Helper/)
  assert.deepEqual(返回.再次.diagnostics, [])
  assert.doesNotMatch(返回.再次.output, /Building Lib\.Helper/)
  assert.equal(返回.出错.diagnostics[0]?.location?.file, 'Main.idr')
  assert.equal(返回.出错.diagnostics[0]?.location?.line, 6)
  assert.ok(返回.大文件长度 > 1 << 20, '大文件应超过通道容量')
  assert.deepEqual(返回.大文件诊断, [])
  assert.equal(返回.查询.悬停?.name, 'Query.double')
  assert.equal(返回.查询.悬停?.type.text, 'double : Nat -> Nat')
  assert.equal(返回.查询.悬停?.docs?.text, '文档')
  assert.deepEqual(返回.查询.洞名, ['Query.rest'])
  assert.ok(返回.查询.高亮数量 > 0)
  // 定义的范围是声明里的名字本身，不是从文档注释开始。
  assert.deepEqual(返回.查询.定义行, [4])
  assert.deepEqual(浏览器错误, [])
  assert.deepEqual(外部请求, [])
  console.log(JSON.stringify(返回.记录))
} catch (错误: unknown) {
  运行错误 = 错误 instanceof Error ? (错误.stack ?? 错误.message) : String(错误)
  throw 错误
} finally {
  try {
    await writeFile(
      'results/browser-session.json',
      JSON.stringify({ 浏览器: 浏览器?.version(), 外部请求, 浏览器错误, 结果, 运行错误 }, null, 2),
    )
  } finally {
    if (浏览器 !== undefined) await 浏览器.close()
    await new Promise<void>((完成, 失败): void => {
      服务器.close((错误): void => (错误 === undefined ? 完成() : 失败(错误)))
    })
  }
}
