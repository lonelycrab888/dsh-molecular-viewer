import React from 'react'
import {
  BINARY_STRUCTURE_EXTENSIONS, STRUCTURE_EXTENSIONS, WORKBENCH_PREVIEW, WORKBENCH_ROUTE, WORKBENCH_TAB,
  canReloadScene, workbenchId, workbenchResourceUrl,
} from './workbench-contract.js'
import { request, workbenchApi } from './workbench-request.js'
import { displayName, Feedback, Icon, IconButton, MoleculeMark, t } from './viewer-ui.jsx'
import { exampleName, WorkbenchTools } from './workbench-tools.jsx'

const { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } = React

const label = {
  title: t('分子结构工作台', 'Molecular Structure Workbench'),
  loading: t('正在加载分子结构…', 'Loading structure…'),
  open: t('在对话中打开', 'Open in chat'),
  hide: t('收起工作台', 'Collapse workbench'),
  retry: t('重试', 'Retry'),
  sidebar: t('在侧栏打开', 'Open in sidebar'),
  back: t('返回对话', 'Return to chat'),
  fullscreen: t('全屏查看', 'Enter full screen'),
  closeFullscreen: t('退出全屏', 'Exit full screen'),
  other: t('当前工作台由另一窗口或标签页控制。', 'Another window or tab controls this workbench.'),
  preserved: t('连接中断，已保留未保存的场景。', 'Disconnected. Keeping the unsaved scene open.'),
  reload: t('放弃未保存的改动并重新加载', 'Discard unsaved changes and reload'),
}

function ViewerHeader({ title, live, collapsed, sidebar, toggle, controls, move, busy, expand, fullscreen, temporary }) {
  const ready = live?.viewerReady
  const failed = live?.renderState === 'error'
  const state = ready ? 'ready' : failed ? 'failed' : live?.otherSurface || live?.preserved ? 'paused' : 'loading'
  const status = ready && temporary ? t('临时预览', 'Preview only') : ready ? t('就绪', 'Ready') : failed ? t('渲染失败', 'Render failed') :
    live?.otherSurface ? t('其他窗口', 'In use') : live?.preserved ? t('重连中', 'Reconnecting') : t('加载中', 'Loading')
  const name = displayName(title)
  const targetLabel = sidebar ? (collapsed ? t('定位侧栏工作台', 'Show sidebar workbench') : label.back) : label.sidebar
  return <header className="mv-workbench-header">
    <MoleculeMark />
    <strong className="mv-name" title={name}>{name}</strong>
    {!collapsed && <span className={`mv-status mv-status-${state}`} role="status"
      title={ready && temporary ? t('包内示例无法自动保存场景。请在可写工作区中打开。', 'This bundled preview cannot autosave. Open it in a writable workspace.') : status}>
      {state === 'loading' ? <Icon name="loader" size={13} /> : <i />}
      <span>{status}</span>
    </span>}
    <span className="mv-spacer" />
    {collapsed && <button type="button" className="mv-btn mv-open" aria-expanded="false"
      aria-controls={controls} disabled={busy} onClick={toggle}>
      <Icon name={busy ? 'loader' : 'down'} />{label.open}
    </button>}
    {move && !fullscreen && <button type="button" className="mv-btn mv-move" aria-label={targetLabel}
      title={targetLabel} disabled={busy} onClick={move}>
      <Icon name={busy ? 'loader' : sidebar && !collapsed ? 'chat' : 'sidebar'} size={17} />
      <span>{targetLabel}</span>
    </button>}
    {expand && <IconButton icon={fullscreen ? 'shrink' : 'expand'} disabled={busy}
      label={fullscreen ? label.closeFullscreen : label.fullscreen} onClick={expand} />}
    {!collapsed && toggle && !fullscreen && <IconButton icon={busy ? 'loader' : 'up'} disabled={busy}
      label={label.hide} aria-expanded="true" aria-controls={controls} onClick={toggle} />}
  </header>
}

