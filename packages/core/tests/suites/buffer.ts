import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'

type 缓冲区模块 = {
  FS: {
    writeFile: (文件: string, 内容: Uint8Array) => void
    readFile: (文件: string) => Uint8Array
  }
  callMain: (参数: string[]) => number
}
type 创建选项 = {
  noInitialRun: boolean
  locateFile: (文件: string) => string
  print: (行: string) => void
  printErr: (行: string) => void
  onExit: (代码: number) => void
}

export async function 验证缓冲区(): Promise<{
  返回码: number
  stdout: string[]
  stderr: string[]
  输出: number[]
}> {
  let 运行目录 = path.resolve('dist/buffer')
  let require = createRequire(import.meta.url)
  // Emscripten 生成的工厂没有声明，此处描述测试所需的接口。
  let 创建模块 = require(path.join(运行目录, 'chez.cjs')) as (选项: 创建选项) => Promise<缓冲区模块>
  assert.equal(typeof 创建模块, 'function')
  let stdout: string[] = []
  let stderr: string[] = []
  let 退出码: number | undefined
  let 模块 = await 创建模块({
    noInitialRun: true,
    locateFile: (文件): string => path.join(运行目录, 文件),
    print: (行): void => {
      stdout.push(行)
    },
    printErr: (行): void => {
      stderr.push(行)
    },
    onExit: (代码): void => {
      退出码 = 代码
    },
  })
  模块.FS.writeFile('/input.bin', new Uint8Array([10, 20, 30, 40]))
  let 返回码 = 模块.callMain(['-q', '-b', '/petite.boot', '-b', '/checker.boot'])
  let 输出 = Array.from(模块.FS.readFile('/output.bin'))
  let 报告 = { 返回码: 退出码 ?? 返回码, stdout, stderr, 输出 }
  assert.equal(报告.返回码, 0, stderr.join('\n'))
  assert.equal(stdout.includes('CHEZ_BUFFER_ACCEPTED'), true)
  assert.deepEqual(输出, [10, 20])
  return 报告
}
