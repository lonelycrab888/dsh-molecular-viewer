import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { workbenchApi } from './workbench-request.js'
import { pickResidue, previewAddress, residueName } from './viewer-interaction.js'
import { Feedback, Icon, IconButton, t } from './viewer-ui.jsx'

const cancel = t('取消', 'Cancel')
const reset = t('重新选择', 'Start over')
const distanceLabel = t('最近重原子测距', 'Closest heavy-atom distance')
const examplesLabel = t('入门示例', 'Starter examples')

const examples = {
  'mdm2-p53-interface': {
    id: '1YCR', name: t('MDM2 与 p53 的结合界面', 'MDM2–p53 interface'),
    hint: t('标出接触残基并计算埋藏面积', 'Map contacts and calculate buried surface area'),
  },
  'adenylate-kinase-open-closed': {
    id: '4AKE · 1AKE', name: t('腺苷酸激酶的开合', 'Adenylate kinase motion'),
    hint: t('叠合两个构象，比较 RMSD 与 TM-score', 'Align two conformations and compare RMSD and TM-score'),
  },
  'gfp-publication-image': {
    id: '1EMA', name: t('绿色荧光蛋白发色团', 'GFP chromophore'),
    hint: t('标注发色团并导出 1600 × 1200 PNG', 'Label the chromophore and export a 1600 × 1200 PNG'),
  },
}

export function exampleName(id) {
  return examples[id]?.name
}

function StarterList({ available, busy, onLaunch }) {
  const list = useRef(null)
  useEffect(() => { list.current?.querySelector('button')?.focus({ preventScroll: true }) }, [])
  return <div className="mv-example-list" ref={list} onKeyDown={event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = [...list.current.querySelectorAll('button:enabled')]
    const offset = event.key === 'ArrowDown' ? 1 : -1
    items[(items.indexOf(event.target) + offset + items.length) % items.length]?.focus()
  }}>
    <div className="mv-caption">{t('选择示例后，将向当前对话发送运行请求。', 'Choose an example to send a request to this chat.')}</div>
    {available.map(item => {
      const info = examples[item.id]
      return <button type="button" key={item.id} className="mv-example" disabled={!!busy} onClick={() => onLaunch(item.id)}>
        {info && <span className="mv-pdb">{info.id}</span>}
        <span><strong>{info?.name ?? item.title}</strong>{info && <small>{info.hint}</small>}</span>
        <Icon name={busy === item.id ? 'loader' : 'arrow'} />
      </button>
    })}
  </div>
}

function StarterMetrics({ metrics }) {
  const { contacts, interfaceArea, alignedCount, rmsd, tmScoreReference, tmScoreMobile, image } = metrics
  return <>
    {contacts != null && <span>{t('接触原子对', 'Atom contacts')} <b>{contacts}</b></span>}
    {interfaceArea != null && <span>{t('埋藏界面面积', 'Buried area')} <b>{interfaceArea.toFixed(2)} Å²</b></span>}
    {alignedCount != null && <span>{t('对齐位置', 'Aligned positions')} <b>{alignedCount}</b></span>}
    {rmsd != null && <span>RMSD <b>{rmsd.toFixed(3)} Å</b></span>}
    {tmScoreReference != null && tmScoreReference === tmScoreMobile
      ? <span>TM-score <b>{tmScoreReference.toFixed(3)}</b></span>
      : <>
        {tmScoreReference != null && <span>{t('参考 TM-score', 'Reference TM-score')} <b>{tmScoreReference.toFixed(3)}</b></span>}
        {tmScoreMobile != null && <span>{t('移动 TM-score', 'Mobile TM-score')} <b>{tmScoreMobile.toFixed(3)}</b></span>}
      </>}
    {image && <span className="mv-export-name" title={image}>{image.split(/[\\/]/).at(-1)}</span>}
  </>
}

function StarterProgress({ starter, onPreview }) {
  if (!starter || starter.phase === 'pending') return null
  if (starter.phase === 'running') return <div role="status" className="mv-progress">
    <Icon name="loader" />{t('正在运行示例', 'Running example')}
    <progress value={starter.step} max={starter.total} /> <span>{starter.step} / {starter.total}</span>
  </div>
  if (starter.phase === 'error') return <Feedback error>{starter.error}</Feedback>
  const metrics = starter.metrics ?? {}
  return <div className="mv-starter-result">
    <details>
      <summary title={t('展开或收起详细结果', 'Toggle result details')}>
        <span className="mv-done"><Icon name="check" size={15} />{t('示例完成', 'Complete')}</span>
        <StarterMetrics metrics={metrics} />
        <Icon name="down" size={14} />
      </summary>
      <ul>{starter.results.map((result, i) => <li key={i}>{result.summary}</li>)}</ul>
    </details>
    {metrics.image && onPreview && <button type="button" className="mv-btn mv-open" onClick={() => onPreview(metrics)}>
      {t('查看图片', 'View image')}<Icon name="arrow" size={14} />
    </button>}
  </div>
}