function ConnectionNotice({ live, retry }) {
  const [confirm, setConfirm] = useState(false)
  const failed = live?.renderState === 'error'
  useEffect(() => { if (!live?.preserved) setConfirm(false) }, [live?.preserved])
  if (live?.otherSurface) return <div className="mv-caption mv-connection" role="status">{label.other}</div>
  if (live?.preserved) return <div className="mv-caption mv-connection" role="alert">
    {label.preserved}
    {confirm ? <>
      <button type="button" className="mv-btn" onClick={() => setConfirm(false)}>{t('取消', 'Cancel')}</button>
      <button type="button" className="mv-btn mv-danger" onClick={() => retry(live.hostId)}>{label.reload}</button>
    </> : <button type="button" className="mv-btn" onClick={() => setConfirm(true)}>{t('重新加载…', 'Reload…')}</button>}
  </div>
  if (!failed) return null
  return <Feedback error>
    {live.error || live.state?.recoveryFailure?.message || live.state?.lastFailure?.message ||
      t('无法渲染结构。请检查源文件。', 'Rendering failed. Check the source file.')}
    <button type="button" className="mv-btn" onClick={() => retry()}>{label.retry}</button>
  </Feedback>
}

function useWorkbenchData(path, body, revision = 0) {
  const [state, setState] = useState(null)
  useEffect(() => {
    if (!path) return
    const abort = new AbortController()
    const input = body === undefined ? {} : { method: 'POST', body: JSON.parse(body) }
    request(path, { ...input, signal: abort.signal }).then(
      data => { if (!abort.signal.aborted) setState({ path, body, revision, data }) },
      error => { if (!abort.signal.aborted) setState({ path, body, revision, error: error.message }) },
    )
    return () => abort.abort()
  }, [path, body, revision])
  return state?.path === path && state?.body === body && state?.revision === revision ? state : null
}

function visibleFrame(viewer) {
  return document.visibilityState === 'visible' && viewer.isConnected && viewer.getClientRects().length > 0
}

// Escape normally clears Mol*'s selection. Only intercept it while the host
// has a panel to dismiss, and leave editors and dialogs in the frame alone.
const frameControls = `<style>
  .structure-inline-open,.structure-viewer-host-action { display:none!important }
  .dsh-preview-notice {
    padding:6px 12px; text-align:center; font-size:12px; line-height:1.5;
    background:light-dark(#fff7e5,#392f20); color:light-dark(#845509,#ffd58c)
  }
</style><script>
  {
    let dismiss = false
    window.addEventListener('message', function (event) {
      if (event.source === parent && event.data?.type === 'dsh/dismissible') dismiss = event.data.enabled === true
    })
    window.addEventListener('keydown', function (event) {
      if (!dismiss || event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      if (event.target.closest?.('input,textarea,select,[contenteditable=true],[role=dialog],[role=menu]')) return
      if (document.querySelector('dialog[open],:popover-open')) return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (!event.repeat) parent.postMessage({ method: 'dsh/escape' }, '*')
    }, true)
  }
</script>`

function useViewerStatus(sessionId, viewerId, retry, attachment) {
  const [live, setLive] = useState(null)
  useEffect(() => {
    const abort = new AbortController()
    let timer
    let checking = false
    let disconnectedAt
    let unsavedFrame
    async function check() {
      if (checking || abort.signal.aborted) return
      checking = true
      clearTimeout(timer)
      let interval = 850
      try {
        const frame = attachment.current
        const status = await workbenchApi(sessionId, viewerId, 'status', {}, abort.signal)
        if (abort.signal.aborted) return
        const { state } = status
        const current = !!frame?.incarnation && frame.hostId === status.hostId &&
          frame.incarnation === state.rendererIncarnationId
        if (current && !state.pendingCommands && !state.deliveredCommands) {
          unsavedFrame = !status.temporary && canReloadScene(state) ? undefined : frame
        }
        let preserved = false
        if (frame && attachment.current === frame && status.surfaceState === 'awaiting-surface' && visibleFrame(frame.viewer)) {
          // Give a still-running iframe time to resume on its next command
          // poll. Replaced renderers and restarted hosts need a fresh frame.
          disconnectedAt ??= performance.now()
          if (!current || performance.now() - disconnectedAt >= 4000) {
            if (unsavedFrame !== frame && canReloadScene(state)) {
              attachment.current = null
              retry(status.hostId)
              return
            }
            preserved = !state.pendingCommands && !state.deliveredCommands
          }
        } else disconnectedAt = undefined
        const otherSurface = status.viewerReady && (frame?.incarnation || frame?.waiting) && !current
        setLive({ ...status, otherSurface, preserved, viewerReady: status.viewerReady && current })
        if (status.viewerReady && (current || otherSurface) && (!status.starter || status.starter.phase === 'complete')) interval = 2500
      } catch (error) {
        if (!abort.signal.aborted) setLive({ renderState: 'error', error: error.message })
      } finally {
        checking = false
      }
      if (!abort.signal.aborted) timer = setTimeout(check, interval)
    }
    void check()
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void check()
    }, { signal: abort.signal })
    return () => { abort.abort(); clearTimeout(timer) }
  }, [sessionId, viewerId, retry, attachment])

  return live
}

