import * as monaco from 'monaco-editor'
import editorWorker from 'monaco-editor/editor/editor.worker?worker'
import { startBrowserLanguageServer } from '@lsby/idris2-wasm/lsp/browser'
import { idrisLanguage } from './idris-syntax.js'
import { files } from './project.js'

self.MonacoEnvironment = { getWorker: () => new editorWorker() }

const 根 = 'file:///project/'
const 状态 = document.getElementById('status')

// 静态托管（GitHub Pages）没有跨源隔离响应头：注册补头的 service worker 后刷新一次。
if (globalThis.crossOriginIsolated !== true) {
  状态.textContent = '正在启用跨源隔离…'
  if ('serviceWorker' in navigator && sessionStorage.getItem('coi-reloaded') === null) {
    await navigator.serviceWorker.register(new URL('coi-serviceworker.js', document.baseURI))
    await navigator.serviceWorker.ready
    sessionStorage.setItem('coi-reloaded', '1')
    location.reload()
  } else 状态.textContent = '浏览器不支持跨源隔离，无法运行 Idris'
  await new Promise(() => {})
}
sessionStorage.removeItem('coi-reloaded')

// 构建产物把运行资源放在 idris2-wasm/ 下；开发时用包里的 dist/。
const 发行目录 = import.meta.env.DEV ? {} : { distUrl: new URL('idris2-wasm/', document.baseURI).href }

// 语言服务器在本页面线程，Idris 在它自己的 Web Worker 里；编辑器用 Monaco 内置的 LSP 客户端，
// 两端通过 MessageChannel 说标准 LSP。浏览器里没有磁盘，项目文件通过 files 交给服务器。
const 服务器通道 = new MessageChannel()
const 客户端通道 = new MessageChannel()
startBrowserLanguageServer(服务器通道.port1, { rootUri: 根, files, ...发行目录 })

// 中间转发一层：跳转到标准库定义时，目标是发行包里的源码 URL。Monaco 的 LSP 客户端只接受
// 已有模型的目标，所以在把结果交给客户端之前先取回源码、建好只读模型。按顺序转发。
let 转发 = Promise.resolve()
// 页面自己发给服务器的请求（求值）用字符串 id，回复不转给 Monaco。
const 待回复 = new Map()
let 请求序号 = 0
function 请求服务器(method, params) {
  const id = `playground-${++请求序号}`
  return new Promise((完成) => {
    待回复.set(id, 完成)
    服务器通道.port2.postMessage({ jsonrpc: '2.0', id, method, params })
  })
}
服务器通道.port2.onmessage = (事件) => {
  const 回复 = 待回复.get(事件.data?.id)
  if (回复) {
    待回复.delete(事件.data.id)
    回复(事件.data)
    return
  }
  转发 = 转发.then(async () => {
    await 准备库文件(事件.data)
    客户端通道.port1.postMessage(事件.data)
  })
}
客户端通道.port1.onmessage = (事件) => 服务器通道.port2.postMessage(事件.data)
客户端通道.port2.start()
new monaco.lsp.MonacoLspClient(monaco.lsp.createTransportToWorker(客户端通道.port2))

function 查找模型(地址) {
  return monaco.editor.getModels().find((m) => m.uri.toString(true).toLowerCase() === 地址.toLowerCase())
}

async function 准备库文件(消息) {
  const 结果 = 消息?.result
  const 位置列表 = Array.isArray(结果) ? 结果 : 结果 && typeof 结果 === 'object' ? [结果] : []
  for (const 位置 of 位置列表) {
    const 地址 = 位置?.uri ?? 位置?.targetUri
    if (typeof 地址 !== 'string' || /^https?:/.test(地址) === false || 查找模型(地址)) continue
    const 响应 = await fetch(地址).catch(() => null)
    if (响应?.ok) monaco.editor.createModel(await 响应.text(), 'idris', monaco.Uri.parse(地址))
  }
}

monaco.languages.register({ id: 'idris', extensions: ['.idr'] })
monaco.languages.setMonarchTokensProvider('idris', idrisLanguage)
monaco.editor.defineTheme('idris-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    // 语义高亮（来自 Idris）的颜色；没有语义信息的地方用上面的基础语法着色。
    { token: 'type', foreground: '4EC9B0' },
    { token: 'function', foreground: 'DCDCAA' },
    { token: 'enumMember', foreground: 'F48771' },
    { token: 'parameter', foreground: 'C586C0', fontStyle: 'italic' },
    { token: 'namespace', foreground: '9CDCFE' },
    { token: 'variable.predefined', foreground: 'FFCB6B', fontStyle: 'bold' },
  ],
  colors: {},
})

const 模型 = new Map()
for (const [路径, 文本] of Object.entries(files))
  模型.set(路径, monaco.editor.createModel(文本, 'idris', monaco.Uri.parse(根 + 路径)))

