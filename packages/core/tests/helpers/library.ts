import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

export async function 读取标准库(目录: string, 前缀 = ''): Promise<{ 路径: string; 内容: Buffer }[]> {
  let 结果: { 路径: string; 内容: Buffer }[] = []
  for (let 项 of await readdir(path.join(目录, 前缀), {
    withFileTypes: true,
  })) {
    let 相对路径 = path.posix.join(前缀, 项.name)
    if (项.isDirectory() === true) 结果.push(...(await 读取标准库(目录, 相对路径)))
    else if (项.name.endsWith('.ttc') === true)
      结果.push({
        路径: 相对路径,
        内容: await readFile(path.join(目录, 相对路径)),
      })
  }
  return 结果
}