function FullWorkbench({ frameUrl, sessionId, viewerId, data, layout, title, move, retry, reveal,
  nativePreview, ifVacantHost, collapse, controls, busy: pending, openResource }) {
  const surface = useRef(null)
  const attachment = useRef(null)
  const container = useRef(null)
  const mode = useRef(layout === 'pane' && move ? 'fullscreen' : 'inline')
  const moveRef = useRef(move)
  moveRef.current = move
  const setMode = useRef(null)
  const dismissPanel = useRef(null)
  const syncEscape = React.useCallback(() => {
    const enabled = !!dismissPanel.current || container.current?.hasAttribute('popover')
    surface.current?.querySelector('iframe')?.contentWindow?.postMessage({ type: 'dsh/dismissible', enabled }, '*')
  }, [])
  const registerPanel = React.useCallback(dismiss => {
    dismissPanel.current = dismiss
    syncEscape()
  }, [syncEscape])
  const [fullscreen, setFullscreen] = useState(false)
  const [moveError, setMoveError] = useState(null)
  const [previewMove, setPreviewMove] = useState(null)

  const [failedToLoad, setFailedToLoad] = useState(false)
  const [transferring, setTransferring] = useState(false)
  const live = useViewerStatus(sessionId, viewerId, retry, attachment)
  const busy = pending || transferring
  const temporary = data.args?.exampleId === 'gfp-1ema'
  async function changePlacement(target, confirmed = false) {
    if (busy) return
    setPreviewMove(null)
    setTransferring(true)
    setMoveError(null)
    try {
      const result = await moveRef.current(target, confirmed)
      if (result === 'preview') setPreviewMove(target)
    } catch (err) {
      setMoveError(err.message)
    } finally {
      setTransferring(false)
    }
  }

  useLayoutEffect(() => {
    const scope = new AbortController()
    const token = crypto.randomUUID()
    let hostId
    const shell = container.current
    // WindowProxy survives iframe navigation. A fresh iframe prevents delayed
    // messages from a previous document from acquiring this attachment token.
    const viewer = document.createElement('iframe')
    viewer.title = title || label.title
    viewer.setAttribute('sandbox', 'allow-scripts allow-downloads')
    viewer.allow = 'clipboard-write *'
    viewer.referrerPolicy = 'no-referrer'
    const send = message => viewer.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, '*')
    const notify = (method, params) => send({ method, params })
    const revealCard = () => {
      if (scope.signal.aborted) return
      const row = shell.closest('[data-chat-turn]')
      const chatFrame = row?.closest('[data-chat-flow]')?.parentElement?.parentElement?.parentElement
      const marks = chatFrame?.querySelectorAll('nav button[data-index][aria-label]') ?? []
      const mark = Array.from(marks).find(item => item.ariaLabel?.match(/\d+/)?.[0] === row.dataset.chatTurn)
      // Use the DSH Turn Navigator to release tail-follow before revealing the card itself.
      mark?.click()
      shell.closest('.mv-workbench-card')?.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' })
    }
    const availableDisplayModes = ['inline', 'fullscreen']
    const hostContext = () => ({
      displayMode: mode.current,
      availableDisplayModes,
      theme: getComputedStyle(document.documentElement).colorScheme.includes('dark') ? 'dark' : 'light',
      locale: navigator.language,
      platform: 'web',
    })

    // Resizing the same iframe keeps the WebGL context, camera and selection.
    // The sidebar already uses the engine's expanded layout.
    const defaultMode = layout === 'pane' && moveRef.current ? 'fullscreen' : 'inline'
    let focusBeforeExpand
    setMode.current = expanded => {
      if (expanded === shell.hasAttribute('popover')) return mode.current
      if (expanded) {
        focusBeforeExpand = document.activeElement
        shell.setAttribute('popover', 'manual')
        shell.showPopover?.()
      } else {
        shell.hidePopover?.()
        shell.removeAttribute('popover')
      }
      mode.current = expanded ? 'fullscreen' : defaultMode
      setFullscreen(expanded)
      syncEscape()
      notify('ui/notifications/host-context-changed', { displayMode: mode.current })
      if (!expanded) focusBeforeExpand?.focus({ preventScroll: true })
      return mode.current
    }

    let theme = hostContext().theme
    function updateTheme() {
      const next = hostContext().theme
      if (theme === next) return
      theme = next
      notify('ui/notifications/host-context-changed', { theme })
    }
    const themeObserver = new MutationObserver(updateTheme)
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-mode'] })
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', updateTheme, { signal: scope.signal })

    function markActive() {
      if (document.activeElement !== viewer) return
      void workbenchApi(sessionId, viewerId, 'activate', {}, scope.signal).catch(() => {})
    }

    function escape() {
      if (dismissPanel.current) dismissPanel.current()
      else if (shell.hasAttribute('popover')) setMode.current(false)
      else return false
      return true
    }
    function handleKey(event) {
      if (event.defaultPrevented || event.isComposing) return
      const expanded = shell.hasAttribute('popover')
      if (event.key === 'Escape' && !event.repeat && (expanded || shell.contains(event.target)) && escape()) {
        event.preventDefault()
      }
      if (event.key !== 'Tab' || !expanded) return
      // The top-layer popover keeps the iframe mounted. Keep keyboard
      // navigation within its visible controls as well.
      const items = Array.from(shell.querySelectorAll('button:enabled, textarea:enabled, summary, iframe'))
        .filter(node => node.getClientRects().length)
      const [first] = items
      const last = items.at(-1)
      if (first && (event.shiftKey ? event.target === first : event.target === last)) {
        event.preventDefault()
        const next = event.shiftKey ? last : first
        next.focus()
      }
    }

    async function onMessage(event) {
      if (!viewer.isConnected || event.source !== viewer.contentWindow || event.origin !== 'null') return
      const { id, method, params } = event.data ?? {}
      if (method === 'dsh/escape' && document.activeElement === viewer) {
        escape()
        return
      }
      if (method === 'ui/notifications/initialized') {
        notify('ui/notifications/tool-input', { arguments: data.args })
        notify('ui/notifications/tool-result', data.result)
        return
      }
      if (id === undefined || typeof method !== 'string') return
      try {
        let result
        let nextPlacement
        switch (method) {
          case 'ui/initialize':
            result = {
              protocolVersion: params.protocolVersion,
              hostInfo: { name: 'DeepSeek Harness Molecular Workbench', version: '1.0.0' },
              hostCapabilities: { serverTools: {}, serverResources: {}, logging: {}, openLinks: {} },
              hostContext: hostContext(),
            }
            break
          case 'ui/request-display-mode':
            if (!availableDisplayModes.includes(params.mode)) throw new Error('Unsupported workbench display mode.')
            if (shell.hasAttribute('popover') && params.mode === 'inline') {
              result = { mode: setMode.current(false) }
            } else if (moveRef.current) {
              if (params.mode !== mode.current) nextPlacement = params.mode === 'fullscreen' ? 'sidebar' : 'inline'
              result = { mode: params.mode }
            } else {
              result = { mode: setMode.current(params.mode === 'fullscreen') }
            }
            break
          case 'ui/open-link': {
            const url = new URL(params.url)
            if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Expected a public HTTPS link.')
            window.open(url.href, '_blank', 'noopener,noreferrer')
            result = {}
            break
          }
          case 'tools/call':
          case 'resources/read': {
            const rpc = { token, hostId, method, params }
            let response = await workbenchApi(sessionId, viewerId, 'rpc', rpc, scope.signal)
            if (response.recoveryId && params.name === 'structure.wait_for_viewer_command') {
              if (scope.signal.aborted || attachment.current?.token !== token || !visibleFrame(viewer)) {
                throw new Error('The workbench is no longer visible.')
              }
              response = await workbenchApi(sessionId, viewerId, 'rpc', { ...rpc, recoveryId: response.recoveryId }, scope.signal)
            }
            result = response.result
            if (!scope.signal.aborted && params.name === 'structure.claim_renderer' && !result.isError) {
              const claim = params.arguments?.existingOnly ? result.structuredContent?.claim : result.structuredContent
              if (claim?.rendererIncarnationId) attachment.current = { token, hostId, viewer, incarnation: claim.rendererIncarnationId }
            }
            if (reveal && params.name === 'structure.acknowledge_renderer_hydrated' && result.structuredContent?.ready) {
              const bounds = viewer.getBoundingClientRect()
              if (bounds.bottom <= 0 || bounds.top >= window.innerHeight) requestAnimationFrame(revealCard)
            }
            break
          }
          default:
            throw new Error(`Unsupported DSH workbench request ${method}.`)
        }
        if (!scope.signal.aborted) {
          send({ id, result })
          if (nextPlacement) {
            const target = nextPlacement
            setMoveError(null)
            setTimeout(() => {
              if (scope.signal.aborted) return
              void moveRef.current?.(target).catch(error => {
                if (!scope.signal.aborted) {
                  setMoveError(error.message)
                  notify('ui/notifications/host-context-changed', { displayMode: mode.current })
                }
              })
            }, 120)
          }
        }
      } catch (error) {
        if (!scope.signal.aborted) send({ id, error: { code: -32603, message: error.message } })
      }
    }

    window.addEventListener('message', onMessage, { signal: scope.signal })
    window.addEventListener('keydown', handleKey, { signal: scope.signal })
    window.addEventListener('blur', () => setTimeout(markActive, 0), { signal: scope.signal })
    // Closing a tab can skip React cleanup. A backgrounded tab, on the
    // other hand, still owns a usable renderer and must keep its attachment.
    const detach = () => {
      void request(`${WORKBENCH_ROUTE}/api`, {
        method: 'POST', keepalive: true, body: { action: 'detach-renderer', sessionId, viewerId, token },
      }).catch(() => {})
    }
    window.addEventListener('pagehide', detach, { signal: scope.signal })
    const admission = ifVacantHost ? { token, hostId: ifVacantHost, ifVacant: true } : { token }
    void workbenchApi(sessionId, viewerId, 'attach-renderer', admission, scope.signal).then(async responseData => {
      if (scope.signal.aborted) return
      if (!responseData.ok) {
        // A second tab arrived between the status check and admission.
        // Leave its renderer alone and watch for this slot to become free.
        attachment.current = { token, hostId: responseData.hostId, viewer: shell, waiting: true }
        return
      }
      hostId = responseData.hostId
      attachment.current = { token, hostId, viewer }
      viewer.addEventListener('load', syncEscape, { once: true, signal: scope.signal })
      if (reveal) {
        viewer.addEventListener('load', () => requestAnimationFrame(revealCard), { once: true, signal: scope.signal })
      }
      const response = await fetch(frameUrl, { credentials: 'same-origin', signal: scope.signal })
      if (!response.ok) {
        const result = await response.json()
        throw new Error(result.error ?? `HTTP ${response.status}`)
      }
      const html = await response.text()
      if (!scope.signal.aborted) {
        // The chat, sidebar and file preview share a single set of header actions.
        const preview = temporary
          ? `<meta name="dsh-preview-notice" content="${t('仅预览包内示例，场景改动不会自动保存。', 'Bundled preview. Scene changes will not be saved automatically.')}">`
          : ''
        viewer.srcdoc = html.replace('</head>', preview + frameControls + '</head>')
        surface.current.append(viewer)
      }
    }).catch(error => {
      if (!scope.signal.aborted) {
        setFailedToLoad(true)
        setMoveError(error.message)
        detach()
      }
    })
    return () => {
      notify('ui/resource-teardown', {})
      themeObserver.disconnect()
      scope.abort()
      attachment.current = null
      viewer.remove()
      detach()
      if (shell.hasAttribute('popover')) shell.hidePopover?.()
      setMode.current = null
    }
  }, [frameUrl, sessionId, viewerId, data, reveal, title, ifVacantHost, layout, syncEscape, temporary])

  return <div className={`mv-ui mv-workbench-frame mv-workbench-${layout}${fullscreen ? ' mv-workbench-fullscreen' : ''}`} ref={container}
    role={fullscreen ? 'dialog' : 'group'} aria-modal={fullscreen || undefined} aria-label={displayName(title)}>
    <ViewerHeader title={title} live={live} toggle={collapse && (() => { setPreviewMove(null); collapse() })} controls={controls} sidebar={layout === 'pane'}
      move={move && (() => changePlacement(layout === 'pane' ? 'inline' : 'sidebar'))} busy={busy}
      fullscreen={fullscreen} expand={() => setMode.current?.(!fullscreen)} temporary={temporary} />
    <ConnectionNotice live={live} retry={retry} />
    {previewMove && <ConfirmPreviewMove cancel={() => setPreviewMove(null)} proceed={() => changePlacement(previewMove, true)} />}
    {moveError && <Feedback error onClear={attachment.current && !failedToLoad ? () => setMoveError(null) : null}>
      {moveError}
      {failedToLoad && <button type="button" className="mv-btn" onClick={() => retry()}>{label.retry}</button>}
    </Feedback>}
    <div className="mv-workbench-surface" ref={surface} id={controls}>
      {!live && !failedToLoad && <div className="mv-loading"><Icon name="loader" />{label.loading}</div>}
    </div>
    <WorkbenchTools sessionId={sessionId} viewerId={viewerId} data={data} live={live} nativePreview={nativePreview}
      registerPanel={registerPanel} paused={busy} openResource={openResource} />
  </div>
}

