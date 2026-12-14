import { randomUUID } from 'node:crypto'

const RECOVERY_CHALLENGE_MS = 10_000

// Each DSH surface has its own token. Only the engine's successful claim identifies
// which surface owns the live Mol* renderer, including during inline/sidebar moves.
export class WorkbenchRenderers {
  #viewers = new Map()
  #recoveries = new Map()

  hasSurface(id) {
    return this.#viewers.has(id)
  }

  attach(id, token, ifVacant = false) {
    let viewer = this.#viewers.get(id)
    if (ifVacant && viewer) return false
    this.#recoveries.delete(id)
    if (!viewer) {
      viewer = { mounts: new Map(), claiming: Promise.resolve() }
      this.#viewers.set(id, viewer)
    }
    if (!viewer.mounts.has(token)) {
      // Match the engine's maximum number of renderer mounts per session.
      if (viewer.mounts.size >= 1024) throw new Error('Too many attached molecular viewer surfaces.')
      viewer.mounts.set(token, { lastEvent: 'attached' })
    }
    return true
  }

  detach(id, token) {
    if (this.#recoveries.get(id)?.token === token) this.#recoveries.delete(id)
    const viewer = this.#viewers.get(id)
    if (!viewer?.mounts.delete(token)) return
    if (viewer.mounts.size === 0) this.#viewers.delete(id)
  }

  // A live frame must answer a new challenge after attachment loss. Never
  // resurrect a surface from a late RPC, a cached engine status or a timer.
  offerRecovery(id, token, state) {
    const last = state.lastRendererObservation
    if (this.hasSurface(id) || !state.rendererIncarnationId || last?.mounted?.status !== 'mounted' ||
        !last.mounted.hydrated || last.rendered?.status !== 'ready') return
    const recovery = {
      token, id: randomUUID(), incarnation: state.rendererIncarnationId, expires: performance.now() + RECOVERY_CHALLENGE_MS,
    }
    this.#recoveries.set(id, recovery)
    return recovery.id
  }

  async resume(id, token, recoveryId, validate) {
    const recovery = this.#recoveries.get(id)
    if (!recovery || recovery.id !== recoveryId || recovery.token !== token ||
        performance.now() >= recovery.expires) return false
    if (!await validate()) return false
    // An unmount or a newer attachment may have won while the engine was
    // checking its durable renderer identity. Do not claim a new generation.
    if (this.#recoveries.get(id) !== recovery || performance.now() >= recovery.expires ||
        !this.attach(id, token, true)) return false
    const mount = this.#viewers.get(id).mounts.get(token)
    mount.incarnation = recovery.incarnation
    mount.lastEvent = 'reattached'
    return true
  }

  async rpc(id, token, method, params, invoke) {
    const viewer = this.#viewers.get(id)
    const mount = viewer?.mounts.get(token)
    if (!mount) throw new Error('This molecular viewer surface is no longer attached.')
    const name = method === 'tools/call' ? params.name : undefined
    if (name === 'structure.claim_renderer') {
      // Admission in the engine can wait on disk. Do not let a queued request
      // from a replaced surface take ownership after the newer claim completes.
      const task = viewer.claiming.then(async () => {
        if (viewer.mounts.get(token) !== mount) throw new Error('This molecular viewer surface was replaced.')
        const result = await invoke()
        const data = result.structuredContent
        const claim = params.arguments?.existingOnly ? data?.claim : data
        if (!result.isError && claim?.rendererIncarnationId && viewer.mounts.get(token) === mount) {
          mount.incarnation = claim.rendererIncarnationId
          mount.lastEvent = 'claimed'
          for (const older of viewer.mounts.keys()) {
            if (older === token) break
            viewer.mounts.delete(older)
          }
        }
        return result
      })
      viewer.claiming = task.then(() => {}, () => {})
      return task
    }

    const result = await invoke()
    if (viewer.mounts.get(token) !== mount) return result
    const data = result.structuredContent
    if (name === 'structure.load_live_project_checkpoint' || name === 'structure.resolve_live_project_checkpoint') {
      if (data?.available === false && data.reason !== 'no_checkpoint') {
        mount.recoveryFailure = { reason: data.reason, message: data.message, ...(data.repair && { repair: data.repair }) }
        mount.lastEvent = 'recovery-failed'
      } else if (data?.available === true || data?.reason === 'no_checkpoint') {
        delete mount.recoveryFailure
      }
    } else if (name === 'structure.acknowledge_renderer_hydrated' && data?.ready) {
      delete mount.recoveryFailure
      mount.lastEvent = 'hydrated'
    } else if (name === 'structure.report_viewer_readiness' && data?.accepted) {
      mount.lastEvent = data.renderState === 'ready' ? 'rendered' : 'render-failed'
    }
    return result
  }

  lifecycle(id, state) {
    const mounts = this.#viewers.get(id)?.mounts
    const attached = Boolean(mounts?.size)
    let current
    let newest
    for (const mount of mounts?.values() ?? []) {
      newest = mount
      if (mount.incarnation && mount.incarnation === state?.rendererIncarnationId) current = mount
    }
    const surface = current ?? newest
    const recoveryFailure = surface?.recoveryFailure
    const mounted = !!current && state.mounted?.status === 'mounted' && state.mounted.hydrated === true
    const renderState = recoveryFailure || surface?.lastEvent === 'render-failed' ? 'error'
      : current ? state.rendered?.status ?? 'pending' : 'pending'
    const viewerReady = mounted && renderState === 'ready'
    const surfaceState = viewerReady ? 'ready' : renderState === 'error' ? 'render-failed'
      : mounted ? 'rendering' : attached ? 'mounting' : 'awaiting-surface'
    return {
      viewerReady, mountState: mounted ? 'mounted' : 'mount-pending', renderState, surfaceState,
      // Keep the last engine observation for diagnostics, separate from the
      // live surface. Its render revision does not prove that a frame exists.
      ...(!current && state?.rendererIncarnationId && {
        lastRendererObservation: { mounted: state.mounted, rendered: state.rendered },
        mounted: { status: 'pending', hydrated: false, observedAtMs: null },
        rendered: { status: 'pending', renderRevision: null, observedAtMs: null },
      }),
      lastRendererEvent: surface?.lastEvent ?? 'no-attached-surface',
      ...(recoveryFailure && { recoveryFailure }),
    }
  }
}
