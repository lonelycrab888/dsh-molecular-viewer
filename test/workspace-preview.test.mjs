import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { previewAddress } from '../src/viewer-interaction.js'
import { resolvePreviewFile } from '../src/workspace-preview.js'

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'molecular-preview-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = 'sample #%.pdb'
  const path = join(root, source)
  await writeFile(path, 'HEADER    SAMPLE\n')
  const sessionId = 'session:1'
  const signal = new AbortController().signal
  const scope = { sessionId, roots: [{ host: { kind: 'local' }, rootDir: root }] }
  const ctx = {
    agents: { get: () => ({ id: sessionId, session: {} }) },
    workingDirectory: { ensure: () => root },
    workspaceFiles: { scopeOf: () => scope, stat: () => assert.fail('unexpected stat') },
  }
  const address = previewAddress(sessionId, source, root)
  const resolve = (url = address) => resolvePreviewFile(ctx, { address: url, sessionId }, signal)
  return { root, source, path, sessionId, ctx, scope, signal, address, resolve }
}

test('0.2.2 fallback and 0.3 lookup pass a canonical path string, including old relative tabs', async t => {
  const { ctx, root, sessionId, source, path, resolve, signal } = await fixture(t)
  const expected = { sessionId, workspaceRoot: root }
  ctx.workspaceFiles = {
    stat(scope, file, supplied) {
      assert.deepEqual(scope, expected)
      assert.equal(file, path)
      assert.equal(supplied, signal)
      return { version: 'old' }
    },
  }
  assert.equal((await resolve(previewAddress(sessionId, source))).version, 'old')
  ctx.workspaceFiles.scopeOf = () => expected
  assert.equal((await resolve()).version, 'old')
})

test('an authorized stored session can preview without activating an agent', async t => {
  const { ctx, path, scope, root, resolve } = await fixture(t)
  ctx.agents.get = () => undefined
  ctx.workspaceFiles.stat = (received, location) => {
    assert.equal(received, scope)
    assert.deepEqual(location, { path })
    return { version: 'stored' }
  }
  assert.deepEqual(await resolve(), { root, path, version: 'stored' })
})

test('only the active local workspace is used when a scope has multiple bindings', async t => {
  const { ctx, scope, root, path, resolve } = await fixture(t)
  scope.roots.unshift({ host: { kind: 'exec-host', id: 'remote' }, rootDir: root },
    { host: { kind: 'local' }, rootDir: dirname(root) })
  ctx.workspaceFiles.stat = (received, location) => {
    assert.equal(received, scope)
    assert.deepEqual(location, { path })
    return { version: 'local' }
  }
  assert.deepEqual(await resolve(), { root, path, version: 'local' })
  ctx.agents.get = () => undefined
  await assert.rejects(resolve(), { code: 'workspace_unavailable' })
})

test('cancelled lookups and missing file versions cannot reuse a stale preview', async t => {
  const { ctx, sessionId, address, resolve } = await fixture(t)
  ctx.workspaceFiles.stat = () => ({})
  await assert.rejects(resolve(), /file version/)
  const abort = new AbortController()
  ctx.workspaceFiles.stat = () => {
    abort.abort()
    return { version: 'cancelled' }
  }
  await assert.rejects(resolvePreviewFile(ctx, { sessionId, address }, abort.signal), { name: 'AbortError' })
  ctx.workspaceFiles.scopeOf = () => assert.fail('aborted before scope lookup')
  await assert.rejects(resolvePreviewFile(ctx, { sessionId, address }, abort.signal), { name: 'AbortError' })
})

test('a denied or expired scope is never retried as a legacy local read', async t => {
  const { ctx, root, scope, sessionId, resolve } = await fixture(t)
  for (const denied of [undefined, { ...scope, sessionId: 'other' }, { sessionId, roots: [] },
    { sessionId, roots: null, workspaceRoot: root },
    { sessionId, roots: [{ host: { kind: 'local' }, rootDir: dirname(root) }] }]) {
    ctx.workspaceFiles.scopeOf = () => denied
    await assert.rejects(resolve(), /conversation|authorized/)
  }
  ctx.workspaceFiles.scopeOf = () => { throw new Error('scope denied') }
  await assert.rejects(resolve(), /scope denied/)
  ctx.workspaceFiles.scopeOf = () => scope
  let calls = 0
  ctx.workspaceFiles.stat = () => { calls++; throw new Error('stat denied') }
  await assert.rejects(resolve(), /stat denied/)
  assert.equal(calls, 1)
  ctx.agents.get = () => ({ id: 'other' })
  delete ctx.workspaceFiles.scopeOf
  await assert.rejects(resolve(), { code: 'workspace_unavailable' })
  assert.equal(calls, 1)
})

test('remote addresses and execution hosts never select a same-named local file', async t => {
  const { ctx, address, sessionId, root, resolve } = await fixture(t)
  await assert.rejects(resolve(address + '?host=remote'), { code: 'remote_workspace' })
  ctx.workspaceFiles.scopeOf = () => ({ sessionId, roots: [{ host: { kind: 'exec-host', id: 'remote' }, rootDir: root }] })
  await assert.rejects(resolve(), { code: 'remote_workspace' })
  ctx.workingDirectory.host = () => ({ id: 'remote', cwd: root })
  ctx.workingDirectory.ensure = () => assert.fail('no local fallback')
  await assert.rejects(resolve(), { code: 'remote_workspace' })
})

test('preview rejects an unrelated session, unsupported URI and files outside the real root', async t => {
  const { root, sessionId, address, resolve } = await fixture(t)
  await assert.rejects(resolve(address.replace('session:1', 'another')), /does not belong/)
  await assert.rejects(resolve('file:///tmp/structure.pdb'), /does not belong/)
  await assert.rejects(resolve(previewAddress(sessionId, 'package.json', import.meta.dirname + '/..')), { code: 'outside_workspace' })
  const link = join(root, 'external')
  await symlink(dirname(import.meta.dirname), link, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(resolve(previewAddress(sessionId, 'external/package.json', root)), { code: 'outside_workspace' })
})
