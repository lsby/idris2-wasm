// Monaco 演示的端到端测试：Vite 开发服务器 + Chromium，经 Monaco 内置 LSP 客户端验证整条链路。
// 运行：pnpm --filter @lsby/idris2-wasm-playground test（需先构建主包）
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'
import { createServer } from 'vite'

const 演示目录 = fileURLToPath(new URL('.', import.meta.url))

const 服务器 = await createServer({
  root: 演示目录,
  configFile: fileURLToPath(new URL('vite.config.js', import.meta.url)),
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
  页.on('console', (消息) => (process.env.DEBUG_DEMO || 消息.type() === 'error') && console.log('[page]', 消息.type(), 消息.text()))
  await 页.goto(地址)
  await 页.waitForSelector('#status[data-ready="true"]', { timeout: 120000 })

  // 加载遮罩：显示过下载进度（总量是运行时加标准库，约 40 MB），就绪后隐藏。
  const 遮罩 = await 页.evaluate(() => ({
    隐藏: document.getElementById('loading').hidden,
    总量: document.getElementById('loading-bar').max,
  }))
  assert.equal(遮罩.隐藏, true)
  assert.ok(遮罩.总量 > 30 * 1048576, `progress total ${遮罩.总量}`)
  结果.push('加载遮罩：显示下载进度，就绪后隐藏')

  // 首次检查：入口 Main.idr 没有任何诊断；打开 Holes.idr 后只有三个洞。
  assert.deepEqual(
    await 页.evaluate(() => {
      const { monaco, 模型 } = window.idrisDemo
      return monaco.editor.getModelMarkers({ resource: 模型.get('Main.idr').uri }).length
    }),
    0,
  )
  await 页.click('#tree .row[data-path="Holes.idr"]')
  await 页.waitForSelector('.tab.active[data-key="Holes.idr"]')
  const 初始 = await 页.evaluate(async () => {
    const { monaco, 模型 } = window.idrisDemo
    for (let 次 = 0; 次 < 600; 次++) {
      const 标记 = monaco.editor.getModelMarkers({ resource: 模型.get('Holes.idr').uri })
      if (标记.length > 0) return 标记.map((m) => [m.startLineNumber, m.severity, m.message])
      await new Promise((r) => setTimeout(r, 100))
    }
    return []
  })
  assert.deepEqual(
    初始.map(([行, 级别]) => [行, 级别]).sort((甲, 乙) => 甲[0] - 乙[0]),
    [
      [19, 2],
      [27, 2],
      [31, 2],
    ],
  )
  assert.match(初始.find(([行]) => 行 === 19)?.[2] ?? '', /shapes : List Shape\n-+\nrest : String/)
  结果.push('打开页面后自动检查，洞显示为提示')

  // 悬停在依赖模式匹配收窄的变量上。
  const 悬停 = await 页.evaluate(async () => {
    const { 编辑器, 模型 } = window.idrisDemo
    const 行 = 模型.get('Holes.idr').getLineContent(14)
    编辑器.focus()
    编辑器.setPosition({ lineNumber: 14, column: 行.indexOf('x') + 1 })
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
    const 行 = 模型.get('Holes.idr').getLineContent(18)
    编辑器.setPosition({ lineNumber: 18, column: 行.indexOf('Shape') + 2 })
    编辑器.trigger('test', 'editor.action.revealDefinition', null)
    for (let 次 = 0; 次 < 100; 次++) {
      if (编辑器.getModel().uri.path.endsWith('Shapes.idr')) break
      await new Promise((r) => setTimeout(r, 100))
    }
    const 位置 = 编辑器.getPosition()
    return { 文件: 编辑器.getModel().uri.path, 行: 位置.lineNumber, 列: 位置.column }
  })
  assert.deepEqual(跳转, { 文件: '/project/Shapes.idr', 行: 9, 列: 6 })
  结果.push('跨文件跳转到定义')

  // 跳转到标准库：打开发行包里的 Prelude 源码，只读。
  const 库跳转 = await 页.evaluate(async () => {
    const { monaco, 编辑器, 模型 } = window.idrisDemo
    const 主 = 模型.get('Holes.idr')
    编辑器.setModel(主)
    const 行 = 主.getLineContent(14)
    编辑器.setPosition({ lineNumber: 14, column: 行.indexOf('show') + 2 })
    编辑器.trigger('test', 'editor.action.revealDefinition', null)
    for (let 次 = 0; 次 < 100; 次++) {
      if (编辑器.getModel().uri.path.endsWith('Prelude/Show.idr')) break
      await new Promise((r) => setTimeout(r, 100))
    }
    const 位置 = 编辑器.getPosition()
    const 词 = 编辑器.getModel().getWordAtPosition(位置)?.word
    return { 文件: 编辑器.getModel().uri.path.replace(/^.*\/src\//, ''), 词, 只读: 编辑器.getOption(monaco.editor.EditorOption.readOnly) }
  })
  assert.deepEqual(库跳转, { 文件: 'prelude-0.8.0/Prelude/Show.idr', 词: 'show', 只读: true })
  结果.push('跳转到标准库源码（只读）')

  // 编辑出类型错误：诊断更新到出错的行。
  const 错误 = await 页.evaluate(async () => {
    const { monaco, 模型 } = window.idrisDemo
    const 主 = 模型.get('Holes.idr')
    const 列 = 主.getLineContent(22).indexOf('2') + 1
    主.pushEditOperations([], [{ range: new monaco.Range(22, 列, 22, 列 + 1), text: '3' }], () => null)
    for (let 次 = 0; 次 < 300; 次++) {
      const 标记 = monaco.editor.getModelMarkers({ resource: 主.uri })
      const 错 = 标记.filter((m) => m.severity === monaco.MarkerSeverity.Error)
      if (错.length > 0) return { 错误行: 错.map((m) => m.startLineNumber), 洞数: 标记.length - 错.length }
      await new Promise((r) => setTimeout(r, 100))
    }
    return null
  })
  assert.deepEqual(错误, { 错误行: [23], 洞数: 3 })
  结果.push('编辑后报告类型错误（定义出错的声明不算洞）')

  // 语义高亮生效：Idris 给出的绑定变量带斜体样式。
  const 语义 = await 页.evaluate(async () => {
    const { 编辑器, 模型 } = window.idrisDemo
    编辑器.setModel(模型.get('Holes.idr'))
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

  // 代码操作：Monaco 客户端支持延迟计算，选中操作后服务器才运行 Idris。
  const 应用操作 = (行号, 词, 参数) =>
    页.evaluate(
      async ({ 行号, 词, 参数 }) => {
        const { 编辑器, 模型 } = window.idrisDemo
        const 主 = 模型.get('Holes.idr')
        编辑器.setModel(主)
        编辑器.focus()
        // 等上一次编辑引起的检查结束：检查中途到达的诊断会让编辑器重新计算代码操作，
        // 正在应用的那一次就被取消了（Monaco 自身的行为）。
        const 状态 = document.getElementById('status')
        for (let 稳定 = 0, 次 = 0; 稳定 < 10 && 次 < 600; 次++) {
          稳定 = 状态.textContent.startsWith('检查中') ? 0 : 稳定 + 1
          await new Promise((r) => setTimeout(r, 100))
        }
        const 原文 = 主.getValue()
        编辑器.setPosition({ lineNumber: 行号, column: 主.getLineContent(行号).indexOf(词) + 1 })
        编辑器.trigger('test', 'editor.action.codeAction', 参数)
        for (let 次 = 0; 次 < 300; 次++) {
          if (主.getValue() !== 原文) return 主.getValue().split('\n')
          await new Promise((r) => setTimeout(r, 100))
        }
        return null
      },
      { 行号, 词, 参数 },
    )
  // 先把第 22 行改回来，免得类型错误影响后面的操作。
  await 页.evaluate(() => {
    const { monaco, 模型 } = window.idrisDemo
    const 主 = 模型.get('Holes.idr')
    const 列 = 主.getLineContent(22).indexOf('3') + 1
    主.pushEditOperations([], [{ range: new monaco.Range(22, 列, 22, 列 + 1), text: '2' }], () => null)
  })
  let 行 = await 应用操作(27, 's =', { kind: 'refactor.rewrite', apply: 'first' })
  assert.deepEqual(行?.slice(26, 29), [
    'describe (Circle dbl) = ?describe_rhs_0',
    'describe (Rect dbl dbl1) = ?describe_rhs_1',
    'describe (Triangle dbl dbl1 dbl2) = ?describe_rhs_2',
  ])
  结果.push('代码操作：拆分情况')
  行 = await 应用操作(33, '?pairUp_rhs', { kind: 'quickfix', apply: 'first' })
  assert.equal(行?.[32], 'pairUp x y = (x, y)')
  结果.push('代码操作：表达式搜索填洞')
  行 = await 应用操作(36, 'swap', { kind: 'quickfix', apply: 'first' })
  assert.equal(行?.[36], 'swap x = (snd x, fst x)')
  结果.push('代码操作：生成定义')

  // 补全：在文件末尾输入 "x = joi"，建议列表里有 joinV。
  const 建议 = await 页.evaluate(async () => {
    const { monaco, 编辑器, 模型 } = window.idrisDemo
    const 主 = 模型.get('Holes.idr')
    const 末行 = 主.getLineCount()
    主.pushEditOperations(
      [],
      [{ range: new monaco.Range(末行, 1, 末行, 1), text: '\nprobe : Nat -> Nat\nprobe = joi' }],
      () => null,
    )
    编辑器.focus()
    编辑器.setPosition({ lineNumber: 末行 + 2, column: 'probe = joi'.length + 1 })
    // 补全请求可能排在编辑引起的重新检查之后；没出现建议时每 5 秒重新触发一次，最多等 60 秒。
    for (let 次 = 0; 次 < 600; 次++) {
      if (次 % 50 === 0) 编辑器.trigger('test', 'editor.action.triggerSuggest', null)
      const 标签 = [...document.querySelectorAll('.suggest-widget .monaco-list-row .label-name')].map(
        (元素) => 元素.textContent,
      )
      if (标签.length > 0) return 标签
      await new Promise((r) => setTimeout(r, 100))
    }
    return { 只读: 编辑器.getOption(monaco.editor.EditorOption.readOnly), 状态: document.getElementById('status').textContent, 建议框: document.querySelector('.suggest-widget')?.textContent ?? null }
  })
  assert.ok(Array.isArray(建议) && 建议.includes('joinV'), JSON.stringify(建议))
  结果.push('补全')

  // 求值栏：在当前模块的上下文里规约表达式。
  await 页.keyboard.press('Escape')
  await 页.fill('#expr', 'joinV [1, 2] [3]')
  await 页.click('#eval button')
  await 页.waitForSelector('#eval-output div', { timeout: 60000 })
  assert.equal(await 页.textContent('#eval-output div'), '> joinV [1, 2] [3]\n[1, 2, 3] : Vect 3 Integer')
  结果.push('求值')

  // 工作台：关闭有未保存修改的标签页时询问；不保存则恢复成保存的内容。
  const 主标签 = 页.locator('.tab[data-key="Holes.idr"]')
  await 主标签.click()
  await 页.waitForSelector('.tab.active.modified[data-key="Holes.idr"]')
  await 页.keyboard.press('Alt+w')
  await 页.waitForSelector('#dialog[open]')
  await 页.click('#dialog-buttons button[value="discard"]')
  await 页.waitForSelector('.tab[data-key="Holes.idr"]', { state: 'detached' })
  assert.equal(
    await 页.evaluate(() => window.idrisDemo.模型.get('Holes.idr').getLineContent(22)),
    'three : Vect 2 Nat',
  )
  结果.push('关闭未保存的标签页时询问，不保存则恢复')

  // 运行：编译 Main.idr 的 main 并在 Worker 里执行，输出显示在运行面板。
  await 页.click('#tree .row[data-path="Main.idr"]')
  await 页.click('.panel-tab[data-view="run"]')
  await 页.click('#run')
  await 页.waitForFunction(() => document.getElementById('run-status').textContent.startsWith('运行结束'), null, {
    timeout: 120000,
  })
  assert.equal(await 页.textContent('#run-output'), 'hello, world!\n')
  结果.push('运行 Main.idr 的 main')

  // 运行出错：缺少 main 时显示 Idris 的错误。
  await 页.evaluate(() => {
    const { monaco, 模型 } = window.idrisDemo
    const 主 = 模型.get('Main.idr')
    主.pushEditOperations([], [{ range: 主.getFullModelRange(), text: 'module Main\n\nmainX : IO ()\nmainX = pure ()\n' }], () => null)
  })
  await 页.click('#run')
  await 页.waitForFunction(() => document.getElementById('run-status').textContent === '编译失败', null, { timeout: 120000 })
  assert.match(await 页.textContent('#run-output'), /main/)
  await 页.evaluate(() => {
    const { 模型 } = window.idrisDemo
    const 主 = 模型.get('Main.idr')
    主.pushEditOperations([], [{ range: 主.getFullModelRange(), text: 'module Main\n\nmain : IO ()\nmain = putStrLn "hello, world!"\n' }], () => null)
  })
  结果.push('缺少 main 时运行报错')

  // 面板：Ctrl+J 收起和展开，点已选中的标签页也收起；切回求值。
  await 页.keyboard.press('Control+j')
  await 页.waitForSelector('#panel.collapsed')
  assert.equal(await 页.isVisible('#run-output'), false)
  await 页.keyboard.press('Control+j')
  await 页.waitForSelector('#panel:not(.collapsed)')
  await 页.click('.panel-tab[data-view="run"]')
  await 页.waitForSelector('#panel.collapsed')
  await 页.click('.panel-tab[data-view="eval"]')
  await 页.waitForSelector('#panel:not(.collapsed) #expr')
  结果.push('面板可以收起和切换')

  // 新建文件（目录和模块名由路径决定）、Ctrl+S 保存到浏览器存储。
  await 页.click('#new-file')
  await 页.fill('#dialog-input', 'Data/Tree')
  await 页.press('#dialog-input', 'Enter')
  await 页.waitForSelector('.tab.active[data-key="Data/Tree.idr"]')
  await 页.keyboard.type('export\nanswer : Nat\nanswer = 42\n')
  await 页.waitForSelector('.tab.active.modified[data-key="Data/Tree.idr"]')
  await 页.keyboard.press('Control+s')
  await 页.waitForSelector('.tab.active:not(.modified)[data-key="Data/Tree.idr"]')
  const 存储 = await 页.evaluate(() => JSON.parse(localStorage.getItem('idris2-wasm-playground:main')).files['Data/Tree.idr'])
  assert.equal(存储, 'module Data.Tree\n\nexport\nanswer : Nat\nanswer = 42\n')
  结果.push('新建文件并保存到浏览器存储')

  // 另一个模块导入新文件：路径大小写正确（Monaco 的 LSP 客户端会把 URI 转成小写）。
  await 页.click('#tree .row[data-path="Main.idr"]')
  await 页.evaluate(() => {
    const { monaco, 模型 } = window.idrisDemo
    模型.get('Main.idr').pushEditOperations([], [{ range: new monaco.Range(2, 1, 2, 1), text: 'import Data.Tree\n' }], () => null)
  })
  await 页.fill('#expr', 'answer + 1')
  await 页.click('#eval button')
  await 页.waitForFunction(() => document.querySelector('#eval-output div')?.textContent.startsWith('> answer + 1'), null, {
    timeout: 60000,
  })
  assert.equal(await 页.textContent('#eval-output div'), '> answer + 1\n43 : Nat')
  结果.push('导入新建的文件')

  // 删除文件：导入它的模块报告找不到模块。
  await 页.click('#tree .row[data-path="Data/Tree.idr"]', { button: 'right' })
  await 页.click('#contextmenu button:has-text("删除")')
  await 页.click('#dialog-buttons button[value="delete"]')
  await 页.waitForSelector('#tree .row[data-path="Data/Tree.idr"]', { state: 'detached' })
  const 缺模块 = await 页.evaluate(async () => {
    const { monaco, 模型 } = window.idrisDemo
    for (let 次 = 0; 次 < 300; 次++) {
      const 消息 = monaco.editor.getModelMarkers({ resource: 模型.get('Main.idr').uri }).map((m) => m.message)
      if (消息.some((项) => 项.includes('Data.Tree'))) return true
      await new Promise((r) => setTimeout(r, 100))
    }
    return false
  })
  assert.equal(缺模块, true)
  结果.push('删除文件后导入它的模块报错')

  // 离开页面前确认。
  assert.equal(
    await 页.evaluate(() => {
      const 事件 = new Event('beforeunload', { cancelable: true })
      dispatchEvent(事件)
      return 事件.defaultPrevented
    }),
    true,
  )
  结果.push('离开页面前确认')

  assert.deepEqual(页面错误, [])
  console.log(JSON.stringify({ Monaco演示: 结果 }))
} finally {
  await 浏览器.close()
  await 服务器.close()
}
