import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { STRUCTURE_EXTENSIONS, WORKBENCH_URL } from './workbench-contract.js'
import { previewAddress, validateStructureFile } from './viewer-interaction.js'
import { responseError } from './workbench-request.js'
import { Feedback, Icon, IconButton, t } from './viewer-ui.jsx'

const importLabel = t('导入结构文件', 'Import structures')
const fileErrors = {
  unsupported: t('不支持此格式，请选择分子结构文件。', 'Choose a supported structure file.'),
  large: t('文件超过 40 MiB。', 'File exceeds 40 MiB.'),
  empty: t('文件内容为空。', 'This file is empty.'),
}
const accept = STRUCTURE_EXTENSIONS.map(ext => '.' + ext).join(',')

function fileSize(bytes) {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ?
    `${Math.ceil(bytes / 1024)} KiB` : `${(bytes / 1024 ** 2).toFixed(1)} MiB`
}

// The DSH composer clips overflowing children. Use the browser's top layer
// and place the list on the side of the trigger with more usable space.
function usePlacement(anchor, list, open) {
  useLayoutEffect(() => {
    if (!open) return
    const panel = list.current
    const trigger = anchor.current
    function position() {
      const rect = trigger.getBoundingClientRect()
      const gap = 10
      const below = innerHeight - rect.bottom
      const above = rect.top >= below
      panel.style.maxHeight = Math.max(100, Math.min(396, (above ? rect.top : below) - 2 * gap)) + 'px'
      panel.style.left = Math.max(gap, Math.min(rect.left, innerWidth - panel.offsetWidth - gap)) + 'px'
      panel.style.top = Math.max(gap, above ? rect.top - panel.offsetHeight - gap : rect.bottom + gap) + 'px'
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(trigger)
    observer.observe(panel)
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
    }
  }, [anchor, list, open])
}

async function upload(sessionId, file, signal) {
  const query = new URLSearchParams({ sessionId, name: file.name })
  const response = await fetch(`${WORKBENCH_URL}/import?${query}`, {
    method: 'POST', credentials: 'same-origin', signal,
    headers: { 'content-type': 'application/octet-stream' }, body: file,
  })
  const result = await response.json()
  if (!response.ok || !result.source) throw responseError(result, response.status)
  return result
}