function WorkbenchFrame({ sessionId, id, layout, title, move, reveal, nativePreview, collapse, controls, busy, openResource }) {
  const [retry, setRetry] = useState({})
  const retryMount = React.useCallback(ifVacantHost => setRetry({ ifVacantHost }), [])
  const frameUrl = workbenchResourceUrl('frame', sessionId, id)
  const state = useWorkbenchData(workbenchResourceUrl('setup', sessionId, id), undefined, retry)
  if (!state?.data) return <div className={`mv-ui mv-workbench-frame mv-workbench-${layout}`}>
    <ViewerHeader title={title} toggle={collapse} controls={controls} live={state?.error ? { renderState: 'error' } : null} />
    <div id={controls} className="mv-loading" role={state?.error ? 'alert' : 'status'}>
      {state?.error ? <>{state.error} <button type="button" className="mv-btn" onClick={() => retryMount()}>{label.retry}</button></>
        : <><Icon name="loader" />{label.loading}</>}
    </div>
  </div>
  const name = exampleName(state.data.starterId) || title || state.data.title
  return <FullWorkbench key={id} frameUrl={frameUrl} sessionId={sessionId} viewerId={id} data={state.data} layout={layout}
    title={name} move={move} reveal={reveal} nativePreview={nativePreview} retry={retryMount} ifVacantHost={retry.ifVacantHost}
    collapse={collapse} controls={controls} busy={busy} openResource={openResource} />
}

