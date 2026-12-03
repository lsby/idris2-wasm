// Monaco 演示的端到端测试：Vite 开发服务器 + Chromium，经 Monaco 内置 LSP 客户端验证整条链路。
// 运行：npm ci --prefix examples/monaco && node examples/monaco/test.mjs（需先构建主包）
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const 演示目录 = fileURLToPath(new URL('.', import.meta.url))
// Playwright 来自主包的开发依赖。
const { chromium } = createRequire(new URL('../../package.json', import.meta.url))('@playwright/test')

const 服务器 = await createServer({
  root: 演示目录,
  configFile: new URL('vite.config.js', import.meta.url).pathname,
  logLevel: 'warn',
  server: { port: 0 },
})
await 服务器.listen()
const 地址 = 服务器.resolvedUrls.local[0]
const 浏览器 = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {}),
})
const 结果 = []
try {
  const 页 = await 浏览器.newPage()
  const 页面错误 = []
  页.on('pageerror', (错误) => 页面错误.push(错误.message))
  await 页.goto(地址)
  await 页.waitForSelector('#status[data-ready="true"]', { timeout: 120000 })

  // 首次检查：Main.idr 没有错误，只有一个洞。
  const 初始 = await 页.evaluate(() => {
    const { monaco, 模型 } = window.idrisDemo
    return monaco.editor
      .getModelMarkers({ resource: 模型.get('Main.idr').uri })
      .map((m) => [m.startLineNumber, m.severity, m.message])
  })
  assert.deepEqual(
    初始.map(([行, 级别]) => [行, 级别]),
    [[17, 2]],
  )
  assert.match(初始[0][2], /shapes : List Shape\n-+\nrest : Double/)
  结果.push('打开页面后自动检查，洞显示为提示')

  // 悬停在依赖模式匹配收窄的变量上。
  const 悬停 = await 页.evaluate(async () => {
    const { 编辑器, 模型 } = window.idrisDemo
    const 行 = 模型.get('Main.idr').getLineContent(12)
    编辑器.focus()
    编辑器.setPosition({ lineNumber: 12, column: 行.indexOf('x') + 1 })
    编辑器.trigger('test', 'editor.action.showHover', null)
    for (let 次 = 0; 次 < 100; 次++) {
      const 内容 = document.querySelector('.monaco-hover-content')?.textContent ?? ''
      if (内容.includes('x : ')) return 内容
      await new Promise((r) => setTimeout(r, 100))
    }
    return null
  })
  assert.match(悬停 ?? '', /x : Nat/)
  assert.match(悬停 ?? '', /if True then Nat else String/)
  结果.push('悬停显示收窄后的类型')

  // 跨文件跳转到定义。
  const 跳转 = await 页.evaluate(async () => {
    const { 编辑器, 模型 } = window.idrisDemo
    const 行 = 模型.get('Main.idr').getLineContent(16)
    编辑器.setPosition({ lineNumber: 16, column: 行.indexOf('Shape') + 2 })
    编辑器.trigger('test', 'editor.action.revealDefinition', null)
    for (let 次 = 0; 次 < 100; 次++) {
      if (编辑器.getModel().uri.path.endsWith('Shapes.idr')) break
      await new Promise((r) => setTimeout(r, 100))
    }
    const 位置 = 编辑器.getPosition()
    return { 文件: 编辑器.getModel().uri.path, 行: 位置.lineNumber, 列: 位置.column }
  })
  assert.deepEqual(跳转, { 文件: '/project/Shapes.idr', 行: 4, 列: 6 })
  结果.push('跨文件跳转到定义')

  // 编辑出类型错误：诊断更新到出错的行。
  const 错误 = await 页.evaluate(async () => {
    const { monaco, 模型 } = window.idrisDemo
    const 主 = 模型.get('Main.idr')
    const 列 = 主.getLineContent(20).indexOf('2') + 1
    主.pushEditOperations([], [{ range: new monaco.Range(20, 列, 20, 列 + 1), text: '3' }], () => null)
    for (let 次 = 0; 次 < 300; 次++) {
      const 标记 = monaco.editor.getModelMarkers({ resource: 主.uri })
      const 错 = 标记.filter((m) => m.severity === monaco.MarkerSeverity.Error)
      if (错.length > 0) return { 错误行: 错.map((m) => m.startLineNumber), 洞数: 标记.length - 错.length }
      await new Promise((r) => setTimeout(r, 100))
    }
    return null
  })
  assert.deepEqual(错误, { 错误行: [21], 洞数: 1 })
  结果.push('编辑后报告类型错误（定义出错的声明不算洞）')

  // 语义高亮生效：Idris 给出的绑定变量带斜体样式。
  const 语义 = await 页.evaluate(async () => {
    const { 编辑器, 模型 } = window.idrisDemo
    编辑器.setModel(模型.get('Main.idr'))
    for (let 次 = 0; 次 < 100; 次++) {
      const 斜体 = [...document.querySelectorAll('.view-line span span')].filter(
        (元素) => getComputedStyle(元素).fontStyle === 'italic',
      )
      if (斜体.length > 0) return 斜体.map((元素) => 元素.textContent)
      await new Promise((r) => setTimeout(r, 100))
    }
    return []
  })
  assert.ok(语义.includes('xs') && 语义.includes('x'), JSON.stringify(语义))
  结果.push('语义高亮')

  assert.deepEqual(页面错误, [])
  console.log(JSON.stringify({ Monaco演示: 结果 }))
} finally {
  await 浏览器.close()
  await 服务器.close()
}
