// 工作台的通用部件：对话框、右键菜单、本地存储。

// 对话框 ------------------------------------------------------------------

const 对话框 = document.getElementById('dialog')
const 对话框消息 = document.getElementById('dialog-message')
const 对话框输入 = document.getElementById('dialog-input')
const 对话框错误 = document.getElementById('dialog-error')
const 对话框按钮 = document.getElementById('dialog-buttons')

/**
 * 显示带按钮的对话框，返回被点击按钮的 value；按 Esc 返回 'cancel'。
 * 按钮：{ value, label, primary? }，第一个 primary 按钮响应回车。
 */
function 打开对话框(消息, 按钮列表, 输入 = null) {
  对话框消息.textContent = 消息
  对话框输入.hidden = 输入 === null
  对话框错误.hidden = true
  对话框按钮.replaceChildren(
    ...按钮列表.map((项) => {
      const 按钮 = document.createElement('button')
      按钮.value = 项.value
      按钮.textContent = 项.label
      if (项.primary) 按钮.className = 'primary'
      按钮.type = 项.primary ? 'submit' : 'button'
      if (!项.primary) 按钮.onclick = () => 对话框.close(项.value)
      return 按钮
    }),
  )
  return new Promise((完成) => {
    对话框.returnValue = 'cancel'
    对话框.onclose = () => 完成(对话框.returnValue || 'cancel')
    对话框.showModal()
    if (输入 !== null) {
      对话框输入.value = 输入.value
      对话框输入.focus()
      对话框输入.setSelectionRange(输入.selectStart ?? 0, 输入.selectEnd ?? 输入.value.length)
    } else 对话框按钮.querySelector('.primary')?.focus()
  })
}

// 提交时先校验输入；不通过时留在对话框里显示原因。
对话框.querySelector('form').addEventListener('submit', (事件) => {
  const 校验 = 对话框.校验
  if (对话框输入.hidden || !校验) return
  const 错误 = 校验(对话框输入.value)
  if (错误) {
    事件.preventDefault()
    对话框错误.textContent = 错误
    对话框错误.hidden = false
  }
})

/** 确认对话框；返回被点击按钮的 value。 */
export function 询问(消息, 按钮列表) {
  对话框.校验 = null
  return 打开对话框(消息, 按钮列表)
}

/** 输入对话框；返回输入的文本，取消时返回 null。校验函数返回错误信息或 null。 */
export async function 输入(消息, 初始, 校验, 选区 = {}) {
  对话框.校验 = 校验
  const 结果 = await 打开对话框(消息, [{ value: 'cancel', label: '取消' }, { value: 'ok', label: '确定', primary: true }], {
    value: 初始,
    ...选区,
  })
  对话框.校验 = null
  return 结果 === 'ok' ? 对话框输入.value.trim() : null
}

// 右键菜单 ----------------------------------------------------------------

const 菜单 = document.getElementById('contextmenu')

/** 在鼠标位置显示菜单。项：{ label, run } 或 'separator'。 */
export function 显示菜单(事件, 项列表) {
  事件.preventDefault()
  菜单.replaceChildren(
    ...项列表.map((项) => {
      if (项 === 'separator') return document.createElement('hr')
      const 按钮 = document.createElement('button')
      按钮.textContent = 项.label
      按钮.onclick = () => {
        菜单.hidden = true
        项.run()
      }
      return 按钮
    }),
  )
  菜单.hidden = false
  const 宽 = 菜单.offsetWidth
  const 高 = 菜单.offsetHeight
  菜单.style.left = Math.min(事件.clientX, innerWidth - 宽 - 4) + 'px'
  菜单.style.top = Math.min(事件.clientY, innerHeight - 高 - 4) + 'px'
}
addEventListener('mousedown', (事件) => {
  if (!菜单.contains(事件.target)) 菜单.hidden = true
})
addEventListener('blur', () => (菜单.hidden = true))
addEventListener('keydown', (事件) => {
  if (事件.key === 'Escape') 菜单.hidden = true
})

// 本地存储 ----------------------------------------------------------------

// main 和 dev 两个版本部署在同一个域名下，按版本分开存。
const 存储键 = (通道) => `idris2-wasm-playground:${通道}`

/** 读取保存的项目：{ files, open, active }；没有或损坏时返回 null。 */
export function 读取项目(通道) {
  try {
    const 数据 = JSON.parse(localStorage.getItem(存储键(通道)) ?? 'null')
    if (数据 === null || typeof 数据.files !== 'object' || 数据.files === null) return null
    const files = Object.fromEntries(Object.entries(数据.files).filter(([, 文本]) => typeof 文本 === 'string'))
    if (Object.keys(files).length === 0) return null
    return {
      files,
      open: Array.isArray(数据.open) ? 数据.open.filter((路径) => 路径 in files) : [],
      active: typeof 数据.active === 'string' ? 数据.active : null,
    }
  } catch {
    return null
  }
}

export function 写入项目(通道, 项目) {
  try {
    localStorage.setItem(存储键(通道), JSON.stringify(项目))
    return true
  } catch {
    return false
  }
}

export function 清除项目(通道) {
  localStorage.removeItem(存储键(通道))
}