function sessionCards() {
  let state = { newest: null, records: {}, locations: {} }
  const listeners = new Set()
  const publish = next => {
    state = next
    for (const listener of listeners) listener()
  }
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    opened(snapshot) {
      const time = snapshot.deliveredAt ?? snapshot.openedAt
      if (state.records[snapshot.id]?.time >= time) return
      const current = { id: snapshot.id, time }
      const newest = state.newest?.time > time ? state.newest : current
      const locations = { ...state.locations }
      delete locations[snapshot.id]
      publish({ newest, locations, records: { ...state.records, [snapshot.id]: current } })
    },
    place(id, location) {
      if (state.locations[id] === location) return
      publish({ ...state, locations: { ...state.locations, [id]: location } })
    },
  }
}

const cardsBySession = new Map()
const openedInSidebar = new Map()
const moving = new Map()

function cardsFor(sessionId) {
  if (!cardsBySession.has(sessionId)) cardsBySession.set(sessionId, sessionCards())
  return cardsBySession.get(sessionId)
}

export function sidebarAddress(id) {
  return `dsh-resource://dsh-molecular-workbench/viewer/${id}`
}

export function workbenchNavigation(ctx, sessionId) {
  return {
    openResource: address => ctx.sidebarRight.openResourceIn(sessionId, address),
    openTabs: ctx.sidebarRight.openTabs,
    closeResource: address => {
      const tab = ctx.sidebarRight.openTabs.getSnapshot().find(item => item.sessionId === sessionId && item.contentId === address)
      if (tab) return ctx.sidebarRight.closeIn(sessionId, tab.tabId)
    },
  }
}

