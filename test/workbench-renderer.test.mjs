import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { registerWorkbench } from '../src/workbench.js'
import { WORKBENCH_ROUTE } from '../src/workbench-contract.js'

// Exercise the registered tool, HTTP handlers, and bundled MCP server. The test
// supplies only the DSH services and the renderer side of the command protocol.
test('renderer ownership survives retries, overlapping surfaces and host restart', async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'molecular-workbench-'))
  const originalHome = process.env.DSH_HOME
  process.env.DSH_HOME = workspace
  const agent = { id: randomUUID(), session: {} }
  const signal = new AbortController().signal
  const routes = new Map()
  const cleanup = []
  let tool
  function startHost() {
    registerWorkbench({
      tools: { register(value) { tool = value } },
      workingDirectory: { ensure: () => workspace },
      agents: { get: () => agent },
      effect: cb => cleanup.push(cb()),
      systemPrompt: { section: () => () => {} },
      connection: { fetch: { register(route) {
        routes.set(route.path, route.fetch)
        return () => routes.delete(route.path)
      } } },
    }, new WeakMap())
  }
  async function stopHost() {
    for (const dispose of cleanup.splice(0).reverse()) await dispose()
  }
  t.after(async () => {
    await stopHost()
    if (originalHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = originalHome
    await rm(workspace, { recursive: true, force: true })
  })
  startHost()
  const execute = args => tool.execute(args, { agent, signal })
  const opened = await execute({ action: 'open', exampleId: 'gfp-1ema' })
  assert.ok(opened.ok, opened.summary)
  const { viewerId } = opened.data
  const address = { sessionId: agent.id, viewerId }
  function resource(action) {
    const url = 'http://localhost' + WORKBENCH_ROUTE + '/resource?' + new URLSearchParams({ ...address, action })
    return routes.get(WORKBENCH_ROUTE + '/resource')(new Request(url))
  }
  async function api(action, fields) {
    const path = WORKBENCH_ROUTE + '/api'
    const response = await routes.get(path)(new Request('http://localhost' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...address, ...fields }),
    }))
    return response.json()
  }
  const setup = await (await resource('setup')).json()
  const sessionId = setup.result.structuredContent.viewerSessionId
  const presentationToken = setup.result._meta['openai/viewerPresentation'].presentationToken
  const status = async () => (await execute({ action: 'status', viewerId })).data
  async function attach() {
    const token = randomUUID()
    const result = await api('attach-renderer', { token })
    assert.ok(result.ok, result.error)
    const rpc = (name, args) => api('rpc', {
      token, hostId: result.hostId, method: 'tools/call', params: { name, arguments: { sessionId, ...args } },
    })
    return { token, rpc, hostId: result.hostId }
  }
  async function mount(surface) {
    assert.equal((await resource('frame')).status, 200)
    const restored = await surface.rpc('structure.restore_chat_viewer_session', { presentationToken })
    assert.ok(restored.result && !restored.result.isError, JSON.stringify(restored))
    const mountId = randomUUID()
    const claimed = await surface.rpc('structure.claim_renderer', { presentationToken, mountId })
    const renderer = claimed.result?.structuredContent?.renderer
    assert.ok(renderer, JSON.stringify(claimed))
    assert.equal((await status()).viewerReady, false)
    const checkpoint = await surface.rpc('structure.load_live_project_checkpoint', {
      callerId: mountId, presentationToken, renderer,
    })
    assert.equal(checkpoint.result.structuredContent.reason, 'no_checkpoint')
    const hydrated = await surface.rpc('structure.acknowledge_renderer_hydrated', { renderer, checkpointDigest: null })
    assert.equal(hydrated.result.structuredContent.ready, true)
    assert.equal((await status()).viewerReady, false)
    const ready = await surface.rpc('structure.report_viewer_readiness', {
      renderer, presentationToken, phase: 'render', renderRevision: 1, renderState: 'ready',
    })
    assert.equal(ready.result.structuredContent.accepted, true)
    return renderer
  }

  const original = await attach()
  await mount(original)
  assert.equal((await status()).viewerReady, true)
  assert.ok((await api('attach-renderer', { token: original.token })).ok)
  assert.equal((await status()).viewerReady, true)
  const abandoned = await attach()
  await api('detach-renderer', { token: abandoned.token })
  assert.equal((await status()).viewerReady, true)

  const replacement = await attach()
  const renderer = await mount(replacement)
  await api('detach-renderer', { token: original.token })
  assert.ok((await original.rpc('structure.claim_renderer', { presentationToken, mountId: randomUUID() })).error)
  assert.equal((await execute({ action: 'wait', waitTimeoutMs: 0, viewerId })).ok, true)
  const operation = execute({ action: 'run', viewerId, operation: 'structure.list_structures' })
  const delivery = await replacement.rpc('structure.wait_for_viewer_command', {
    renderer, presentationToken, afterRevision: 0, timeoutMs: 5000,
  })
  const command = delivery.result?.structuredContent?.command
  assert.ok(command, JSON.stringify(delivery))
  const completed = await replacement.rpc('structure.complete_viewer_command', {
    commandId: command.commandId, renderer, applied: true, message: 'Objects listed.', state: { objects: [] },
  })
  assert.ok(completed.result?.structuredContent?.completed, JSON.stringify(completed))
  assert.equal((await operation).ok, true)

  await stopHost()
  startHost()
  const lost = await replacement.rpc('structure.validate_renderer', { renderer })
  assert.equal(lost.code, 'renderer_host_restarted')
  assert.equal((await status()).viewerReady, false)
  const restarted = await api('status', {})
  assert.notEqual(restarted.hostId, replacement.hostId)
  assert.equal(restarted.surfaceState, 'awaiting-surface')
  const remount = await attach()
  await mount(remount)
  assert.equal((await status()).viewerReady, true)
  await api('detach-renderer', { token: remount.token })
  const commandWithoutSurface = await execute({ action: 'run', viewerId, operation: 'structure.list_structures' })
  assert.equal(commandWithoutSurface.ok, false)
  assert.equal(commandWithoutSurface.data.surfaceState, 'awaiting-surface')
})
