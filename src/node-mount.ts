import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'

export type 文件系统 = {
  mkdirTree: (目录: string) => void
  writeFile: (路径: string, 内容: string | Uint8Array) => void
  readFile: (路径: string, 选项: { encoding: 'utf8' }) => string
  unlink: (路径: string) => void
  readdir: (路径: string) => string[]
  chdir: (目录: string) => void
}

export async function 挂载标准库(文件系统: 文件系统, 目录: string, 相对目录 = ''): Promise<number> {
  let 数量 = 0
  for (let 项 of await readdir(path.join(目录, 相对目录), { withFileTypes: true })) {
    let 相对路径 = path.posix.join(相对目录, 项.name)
    if (项.isDirectory() === true) 数量 += await 挂载标准库(文件系统, 目录, 相对路径)
    else if (项.name.endsWith('.ttc') === true) {
      let 目标 = '/lib/' + 相对路径
      文件系统.mkdirTree(path.posix.dirname(目标))
      文件系统.writeFile(目标, await readFile(path.join(目录, 相对路径)))
      数量 += 1
    }
  }
  return 数量
}

export async function 挂载JS支持文件(文件系统: 文件系统, 目录: string): Promise<void> {
  let 名称列表 = (await readdir(目录)).filter((名称): boolean => 名称.endsWith('.js'))
  if (名称列表.includes('support.js') === false) throw new Error('JavaScript support files were not found')
  文件系统.mkdirTree('/lib/support/js')
  for (let 名称 of 名称列表) 文件系统.writeFile('/lib/support/js/' + 名称, await readFile(path.join(目录, 名称)))
}
