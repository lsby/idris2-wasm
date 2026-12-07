// 宿主 → 会话工作线程的单向通道，建立在 SharedArrayBuffer 上，Node 与浏览器通用。
//
// 工作线程运行 Idris 时一直阻塞在同步的 stdin 读取里，事件循环收不到 postMessage，
// 所以请求和文件更新都经由共享内存送达：宿主写入并唤醒，工作线程的 stdin 回调用
// Atomics.wait 等待。超过数据区容量的消息拆成多块依次传递。
//
// 布局：Int32[0] 状态（0 空 / 1 有数据），Int32[1] 本块字节数，Int32[2] 是否最后一块，
// 第 16 字节起为数据区。

const 头长度 = 16
const 空 = 0
const 有数据 = 1

export type 通道消息 =
  | { kind: 'line'; text: string }
  | { kind: 'files'; write: Record<string, string>; remove: string[] }
  | { kind: 'close' }

export function 创建通道(容量 = 1 << 20): SharedArrayBuffer {
  return new SharedArrayBuffer(头长度 + 容量)
}

type 异步等待结果 = { async: false; value: string } | { async: true; value: Promise<string> }
type 带异步等待的Atomics = typeof Atomics & {
  waitAsync: (数组: Int32Array, 下标: number, 值: number, 超时?: number) => 异步等待结果
}

async function 等待变化(控制: Int32Array, 旧值: number): Promise<void> {
  // 浏览器主线程不允许 Atomics.wait，统一用 waitAsync。
  let 结果 = (Atomics as 带异步等待的Atomics).waitAsync(控制, 0, 旧值)
  if (结果.async === true) await 结果.value
}

/** 宿主端：按顺序发送消息。并发调用会排队。 */
export function 创建发送器(通道: SharedArrayBuffer): (消息: 通道消息) => Promise<void> {
  let 控制 = new Int32Array(通道, 0, 3)
  let 数据区 = new Uint8Array(通道, 头长度)
  let 队尾: Promise<void> = Promise.resolve()
  async function 发送一条(消息: 通道消息): Promise<void> {
    let 字节 = new TextEncoder().encode(JSON.stringify(消息))
    let 偏移 = 0
    do {
      while (Atomics.load(控制, 0) !== 空) await 等待变化(控制, 有数据)
      let 长度 = Math.min(数据区.length, 字节.length - 偏移)
      数据区.set(字节.subarray(偏移, 偏移 + 长度))
      偏移 += 长度
      Atomics.store(控制, 1, 长度)
      Atomics.store(控制, 2, 偏移 === 字节.length ? 1 : 0)
      Atomics.store(控制, 0, 有数据)
      Atomics.notify(控制, 0)
    } while (偏移 < 字节.length)
  }
  return (消息): Promise<void> => {
    let 本次 = 队尾.then((): Promise<void> => 发送一条(消息))
    队尾 = 本次.catch((): void => {})
    return 本次
  }
}

function 读取一块(控制: Int32Array, 数据区: Uint8Array, 块: Uint8Array[]): boolean {
  let 长度 = Atomics.load(控制, 1)
  let 最后一块 = Atomics.load(控制, 2) === 1
  块.push(数据区.slice(0, 长度))
  Atomics.store(控制, 0, 空)
  Atomics.notify(控制, 0)
  return 最后一块
}

function 解码(块: readonly Uint8Array[]): 通道消息 {
  let 总长 = 块.reduce((和, 当前): number => 和 + 当前.length, 0)
  let 全部 = new Uint8Array(总长)
  let 位置 = 0
  for (let 当前 of 块) {
    全部.set(当前, 位置)
    位置 += 当前.length
  }
  return JSON.parse(new TextDecoder().decode(全部)) as 通道消息
}

/** 工作线程端：阻塞直到收到一条完整消息。 */
export function 创建接收器(通道: SharedArrayBuffer): () => 通道消息 {
  let 控制 = new Int32Array(通道, 0, 3)
  let 数据区 = new Uint8Array(通道, 头长度)
  return (): 通道消息 => {
    let 块: Uint8Array[] = []
    for (;;) {
      Atomics.wait(控制, 0, 空)
      if (读取一块(控制, 数据区, 块) === true) return 解码(块)
    }
  }
}

/**
 * 不能阻塞的接收端（例如 Node 主线程上驱动原生检查器子进程的宿主）：异步等待下一条完整消息。
 * 等待用 Atomics.waitAsync，不会阻止进程退出。
 */
export function 创建异步接收器(通道: SharedArrayBuffer): () => Promise<通道消息> {
  let 控制 = new Int32Array(通道, 0, 3)
  let 数据区 = new Uint8Array(通道, 头长度)
  return async (): Promise<通道消息> => {
    let 块: Uint8Array[] = []
    for (;;) {
      while (Atomics.load(控制, 0) !== 有数据) await 等待变化(控制, 空)
      if (读取一块(控制, 数据区, 块) === true) return 解码(块)
    }
  }
}

/**
 * 工作线程端：生成 Emscripten 的 stdin 回调。文件消息在 JS 里直接写入虚拟文件系统，
 * 只有请求行交给 Idris。返回 null 表示结束本次 read（不是 EOF）。
 */
export function 创建标准输入(
  接收: () => 通道消息,
  应用文件: (写入: Record<string, string>, 删除: string[]) => void,
): () => number | null {
  let 缓冲 = new Uint8Array(0)
  let 位置 = 0
  let 刚交付 = false
  let 已关闭 = false
  return (): number | null => {
    if (位置 < 缓冲.length) {
      刚交付 = true
      return 缓冲[位置++] ?? null
    }
    if (刚交付 === true) {
      刚交付 = false
      return null
    }
    // 关闭后让 Idris 读到空行并退出循环。
    if (已关闭 === true) return null
    for (;;) {
      let 消息 = 接收()
      if (消息.kind === 'files') {
        应用文件(消息.write, 消息.remove)
        continue
      }
      if (消息.kind === 'close') {
        已关闭 = true
        return null
      }
      缓冲 = new TextEncoder().encode(消息.text + '\n')
      位置 = 0
      刚交付 = true
      return 缓冲[位置++] ?? null
    }
  }
}
