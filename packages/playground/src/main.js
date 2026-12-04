import * as monaco from 'monaco-editor'
import editorWorker from 'monaco-editor/editor/editor.worker?worker'
import { startBrowserLanguageServer } from '@lsby/idris2-wasm/lsp/browser'
import { idrisLanguage } from './idris-syntax.js'
import { files } from './project.js'

self.MonacoEnvironment = { getWorker: () => new editorWorker() }

const 根 = 'file:///project/'
const 状态 = document.getElementById('status')

// 语言服务器在本页面线程，Idris 在它自己的 Web Worker 里；编辑器用 Monaco 内置的 LSP 客户端，
// 两端通过 MessageChannel 说标准 LSP。浏览器里没有磁盘，项目文件通过 files 交给服务器。
const 通道 = new MessageChannel()
startBrowserLanguageServer(通道.port1, { rootUri: 根, files })
通道.port2.start()
new monaco.lsp.MonacoLspClient(monaco.lsp.createTransportToWorker(通道.port2))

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
    if (!路径) return false
    显示(路径)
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

window.idrisDemo = { monaco, 编辑器, 模型 }