const 编辑器 = monaco.editor.create(document.getElementById('editor'), {
  model: 模型.get('Main.idr'),
  theme: 'idris-dark',
  automaticLayout: true,
  fontSize: 14,
  minimap: { enabled: false },
  'semanticHighlighting.enabled': true,
})

// 文件标签页；跨文件跳转到定义时切换到对应文件。
const 标签栏 = document.getElementById('tabs')
function 显示(路径) {
  编辑器.setModel(模型.get(路径))
  for (const 按钮 of 标签栏.children) 按钮.classList.toggle('active', 按钮.dataset.path === 路径)
}

// 不管通过什么途径切换模型（标签页、跳转、后退），库文件只读，项目文件可编辑。
编辑器.onDidChangeModel(() => {
  编辑器.updateOptions({ readOnly: ![...模型.values()].includes(编辑器.getModel()) })
})

// 标准库源码以只读标签页打开，标签名是模块路径。
function 显示库文件(库模型) {
  const 名称 = 库模型.uri.path.replace(/^.*\/src\/[^/]+\//, '')
  let 按钮 = [...标签栏.children].find((b) => b.dataset.library === 库模型.uri.toString())
  if (!按钮) {
    按钮 = document.createElement('button')
    按钮.textContent = 名称 + ' (只读)'
    按钮.dataset.library = 库模型.uri.toString()
    按钮.onclick = () => 显示库文件(库模型)
    标签栏.append(按钮)
  }
  编辑器.setModel(库模型)
  for (const b of 标签栏.children) b.classList.toggle('active', b === 按钮)
}
for (const 路径 of 模型.keys()) {
  const 按钮 = document.createElement('button')
  按钮.textContent = 路径
  按钮.dataset.path = 路径
  按钮.onclick = () => 显示(路径)
  标签栏.append(按钮)
}
显示('Main.idr')
monaco.editor.registerEditorOpener({
  openCodeEditor(_来源, 资源, 选区) {
    // LSP 客户端会把 URI 转成小写，这里按不区分大小写查找。
    const 路径 = [...模型.keys()].find((p) => (根 + p).toLowerCase() === 资源.toString(true).toLowerCase())
    const 库模型 = 路径 ? undefined : 查找模型(资源.toString(true))
    if (!路径 && !库模型) return false
    if (路径) 显示(路径)
    else 显示库文件(库模型)
    if (选区) {
      const 范围 =
        'startLineNumber' in 选区 ? 选区 : new monaco.Range(选区.lineNumber, 选区.column, 选区.lineNumber, 选区.column)
      编辑器.setSelection(范围)
      编辑器.revealRangeInCenter(范围)
    }
    return true
  },
})

// 状态栏：每次诊断更新后显示当前文件的错误和洞数量。
let 更新次数 = 0
monaco.editor.onDidChangeMarkers(() => {
  const 标记 = monaco.editor.getModelMarkers({ resource: 编辑器.getModel().uri })
  const 错误 = 标记.filter((m) => m.severity === monaco.MarkerSeverity.Error).length
  更新次数 += 1
  状态.textContent = `${错误} 个错误，${标记.length - 错误} 个洞 · 诊断更新 ${更新次数} 次`
  状态.dataset.ready = 'true'
})
for (const 模 of 模型.values()) 模.onDidChangeContent(() => (状态.textContent = '检查中…'))
状态.textContent = '加载标准库并检查…'

// 求值栏：idris2/evaluate 请求，在当前项目文件的上下文里规约表达式（与 Idris REPL 相同）。
const 求值输出 = document.getElementById('eval-output')
document.getElementById('eval').addEventListener('submit', async (事件) => {
  事件.preventDefault()
  const 输入 = document.getElementById('expr')
  const 表达式 = 输入.value.trim()
  if (表达式 === '') return
  const 当前 = 编辑器.getModel()
  const 文件 = [...模型.values()].includes(当前) ? 当前 : 模型.get('Main.idr')
  const 回复 = await 请求服务器('idris2/evaluate', { textDocument: { uri: 文件.uri.toString(true) }, expression: 表达式 })
  const 行 = document.createElement('div')
  const 输入行 = document.createElement('span')
  输入行.className = 'expr'
  输入行.textContent = `> ${表达式}\n`
  const 结果行 = document.createElement('span')
  if (回复.error) {
    结果行.className = 'error'
    结果行.textContent = 回复.error.message
  } else {
    结果行.textContent = 回复.result.type === null ? 回复.result.value : `${回复.result.value} : ${回复.result.type}`
  }
  行.append(输入行, 结果行)
  求值输出.prepend(行)
})

window.idrisDemo = { monaco, 编辑器, 模型 }
