import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { WorkbenchRenderers } from '../src/workbench-renderers.js'
import { registerWorkbench } from '../src/workbench.js'
import { canReloadScene, WORKBENCH_ROUTE } from '../src/workbench-contract.js'
import { previewAddress } from '../src/viewer-interaction.js'

// These tests use isolated workspaces and need no external logging.
const previousLogging = process.env.ROSALIND_SENTRY_ENABLED
process.env.ROSALIND_SENTRY_ENABLED = '0'
test.after(() => {
  if (previousLogging === undefined) delete process.env.ROSALIND_SENTRY_ENABLED
  else process.env.ROSALIND_SENTRY_ENABLED = previousLogging
})

// Exercise the registered tool, HTTP handlers, and bundled MCP server. The test
// supplies only the DSH services and the renderer side of the command protocol.
async function createHost(t, { localFile = false, mode = 'read-only', workspaceFiles } = {}) {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'molecular-workbench-')))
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
      workspaceFiles,
      sandboxPolicy: { resolve: () => ({ mode }) },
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
  const openIntentId = randomUUID()
  if (localFile) {
    await copyFile(new URL('../vendor/structure-viewer/examples/1EMA.pdb', import.meta.url), join(workspace, '1EMA.pdb'))
  }
  const source = localFile ? { source: '1EMA.pdb' } : { exampleId: 'gfp-1ema' }
  const opened = await execute({ action: 'open', ...source, openIntentId })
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
  function upload(name, contents) {
    const path = WORKBENCH_ROUTE + '/import'
    const params = new URLSearchParams({ sessionId: agent.id, name })
    return routes.get(path)(new Request('http://localhost' + path + '?' + params, {
      method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: contents,
    }))
  }
  const setup = await (await resource('setup')).json()
  const sessionId = setup.result.structuredContent.viewerSessionId
  const presentationToken = setup.result._meta['openai/viewerPresentation'].presentationToken
  const status = async () => (await execute({ action: 'status', viewerId })).data
  async function attach(fields = {}) {
    const token = randomUUID()
    const result = await api('attach-renderer', { token, ...fields })
    assert.ok(result.ok, result.error)
    const rpc = (name, args, fields) => api('rpc', {
      token, hostId: result.hostId, method: 'tools/call', params: { name, arguments: { sessionId, ...args } }, ...fields,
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

  async function checkCommand(surface, renderer, afterRevision = 0) {
    const operation = execute({ action: 'run', viewerId, operation: 'structure.list_structures' })
    const delivery = await surface.rpc('structure.wait_for_viewer_command', {
      renderer, presentationToken, afterRevision, timeoutMs: 5000,
    })
    const command = delivery.result?.structuredContent?.command
    assert.ok(command, JSON.stringify(delivery))
    const completed = await surface.rpc('structure.complete_viewer_command', {
      commandId: command.commandId, renderer, applied: true, message: 'Objects listed.', state: { objects: [] },
    })
    assert.ok(completed.result?.structuredContent?.completed, JSON.stringify(completed))
    assert.equal((await operation).ok, true)
  }

  const owner = createHash('sha256').update(agent.id).digest('hex')
  const directory = join(workspace, 'cache', 'dsh-molecular-workbench', owner, viewerId)
  const engineDirectory = join(directory, 'engine')
  async function expireResource() {
    const file = setup.result._meta['openai/viewerFile'].primaryFile
    await stopHost()
    // Invalidate only the disposable profile's resource binding.
    await rm(join(engineDirectory, file.uri.split('/').at(-1) + '.json'))
    startHost()
  }
  return { execute, viewerId, api, status, attach, mount, presentationToken, startHost, stopHost, checkCommand, owner: agent.id,
    resource, setup, expireResource, openIntentId, workspace, upload, directory, allowWrite: () => { mode = 'workspace-write' } }
}

test('a writable GFP workbench stages one verified file and reuses it without leaking the workspace path', async t => {
  const { workspace, setup, execute, viewerId } = await createHost(t, { mode: 'workspace-write' })
  const base = join(workspace, '.dsh-molecular-sources')
  const directories = await readdir(base)
  assert.equal(directories.length, 1)
  const expected = await readFile(new URL('../vendor/structure-viewer/examples/1EMA.pdb', import.meta.url))
  assert.deepEqual(await readFile(join(base, directories[0], '1EMA.pdb')), expected)
  assert.equal(setup.title, 'Green fluorescent protein (1EMA)')
  assert.equal('path' in setup.args, false)
  assert.equal('exampleId' in setup.args, false)
  const replay = await execute({ action: 'open', exampleId: 'gfp-1ema' })
  assert.equal(replay.data.viewerId, viewerId)
  assert.deepEqual(await readdir(base), directories)
})

test('read-only sessions use the bundled GFP example and reject imports and starter requests', async t => {
  const { workspace, setup, upload, api } = await createHost(t)
  assert.equal(setup.args.exampleId, 'gfp-1ema')
  assert.equal((await api('status')).temporary, true)
  const response = await upload('sample.pdb', 'ATOM  ')
  assert.equal(response.status, 400)
  const result = await response.json()
  assert.match(result.error, /read-only/)
  assert.equal(result.code, 'workspace_read_only')
  assert.equal((await api('launch-example', { exampleId: 'gfp-publication-image' })).code, 'workspace_read_only')
  assert.equal((await api('ask-selection', { selectionId: randomUUID(), question: 'Which residue?' })).code, 'selection_expired')
  assert.ok(!(await readdir(workspace)).includes('.dsh-molecular-sources'))
})

test('upgrading a package-only GFP stages once and keeps the viewer ID and original open intent', async t => {
  const { workspace, setup, resource, stopHost, startHost, execute, openIntentId, viewerId, allowWrite } = await createHost(t)
  await stopHost()
  allowWrite()
  startHost()
  const load = async () => (await resource('setup')).json()
  const [first, second] = await Promise.all([load(), load()])
  assert.equal(first.args.exampleId, undefined)
  assert.ok(!('path' in first.args))
  assert.notEqual(first.result.structuredContent.viewerSessionId, setup.result.structuredContent.viewerSessionId)
  assert.deepEqual(second.args, first.args)
  const replay = await execute({ action: 'open', exampleId: 'gfp-1ema', openIntentId })
  assert.equal(replay.data.viewerId, viewerId)
  await stopHost()
  startHost()
  assert.deepEqual((await load()).args, first.args)
  assert.equal((await readdir(join(workspace, '.dsh-molecular-sources'))).length, 1)
})

test('a legacy saved scene is never replaced when write access becomes available', async t => {
  const { workspace, directory, resource, stopHost, startHost, setup, allowWrite } = await createHost(t)
  await stopHost()
  const checkpoints = join(directory, 'live-project-checkpoints-v1')
  await mkdir(checkpoints, { recursive: true })
  await writeFile(join(checkpoints, 'existing.json'), '{}')
  allowWrite()
  startHost()
  const current = await (await resource('setup')).json()
  assert.deepEqual(current.args, setup.args)
  assert.ok(!(await readdir(workspace)).includes('.dsh-molecular-sources'))
})

test('import failures leave a later valid structure available under a workspace-relative path', async t => {
  const { workspace, upload, owner } = await createHost(t, { mode: 'workspace-write', localFile: true })
  assert.equal((await upload('unsupported.txt', 'ATOMS')).status, 400)
  assert.equal((await upload('empty.pdb', '')).status, 400)
  const bytes = await readFile(join(workspace, '1EMA.pdb'))
  const uploaded = await upload('green test.PDB', bytes)
  assert.equal(uploaded.status, 200)
  const { source, address } = await uploaded.json()
  assert.equal(address, previewAddress(owner, source, workspace))
  assert.match(source.replaceAll('\\', '/'), /^\.dsh-molecular-sources\/source-[A-Za-z0-9]+\/green_test\.PDB$/)
  assert.deepEqual(await readFile(join(workspace, source)), bytes)
  assert.equal((await readdir(join(workspace, '.dsh-molecular-sources'))).length, 1)
})

test('DSH 0.4 authorizes each file preview, shares concurrent opens and refreshes changed files', async t => {
  let version = 'original'
  const scopes = []
  const files = {
    scopeOf(sessionId, signal) {
      const scope = { sessionId, roots: [{ host: { kind: 'local' }, rootDir: workspace }] }
      scopes.push({ scope, signal })
      return scope
    },
    stat(scope, location, signal) {
      const lookup = scopes.find(entry => entry.scope === scope)
      assert.ok(lookup, 'must pass the DSH-provided scope through unchanged')
      assert.equal(lookup.signal, signal)
      assert.equal(scope.sessionId, owner)
      assert.deepEqual(location, { path: join(workspace, source) })
      return { version, absolutePath: location.path }
    },
  }
  const { api, workspace, owner, viewerId, execute, stopHost, startHost } = await createHost(t, {
    localFile: true, workspaceFiles: files,
  })
  const source = '结构 #1% 测试.pdb'
  await copyFile(join(workspace, '1EMA.pdb'), join(workspace, source))
  const preview = () => api('preview', { address: previewAddress(owner, source, workspace) })
  const [first, second] = await Promise.all([preview(), preview()])
  assert.equal(first.error, undefined)
  assert.equal(first.scene.title, source)
  assert.equal(first.scene.placement, 'sidebar')
  assert.equal(first.version, version)
  assert.notEqual(first.scene.id, viewerId)
  assert.deepEqual(second, first)
  assert.equal(scopes.length, 2)
  await stopHost()
  startHost()
  assert.deepEqual(await preview(), first)
  version = 'subsequent'
  await copyFile(new URL('../vendor/structure-viewer/examples/1YCR.pdb', import.meta.url), join(workspace, source))
  const changed = await preview()
  assert.equal(changed.version, version)
  assert.notEqual(changed.scene.id, first.scene.id)
  assert.equal((await execute({ action: 'viewers' })).data.viewers.length, 3)
  files.scopeOf = () => undefined
  assert.match((await preview()).error, /owning DSH conversation/)
})

test('an expired bundled example is reverified once on upgrade without changing the workbench ID', async t => {
  const { viewerId, execute, setup, resource, expireResource, startHost, stopHost, openIntentId } = await createHost(t)
  const primary = result => result._meta['openai/viewerFile'].primaryFile
  await expireResource()
  const readSetup = async () => {
    const response = await resource('setup')
    const data = await response.json()
    assert.equal(response.status, 200, data.error)
    return data
  }
  const [first, second] = await Promise.all([readSetup(), readSetup()])
  assert.equal(primary(first.result).name, '1EMA.pdb')
  assert.notEqual(primary(first.result).uri, primary(setup.result).uri)
  assert.equal(primary(first.result).uri, primary(second.result).uri)
  const replay = await execute({ action: 'open', exampleId: 'gfp-1ema', openIntentId })
  assert.equal(replay.data?.viewerId, viewerId, replay.summary)
  await stopHost()
  startHost()
  assert.equal(primary((await readSetup()).result).uri, primary(first.result).uri)
})

test('a workspace file named 1EMA.pdb never falls back to the bundled example', async t => {
  const { setup, resource, expireResource, api, attach } = await createHost(t, { localFile: true, mode: 'workspace-write' })
  await expireResource()
  const restored = await (await resource('setup')).json()
  assert.deepEqual(restored.result, setup.result)
  const { token, hostId } = await attach()
  const { uri } = restored.result._meta['openai/viewerFile'].primaryFile
  const result = await api('rpc', { token, hostId, method: 'resources/read', params: { uri } })
  assert.match(result.error, /STRUCTURE_VIEWER_CHAT_RESOURCE_UNAVAILABLE/)
})

test('renderer ownership survives retries, overlapping surfaces and host restart', async t => {
  const { execute, viewerId, api, status, attach, mount, presentationToken, startHost, stopHost, checkCommand } = await createHost(t)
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
  await checkCommand(replacement, renderer)

  await stopHost()
  startHost()
  const lost = await replacement.rpc('structure.validate_renderer', { renderer })
  assert.equal(lost.code, 'renderer_host_restarted')
  assert.equal((await status()).viewerReady, false)
  const restarted = await api('status', {})
  assert.notEqual(restarted.hostId, replacement.hostId)
  assert.equal(restarted.surfaceState, 'awaiting-surface')
  assert.equal((await api('attach-renderer', { token: randomUUID(), ifVacant: true, hostId: replacement.hostId })).ok, false)
  const remount = await attach({ ifVacant: true, hostId: restarted.hostId })
  await mount(remount)
  assert.equal((await status()).viewerReady, true)
  await api('detach-renderer', { token: remount.token })
  const commandWithoutSurface = await execute({ action: 'run', viewerId, operation: 'structure.list_structures' })
  assert.equal(commandWithoutSurface.ok, false)
  assert.equal(commandWithoutSurface.data.surfaceState, 'awaiting-surface')
})

test('only a fresh command poll from the current renderer can resume an idle workbench', async t => {
  const { execute, viewerId, api, status, attach, mount, presentationToken, checkCommand } = await createHost(t)
  const original = await attach()
  const originalRenderer = await mount(original)
  const replacement = await attach()
  const renderer = await mount(replacement)
  await checkCommand(replacement, renderer)
  // The iframe can outlive its host-side attachment. Engine observations
  // alone must not make a detached viewer appear to be accepting commands.
  const before = await status()
  await api('detach-renderer', { token: replacement.token })
  const gap = await status()
  assert.equal(gap.viewerReady, false)
  assert.equal(gap.mountState, 'mount-pending')
  assert.equal(gap.renderState, 'pending')
  assert.equal(gap.surfaceState, 'awaiting-surface')
  assert.equal(gap.mounted.status, 'pending')
  assert.equal(gap.mounted.hydrated, false)
  assert.equal(gap.rendered.status, 'pending')
  assert.deepEqual(gap.lastRendererObservation.mounted, before.mounted)
  assert.deepEqual(gap.lastRendererObservation.rendered, before.rendered)
  const pending = await execute({ action: 'wait', viewerId, waitTimeoutMs: 0 })
  assert.equal(pending.data.mounted.status, 'pending')
  assert.equal(pending.data.rendered.status, 'pending')
  assert.equal(pending.data.lastRendererEvent, 'no-attached-surface')
  const blocked = await execute({ operation: 'structure.list_structures', viewerId })
  assert.equal(blocked.data.code, 'viewer_mount_pending')
  assert.equal(blocked.data.pendingCommands, 0)
  const poll = (identity, fields) => replacement.rpc('structure.wait_for_viewer_command', {
    renderer: identity, presentationToken, afterRevision: before.commandRevision, timeoutMs: 0,
  }, fields)
  // Status reads, delayed RPCs, and even the first poll cannot restore a mount.
  assert.equal((await api('status', {})).recoveryId, undefined)
  assert.ok((await replacement.rpc('structure.validate_renderer', { renderer })).error)
  const { recoveryId } = await poll(renderer)
  assert.ok(recoveryId)
  assert.ok((await replacement.rpc('structure.wait_for_viewer_command', {
    sessionId: randomUUID(), renderer, presentationToken, timeoutMs: 0,
  }, { recoveryId })).error)
  assert.ok((await poll(renderer, { recoveryId, hostId: randomUUID() })).error)
  assert.ok((await poll(renderer, { recoveryId, token: randomUUID() })).error)
  assert.ok((await poll(renderer, { recoveryId: randomUUID() })).error)
  assert.ok((await poll(originalRenderer, { recoveryId })).error)
  assert.equal((await status()).viewerReady, false)
  const waiting = execute({ action: 'wait', viewerId, waitTimeoutMs: 2000 })
  assert.equal((await poll(renderer, { recoveryId })).result.structuredContent.command, null)
  assert.equal((await waiting).ok, true)
  const after = await status()
  assert.equal(after.rendererIncarnationId, before.rendererIncarnationId)
  assert.equal(after.lastRendererEvent, 'reattached')
  assert.equal(after.commandRevision, before.commandRevision)
  assert.ok((await poll(renderer, { recoveryId })).error)
  await checkCommand(replacement, renderer, after.commandRevision)
  assert.equal((await status()).commandRevision, before.commandRevision + 1)
  // An auto-remount must never preempt an existing or just-arriving renderer.
  const conditional = { hostId: replacement.hostId, ifVacant: true }
  assert.equal((await api('attach-renderer', { ...conditional, token: randomUUID() })).ok, false)
  await api('detach-renderer', { token: replacement.token })
  const stale = await poll(renderer)
  assert.ok(stale.recoveryId)
  await api('detach-renderer', { token: replacement.token })
  assert.ok((await poll(renderer, { recoveryId: stale.recoveryId })).error)
  const next = await attach(conditional)
  await mount(next)
  assert.equal((await status()).viewerReady, true)
})

test('an unmount, takeover or expired challenge during ownership validation cancels recovery', async t => {
  let time = 0
  t.mock.method(performance, 'now', () => time)
  for (const change of ['detach', 'takeover', 'expired']) {
    const registry = new WorkbenchRenderers()
    const state = { rendererIncarnationId: 'original', mounted: { status: 'mounted', hydrated: true },
      rendered: { status: 'ready' } }
    const gap = registry.lifecycle('viewer', state)
    const ticket = registry.offerRecovery('viewer', 'original', { ...state, ...gap })
    assert.ok(ticket)
    const check = Promise.withResolvers()
    const result = registry.resume('viewer', 'original', ticket, () => check.promise)
    if (change === 'detach') registry.detach('viewer', 'original')
    if (change === 'takeover') registry.attach('viewer', 'replacement')
    if (change === 'expired') time += 11_000
    check.resolve(true)
    assert.equal(await result, false)
    assert.equal(registry.lifecycle('viewer', state).surfaceState, change === 'takeover' ? 'mounting' : 'awaiting-surface')
  }
})

test('automatic reload preserves outstanding commands and scenes without a current checkpoint', () => {
  const state = { sceneApplied: { sceneRevision: 10, synchronizationStatus: 'synced' } }
  assert.equal(canReloadScene({}), true)
  for (const sceneRevision of [null, 9, 10, 11]) {
    state.durablySaved = { sceneRevision }
    assert.equal(canReloadScene(state), sceneRevision >= 10)
  }
  assert.equal(canReloadScene({ ...state, pendingCommands: 1 }), false)
  assert.equal(canReloadScene({ ...state, deliveredCommands: 1 }), false)
})

test('the age of engine observations does not expire a mounted renderer', async () => {
  const registry = new WorkbenchRenderers()
  registry.attach('viewer', 'surface')
  await registry.rpc('viewer', 'surface', 'tools/call', { name: 'structure.claim_renderer' },
    async () => ({ structuredContent: { rendererIncarnationId: 'live' } }))
  for (const observationAgeMs of [0, 30_000, 90_000, 3_600_000]) {
    const live = registry.lifecycle('viewer', {
      rendererIncarnationId: 'live', observationAgeMs,
      mounted: { status: 'mounted', hydrated: true }, rendered: { status: 'ready' },
    })
    assert.equal(live.viewerReady, true)
    assert.equal(live.lastRendererObservation, undefined)
  }
})
