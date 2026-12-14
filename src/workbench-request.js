import { WORKBENCH_ROUTE } from './workbench-contract.js'
import { t } from './viewer-ui.jsx'

export function responseError(data, status) {
  if (data.code === 'workspace_read_only') {
    return new Error(t('当前会话为只读，请在可写工作区中重试。', 'This session is read-only. Try again in a writable workspace.'))
  }
  if (data.code === 'selection_expired') {
    return new Error(t('选区已失效。请点击“更新选区”，确认后再发送。', 'Refresh the selection and review it before sending again.'))
  }
  return new Error(data.error || `HTTP ${status}`)
}

export async function request(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    ...(options.body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(options.body) } : {}),
  })
  const data = await response.json()
  if (!response.ok || data.error) throw responseError(data, response.status)
  return data
}

export function workbenchApi(sessionId, viewerId, action, params, signal) {
  return request(`${WORKBENCH_ROUTE}/api`, {
    method: 'POST', body: { action, sessionId, viewerId, ...params }, signal,
  })
}
