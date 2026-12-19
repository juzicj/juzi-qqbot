// adapters/onebot-qq.mjs —— QQ（OneBot v11 / NapCat）适配器
// 2026-12-19 第 4 步
//
// 把 bridge.mjs 里的 onebotCore() 原样搬到这里：请求地址、请求头、超时、
// 风控识别、失败抛错的文字都不变。仍只接 QQ，没有第二个平台。
//
// 零依赖：只用全局 fetch。

/**
 * @param {object} deps
 * @param {() => {apiBase: string, token: string}} deps.getOnebot  读当前 OneBot 配置
 * @param {(riskText: string) => void} deps.muteForRisk          命中风控时的处理（仍由 bridge 提供）
 */
export function createOneBotQQAdapter({ getOnebot, muteForRisk }) {
  async function call(action, payload) {
    const onebotCfg = getOnebot()
    const url = `${onebotCfg.apiBase}/${action}`
    const headers = { 'content-type': 'application/json' }
    if (onebotCfg.token) headers.authorization = `Bearer ${onebotCfg.token}`
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000),
    })
    const body = await res.json().catch(() => ({}))
    // 风控信号：QQ 判「安全风险」时消息发不出去。见到就闭嘴一小时
    const riskText = (body && (body.message || body.wording || JSON.stringify(body))) || ''
    if (/安全风险|serverErrorCode.*168|使用受限/.test(String(riskText))) {
      muteForRisk(riskText)
    }
    if (!res.ok || (body.retcode !== undefined && body.retcode !== 0)) {
      throw new Error(`onebot ${action} 失败: HTTP ${res.status} ${JSON.stringify(body).slice(0, 300)}`)
    }
    return body
  }

  const sendMessage = (target, message) => target.type === 'group'
    ? call('send_group_msg', { group_id: Number(target.groupId), message, auto_escape: true })
    : call('send_private_msg', { user_id: Number(target.userId), message, auto_escape: true })

  return {
    platform: 'qq',
    call,
    // 文档列的动作。send_image / send_voice 在 OneBot 里就是带图片段 / 语音段的消息，
    // 所以和 send_text 走同一个发送动作，消息段由调用方组好。
    send_text: sendMessage,
    send_image: sendMessage,
    send_voice: sendMessage,
    get_group_member_list: (groupId) => call('get_group_member_list', { group_id: Number(groupId) }),
    recall: (messageId) => call('delete_msg', { message_id: Number(messageId) }),
  }
}
