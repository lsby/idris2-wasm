import { Worker } from 'node:worker_threads'
import { IdrisSession, type SessionOptions } from '../session/session.js'

/** 新建一个独立的 Node 会话。公开接口只有全局单例 getSession，测试需要独立实例。 */
export function 创建Node会话(选项?: SessionOptions): IdrisSession {
  return new IdrisSession((通道, 收到, 出错) => {
    let 工作线程 = new Worker(new URL('./session-worker.js', import.meta.url), {
      workerData: { channel: 通道 },
      execArgv: [],
    })
    // 空闲时不阻止进程退出；有请求在执行时才保持引用。
    工作线程.unref()
    工作线程.on('message', 收到)
    工作线程.on('error', 出错)
    工作线程.on('exit', (代码): void => 出错(new Error(`The session worker exited (${代码})`)))
    return {
      终止: async (): Promise<void> => {
        await 工作线程.terminate()
      },
      设置活跃: (活跃): void => {
        if (活跃 === true) 工作线程.ref()
        else 工作线程.unref()
      },
    }
  }, 选项)
}
