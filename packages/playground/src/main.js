import * as monaco from 'monaco-editor'
import editorWorker from 'monaco-editor/editor/editor.worker?worker'
import { getSession } from '@lsby/idris2-wasm/browser'
import { startBrowserLanguageServer } from '@lsby/idris2-wasm/lsp/browser'
import { idrisLanguage } from './editor/idris-syntax.js'
import { files as 示例文件 } from './project/sample.js'
import { 写入项目, 显示菜单, 清除项目, 读取项目, 询问, 输入 } from './ui/workbench.js'
import './ui/workbench.css'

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
  } else {
    状态.textContent = '浏览器不支持跨源隔离，无法运行 Idris'
    document.getElementById('loading-title').textContent = '这个浏览器无法运行 Idris'
    document.getElementById('loading-bar').hidden = true
    document.getElementById('loading-detail').textContent =
      '需要跨源隔离（SharedArrayBuffer）。请使用最新版的 Chrome、Edge 或 Firefox，并且不要在无痕模式下打开。'
  }
  await new Promise(() => {})
}
sessionStorage.removeItem('coi-reloaded')

// 项目文件：上次保存在这个浏览器里的内容，没有就用示例项目。main 和 dev 两个版本各存各的。
const 已存项目 = 读取项目(__PLAYGROUND_BUILD__.channel)
const 初始文件 = 已存项目?.files ?? 示例文件

// 构建产物把运行资源放在 idris2-wasm/<版本或 dev-提交>/ 下（见 vite.config.js）；开发时用包里的 dist/。
const 构建 = __PLAYGROUND_BUILD__
const 发行目录 = import.meta.env.DEV ? {} : { distUrl: new URL(`idris2-wasm/${构建.runtimeDir}/`, document.baseURI).href }

// 启动与加载遮罩 ----------------------------------------------------------

// 语言服务器在本页面线程，Idris 在它自己的 Web Worker 里；编辑器用 Monaco 内置的 LSP 客户端，
// 两端通过 MessageChannel 说标准 LSP。浏览器里没有磁盘，项目文件通过 files 交给服务器。
const 服务器通道 = new MessageChannel()
const 客户端通道 = new MessageChannel()
// 首次打开要下载约 40 MB 的运行时和标准库。页面一打开就开始下载，遮罩显示进度；
// 失败时显示原因和重试按钮，准备好之后才露出编辑器。
const 遮罩 = {
  根: document.getElementById('loading'),
  标题: document.getElementById('loading-title'),
  进度: document.getElementById('loading-bar'),
  说明: document.getElementById('loading-detail'),
  错误: document.getElementById('loading-error'),
  重试: document.getElementById('loading-retry'),
}
let 已就绪 = false
let 已失败 = false
const 兆 = (字节) => (字节 / 1048576).toFixed(1)
startBrowserLanguageServer(服务器通道.port1, {
  rootUri: 根,
  files: 初始文件,
  ...发行目录,
  onDownloadProgress: ({ loaded, total }) => {
    if (已失败) return
    遮罩.进度.max = total
    遮罩.进度.value = loaded
    遮罩.标题.textContent = loaded < total ? `正在下载 Idris：${兆(loaded)} / ${兆(total)} MB` : '正在启动 Idris…'
  },
})
function 显示启动失败(消息) {
  if (已就绪 || 已失败) return
  已失败 = true
  // 只显示第一行（不含调用栈），完整信息在控制台。
  消息 = 消息.split('\n')[0]
  遮罩.标题.textContent = 'Idris 启动失败'
  遮罩.进度.hidden = true
  遮罩.说明.hidden = true
  遮罩.错误.textContent = `${消息}\n请检查网络连接后重试；已下载完的文件会从浏览器缓存读取。`
  遮罩.错误.hidden = false
  遮罩.重试.hidden = false
}
遮罩.重试.addEventListener('click', () => 离开并刷新())
getSession()
  .start()
  .then(() => {
    if (已失败) return
    遮罩.标题.textContent = '正在加载标准库并检查…'
    遮罩.进度.removeAttribute('value')
  })
  .catch((错误) => 显示启动失败(错误 instanceof Error ? 错误.message : String(错误)))