function ConfirmPreviewMove({ cancel, proceed }) {
  return <div className="mv-caption mv-connection" role="alert">
    {t('切换位置会重置临时预览。全屏查看可保留选区和视角。', 'Moving resets this temporary preview. Full screen keeps your selection and camera.')}
    <button type="button" className="mv-btn" onClick={cancel}>{t('取消', 'Cancel')}</button>
    <button type="button" className="mv-btn mv-danger" onClick={proceed}>{t('重置并切换', 'Reset and move')}</button>
  </div>
}

// A pick or camera update may still be committing as the user clicks the
// header. Let that operation finish before deciding what is safe to unmount.
// A package-only preview can have null revisions even after a selection.
async function settledScene(sessionId, viewerId, timeout, reopening = false) {
  const deadline = performance.now() + timeout
  for (;;) {
    const { state, surfaceState, starter, temporary, viewerReady } = await workbenchApi(sessionId, viewerId, 'status', {})
    const working = state.pendingCommands || state.deliveredCommands || starter?.phase === 'running'
    if (!working && temporary && viewerReady) return 'preview'
    if (!working && (canReloadScene(state) || (reopening && surfaceState === 'awaiting-surface'))) return 'saved'
    if (performance.now() >= deadline) {
      if (working) throw new Error(t('工作台仍在处理操作，请稍后再试。', 'A command is still running. Try again shortly.'))
      return 'unsaved'
    }
    await new Promise(resolve => setTimeout(resolve, 180))
  }
}