function DistancePicker({ sessionId, viewerId, ready, onCancel, onComplete, onWorking, previousId }) {
  const [picks, setPicks] = useState({})
  const [restart, setRestart] = useState(0)
  const [error, setError] = useState('')
  const current = useRef({ lastId: previousId })
  const measuring = !!picks.second && !error
  useEffect(() => {
    if (!ready || error || current.current.second) return
    const abort = new AbortController()
    let timer
    async function poll() {
      try {
        const { residue } = await workbenchApi(sessionId, viewerId, 'selected-residue', {}, abort.signal)
        if (abort.signal.aborted) return
        const next = pickResidue(current.current, residue)
        current.current = next
        setPicks(next)
        if (next.second) return
        timer = setTimeout(poll, 500)
      } catch (err) {
        if (!abort.signal.aborted) setError(err.message)
      }
    }
    void poll()
    return () => { clearTimeout(timer); abort.abort() }
  }, [sessionId, viewerId, ready, restart, error])

  // A transient readiness change must not resubmit a measurement or
  // strand the picker halfway through a command.
  useEffect(() => {
    if (!picks.second) return
    const abort = new AbortController()
    onWorking(true)
    workbenchApi(sessionId, viewerId, 'residue-distance', { picks: [picks.first, picks.second] }, abort.signal)
      .then(result => {
        if (!abort.signal.aborted) onComplete(result.data.state)
      })
      .catch(err => { if (!abort.signal.aborted) setError(err.message) })
      .finally(() => onWorking(false))
    return () => abort.abort()
  }, [sessionId, viewerId, picks, onComplete, onWorking])

  function clear() {
    current.current = { lastId: current.current.lastId }
    setError('')
    setPicks({})
    setRestart(n => n + 1)
  }
  const hint = !ready ? t('正在等待工作台就绪…', 'Waiting for the viewer…')
    : picks.mismatch ? t('请选择同一结构中的残基', 'Choose a residue from the same structure')
    : measuring ? t('正在计算最近重原子对…', 'Finding the closest heavy atoms…')
      : picks.first ? t('请选择同一结构中的另一个残基', 'Pick a different residue in this structure')
      : t('在模型或序列中点选两个不同的残基', 'Pick two different residues in the model or sequence')
  return <div className="mv-distance-picker">
    <div className="mv-panel-heading">
      <b>{distanceLabel}</b>
      <span className="mv-spacer" />
      {(picks.first || error) && <button type="button" className="mv-btn" onClick={clear} disabled={measuring}>
        <Icon name="reset" />{reset}
      </button>}
      <button type="button" className="mv-btn" disabled={measuring} onClick={onCancel}>{cancel}</button>
    </div>
    <div className="mv-endpoints" role="status">
      {[picks.first, picks.second].map((point, index) => <span key={index}
        className={`mv-endpoint ${point ? 'is-picked' : !!picks.first === !!index ? 'is-current' : ''}`}>
        <i>{point ? <Icon name="check" size={12} /> : index + 1}</i>
        {point ? residueName(point) : index === 0 ? t('第一个残基', 'First residue') : t('第二个残基', 'Second residue')}
      </span>)}
    </div>
    {error ? <Feedback error>{error}</Feedback> : <div className="mv-caption" role="status">
      <Icon name={measuring || !ready ? 'loader' : 'pointer'} size={14} />{hint}
    </div>}
  </div>
}

function DistanceResult({ result, onRepeat, onHide, disabled }) {
  const pair = result.measurement
  return <div className="mv-result" role="status" aria-label={distanceLabel}>
    <span className="mv-reading">{pair.distanceAngstrom.toFixed(2)} Å</span>
    <span className="mv-pair">{residueName(result.first, pair.firstAtom)} <span>↔</span> {residueName(result.second, pair.secondAtom)}</span>
    <IconButton icon="retry" label={t('再次测量', 'Measure again')} onClick={onRepeat} disabled={disabled} />
    <IconButton icon="close" label={t('收起测量结果', 'Dismiss measurement')} onClick={onHide} />
  </div>
}