// 与语言服务器之间的转发 --------------------------------------------------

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
function 通知服务器(method, params) {
  服务器通道.port2.postMessage({ jsonrpc: '2.0', method, params })
}
服务器通道.port2.onmessage = (事件) => {
  // 服务器的错误日志（例如 Idris 启动失败）显示出来，不只在控制台里。
  if (事件.data?.method === 'window/logMessage' && 事件.data.params?.type === 1) {
    console.error(事件.data.params.message)
    const 首行 = 事件.data.params.message.split('\n')[0]
    if (已就绪) 状态.textContent = `Idris 出错：${首行}`
    else 显示启动失败(首行)
  }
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

// 编辑器 ------------------------------------------------------------------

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

/** 项目文件：路径 → 模型。保存过的内容另存一份，用来判断是否有未保存的修改。 */
const 模型 = new Map()
const 已保存 = new Map()
function 创建文件模型(路径, 文本, 新建 = false) {
  // 新文件先告诉服务器路径的原始大小写：Monaco 的 LSP 客户端随后发来的 URI 是小写的。
  if (新建) 通知服务器('workspace/didCreateFiles', { files: [{ uri: 根 + 路径 }] })
  const 模 = monaco.editor.createModel(文本, 'idris', monaco.Uri.parse(根 + 路径))
  模.onDidChangeContent(() => {
    if (已就绪) 状态.textContent = '检查中…'
    安排渲染()
  })
  模型.set(路径, 模)
  已保存.set(路径, 文本)
  return 模
}
for (const 路径 of [...Object.keys(初始文件)].sort()) 创建文件模型(路径, 初始文件[路径])

const 编辑器 = monaco.editor.create(document.getElementById('editor'), {
  model: null,
  theme: 'idris-dark',
  automaticLayout: true,
  fontSize: 14,
  minimap: { enabled: false },
  'semanticHighlighting.enabled': true,
})

// 标签页 ------------------------------------------------------------------

// 标签页的键：项目文件是相对路径，标准库源码是它的 URL。
let 标签 = []
let 当前 = null
const 视图状态 = new Map()
const 是项目文件 = (键) => 模型.has(键)
const 键的模型 = (键) => 模型.get(键) ?? 查找模型(键)
function 模型的键(模) {
  if (!模) return null
  for (const [路径, 项] of 模型) if (项 === 模) return 路径
  return 模.uri.toString(true)
}
const 已修改 = (路径) => 模型.has(路径) && 模型.get(路径).getValue() !== 已保存.get(路径)

function 打开(键) {
  const 模 = 键的模型(键)
  if (!模) return
  if (当前 !== null && 键的模型(当前) === 编辑器.getModel()) 视图状态.set(当前, 编辑器.saveViewState())
  编辑器.setModel(模)
  const 状态记录 = 视图状态.get(键)
  if (状态记录) 编辑器.restoreViewState(状态记录)
}

// 不管通过什么途径切换模型（标签页、文件树、跳转、后退），都同步标签页；库文件只读。
编辑器.onDidChangeModel(() => {
  const 模 = 编辑器.getModel()
  const 键 = 模型的键(模)
  if (键 !== null && !标签.includes(键)) {
    // 新标签页放在当前标签页右边。
    const 位置 = 当前 === null ? -1 : 标签.indexOf(当前)
    标签.splice(位置 + 1, 0, 键)
  }
  当前 = 键
  编辑器.updateOptions({ readOnly: 键 !== null && !是项目文件(键) })
  安排渲染()
})

async function 关闭(键) {
  if (是项目文件(键) && 已修改(键)) {
    const 名称 = 键.split('/').pop()
    const 选择 = await 询问(`是否要保存对“${名称}”的更改？\n如果不保存，你的更改将丢失。`, [
      { value: 'save', label: '保存', primary: true },
      { value: 'discard', label: '不保存' },
      { value: 'cancel', label: '取消' },
    ])
    if (选择 === 'cancel') return false
    if (选择 === 'save') 保存(键)
    else 模型.get(键).setValue(已保存.get(键))
  }
  const 位置 = 标签.indexOf(键)
  if (位置 < 0) return true
  标签.splice(位置, 1)
  视图状态.delete(键)
  if (当前 === 键) {
    const 下一个 = 标签[Math.min(位置, 标签.length - 1)]
    当前 = null
    if (下一个 === undefined) 编辑器.setModel(null)
    else 打开(下一个)
  }
  安排渲染()
  return true
}

// 保存与持久化 ------------------------------------------------------------

function 持久化() {
  const 成功 = 写入项目(构建.channel, {
    files: Object.fromEntries(已保存),
    open: 标签.filter(是项目文件),
    active: 当前 !== null && 是项目文件(当前) ? 当前 : null,
  })
  if (!成功) 状态.textContent = '无法写入浏览器存储，文件没有保存'
  return 成功
}
function 保存(路径) {
  if (!模型.has(路径)) return
  已保存.set(路径, 模型.get(路径).getValue())
  持久化()
  安排渲染()
}
function 全部保存() {
  for (const 路径 of 模型.keys()) 已保存.set(路径, 模型.get(路径).getValue())
  持久化()
  安排渲染()
}

// 关闭或刷新页面前确认，避免习惯性按下 Ctrl+W 后丢失页面。
let 允许离开 = false
addEventListener('beforeunload', (事件) => {
  if (允许离开) return
  事件.preventDefault()
  事件.returnValue = ''
})
function 离开并刷新() {
  允许离开 = true
  location.reload()
}

// 快捷键：Ctrl+S 保存，Ctrl+Alt+S 全部保存，Alt+W（浏览器允许时也包括 Ctrl+W）关闭标签页，Ctrl+J 收起或展开面板。
addEventListener(
  'keydown',
  (事件) => {
    const 主键 = 事件.ctrlKey || 事件.metaKey
    const 键 = 事件.key.toLowerCase()
    if (主键 && 键 === 's') {
      事件.preventDefault()
      if (事件.altKey) 全部保存()
      else if (当前 !== null) 保存(当前)
    } else if ((事件.altKey && !主键 && 键 === 'w') || (主键 && !事件.altKey && 键 === 'w')) {
      事件.preventDefault()
      if (当前 !== null) void 关闭(当前)
    } else if (主键 && !事件.altKey && !事件.shiftKey && 键 === 'j') {
      事件.preventDefault()
      切换面板()
    }
  },
  true,
)

// 文件操作 ----------------------------------------------------------------

const 模块段 = /^[A-Z][A-Za-z0-9_']*$/
function 规范路径(文本) {
  let 路径 = 文本.trim().replace(/\\/g, '/').replace(/^\/+/, '')
  if (路径 !== '' && !路径.endsWith('.idr')) 路径 += '.idr'
  return 路径
}
function 校验路径(原路径) {
  return (文本) => {
    const 路径 = 规范路径(文本)
    if (路径 === '') return '请输入文件名'
    const 段 = 路径.slice(0, -4).split('/')
    if (段.some((项) => !模块段.test(项)))
      return '每一段都必须是 Idris 模块名：大写字母开头，只含字母、数字、_ 和 \'（例如 Data/Tree.idr）'
    const 重复 = [...模型.keys()].find((已有) => 已有.toLowerCase() === 路径.toLowerCase())
    if (重复 !== undefined && 重复 !== 原路径) return `已经有文件 ${重复}`
    return null
  }
}
const 模块名 = (路径) => 路径.slice(0, -4).split('/').join('.')

async function 新建文件(目录 = '') {
  const 初始 = 目录 + 'Untitled.idr'
  const 结果 = await 输入('新文件的路径（相对项目根目录，路径就是模块名）', 初始, 校验路径(null), {
    selectStart: 目录.length,
    selectEnd: 初始.length - 4,
  })
  if (结果 === null) return
  const 路径 = 规范路径(结果)
  创建文件模型(路径, `module ${模块名(路径)}\n\n`, true)
  持久化()
  打开(路径)
  编辑器.setPosition({ lineNumber: 3, column: 1 })
  编辑器.focus()
}

async function 重命名(旧路径) {
  const 名称起点 = 旧路径.lastIndexOf('/') + 1
  const 结果 = await 输入('新的路径', 旧路径, 校验路径(旧路径), {
    selectStart: 名称起点,
    selectEnd: 旧路径.length - 4,
  })
  if (结果 === null) return
  const 新路径 = 规范路径(结果)
  if (新路径 === 旧路径) return
  // 模块名跟着路径走：首行的 module 声明是旧名字时一起改掉。
  const 改模块名 = (文本) =>
    文本.replace(new RegExp(`^(\\s*module\\s+)${模块名(旧路径).replace(/\./g, '\\.')}(?=\\s|$)`, 'm'), `$1${模块名(新路径)}`)
  const 旧模型 = 模型.get(旧路径)
  const 内容 = 改模块名(旧模型.getValue())
  const 保存内容 = 改模块名(已保存.get(旧路径))
  const 是当前 = 当前 === 旧路径
  const 位置 = 标签.indexOf(旧路径)
  移除文件(旧路径)
  创建文件模型(新路径, 保存内容, true)
  if (内容 !== 保存内容) 模型.get(新路径).setValue(内容)
  if (位置 >= 0) 标签.splice(位置, 0, 新路径)
  持久化()
  if (是当前) 打开(新路径)
  安排渲染()
}

async function 删除(路径) {
  const 选择 = await 询问(`确定要删除“${路径}”吗？\n删除后无法恢复。`, [
    { value: 'delete', label: '删除', primary: true },
    { value: 'cancel', label: '取消' },
  ])
  if (选择 !== 'delete') return
  移除文件(路径)
  持久化()
  安排渲染()
}

// 从项目里去掉文件：关掉标签页、通知语言服务器（导入它的文件会重新检查）、释放模型。
function 移除文件(路径) {
  const 模 = 模型.get(路径)
  const 位置 = 标签.indexOf(路径)
  if (位置 >= 0) {
    标签.splice(位置, 1)
    if (当前 === 路径) {
      当前 = null
      const 下一个 = 标签[Math.min(位置, 标签.length - 1)]
      if (下一个 === undefined) 编辑器.setModel(null)
      else 打开(下一个)
    }
  }
  视图状态.delete(路径)
  模型.delete(路径)
  已保存.delete(路径)
  通知服务器('workspace/didDeleteFiles', { files: [{ uri: 模.uri.toString(true) }] })
  模.dispose()
}

document.getElementById('new-file').onclick = () => void 新建文件()
document.getElementById('save-all').onclick = () => 全部保存()
document.getElementById('reset-project').onclick = async () => {
  const 选择 = await 询问('恢复示例项目会丢弃现在的所有文件和修改，并重新加载页面。', [
    { value: 'reset', label: '恢复示例', primary: true },
    { value: 'cancel', label: '取消' },
  ])
  if (选择 !== 'reset') return
  清除项目(构建.channel)
  离开并刷新()
}

// 渲染：文件树、标签栏、路径导航、状态栏 ----------------------------------

const 文件树 = document.getElementById('tree')
const 标签栏 = document.getElementById('tabs')
const 路径导航 = document.getElementById('breadcrumbs')
const 水印 = document.getElementById('watermark')
const 问题 = document.getElementById('problems')
const 光标 = document.getElementById('cursor')
// 状态栏的版本：main 链接到 Release，dev 链接到提交。部署在 /main/、/dev/ 下时可以切换到另一个。
const 版本链接 = document.getElementById('version')
const 切换链接 = document.getElementById('switch-channel')
if (构建.channel === 'dev') {
  版本链接.textContent = `dev · ${构建.commit.slice(0, 7)}`
  版本链接.href = `https://github.com/lsby/idris2-wasm/commit/${构建.commit}`
  版本链接.title = '这个开发版构建对应的提交'
} else {
  版本链接.textContent = `main · ${构建.version}`
  版本链接.href = `https://github.com/lsby/idris2-wasm/releases/tag/v${构建.version}`
}
const 另一个 = 构建.channel === 'dev' ? 'main' : 'dev'
if (location.pathname.endsWith(`/${构建.channel}/`) || location.pathname.endsWith(`/${构建.channel}/index.html`)) {
  切换链接.textContent = `切换到 ${另一个}`
  切换链接.href = new URL(`../${另一个}/`, document.baseURI).href
  切换链接.title = 另一个 === 'dev' ? 'dev 分支最近通过 CI 的构建，尚未发布' : '最新发布的正式版本'
  切换链接.hidden = false
}
const 折叠的目录 = new Set()

let 已安排 = false
function 安排渲染() {
  if (已安排) return
  已安排 = true
  requestAnimationFrame(() => {
    已安排 = false
    渲染()
  })
}

function 诊断统计(模) {
  const 标记 = monaco.editor.getModelMarkers({ resource: 模.uri })
  const 错误 = 标记.filter((m) => m.severity === monaco.MarkerSeverity.Error).length
  const 警告 = 标记.filter((m) => m.severity === monaco.MarkerSeverity.Warning).length
  return { 错误, 警告, 洞: 标记.length - 错误 - 警告 }
}

function 元素(标签名, 类名, 文本) {
  const 节点 = document.createElement(标签名)
  if (类名) 节点.className = 类名
  if (文本 !== undefined) 节点.textContent = 文本
  return 节点
}

function 渲染文件树() {
  // 由路径推出目录结构：目录在前，各自按名字排序。
  const 树 = { 目录: new Map(), 文件: [] }
  for (const 路径 of 模型.keys()) {
    const 段 = 路径.split('/')
    let 节点 = 树
    段.slice(0, -1).forEach((名) => {
      if (!节点.目录.has(名)) 节点.目录.set(名, { 目录: new Map(), 文件: [] })
      节点 = 节点.目录.get(名)
    })
    节点.文件.push(路径)
  }
  const 行列表 = []
  const 展开 = (节点, 前缀, 深度) => {
    for (const [名, 子] of [...节点.目录].sort(([甲], [乙]) => 甲.localeCompare(乙))) {
      const 目录 = 前缀 + 名 + '/'
      const 折叠 = 折叠的目录.has(目录)
      const 行 = 元素('div', 'row')
      行.style.paddingLeft = 8 + 深度 * 12 + 'px'
      行.setAttribute('role', 'treeitem')
      行.setAttribute('aria-expanded', String(!折叠))
      行.append(元素('span', 'twistie', 折叠 ? '▸' : '▾'), 元素('span', 'name', 名))
      行.onclick = () => {
        if (折叠) 折叠的目录.delete(目录)
        else 折叠的目录.add(目录)
        渲染()
      }
      行.oncontextmenu = (事件) => 显示菜单(事件, [{ label: '新建文件…', run: () => void 新建文件(目录) }])
      行列表.push(行)
      if (!折叠) 展开(子, 目录, 深度 + 1)
    }
    for (const 路径 of [...节点.文件].sort()) {
      const 统计 = 诊断统计(模型.get(路径))
      const 修改 = 已修改(路径)
      const 行 = 元素('div', 'row')
      行.style.paddingLeft = 8 + 深度 * 12 + 16 + 'px'
      行.setAttribute('role', 'treeitem')
      行.dataset.path = 路径
      行.title = 路径
      if (路径 === 当前) 行.classList.add('active')
      if (统计.错误 > 0) 行.classList.add('error')
      else if (统计.警告 > 0) 行.classList.add('warning')
      else if (修改) 行.classList.add('modified')
      行.append(元素('span', 'icon idris', 'λ'), 元素('span', 'name', 路径.split('/').pop()))
      if (修改) 行.append(元素('span', 'dot', '●'))
      const 数量 = 统计.错误 || 统计.警告
      if (数量 > 0) 行.append(元素('span', 'badge', String(数量)))
      行.onclick = () => 打开(路径)
      行.oncontextmenu = (事件) =>
        显示菜单(事件, [
          { label: '打开', run: () => 打开(路径) },
          'separator',
          { label: '新建文件…', run: () => void 新建文件(路径.slice(0, 路径.lastIndexOf('/') + 1)) },
          { label: '重命名…', run: () => void 重命名(路径) },
          { label: '删除', run: () => void 删除(路径) },
        ])
      行列表.push(行)
    }
  }
  展开(树, '', 0)
  文件树.replaceChildren(...行列表)
}
文件树.oncontextmenu = (事件) => {
  if (事件.target === 文件树) 显示菜单(事件, [{ label: '新建文件…', run: () => void 新建文件() }])
}

function 标签名称(键) {
  if (是项目文件(键)) {
    const 名称 = 键.split('/').pop()
    // 同名文件在不同目录时显示目录，和 VS Code 一样。
    const 同名 = 标签.filter((其他) => 是项目文件(其他) && 其他.split('/').pop() === 名称).length > 1
    return { 名称, 说明: 同名 ? 键.slice(0, 键.lastIndexOf('/')) || '/' : '' }
  }
  const 路径 = new URL(键).pathname.replace(/^.*\/src\//, '')
  return { 名称: 路径.split('/').pop(), 说明: 路径.slice(0, 路径.lastIndexOf('/')) }
}

function 渲染标签栏() {
  标签栏.replaceChildren(
    ...标签.map((键) => {
      const 项目 = 是项目文件(键)
      const { 名称, 说明 } = 标签名称(键)
      const 标签页 = 元素('div', 'tab')
      标签页.setAttribute('role', 'tab')
      标签页.setAttribute('aria-selected', String(键 === 当前))
      标签页.dataset.key = 键
      标签页.title = 项目 ? 键 : `${键}（只读）`
      if (键 === 当前) 标签页.classList.add('active')
      if (项目) {
        const 统计 = 诊断统计(模型.get(键))
        if (统计.错误 > 0) 标签页.classList.add('error')
        else if (统计.警告 > 0) 标签页.classList.add('warning')
        if (已修改(键)) 标签页.classList.add('modified')
      }
      标签页.append(元素('span', 项目 ? 'icon' : 'icon library', 项目 ? 'λ' : '🔒'), 元素('span', 'label', 名称))
      if (说明) 标签页.append(元素('span', 'description', 说明))
      const 关闭按钮 = 元素('button', 'close')
      关闭按钮.title = '关闭 (Alt+W)'
      关闭按钮.setAttribute('aria-label', '关闭')
      关闭按钮.onclick = (事件) => {
        事件.stopPropagation()
        void 关闭(键)
      }
      标签页.append(关闭按钮)
      标签页.onclick = () => 打开(键)
      // 中键关闭。
      标签页.onauxclick = (事件) => {
        if (事件.button === 1) void 关闭(键)
      }
      标签页.onmousedown = (事件) => {
        if (事件.button === 1) 事件.preventDefault()
      }
      标签页.oncontextmenu = (事件) =>
        显示菜单(事件, [
          { label: '关闭', run: () => void 关闭(键) },
          { label: '关闭其他', run: () => void 关闭多个(标签.filter((其他) => 其他 !== 键)) },
          { label: '全部关闭', run: () => void 关闭多个([...标签]) },
          ...(项目 ? ['separator', { label: '保存', run: () => 保存(键) }] : []),
        ])
      return 标签页
    }),
  )
  标签栏.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
async function 关闭多个(键列表) {
  for (const 键 of 键列表) if (!(await 关闭(键))) return
}

function 渲染路径导航() {
  路径导航.replaceChildren()
  if (当前 === null) return
  const 段 = 是项目文件(当前)
    ? ['project', ...当前.split('/')]
    : new URL(当前).pathname.replace(/^.*\/src\//, '').split('/')
  段.forEach((名, 序号) => {
    if (序号 > 0) 路径导航.append(元素('span', 'sep', '›'))
    路径导航.append(元素('span', '', 名))
  })
  if (!是项目文件(当前)) 路径导航.append(元素('span', 'readonly', '只读'))
}

function 渲染状态栏() {
  let 错误 = 0
  let 警告 = 0
  let 洞 = 0
  for (const 模 of 模型.values()) {
    const 统计 = 诊断统计(模)
    错误 += 统计.错误
    警告 += 统计.警告
    洞 += 统计.洞
  }
  问题.textContent = `⊗ ${错误}  ⚠ ${警告}  ? ${洞} 个洞`
  const 位置 = 编辑器.getModel() ? 编辑器.getPosition() : null
  光标.textContent = 位置 ? `行 ${位置.lineNumber}，列 ${位置.column}` : ''
}

function 渲染() {
  渲染文件树()
  渲染标签栏()
  渲染路径导航()
  渲染状态栏()
  水印.hidden = 编辑器.getModel() !== null
  持久化标签()
}

// 打开的标签页和当前文件也记下来，下次打开时恢复（只写这部分，不改保存的文件内容）。
let 上次布局 = ''
function 持久化标签() {
  const 布局 = JSON.stringify([标签.filter(是项目文件), 当前])
  if (布局 === 上次布局) return
  上次布局 = 布局
  持久化()
}

编辑器.onDidChangeCursorPosition(() => 渲染状态栏())

// 诊断更新：文件树、标签页和状态栏跟着变；第一次更新说明检查已经完成，收起加载遮罩。
monaco.editor.onDidChangeMarkers(() => {
  状态.textContent = '已检查'
  状态.dataset.ready = 'true'
  已就绪 = true
  遮罩.根.hidden = true
  安排渲染()
})

monaco.editor.registerEditorOpener({
  openCodeEditor(_来源, 资源, 选区) {
    // LSP 客户端会把 URI 转成小写，这里按不区分大小写查找。
    const 路径 = [...模型.keys()].find((p) => (根 + p).toLowerCase() === 资源.toString(true).toLowerCase())
    const 库模型 = 路径 ? undefined : 查找模型(资源.toString(true))
    if (!路径 && !库模型) return false
    打开(路径 ?? 库模型.uri.toString(true))
    if (选区) {
      const 范围 =
        'startLineNumber' in 选区 ? 选区 : new monaco.Range(选区.lineNumber, 选区.column, 选区.lineNumber, 选区.column)
      编辑器.setSelection(范围)
      编辑器.revealRangeInCenter(范围)
    }
    return true
  },
})

// 恢复上次打开的标签页；第一次打开时显示 Main.idr。
for (const 路径 of 已存项目?.open ?? []) if (模型.has(路径)) 标签.push(路径)
const 起始 = [已存项目?.active, 标签[0], 'Main.idr', [...模型.keys()][0]].find((路径) => 路径 && 模型.has(路径))
if (起始 !== undefined) 打开(起始)
渲染()
状态.textContent = '加载标准库并检查…'

// 底部面板 ----------------------------------------------------------------
// 两个视图：求值和运行。像 VS Code 一样可以收起（Ctrl+J 或右上角的按钮），状态按版本存在浏览器里。

const 面板 = document.getElementById('panel')
const 面板存储键 = `idris2-wasm-playground:${构建.channel}:panel`
const 面板状态 = (() => {
  try {
    const 数据 = JSON.parse(localStorage.getItem(面板存储键) ?? 'null')
    return { view: 数据?.view === 'run' ? 'run' : 'eval', collapsed: 数据?.collapsed === true }
  } catch {
    return { view: 'eval', collapsed: false }
  }
})()
function 渲染面板() {
  面板.classList.toggle('collapsed', 面板状态.collapsed)
  for (const 标签页 of 面板.querySelectorAll('.panel-tab')) {
    const 选中 = 标签页.dataset.view === 面板状态.view
    标签页.classList.toggle('active', 选中)
    标签页.setAttribute('aria-selected', String(选中))
  }
  for (const 视图 of 面板.querySelectorAll('.panel-view')) 视图.hidden = 视图.dataset.view !== 面板状态.view
  const 切换按钮 = document.getElementById('panel-toggle')
  切换按钮.title = 面板状态.collapsed ? '展开面板 (Ctrl+J)' : '收起面板 (Ctrl+J)'
  切换按钮.setAttribute('aria-label', 面板状态.collapsed ? '展开面板' : '收起面板')
  try {
    localStorage.setItem(面板存储键, JSON.stringify(面板状态))
  } catch {}
}
function 切换面板(展开 = 面板状态.collapsed) {
  面板状态.collapsed = !展开
  渲染面板()
  if (展开) 面板.querySelector(`.panel-view[data-view="${面板状态.view}"] input, #run`)?.focus()
  else 编辑器.focus()
}
function 显示视图(视图) {
  面板状态.view = 视图
  面板状态.collapsed = false
  渲染面板()
}
for (const 标签页 of 面板.querySelectorAll('.panel-tab'))
  标签页.addEventListener('click', () => {
    // 点已选中的标签页收起面板，和 VS Code 一样。
    if (标签页.dataset.view === 面板状态.view && !面板状态.collapsed) 切换面板(false)
    else 显示视图(标签页.dataset.view)
  })
document.getElementById('panel-toggle').addEventListener('click', () => 切换面板())
渲染面板()

// 求值：idris2/evaluate 请求，在当前项目文件的上下文里规约表达式（与 Idris REPL 相同）。
const 求值输出 = document.getElementById('eval-output')
document.getElementById('eval').addEventListener('submit', async (事件) => {
  事件.preventDefault()
  const 输入框 = document.getElementById('expr')
  const 表达式 = 输入框.value.trim()
  if (表达式 === '') return
  const 文件 = (当前 !== null && 模型.get(当前)) || 模型.get('Main.idr') || [...模型.values()][0]
  const 行 = 元素('div')
  const 输入行 = 元素('span', 'expr', `> ${表达式}\n`)
  const 结果行 = 元素('span')
  if (文件 === undefined) {
    结果行.className = 'error'
    结果行.textContent = '项目里没有文件'
  } else {
    const 回复 = await 请求服务器('idris2/evaluate', { textDocument: { uri: 文件.uri.toString(true) }, expression: 表达式 })
    if (回复.error) {
      结果行.className = 'error'
      结果行.textContent = 回复.error.message
    } else {
      结果行.textContent = 回复.result.type === null ? 回复.result.value : `${回复.result.value} : ${回复.result.type}`
    }
  }
  行.append(输入行, 结果行)
  求值输出.prepend(行)
})

// 运行：约定入口是 Main.idr 的 main（暂时不引入配置文件）。服务器用 Idris 的 JavaScript 后端
// 把它编译成浏览器程序，在一个单独的 Worker 里执行：putStr 等输出经 console.log 显示在这里，
// 死循环可以随时停止，也碰不到页面本身。按编辑器里的当前内容运行，不要求先保存。
const 主模块 = 'Main.idr'
const 运行按钮 = document.getElementById('run')
const 运行状态 = document.getElementById('run-status')
const 运行输出 = document.getElementById('run-output')
let 运行中 = null // { 停止 } | null
let 运行序号 = 0

function 输出(文本, 类名) {
  const 贴底 = 运行输出.scrollHeight - 运行输出.scrollTop - 运行输出.clientHeight < 4
  const 最后 = 运行输出.lastChild
  // 连续的普通输出合并成一段文本，putStr 不带换行时接在同一行后面。
  if (类名 === undefined && 最后?.nodeType === Node.TEXT_NODE) 最后.appendData(文本)
  else 运行输出.append(类名 === undefined ? document.createTextNode(文本) : 元素('span', 类名, 文本))
  // 只保留最近约 20 万字符，死循环一直输出也不会拖垮页面。
  let 多余 = 运行输出.textContent.length - 200000
  while (多余 > 0 && 运行输出.firstChild !== null) {
    const 首个 = 运行输出.firstChild
    const 长度 = 首个.textContent.length
    if (长度 <= 多余 || 首个.nodeType !== Node.TEXT_NODE) 首个.remove()
    else 首个.deleteData(0, 多余)
    多余 -= 长度
  }
  if (贴底) 运行输出.scrollTop = 运行输出.scrollHeight
}
function 换行再输出(文本, 类名) {
  if (运行输出.textContent !== '' && !运行输出.textContent.endsWith('\n')) 输出('\n')
  输出(文本, 类名)
}
function 结束运行(说明) {
  运行中 = null
  运行按钮.textContent = '▶ 运行'
  运行按钮.classList.remove('running')
  运行状态.textContent = 说明
}

// Worker 里先换掉 console，再执行生成的程序；同步执行完就报告结束。
const 运行前言 = `const 发送 = (kind) => (...值) => postMessage({ kind, text: 值.map(String).join(' ') });
const console = { log: 发送('out'), info: 发送('out'), debug: 发送('out'), warn: 发送('err'), error: 发送('err') };
`

async function 运行() {
  if (运行中 !== null) {
    运行中.停止()
    return
  }
  显示视图('run')
  const 文件 = 模型.get(主模块)
  if (文件 === undefined) {
    换行再输出(`项目里没有 ${主模块}：运行的入口是 ${主模块} 里的 main。\n`, 'error')
    return
  }
  const 序号 = ++运行序号
  let 已停止 = false
  运行中 = { 停止: () => ((已停止 = true), 结束运行('已取消')) }
  运行按钮.textContent = '■ 停止'
  运行按钮.classList.add('running')
  运行状态.textContent = `编译 ${主模块}…`
  运行输出.textContent = ''
  const 回复 = await 请求服务器('idris2/compile', { textDocument: { uri: 文件.uri.toString(true) } })
  if (已停止 || 序号 !== 运行序号) return
  if (回复.error) {
    输出(`${回复.error.message}\n`, 'error')
    结束运行('编译失败')
    return
  }
  const 地址 = URL.createObjectURL(new Blob([运行前言, 回复.result.javascript, '\n;postMessage({ kind: "done" })\n'], { type: 'text/javascript' }))
  const 工作线程 = new Worker(地址)
  const 开始 = performance.now()
  const 用时 = () => `${Math.round(performance.now() - 开始)} ms`
  const 收尾 = (说明) => {
    工作线程.terminate()
    URL.revokeObjectURL(地址)
    if (运行中 !== null && 序号 === 运行序号) 结束运行(说明)
  }
  运行中 = {
    停止: () => {
      收尾('已停止')
      换行再输出(`程序被停止（${用时()}）\n`, 'note')
    },
  }
  运行状态.textContent = `运行 ${主模块} 的 main…`
  工作线程.onmessage = (事件) => {
    const { kind, text } = 事件.data
    if (kind === 'out') 输出(text)
    else if (kind === 'err') 输出(text, 'error')
    else if (kind === 'done') 收尾(`运行结束（${用时()}）`)
  }
  工作线程.onerror = (事件) => {
    事件.preventDefault()
    换行再输出(`运行出错：${事件.message}\n`, 'error')
    收尾('运行出错')
  }
}
运行按钮.addEventListener('click', () => void 运行())
document.getElementById('run-clear').addEventListener('click', () => {
  运行输出.textContent = ''
})

window.idrisDemo = { monaco, 编辑器, 模型 }