function ImportPicker({ sessionId, openResource }) {
  const panelId = useId()
  const anchor = useRef(null)
  const trigger = useRef(null)
  const picker = useRef(null)
  const list = useRef(null)
  const task = useRef(null)
  const [open, setOpen] = useState(false)
  const [entries, setEntries] = useState([])
  const [batch, setBatch] = useState(null)
  const [dragging, setDragging] = useState(false)
  const [copied, setCopied] = useState('')
  const [manual, setManual] = useState('')
  const [error, setError] = useState('')
  const sources = entries.filter(entry => entry.source).map(entry => entry.source)
  const failures = entries.filter(entry => entry.error).length
  usePlacement(anchor, list, open)
  useEffect(() => () => task.current?.abort(), [])
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(''), 1900)
    return () => clearTimeout(timer)
  }, [copied])

  function update(id, fields) {
    setEntries(items => items.map(entry => entry.id === id ? { ...entry, ...fields } : entry))
  }
  function clearFeedback() {
    setManual('')
    setError('')
    setCopied('')
  }
  async function importFiles(selected) {
    if (!selected.length || task.current) return
    const abort = new AbortController()
    task.current = abort
    clearFeedback()
    const items = selected.map(file => ({
      id: crypto.randomUUID(), name: file.name, size: fileSize(file.size), error: fileErrors[validateStructureFile(file)],
    }))
    setEntries(history => [...items, ...history])
    setBatch({ index: 0, total: selected.length })
    list.current.showPopover()
    list.current.scrollTop = 0
    try {
      for (const [i, file] of selected.entries()) {
        if (abort.signal.aborted) break
        const item = items[i]
        setBatch({ index: i + 1, total: selected.length })
        if (item.error) continue
        try {
          const { source, address } = await upload(sessionId, file, abort.signal)
          if (!abort.signal.aborted) update(item.id, { source, address })
        } catch (err) {
          if (!abort.signal.aborted) update(item.id, { error: err.message })
        }
      }
    } finally {
      task.current = null
      if (!abort.signal.aborted) setBatch(null)
    }
  }
  async function copy(text, key) {
    clearFeedback()
    try {
      await navigator.clipboard.writeText(text)
      setCopied(key)
    } catch {
      setManual(text)
    }
  }
  async function preview({ source, address }) {
    clearFeedback()
    try {
      await openResource(address ?? previewAddress(sessionId, source))
      list.current?.hidePopover()
    } catch (err) {
      setError(err.message)
    }
  }
  function clear() {
    list.current.hidePopover()
    clearFeedback()
    setEntries([])
    trigger.current?.focus()
  }
  const count = batch ? `${batch.index}/${batch.total}` : String(entries.length)
  return <div className="mv-ui mv-import" ref={anchor}
    onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      event.stopPropagation()
      event.dataTransfer.dropEffect = batch ? 'none' : 'copy'
      if (!batch) setDragging(true)
    }}
    onDragLeave={event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false)
    }}
    onDrop={event => {
      event.preventDefault()
      event.stopPropagation()
      setDragging(false)
      void importFiles(Array.from(event.dataTransfer.files))
    }}>
    <button type="button" ref={trigger} disabled={!!batch} className={`mv-btn mv-upload${dragging ? ' is-dragging' : ''}`}
      title={t('选择或拖入结构文件，每个文件不超过 40 MiB', 'Choose or drop structure files here, up to 40 MiB each')}
      aria-label={importLabel} onClick={() => picker.current.click()}>
      <Icon name={batch ? 'loader' : 'upload'} />
      <span>{batch ? t('导入中', 'Importing') : t('导入结构', 'Import')}</span>
    </button>
    <input ref={picker} type="file" hidden multiple accept={accept} aria-label={importLabel} onChange={event => {
      const files = Array.from(event.target.files)
      event.target.value = ''
      void importFiles(files)
    }} />
    {!!entries.length && <button type="button" className="mv-btn mv-file-toggle" popoverTarget={panelId}
      aria-expanded={open} aria-label={t('查看导入结果', 'Show imported files')}>
      <Icon name={failures ? 'alert' : batch ? 'loader' : 'check'} size={13} />{count}
    </button>}
    <section id={panelId} className="mv-ui mv-files" popover="auto" ref={list} role="region"
      onToggle={event => setOpen(event.currentTarget.matches(':popover-open'))} aria-label={t('导入结果', 'Import results')}>
      <div className="mv-files-bar">
        <strong role="status">{batch ? `${t('导入中', 'Importing')} ${count}` : failures ?
          t(`${sources.length} 个成功`, `${sources.length} imported`) :
          t(`已导入 ${sources.length} 个文件`, `${sources.length} imported`)}</strong>
        {!!failures && <span className="mv-failure">{t(`${failures} 个失败`, `${failures} failed`)}</span>}
        <span className="mv-spacer" />
        <IconButton icon="close" label={t('收起导入结果', 'Close import results')} onClick={() => list.current.hidePopover()} />
      </div>
      {entries.map(entry => <div className="mv-file-row" key={entry.id}>
        <Icon name={entry.error ? 'alert' : entry.source ? 'check' : 'loader'} />
        <div className="mv-file-name">
          <strong title={entry.name}>{entry.name}</strong>
          {entry.error ? <small role="alert" className="mv-failure">{entry.error}</small> :
            <small>{entry.size}{entry.source && <span dir="auto" title={entry.source}> · {entry.source.split(/[\\/]/).slice(-2).join('/')}</span>}</small>}
        </div>
        {entry.source && <>
          <IconButton icon={copied === entry.id ? 'check' : 'copy'} label={t('复制路径', 'Copy path') + ' · ' + entry.name}
            onClick={() => copy(entry.source, entry.id)} />
          {openResource && <button className="mv-btn mv-open" type="button" title={entry.name} onClick={() => preview(entry)}>
            {t('预览', 'Preview')}<Icon name="arrow" size={14} />
          </button>}
        </>}
      </div>)}
      {error && <Feedback error onClear={clearFeedback}>{error}</Feedback>}
      {manual && <label className="mv-manual">{t('请手动复制以下路径', 'Copy the paths below')}
        <textarea rows={Math.min(manual.split('\n').length, 4)} wrap="off" readOnly value={manual} onFocus={e => e.target.select()} autoFocus />
      </label>}
      <div className="mv-files-bar">
        <button type="button" className="mv-btn" disabled={!!batch} onClick={clear}
          title={t('只清空列表，保留工作区文件', 'Keep files in the workspace')}>{t('清空列表', 'Clear list')}</button>
        <span className="mv-spacer" />
        {!!sources.length && <button type="button" className="mv-btn mv-open" disabled={!!batch}
          onClick={() => copy(sources.join('\n'), 'all')}>
          <Icon name={copied === 'all' ? 'check' : 'copy'} />
          {copied === 'all' ? t('已复制', 'Copied') : t('复制全部路径', 'Copy all paths')}
        </button>}
      </div>
    </section>
  </div>
}

export function ImportStructures(props) {
  return <ImportPicker key={props.sessionId} {...props} />
}