function SelectionQuestion({ sessionId, viewerId, ready, question, setQuestion, onCancel, onSend, onRefresh, sending, label }) {
  const [snapshot, setSnapshot] = useState(null)
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState('')
  const input = useRef(null)
  useEffect(() => { input.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    if (!ready || snapshot || error) return
    const abort = new AbortController()
    let timer
    async function read() {
      try {
        const result = await workbenchApi(sessionId, viewerId, 'capture-selection', {}, abort.signal)
        if (abort.signal.aborted) return
        if (result.selectionId) {
          setSnapshot(result)
          setWaiting(false)
        } else {
          setWaiting(true)
          timer = setTimeout(read, 850)
        }
      } catch (err) {
        if (!abort.signal.aborted) setError(err.message)
      }
    }
    void read()
    return () => { clearTimeout(timer); abort.abort() }
  }, [sessionId, viewerId, ready, snapshot, error])
  const canSend = ready && !!snapshot && !!question.trim() && !sending
  function refresh() {
    onRefresh()
    setError('')
    setWaiting(false)
    setSnapshot(null)
  }
  return <form className="mv-question" onSubmit={event => {
    event.preventDefault()
    if (canSend) onSend(snapshot.selectionId, question.trim())
  }}>
    <div className="mv-panel-heading">
      <b>{label}</b>
      <span className="mv-spacer" />
      {(snapshot || error) && <button type="button" className="mv-btn" disabled={!ready || sending} onClick={refresh}>
        <Icon name="retry" size={14} />{t('更新选区', 'Refresh selection')}
      </button>}
      <IconButton icon="close" label={cancel} onClick={onCancel} disabled={sending} />
    </div>
    {error ? <Feedback error>{error}</Feedback> : snapshot ?
      <details className="mv-snapshot" title={snapshot.source}>
        <summary aria-live="polite">
          <span className="mv-frozen">{t('已锁定', 'Captured')}</span>
          {snapshot.source?.split(/[\\/]/).at(-1) || snapshot.structure}
          {snapshot.atomCount && t(` · ${snapshot.atomCount} 个原子`, ` · ${snapshot.atomCount} atom${snapshot.atomCount === 1 ? '' : 's'}`)}
          <span className="mv-selection-summary">{snapshot.label || snapshot.summary}</span>
        </summary>
        {snapshot.label && <div>{snapshot.summary}</div>}
        <div>{snapshot.source || snapshot.structure}</div>
      </details> :
      <div className="mv-caption" role="status"><Icon name={waiting ? 'pointer' : 'loader'} />
        {waiting ? t('在画布或序列上点选，选区将自动填入。', 'Pick atoms or residues in the model or sequence to capture them here.')
          : t('正在读取选区…', 'Reading selection…')}
      </div>}
    <div className="mv-compose">
      <textarea ref={input} rows="2" value={question} aria-label={t('选区问题', 'Question about selection')}
        placeholder={t('这个选区包含哪些结构特征？', 'What structural features are present in this selection?')}
        maxLength={1000} disabled={sending} onChange={event => setQuestion(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.currentTarget.form.requestSubmit()
          }
        }} />
      <IconButton className="mv-primary" icon={sending ? 'loader' : 'send'} label={t('发送到对话', 'Send to chat')}
        aria-keyshortcuts="Control+Enter Meta+Enter" disabled={!canSend} type="submit" />
    </div>
  </form>
}