async function transferWorkbench(sessionId, viewerId, target, navigation, { reopening, confirmed } = {}) {
  const key = `${sessionId}/${viewerId}`
  const pending = moving.get(key)
  if (pending) return pending
  const transfer = (async () => {
    const scene = await settledScene(sessionId, viewerId, 4000, reopening)
    if (scene === 'preview' && !confirmed) return 'preview'
    if (scene === 'unsaved') {
      throw new Error(t('场景尚未保存，暂时无法切换位置。', 'Save the scene before moving this viewer.'))
    }
    const { previous } = await workbenchApi(sessionId, viewerId, 'placement', { placement: target })
    const address = sidebarAddress(viewerId)
    try {
      if (target === 'sidebar') await navigation.openResource(address)
      else await navigation.closeResource(address)
    } catch (error) {
      if (previous && previous !== target) {
        await workbenchApi(sessionId, viewerId, 'placement', { placement: previous }).catch(() => {})
      }
      throw error
    }
    cardsFor(sessionId).place(viewerId, target)
  })()
  moving.set(key, transfer)
  try {
    return await transfer
  } finally {
    if (moving.get(key) === transfer) moving.delete(key)
  }
}

export function WorkbenchCard({ snapshot, sessionId, openResource, closeResource, openTabs }) {
  const cards = cardsFor(sessionId)
  const state = useSyncExternalStore(cards.subscribe, cards.getSnapshot)
  const time = snapshot.deliveredAt ?? snapshot.openedAt
  const liveDelivery = useRef(Date.now() - time < 15000).current
  const moved = state.records[snapshot.id]?.time > time
  const location = state.locations[snapshot.id]
  const newest = state.newest?.id === snapshot.id
  const tabs = useSyncExternalStore(openTabs.subscribe, openTabs.getSnapshot)
  const sidebar = tabs.some(tab => tab.sessionId === sessionId && tab.contentId === sidebarAddress(snapshot.id))
  const saved = useWorkbenchData(newest && !moved && !location
    ? workbenchResourceUrl('location', sessionId, snapshot.id) : null)
  const placement = saved?.data?.placement ?? (saved?.error ? snapshot.placement : undefined)
  const visible = !moved && !sidebar && (location ? location === 'inline' : newest && placement === 'inline')
  const bodyId = useId()
  const [error, setError] = useState(null)
  useLayoutEffect(() => { cards.opened(snapshot) }, [cards, snapshot])
  useEffect(() => {
    const key = `${sessionId}/${snapshot.id}`
    if (!openResource || moved || !newest || location || sidebar ||
        placement !== 'sidebar' || openedInSidebar.get(key) === time) return
    openedInSidebar.set(key, time)
    Promise.resolve().then(() => openResource(sidebarAddress(snapshot.id))).catch(err => setError(err.message))
  }, [openResource, sessionId, moved, newest, location, sidebar, snapshot.id, placement, time])
  const [busy, setBusy] = useState(false)
  const [discard, setDiscard] = useState(false)
  const [previewMove, setPreviewMove] = useState(null)
  if (moved) return null
  const collapse = () => {
    setDiscard(false)
    setError(null)
    cards.place(snapshot.id, 'closed')
  }
  async function run(action) {
    if (busy) return
    setBusy(true)
    setError(null)
    setDiscard(false)
    setPreviewMove(null)
    try {
      await action()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }
  const hide = (confirmed = false) => run(async () => {
    const scene = await settledScene(sessionId, snapshot.id, confirmed ? 0 : 1500)
    if (scene === 'saved' || confirmed) collapse()
    else setDiscard(true)
  })
  const move = (target, confirmed) => transferWorkbench(sessionId, snapshot.id, target, { openResource, closeResource },
    { confirmed, reopening: location === 'closed' && !sidebar })
  const open = (target, confirmed = false) => run(async () => {
    if (target === 'sidebar' && sidebar) return openResource(sidebarAddress(snapshot.id))
    if (await move(target, confirmed) === 'preview') setPreviewMove(target)
  })
  const title = exampleName(snapshot.starterId) || snapshot.title
  return <section className="mv-ui mv-workbench-card" aria-label={label.title}>
    {!visible && <ViewerHeader collapsed sidebar={sidebar} title={title} busy={busy} controls={bodyId} toggle={() => open('inline')}
      move={openResource && (() => open('sidebar'))} />}
    {!visible && previewMove && <ConfirmPreviewMove cancel={() => setPreviewMove(null)} proceed={() => open(previewMove, true)} />}
    {error && <Feedback error onClear={() => setError(null)}>{error}</Feedback>}
    {discard && <div role="alert" className="mv-caption mv-connection">
      {t('收起后将丢失尚未保存的改动。', 'Collapsing will discard unsaved changes.')}
      <button type="button" className="mv-btn" onClick={() => setDiscard(false)}>{t('取消', 'Cancel')}</button>
      <button type="button" className="mv-btn mv-danger" onClick={() => hide(true)}>{t('仍然收起', 'Discard and collapse')}</button>
    </div>}
    {visible ? <WorkbenchFrame sessionId={sessionId} id={snapshot.id} title={title} layout="chat" move={openResource && move} openResource={openResource}
      reveal={location === 'inline' || liveDelivery} collapse={() => hide()} controls={bodyId} busy={busy} /> : <div id={bodyId} hidden />}
  </section>
}

function SidebarWorkbench({ sessionId, useTabInfo, openResource, closeResource }) {
  const { tab } = useTabInfo()
  const address = tab.navigation.address
  if (!address.startsWith(sidebarAddress(''))) return null
  const id = address.slice(sidebarAddress('').length)
  return workbenchId(id) && tab.visible
    ? <WorkbenchFrame sessionId={sessionId} id={id} layout="pane" openResource={openResource}
      move={(target, confirmed) => transferWorkbench(sessionId, id, target, { openResource, closeResource }, { confirmed })} />
    : null
}

function NativePreview({ sessionId, resourceAddress, content }) {
  const supported = content.kind === 'renderer'
  const body = JSON.stringify({ action: 'preview', sessionId, address: resourceAddress })
  const state = useWorkbenchData(supported ? `${WORKBENCH_ROUTE}/api` : null, body, content.revision)
  useEffect(() => {
    if (!supported) return
    if (state?.data) content.loaded(state.data.version)
    if (state?.error) content.failed()
  }, [content.loaded, content.failed, state, supported])
  if (!supported) return null
  if (state?.error) return <div className="mv-ui mv-empty" role="alert">
    {state.error} <button type="button" onClick={content.reload}>{label.retry}</button>
  </div>
  if (!state?.data) return <p className="mv-ui mv-empty" role="status">{label.loading}</p>
  const { scene } = state.data
  return <WorkbenchFrame sessionId={sessionId} id={scene.id} title={scene.title} layout="pane" nativePreview />
}

export function registerWorkbenchClient(ctx) {
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: WORKBENCH_TAB, kind: WORKBENCH_TAB, patterns: [`${sidebarAddress('')}*`],
    title: () => label.title,
  }))
  ctx.effect(() => ctx.documentPreviews.register({
    id: WORKBENCH_PREVIEW,
    extensions: STRUCTURE_EXTENSIONS,
    binaryExtensions: BINARY_STRUCTURE_EXTENSIONS,
    title: () => label.title,
    loading: 'renderer',
  }))
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: WORKBENCH_TAB,
    inject: sessionId => ({ sessionId, ...workbenchNavigation(ctx, sessionId) }),
  }, SidebarWorkbench)))
  ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({
    name: 'sidebar.right.tab.document', key: WORKBENCH_PREVIEW,
    inject: sessionId => ({ sessionId }),
  }, NativePreview)))
}
