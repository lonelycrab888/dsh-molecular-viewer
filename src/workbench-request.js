import { WORKBENCH_URL } from './workbench-contract.js'
import { t } from './viewer-ui.jsx'

export function responseError(data, status) {
  if (data.code === 'workspace_unavailable') {
    return new Error(t('请打开文件所属的对话，确认当前本地工作区仍有访问权限。', 'Open the owning conversation and check its local workspace access.'))
  }
  if (data.code === 'outside_workspace') {
    return new Error(t('文件位于当前工作区之外。请使用“导入结构”，或切换到文件所在的工作区。', 'Import the structure or switch to the workspace containing it.'))
  }
  if (data.code === 'remote_workspace') {
    return new Error(t('分子查看器仅支持本地工作区。请切换到本地工作区并导入结构文件。', 'Switch to a local DSH workspace and import the structure there.'))
  }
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
  return request(`${WORKBENCH_URL}/api`, {
    method: 'POST', body: { action, sessionId, viewerId, ...params }, signal,
  })
}
