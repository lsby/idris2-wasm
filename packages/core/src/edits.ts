// 把 Idris 交互式编辑的结果换算成对源码的修改（与 Idris 自己写回文件时的位置规则一致）。
// 纯函数，Node 与浏览器共用。行列从 1 开始，列按码点计。
import type { SourcePosition, SourceRange } from './query-types.js'

/** A text replacement in the file the request named. An empty range is an insertion. */
export type SourceEdit = { range: SourceRange; newText: string }

/** 码点数组形式的行，便于按码点列切片。 */
function 行列表(文本: string): string[][] {
  return 文本.split('\n').map((行): string[] => [...行])
}

const 标识符字符 = /[\p{L}\p{N}_']/u

/** 位置上的词：标识符，或以 ? 开头的洞名。返回词本身和它的范围。 */
export function 位置上的词(文本: string, 位置: SourcePosition): { 词: string; 范围: SourceRange } | null {
  let 行 = 行列表(文本)[位置.line - 1]
  if (行 === undefined) return null
  // 光标可能在词的末尾之后一格。
  let 下标 = 位置.column - 1
  if (标识符字符.test(行[下标] ?? '') === false && 标识符字符.test(行[下标 - 1] ?? '') === true) 下标 -= 1
  if (标识符字符.test(行[下标] ?? '') === false) {
    if (行[下标] === '?' && 标识符字符.test(行[下标 + 1] ?? '')) 下标 += 1
    else return null
  }
  let 起 = 下标
  let 止 = 下标
  while (起 > 0 && 标识符字符.test(行[起 - 1] ?? '')) 起 -= 1
  while (止 < 行.length && 标识符字符.test(行[止] ?? '')) 止 += 1
  if (起 > 0 && 行[起 - 1] === '?') 起 -= 1
  return {
    词: 行.slice(起, 止).join(''),
    范围: { line: 位置.line, column: 起 + 1, endLine: 位置.line, endColumn: 止 + 1 },
  }
}

/** 光标前正在输入的前缀（可带命名空间限定，如 Vect.le），用于补全。 */
export function 补全前缀(文本: string, 位置: SourcePosition): string {
  let 行 = 行列表(文本)[位置.line - 1] ?? []
  let 止 = Math.min(位置.column - 1, 行.length)
  let 起 = 止
  while (起 > 0 && (标识符字符.test(行[起 - 1] ?? '') || 行[起 - 1] === '.')) 起 -= 1
  return 行.slice(起, 止).join('')
}

export function 行长度(文本: string, 行号: number): number {
  return (行列表(文本)[行号 - 1] ?? []).length
}

/** 用若干行替换第 行号 行（case split、make case/with）。 */
export function 替换行(文本: string, 行号: number, 新行: string[]): SourceEdit {
  return {
    range: { line: 行号, column: 1, endLine: 行号, endColumn: 行长度(文本, 行号) + 1 },
    newText: 新行.join('\n'),
  }
}

/** 在第 行号 行之后插入若干行（add clause、generate definition）。 */
export function 行后插入(文本: string, 行号: number, 新行: string[]): SourceEdit {
  let 末列 = 行长度(文本, 行号) + 1
  return { range: { line: 行号, column: 末列, endLine: 行号, endColumn: 末列 }, newText: '\n' + 新行.join('\n') }
}

/**
 * 提取引理：引理的类型声明放在洞所在行之上最近的空行处（没有空行就放在文件开头），
 * 与 Idris 写回文件时的规则相同。
 */
export function 插入引理声明(文本: string, 洞行: number, 声明: string): SourceEdit {
  let 行 = 文本.split('\n')
  for (let 下标 = 洞行 - 2; 下标 >= 0; 下标--) {
    if ((行[下标] ?? '').trim() === '') {
      let 位置 = { line: 下标 + 1, column: 1, endLine: 下标 + 1, endColumn: 1 }
      return { range: 位置, newText: '\n' + 声明 + '\n' }
    }
  }
  return { range: { line: 1, column: 1, endLine: 1, endColumn: 1 }, newText: 声明 + '\n\n' }
}

/**
 * Idris 记录的声明范围从文档注释开始；换成声明里名字本身的范围（找不到就保持原样）。
 * 运算符名字本身可能带点，如 Prelude.(.)，取括号里的部分。
 */
export function 名字范围(文本: string, 范围: SourceRange, 全名: string): SourceRange {
  let 短名 = 全名.endsWith(')') ? 全名.slice(全名.lastIndexOf('(') + 1, -1) : 全名.slice(全名.lastIndexOf('.') + 1)
  let 行 = 文本.split('\n')
  let 是标识符 = /^[\p{L}_][\p{L}\p{N}_']*$/u.test(短名)
  for (let 下标 = 范围.line - 1; 下标 < 范围.endLine && 下标 < 行.length; 下标++) {
    let 内容 = 行[下标] ?? ''
    let 去空白 = 内容.trimStart()
    if (去空白.startsWith('|||') || 去空白.startsWith('--') || 去空白.startsWith('%')) continue
    for (let 起 = 内容.indexOf(短名); 起 !== -1; 起 = 内容.indexOf(短名, 起 + 1)) {
      let 止 = 起 + 短名.length
      // 标识符要整词匹配（helper 不能匹配到 helpers 里）。
      if (是标识符 && (/[\p{L}\p{N}_']/u.test(内容[起 - 1] ?? '') || /[\p{L}\p{N}_']/u.test(内容[止] ?? ''))) continue
      let 列 = [...内容.slice(0, 起)].length + 1
      return { line: 下标 + 1, column: 列, endLine: 下标 + 1, endColumn: 列 + [...短名].length }
    }
  }
  return 范围
}