export function WorkbenchTools({ sessionId, viewerId, data, live, nativePreview, registerPanel, paused, openResource }) {
  const [panel, setPanel] = useState(null)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState(null)
  const [question, setQuestion] = useState('')
  const [measurement, setMeasurement] = useState(data.lastDistance ?? null)
  const panelId = useId()
  const bar = useRef(null)
  const origin = useRef(null)
  const pending = useRef(false)
  const ready = !!live?.viewerReady && live.starter?.phase !== 'running' && !paused
  const asking = panel === 'ask'
  const measuring = panel === 'measure' || panel === 'repeat'
  const showExamples = panel === 'examples'
  const askLabel = nativePreview ? t('就此预览的选区提问', 'Ask about this preview selection')
    : t('就选区提问', 'Ask about selection')
  const markMeasuring = useCallback(active => {
    pending.current = active
    setBusy(active ? 'distance' : '')
  }, [])
  const finish = useCallback(result => {
    setMeasurement(result)
    setPanel(null)
    origin.current?.focus({ preventScroll: true })
  }, [])
  const closePanel = useCallback((restoreFocus = true) => {
    if (pending.current) return
    setPanel(null)
    setNotice(null)
    if (restoreFocus) origin.current?.focus({ preventScroll: true })
  }, [])
  function toggle(next, button) {
    if (pending.current) return
    if (panel === next || (next === 'measure' && measuring)) return closePanel()
    origin.current = next === 'repeat' ? bar.current.querySelector('.mv-dock button') : button
    setNotice(null)
    setPanel(next)
  }
  async function previewImage({ image, imageAddress }) {
    try {
      await openResource(imageAddress ?? previewAddress(sessionId, image))
    } catch (error) {
      setNotice({ text: error.message, error: true })
    }
  }
  async function submit(action, params) {
    if (pending.current) return
    pending.current = true
    setBusy(params.exampleId || 'sending')
    setNotice(null)
    try {
      await workbenchApi(sessionId, viewerId, action, params)
      if (action === 'ask-selection') setQuestion('')
      setPanel(null)
      setNotice({ text: action === 'ask-selection' ? t('选区和问题已发送到对话。', 'Selection and question sent to chat.')
        : t('示例请求已发送到对话。', 'Example requested in chat.') })
    } catch (err) {
      setNotice({ text: err.message, error: true })
    } finally {
      pending.current = false
      setBusy('')
    }
  }
  useEffect(() => {
    if (!notice || notice.error) return
    const timer = setTimeout(() => setNotice(null), 3800)
    return () => clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    if (!panel) return
    registerPanel(closePanel)
    return () => registerPanel(null)
  }, [registerPanel, panel, closePanel])
  useEffect(() => {
    if (!showExamples) return
    function outside(event) {
      if (!bar.current?.contains(event.target)) closePanel(false)
    }
    function leave() {
      if (document.activeElement?.tagName === 'IFRAME') closePanel(false)
    }
    document.addEventListener('pointerdown', outside)
    window.addEventListener('blur', leave)
    return () => {
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('blur', leave)
    }
  }, [showExamples, closePanel])

  return <div className="mv-workbench-toolbar" ref={bar}>
    <StarterProgress starter={live?.starter} onPreview={openResource && previewImage} />
    {notice && <Feedback error={notice.error} onClear={() => setNotice(null)}>{notice.text}</Feedback>}
    {!panel && measurement?.measurement && <DistanceResult result={measurement} disabled={!ready}
      onRepeat={event => toggle('repeat', event.currentTarget)} onHide={() => setMeasurement(null)} />}
    <div id={panelId} className="mv-workbench-panel" hidden={!panel}>
      {asking && <SelectionQuestion label={askLabel} sessionId={sessionId} viewerId={viewerId} ready={ready} sending={!!busy}
        question={question} setQuestion={setQuestion} onCancel={closePanel} onRefresh={() => setNotice(null)}
        onSend={(selectionId, question) => submit('ask-selection', { selectionId, question })} />}
      {measuring && <DistancePicker sessionId={sessionId} viewerId={viewerId} ready={ready}
        previousId={panel === 'repeat' ? measurement?.second?.key : undefined}
        onCancel={closePanel} onComplete={finish} onWorking={markMeasuring} />}
      {showExamples && <StarterList available={data.examples} busy={busy}
        onLaunch={exampleId => submit('launch-example', { exampleId })} />}
    </div>
    <div className="mv-dock">
      <button type="button" className="mv-btn" aria-label={distanceLabel} title={distanceLabel} aria-controls={panelId}
        aria-expanded={measuring} disabled={!!busy || (!ready && !measuring)} onClick={e => toggle('measure', e.currentTarget)}>
        <Icon name="measure" size={17} />{t('测距', 'Measure')}
      </button>
      {!!data.examples?.length && <button type="button" className="mv-btn" aria-label={examplesLabel} title={examplesLabel}
        aria-expanded={showExamples} aria-controls={panelId} disabled={!!busy} onClick={e => toggle('examples', e.currentTarget)}>
        <Icon name="examples" /><span className="mv-regular">{examplesLabel}</span><span className="mv-short">{t('示例', 'Examples')}</span>
        <Icon name={showExamples ? 'down' : 'up'} size={13} />
      </button>}
      <span className="mv-spacer" />
      <span className="mv-gesture"><Icon name="mouse" size={14} />{t('拖动旋转 · 滚轮缩放', 'Drag to rotate · Scroll to zoom')}</span>
      <button type="button" className="mv-btn mv-primary" aria-expanded={asking} aria-label={askLabel} title={askLabel}
        disabled={!!busy || (!ready && !asking)} aria-controls={panelId} onClick={e => toggle('ask', e.currentTarget)}>
        <Icon name="chat" size={17} /><span className="mv-regular">{t('就选区提问', 'Ask about selection')}</span>
        <span className="mv-short">{t('提问', 'Ask')}</span>
      </button>
    </div>
  </div>
}
