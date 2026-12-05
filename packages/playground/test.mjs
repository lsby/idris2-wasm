// VS Code Web Workbench 游乐场的端到端测试：Vite 开发服务器 + Chromium。
// 运行：pnpm --filter @lsby/idris2-wasm-playground test（需先构建主包）
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

const playgroundDir = fileURLToPath(new URL('.', import.meta.url))

const server = await createServer({
  root: playgroundDir,
  configFile: fileURLToPath(new URL('vite.config.ts', import.meta.url)),
  logLevel: 'warn',
  server: { port: 0 },
})
await server.listen()
const url = server.resolvedUrls.local[0]
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {}),
})
const results = []
try {
  const page = await browser.newPage()
  const pageErrors = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => (process.env.DEBUG_DEMO || msg.type() === 'error') && console.log('[page]', msg.type(), msg.text()))

  await page.goto(url)
  await page.waitForSelector('body[data-ready="true"]', { timeout: 120000 })

  // 1. 加载遮罩：显示过下载进度（> 30 MB），就绪后隐藏。
  const loading = await page.evaluate(() => ({
    hidden: document.getElementById('loading').hidden,
    total: document.getElementById('loading-bar').max,
  }))
  assert.equal(loading.hidden, true)
  assert.ok(loading.total > 30 * 1048576, `progress total ${loading.total}`)
  results.push('加载遮罩：显示下载进度，就绪后隐藏')

  // 2. VS Code Workbench 正常挂载。
  await page.waitForSelector('.monaco-workbench', { timeout: 30000 })
  results.push('VS Code Workbench 界面已挂载')

  // 3. src/Main.idr 无诊断，src/Interactive/Holes.idr 有 3 个洞。
  const mainMarkers = await page.evaluate(() => {
    const { monaco, workspaceRoot } = window.idrisPlayground
    const uri = monaco.Uri.joinPath(workspaceRoot, 'src/Main.idr')
    return monaco.editor.getModelMarkers({ resource: uri }).length
  })
  assert.equal(mainMarkers, 0)

  await page.evaluate(() => window.idrisPlayground.openFile('src/Interactive/Holes.idr'))
  const holeMarkers = await page.evaluate(async () => {
    const { monaco, workspaceRoot } = window.idrisPlayground
    const uri = monaco.Uri.joinPath(workspaceRoot, 'src/Interactive/Holes.idr')
    for (let i = 0; i < 600; i++) {
      const markers = monaco.editor.getModelMarkers({ resource: uri })
      if (markers.length > 0) return markers.map((m) => [m.startLineNumber, m.severity, m.message])
      await new Promise((r) => setTimeout(r, 100))
    }
    return []
  })
  assert.deepEqual(
    holeMarkers.map(([line, sev]) => [line, sev]).sort((a, b) => a[0] - b[0]),
    [
      [19, 2],
      [27, 2],
      [31, 2],
    ],
  )
  assert.match(holeMarkers.find(([line]) => line === 19)?.[2] ?? '', /shapes : List Shape\n-+\nrest : String/)
  results.push('打开页面后自动检查，洞显示为提示')

  // 4. 求值接口（idris2/evaluate）。
  const evalRes = await page.evaluate(async () => {
    const { monaco, lsp, workspaceRoot } = window.idrisPlayground
    const uri = monaco.Uri.joinPath(workspaceRoot, 'src/Interactive/Holes.idr').toString(true)
    return await lsp.evaluate(uri, 'joinV [1, 2] [3]')
  })
  assert.equal(evalRes.value, '[1, 2, 3]')
  assert.equal(evalRes.type, 'Vect 3 Integer')
  results.push('求值接口正常工作')

  // 5. 项目配置（idris2/projectConfig）与编译接口（idris2/compile）。
  const projectConfig = await page.evaluate(async () => {
    return await window.idrisPlayground.lsp.getProjectConfig()
  })
  assert.equal(projectConfig.ipkgFile, 'playground.ipkg')
  assert.equal(projectConfig.sourcedir, 'src')
  assert.equal(projectConfig.main, 'Main')
  assert.equal(projectConfig.mainFile, 'src/Main.idr')
  results.push('读取 .ipkg 项目配置正常工作')

  const compileRes = await page.evaluate(async () => {
    const { monaco, lsp, workspaceRoot } = window.idrisPlayground
    const uri = monaco.Uri.joinPath(workspaceRoot, 'src/Main.idr').toString(true)
    return await lsp.compile(uri)
  })
  assert.ok(typeof compileRes.javascript === 'string' && compileRes.javascript.includes('hello, world!'))
  results.push('编译 Main.idr 正常工作')

  // 6. 离开页面前确认。
  assert.equal(
    await page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true })
      dispatchEvent(event)
      return event.defaultPrevented
    }),
    true,
  )
  results.push('离开页面前确认')

  assert.deepEqual(pageErrors, [])
  console.log(JSON.stringify({ VSCodeWorkbenchPlayground: results }))
} finally {
  await browser.close()
  await server.close()
}
