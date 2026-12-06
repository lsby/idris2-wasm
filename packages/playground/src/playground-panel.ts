import { ExtensionHostKind, registerExtension } from '@codingame/monaco-vscode-api/extensions'
import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri'
import type * as vscode from 'vscode'
import type { IdrisLspHandle } from './lsp-bridge'

export interface PlaygroundExtensionOptions {
  workspaceRoot: URI
  getLsp: () => IdrisLspHandle | null
  onResetProject: () => Promise<void>
}

export interface PlaygroundExtensionController {
  setStatus: (text: string) => void
  revealPanel: () => Promise<void>
}

const RUN_PREAMBLE = `const send = (kind) => (...args) => postMessage({ kind, text: args.map(String).join(' ') });
const console = { log: send('out'), info: send('out'), debug: send('out'), warn: send('err'), error: send('err') };
`

/**
 * 注册 Idris 2 游乐场扩展：
 * - 底部面板提供两个独立的原生标签页：「求值」与「运行」（启用 retainContextWhenHidden 避免切换闪烁）
 * - 状态栏提供 Idris 状态、当前版本、版本切换（弹出快速选择）和 GitHub 仓库链接
 */
export async function registerPlaygroundExtension(
  options: PlaygroundExtensionOptions,
): Promise<PlaygroundExtensionController> {
  const extension = registerExtension(
    {
      name: 'idris2-playground',
      publisher: 'idris2-wasm',
      version: __PLAYGROUND_BUILD__.version,
      engines: {
        vscode: '*',
      },
      contributes: {
        commands: [
          {
            command: 'idris2.runMain',
            title: 'Idris 2: 运行 Main.idr',
          },
          {
            command: 'idris2.resetProject',
            title: 'Idris 2: 恢复示例项目',
          },
          {
            command: 'idris2.openReleaseUrl',
            title: 'Idris 2: 查看当前版本信息',
          },
          {
            command: 'idris2.switchChannel',
            title: 'Idris 2: 切换游乐场版本',
          },
          {
            command: 'idris2.openRepository',
            title: 'Idris 2: 打开 GitHub 仓库',
          },
        ],
        viewsContainers: {
          panel: [
            {
              id: 'idris2-eval-panel',
              title: '求值',
              icon: '$(symbol-value)',
            },
            {
              id: 'idris2-run-panel',
              title: '运行',
              icon: '$(play)',
            },
          ],
        },
        views: {
          'idris2-eval-panel': [
            {
              type: 'webview',
              id: 'idris2.eval',
              name: '求值',
            },
          ],
          'idris2-run-panel': [
            {
              type: 'webview',
              id: 'idris2.run',
              name: '运行',
            },
          ],
        },
      },
    },
    ExtensionHostKind.LocalProcess,
  )

  const api = await extension.getApi()
  let evalWebviewView: vscode.WebviewView | undefined
  let runWebviewView: vscode.WebviewView | undefined
  let activeWorker: { stop: () => void } | null = null
  let runSeq = 0
  let evalSeq = 0

  const postToEval = (payload: Record<string, unknown>) => {
    void evalWebviewView?.webview.postMessage(payload)
  }

  const postToRun = (payload: Record<string, unknown>) => {
    void runWebviewView?.webview.postMessage(payload)
  }

  async function handleEval(expression: string): Promise<void> {
    const expr = expression.trim()
    if (!expr) return
    const seq = ++evalSeq
    postToEval({ type: 'evalStarted', seq, expr })

    const lsp = options.getLsp()
    if (!lsp) {
      postToEval({ type: 'evalResult', seq, expr, error: 'Idris 语言服务器尚未就绪' })
      return
    }
    const activeUri = api.window.activeTextEditor?.document.uri
    const targetUri =
      activeUri && activeUri.path.endsWith('.idr')
        ? activeUri.toString(true)
        : URI.joinPath(options.workspaceRoot, 'Main.idr').toString(true)

    try {
      const res = await lsp.evaluate(targetUri, expr)
      if (seq !== evalSeq) return
      const text = res.type === null ? res.value : `${res.value} : ${res.type}`
      postToEval({ type: 'evalResult', seq, expr, result: text })
    } catch (err) {
      if (seq !== evalSeq) return
      postToEval({
        type: 'evalResult',
        seq,
        expr,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }

  function handleCancelEval(): void {
    evalSeq += 1
    postToEval({ type: 'evalCancelled' })
  }

  async function handleRun(): Promise<void> {
    if (activeWorker !== null) {
      activeWorker.stop()
      return
    }
    const lsp = options.getLsp()
    if (!lsp) {
      postToRun({ type: 'runError', status: '未就绪', text: 'Idris 语言服务器尚未就绪\n' })
      return
    }
    const seq = ++runSeq
    let stopped = false
    let entryFile = 'Main.idr'
    try {
      const config = await lsp.getProjectConfig()
      entryFile = config.mainFile
    } catch {
      // 回退到默认 Main.idr
    }
    if (stopped || seq !== runSeq) return
    const mainUri = URI.joinPath(options.workspaceRoot, entryFile).toString(true)
    activeWorker = {
      stop: () => {
        stopped = true
        activeWorker = null
        postToRun({ type: 'runStopped', status: '已取消' })
      },
    }
    postToRun({ type: 'runStarted', status: `编译 ${entryFile}…` })

    try {
      const compiled = await lsp.compile(mainUri)
      if (stopped || seq !== runSeq) return

      const blobUrl = URL.createObjectURL(
        new Blob([RUN_PREAMBLE, compiled.javascript, '\n;postMessage({ kind: "done" })\n'], {
          type: 'text/javascript',
        }),
      )
      const worker = new Worker(blobUrl)
      const start = performance.now()
      const elapsed = () => `${Math.round(performance.now() - start)} ms`

      const finish = (status: string) => {
        worker.terminate()
        URL.revokeObjectURL(blobUrl)
        if (activeWorker !== null && seq === runSeq) {
          activeWorker = null
          postToRun({ type: 'runFinished', status })
        }
      }

      activeWorker = {
        stop: () => {
          finish('已停止')
          postToRun({ type: 'runNote', text: `\n程序被停止（${elapsed()}）\n` })
        },
      }

      postToRun({ type: 'runStatus', status: `运行 ${entryFile} 的 main…` })
      worker.onmessage = (event) => {
        const data = event.data as { kind?: string; text?: string }
        if (data.kind === 'out') postToRun({ type: 'runOut', text: data.text ?? '' })
        else if (data.kind === 'err') postToRun({ type: 'runErr', text: data.text ?? '' })
        else if (data.kind === 'done') finish(`运行结束（${elapsed()}）`)
      }
      worker.onerror = (event) => {
        event.preventDefault()
        postToRun({ type: 'runErr', text: `\n运行出错：${event.message}\n` })
        finish('运行出错')
      }
    } catch (err) {
      if (stopped || seq !== runSeq) return
      activeWorker = null
      const message = err instanceof Error ? err.message : String(err)
      postToRun({ type: 'runError', status: '编译失败', text: `${message}\n` })
    }
  }

  api.window.registerWebviewViewProvider(
    'idris2.eval',
    {
      resolveWebviewView(webviewView) {
        evalWebviewView = webviewView
        webviewView.webview.options = { enableScripts: true }
        webviewView.webview.html = getEvalHtml()

        webviewView.webview.onDidReceiveMessage((msg: { type?: string; expr?: string }) => {
          if (msg.type === 'eval' && typeof msg.expr === 'string') {
            void handleEval(msg.expr)
          } else if (msg.type === 'cancelEval') {
            handleCancelEval()
          }
        })
      },
    },
    { webviewOptions: { retainContextWhenHidden: true } },
  )

  api.window.registerWebviewViewProvider(
    'idris2.run',
    {
      resolveWebviewView(webviewView) {
        runWebviewView = webviewView
        webviewView.webview.options = { enableScripts: true }
        webviewView.webview.html = getRunHtml()

        webviewView.webview.onDidReceiveMessage((msg: { type?: string }) => {
          if (msg.type === 'run') {
            void handleRun()
          }
        })
      },
    },
    { webviewOptions: { retainContextWhenHidden: true } },
  )

  api.commands.registerCommand('idris2.runMain', async () => {
    await api.commands.executeCommand('idris2.run.focus')
    await handleRun()
  })

  api.commands.registerCommand('idris2.resetProject', async () => {
    const choice = await api.window.showWarningMessage(
      '恢复示例项目会丢弃现在的所有文件和修改，并重新加载页面。',
      { modal: true },
      '恢复示例',
    )
    if (choice === '恢复示例') {
      await options.onResetProject()
    }
  })

  const statusItem = api.window.createStatusBarItem(api.StatusBarAlignment.Left, 100)
  statusItem.text = '$(loading~spin) Idris 启动中…'
  statusItem.tooltip = 'Idris 2 语言服务器状态'
  statusItem.show()

  const build = __PLAYGROUND_BUILD__
  const releaseUrl =
    build.channel === 'dev' && build.commit
      ? `https://github.com/lsby/idris2-wasm/commit/${build.commit}`
      : `https://github.com/lsby/idris2-wasm/releases/tag/v${build.version}`
  api.commands.registerCommand('idris2.openReleaseUrl', () => {
    window.open(releaseUrl, '_blank', 'noopener')
  })

  const versionItem = api.window.createStatusBarItem(api.StatusBarAlignment.Right, 99)
  versionItem.text =
    build.channel === 'dev' && build.commit ? `dev · ${build.commit.slice(0, 7)}` : `main · ${build.version}`
  versionItem.tooltip = '查看当前版本对应的 GitHub 发布 / 提交'
  versionItem.command = 'idris2.openReleaseUrl'
  versionItem.show()

  // 站点上 /main/ 和 /dev/ 是两个并列目录；只有页面确实部署在其中一个下面时才能切换。
  if (
    location.pathname.endsWith(`/${build.channel}/`) ||
    location.pathname.endsWith(`/${build.channel}/index.html`)
  ) {
    const channels = [
      { channel: 'main', description: '最新发布的正式版本' },
      { channel: 'dev', description: 'dev 分支最近通过 CI 的构建' },
    ] as const
    api.commands.registerCommand('idris2.switchChannel', async () => {
      const picked = await api.window.showQuickPick(
        channels.map(({ channel, description }) => ({
          label: channel === build.channel ? `$(check) ${channel}` : `$(blank) ${channel}`,
          description: channel === build.channel ? `${description}（当前）` : description,
          channel,
        })),
        { title: '切换游乐场版本', placeHolder: '选择要使用的版本' },
      )
      if (picked === undefined || picked.channel === build.channel) return
      location.href = new URL(`../${picked.channel}/`, document.baseURI).href
    })
    const switchItem = api.window.createStatusBarItem(api.StatusBarAlignment.Right, 98)
    switchItem.text = '$(versions) 切换版本'
    switchItem.tooltip = '在正式版（main）和开发版（dev）之间切换'
    switchItem.command = 'idris2.switchChannel'
    switchItem.show()
  }

  const repoUrl = 'https://github.com/lsby/idris2-wasm'
  api.commands.registerCommand('idris2.openRepository', () => {
    window.open(repoUrl, '_blank', 'noopener')
  })
  const repoItem = api.window.createStatusBarItem(api.StatusBarAlignment.Right, 97)
  repoItem.text = '$(github) GitHub'
  repoItem.tooltip = `打开 GitHub 仓库：${repoUrl}`
  repoItem.command = 'idris2.openRepository'
  repoItem.show()

  return {
    setStatus(text: string) {
      statusItem.text = text
    },
    async revealPanel() {
      await api.commands.executeCommand('idris2.run.focus')
    },
  }
}

const SHARED_STYLES = `
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 8px 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
    height: 100vh;
    font-family: var(--vscode-font-family, system-ui, sans-serif);
    font-size: 13px;
    color: var(--vscode-foreground, #ccc);
    background: transparent;
  }
  .row {
    display: flex;
    gap: 8px;
    align-items: center;
  }
  input {
    flex: 1;
    min-width: 0;
    padding: 5px 8px;
    border: 1px solid var(--vscode-input-border, #3c3c3c);
    background: var(--vscode-input-background, #252526);
    color: var(--vscode-input-foreground, #ccc);
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 13px;
    border-radius: 2px;
  }
  input:focus {
    outline: 1px solid var(--vscode-focusBorder, #007fd4);
  }
  button.primary {
    border: 0;
    padding: 5px 12px;
    cursor: pointer;
    color: var(--vscode-button-foreground, #fff);
    background: var(--vscode-button-background, #0e639c);
    border-radius: 2px;
    font-size: 12px;
    white-space: nowrap;
  }
  button.primary:hover {
    background: var(--vscode-button-hoverBackground, #1177bb);
  }
  button.primary.running {
    background: #b5200d;
  }
  button.primary.running:hover {
    background: #d13421;
  }
  .status {
    flex: 1;
    font-size: 12px;
    color: var(--vscode-descriptionForeground, #999);
  }
  pre.output-box {
    margin: 0;
    flex: 1;
    overflow: auto;
    padding: 8px;
    border: 1px solid var(--vscode-panel-border, #3c3c3c);
    border-radius: 2px;
    font-family: var(--vscode-editor-font-family, monospace);
    font-size: 12px;
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
  }
  .expr { color: var(--vscode-textLink-foreground, #3794ff); }
  .error { color: var(--vscode-errorForeground, #f48771); }
  .note { color: var(--vscode-descriptionForeground, #999); }
  #context-menu {
    position: fixed;
    z-index: 1000;
    min-width: 110px;
    padding: 4px 0;
    background: var(--vscode-menu-background, #252526);
    color: var(--vscode-menu-foreground, #ccc);
    border: 1px solid var(--vscode-menu-border, #454545);
    border-radius: 4px;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
  }
  #context-menu[hidden] {
    display: none;
  }
  #context-menu button {
    display: block;
    width: 100%;
    padding: 5px 14px;
    border: 0;
    background: transparent;
    color: inherit;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }
  #context-menu button:hover {
    background: var(--vscode-menu-selectionBackground, #094771);
    color: var(--vscode-menu-selectionForeground, #fff);
  }
`

const OUTPUT_BOX_HTML = `
  <pre id="output" class="output-box"></pre>
  <div id="context-menu" hidden>
    <button type="button" id="clear-output">清空输出</button>
  </div>
`

const OUTPUT_BOX_SCRIPT = `
  const outputBox = document.getElementById('output')
  const contextMenu = document.getElementById('context-menu')
  const clearOutputBtn = document.getElementById('clear-output')

  outputBox.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    contextMenu.style.left = Math.min(e.clientX, window.innerWidth - 120) + 'px'
    contextMenu.style.top = Math.min(e.clientY, window.innerHeight - 40) + 'px'
    contextMenu.hidden = false
  })

  clearOutputBtn.addEventListener('click', () => {
    outputBox.textContent = ''
    contextMenu.hidden = true
  })

  window.addEventListener('click', () => {
    contextMenu.hidden = true
  })
  window.addEventListener('blur', () => {
    contextMenu.hidden = true
  })
`

function getEvalHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <style>${SHARED_STYLES}</style>
  </head>
  <body>
    <form id="eval-form" class="row">
      <input id="expr" autocomplete="off" spellcheck="false" placeholder="在当前模块里求值一个表达式，例如 area (Rect 3 4)" />
      <button type="submit" id="eval-btn" class="primary">求值</button>
    </form>
    ${OUTPUT_BOX_HTML}
    <script>
      const vscode = acquireVsCodeApi()
      const evalForm = document.getElementById('eval-form')
      const exprInput = document.getElementById('expr')
      const evalBtn = document.getElementById('eval-btn')
      ${OUTPUT_BOX_SCRIPT}

      let evaluating = false
      let pendingItem = null

      function setEvaluating(active) {
        evaluating = active
        evalBtn.type = active ? 'button' : 'submit'
        evalBtn.textContent = active ? '■ 停止' : '求值'
        evalBtn.classList.toggle('running', active)
      }

      evalBtn.addEventListener('click', () => {
        if (evaluating) {
          vscode.postMessage({ type: 'cancelEval' })
        }
      })

      evalForm.addEventListener('submit', (e) => {
        e.preventDefault()
        if (evaluating) return
        const expr = exprInput.value.trim()
        if (!expr) return
        exprInput.value = ''
        vscode.postMessage({ type: 'eval', expr })
      })

      window.addEventListener('message', (event) => {
        const msg = event.data
        if (!msg || typeof msg !== 'object') return
        if (msg.type === 'evalStarted') {
          setEvaluating(true)
          const item = document.createElement('div')
          const line = document.createElement('span')
          line.className = 'expr'
          line.textContent = '> ' + msg.expr + '\\n'
          const out = document.createElement('span')
          out.className = 'note'
          out.textContent = '求值中…\\n'
          item.append(line, out)
          outputBox.prepend(item)
          pendingItem = { seq: msg.seq, out }
        } else if (msg.type === 'evalCancelled') {
          setEvaluating(false)
          if (pendingItem) {
            pendingItem.out.className = 'note'
            pendingItem.out.textContent = '已取消\\n'
            pendingItem = null
          }
        } else if (msg.type === 'evalResult') {
          setEvaluating(false)
          if (pendingItem && pendingItem.seq === msg.seq) {
            if (msg.error) {
              pendingItem.out.className = 'error'
              pendingItem.out.textContent = msg.error + '\\n'
            } else {
              pendingItem.out.className = ''
              pendingItem.out.textContent = msg.result + '\\n'
            }
            pendingItem = null
          }
        }
      })
    </script>
  </body>
</html>`
}

function getRunHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <style>${SHARED_STYLES}</style>
  </head>
  <body>
    <div class="row">
      <span id="run-status" class="status">依据 .ipkg 配置编译并运行</span>
      <button type="button" id="run-btn" class="primary">▶ 运行</button>
    </div>
    ${OUTPUT_BOX_HTML}
    <script>
      const vscode = acquireVsCodeApi()
      const runBtn = document.getElementById('run-btn')
      const runStatus = document.getElementById('run-status')
      ${OUTPUT_BOX_SCRIPT}

      runBtn.addEventListener('click', () => {
        vscode.postMessage({ type: 'run' })
      })

      function appendRun(text, cls) {
        const atBottom = outputBox.scrollHeight - outputBox.scrollTop - outputBox.clientHeight < 4
        if (!cls && outputBox.lastChild && outputBox.lastChild.nodeType === Node.TEXT_NODE) {
          outputBox.lastChild.appendData(text)
        } else {
          const span = cls ? Object.assign(document.createElement('span'), { className: cls, textContent: text }) : document.createTextNode(text)
          outputBox.appendChild(span)
        }
        if (atBottom) outputBox.scrollTop = outputBox.scrollHeight
      }

      window.addEventListener('message', (event) => {
        const msg = event.data
        if (!msg || typeof msg !== 'object') return
        if (msg.type === 'runStarted') {
          runBtn.textContent = '■ 停止'
          runBtn.classList.add('running')
          runStatus.textContent = msg.status
          outputBox.textContent = ''
        } else if (msg.type === 'runStatus') {
          runStatus.textContent = msg.status
        } else if (msg.type === 'runOut') {
          appendRun(msg.text)
        } else if (msg.type === 'runErr' || msg.type === 'runError') {
          appendRun(msg.text, 'error')
          if (msg.status) {
            runBtn.textContent = '▶ 运行'
            runBtn.classList.remove('running')
            runStatus.textContent = msg.status
          }
        } else if (msg.type === 'runNote') {
          appendRun(msg.text, 'note')
        } else if (msg.type === 'runFinished' || msg.type === 'runStopped') {
          runBtn.textContent = '▶ 运行'
          runBtn.classList.remove('running')
          runStatus.textContent = msg.status
        }
      })
    </script>
  </body>
</html>`
}
