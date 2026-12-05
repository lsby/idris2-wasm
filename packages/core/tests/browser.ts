import assert from 'node:assert/strict'
import { chromium, type Browser } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { 验证案例列表, 预编译案例 } from './helpers/cases.js'
import { 读取标准库 } from './helpers/library.js'

await mkdir('results', { recursive: true })
let 资源表 = new Map<string, { 类型: string; 内容: Buffer }>()
for (let 文件 of ['chez.cjs', 'chez.wasm', 'chez.data']) {
  资源表.set('/' + 文件, {
    类型:
      文件.endsWith('.wasm') === true
        ? 'application/wasm'
        : 文件.endsWith('.cjs') === true
          ? 'text/javascript'
          : 'application/octet-stream',
    内容: await readFile(path.join('dist', 文件)),
  })
}
let 标准库 = await 读取标准库(path.resolve('dist/lib'))
标准库.push({
  路径: 'base-0.8.0/2025081600/NativeLemma.ttc',
  内容: await readFile('dist/native/NativeLemma.ttc'),
})
for (let 文件 of 标准库)
  资源表.set('/lib/' + 文件.路径, {
    类型: 'application/octet-stream',
    内容: 文件.内容,
  })
let 客户端 = String.raw`let libraryFiles;
globalThis.runIdrisTest = async (name, source) => {
  if (libraryFiles === undefined) libraryFiles = await Promise.all(${JSON.stringify(标准库.map((文件): string => 文件.路径))}.map(async path => {
    let response = await fetch('/lib/' + path);
    if (response.ok === false) throw new Error('Library fetch failed: ' + path);
    return { path, bytes: new Uint8Array(await response.arrayBuffer()) };
  }));
  let stdout = [], stderr = [], exitCode;
  let mod = await createChezChecker({noInitialRun: true,
    locateFile: path => '/' + path,
    print: text => stdout.push(text), printErr: text => stderr.push(text), onExit: code => { exitCode = code; }});
  for (let file of libraryFiles) {
    let target = '/lib/' + file.path;
    mod.FS.mkdirTree(target.slice(0, target.lastIndexOf('/')));
    mod.FS.writeFile(target, file.bytes);
  }
  mod.FS.mkdirTree('/work'); mod.FS.chdir('/work');
  mod.FS.writeFile(name + '.idr', source);
  let result = mod.callMain(['-q', '-b', '/petite.boot', '-b', '/checker.boot', '/lib', name + '.idr']);
  return {code: exitCode ?? result, stdout: stdout.join('\n'), stderr: stderr.join('\n')};
};`
let 服务器 = createServer((请求, 响应): void => {
  响应.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  响应.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
  响应.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  if (请求.url === '/') {
    响应.setHeader('Content-Type', 'text/html; charset=utf-8')
    响应.end('<!doctype html><meta charset="utf-8"><script src="/chez.cjs"></script><script src="/client.js"></script>')
    return
  }
  if (请求.url === '/client.js') {
    响应.setHeader('Content-Type', 'text/javascript')
    响应.end(客户端)
    return
  }
  let 资源 = 请求.url === undefined ? undefined : 资源表.get(请求.url)
  if (资源 === undefined) {
    响应.writeHead(404).end()
    return
  }
  响应.setHeader('Content-Type', 资源.类型)
  响应.end(资源.内容)
})
await new Promise<void>((完成, 失败): void => {
  服务器.once('error', 失败)
  服务器.listen(0, '127.0.0.1', 完成)
})
let 地址 = 服务器.address()
if (地址 === null || typeof 地址 === 'string') throw new Error('本地服务器未获取端口')
let 来源 = `http://127.0.0.1:${地址.port}`
let 浏览器: Browser | undefined
let 外部请求: string[] = []
let 浏览器错误: string[] = []
let 检查记录: {
  名称: string
  返回码: number
  毫秒: number
  stdout: string
  stderr: string
}[] = []
let 运行错误: string | null = null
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
  let 页面 = await 上下文.newPage()
  页面.on('pageerror', (错误): void => {
    浏览器错误.push(错误.message)
  })
  await 页面.goto(来源)
  assert.equal(await 页面.evaluate('globalThis.crossOriginIsolated'), true)
  for (let 案例 of [...验证案例列表, ...预编译案例]) {
    let 开始 = performance.now()
    let 计时器: ReturnType<typeof setTimeout> | undefined
    try {
      let 源码 = `module ${案例.名称}\n${案例.正文}\n`
      let 结果 = await Promise.race([
        页面.evaluate<{ code: number; stdout: string; stderr: string }>(
          `globalThis.runIdrisTest(${JSON.stringify(案例.名称)}, ${JSON.stringify(源码)})`,
        ),
        new Promise<never>((_完成, 失败): void => {
          计时器 = setTimeout((): void => {
            失败(new Error(`${案例.名称}: 浏览器检查超过30秒`))
            void 页面.close().catch(失败)
          }, 30000)
        }),
      ])
      let 记录 = {
        名称: 案例.名称,
        返回码: 结果.code,
        毫秒: Math.round(performance.now() - 开始),
        stdout: 结果.stdout,
        stderr: 结果.stderr,
      }
      检查记录.push(记录)
      assert.equal(结果.code, 案例.接受 === true ? 0 : 1, `${案例.名称}: ${结果.stderr}`)
      assert.equal(结果.stdout.includes('AXIOM_CHECK_ACCEPTED'), 案例.接受, `${案例.名称}: ${结果.stdout}`)
      console.log(
        JSON.stringify({
          名称: 记录.名称,
          返回码: 记录.返回码,
          毫秒: 记录.毫秒,
        }),
      )
    } finally {
      if (计时器 !== undefined) clearTimeout(计时器)
    }
  }
  assert.deepEqual(浏览器错误, [])
  assert.deepEqual(外部请求, [])
} catch (错误: unknown) {
  运行错误 = 错误 instanceof Error ? (错误.stack ?? 错误.message) : String(错误)
  throw 错误
} finally {
  try {
    await writeFile(
      'results/browser.json',
      JSON.stringify({ 浏览器: 浏览器?.version(), 外部请求, 浏览器错误, 检查记录, 运行错误 }, null, 2),
    )
  } finally {
    if (浏览器 !== undefined) await 浏览器.close()
    await new Promise<void>((完成, 失败): void => {
      服务器.close((错误): void => (错误 === undefined ? 完成() : 失败(错误)))
    })
  }
}
