import { useState } from 'react'
import { sceneDefinition } from './transcript.js'
import { registerWorkbenchClient, workbenchNavigation, WorkbenchCard } from './workbench-client.jsx'
import { ImportStructures } from './import-structures.jsx'
import { PLUGIN_ID, WORKBENCH_TOOL } from './workbench-contract.js'
import { displayName, Icon, MoleculeMark, t } from './viewer-ui.jsx'
import styles from './viewer.css'

function TranscriptViewer({ node, sessionId, openResource, closeResource, openTabs }) {
  if (!sessionId) return null
  return <div className="mv-transcript">
    <WorkbenchCard snapshot={node.data} sessionId={sessionId}
      openResource={openResource} closeResource={closeResource} openTabs={openTabs} />
  </div>
}

function ToolCard({ block, phase }) {
  const [expanded, setExpanded] = useState(false)
  if (phase !== 'result') return <div className="mv-ui mv-card mv-pending" role="status">
    <Icon name="loader" size={18} />{t('正在处理分子结构…', 'Working on the structure…')}
  </div>
  const meta = block?.meta
  const waiting = meta?.waitingForViewer === true
  const failed = !waiting && (block?.isError === true || meta?.ok === false)
  const content = Array.isArray(block?.content)
    ? block.content.filter(part => part?.type === 'text').map(part => part.text).join('\n') : ''
  const summary = meta?.error || meta?.summary || content || t('三维工作台显示在对话中', 'The 3D workbench opens in this chat.')
  const title = failed ? t('操作失败', 'Operation failed') : waiting ? t('等待工作台就绪', 'Waiting for the viewer')
    : displayName(meta?.scene?.title)
  const more = summary.length > 100 || summary.includes('\n')
  return <div className={`mv-ui mv-card${failed ? ' mv-card-error' : ''}`}>
    {failed ? <Icon name="alert" size={18} /> : <MoleculeMark />}
    <div className="mv-card-main">
      <strong title={title}>{title}</strong>
      <div className={expanded ? 'mv-card-details' : more ? 'mv-card-summary mv-truncated' : 'mv-card-summary'}>{summary}</div>
      {more && <button type="button" aria-expanded={expanded} className="mv-btn mv-open" onClick={() => setExpanded(value => !value)}>
        {expanded ? t('收起详情', 'Less') : t('展开详情', 'More')}<Icon name={expanded ? 'up' : 'down'} size={13} />
      </button>}
    </div>
  </div>
}

function injectStyles() {
  const style = document.createElement('style')
  style.dataset.dshPlugin = PLUGIN_ID
  style.textContent = styles
  document.head.append(style)
  return () => style.remove()
}

export const inject = ['slots', 'uiConversation', 'sidebarRight', 'sidebarRightTabs', 'documentPreviews']

export function apply(ctx) {
  ctx.effect(injectStyles)
  registerWorkbenchClient(ctx)
  ctx.uiConversation.events.register(sceneDefinition)
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register({
    name: 'conversation.chat.node',
    key: PLUGIN_ID,
    inject: sessionId => ({ sessionId, ...workbenchNavigation(ctx, sessionId) }),
  }, TranscriptViewer))
  ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left',
    id: PLUGIN_ID,
    inject: sessionId => ({ sessionId, openResource: workbenchNavigation(ctx, sessionId).openResource }),
  }, ImportStructures))
  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
    name: 'tool.call.toolview',
    key: WORKBENCH_TOOL,
  }, ToolCard))
}
