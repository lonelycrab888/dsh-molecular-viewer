import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { gzipSync } from 'node:zlib'

// Exercise the pinned runtime without changing its production exports.
const runtime = new URL('../vendor/structure-viewer/dist/server.mjs', import.meta.url)
const hook = registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context)
    if (url !== runtime.href) return loaded
    const helpers = 'StructureProjectManifestBroker, dshRecoveryRepairError, liveProjectCheckpointFailureResult'
    const source = typeof loaded.source === 'string' ? loaded.source : Buffer.from(loaded.source).toString('utf8')
    return { ...loaded, source: source + '\nexport { ' + helpers + ' };' }
  },
})
const { StructureProjectManifestBroker, dshRecoveryRepairError, liveProjectCheckpointFailureResult } = await import(runtime)
hook.deregister()

const broker = new StructureProjectManifestBroker()
const cif = 'data_AF3-model.1\n_entry.id AF3-model.1\n'
let workspace
before(async () => { workspace = await realpath(await mkdtemp(join(tmpdir(), 'dsh-scene-recovery-'))) })
after(async () => { await rm(workspace, { recursive: true, force: true }) })

async function source(name, data, format = 'cif') {
  const bytes = Buffer.from(data)
  await writeFile(join(workspace, name), bytes)
  return {
    relativePath: name,
    byteLength: bytes.length,
    format,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
}

function resolve(primary, dependencies = []) {
  return broker.resolveManifest(
    { rootPath: workspace, sourceWorkspacePath: primary.relativePath },
    { primary, dependencies },
  )
}

function checkpointFailure(result) {
  assert.equal(result.restorable, false)
  return liveProjectCheckpointFailureResult(dshRecoveryRepairError(result.repairPlan[0])).structuredContent
}

test('plain, commented, and compressed CIFs remain restorable with unchanged digests', async () => {
  const longHeader = '#' + 'x'.repeat(478) + '\n'
  const cases = [
    ['plain.cif', cif],
    ['short.cif', '# comment\n' + cif],
    ['model.cif', longHeader + cif],
    ['windows.mmcif', '\uFEFF  \r\n\t# header\r\n' + cif.toUpperCase(), 'mmcif'],
    ['compressed.cif.gz', gzipSync(longHeader + cif)],
  ]
  for (const [name, content, format] of cases) {
    const primary = await source(name, content, format)
    assert.equal((await resolve(primary)).restorable, true, name)
  }
})

test('checkpoint failures report the affected workspace dependency and its reason', async () => {
  const primary = await source('primary.cif', cif)
  const file = await source('additional.cif', '# comment\n' + cif)
  const dependency = { ...file, id: 'overlay', objectId: 'overlay', kind: 'structure' }
  assert.equal((await resolve(primary, [dependency])).restorable, true)

  await writeFile(join(workspace, file.relativePath), '# changed\n' + cif)
  let failure = checkpointFailure(await resolve(primary, [dependency]))
  assert.equal(failure.reason, 'source_changed')
  assert.deepEqual(failure.repair, { code: 'changed', dependencyId: 'overlay', label: file.relativePath })

  await rm(join(workspace, file.relativePath))
  failure = checkpointFailure(await resolve(primary, [dependency]))
  assert.equal(failure.reason, 'restore_failed')
  assert.equal(failure.repair.code, 'missing')
  assert.match(failure.message, /additional\.cif.*missing/)
})

test('missing or unrecognizable CIF block headers never restore', async () => {
  for (const input of ['', '# data_in_comment\n', 'data_\n_entry.id 1\n', 'plain text\n' + cif, '<html>\n' + cif, '#!ignored\n' + cif, Buffer.from([0x7f, 69, 76, 70]), 'MZ']) {
    const primary = await source('invalid.cif', input)
    const failure = checkpointFailure(await resolve(primary))
    assert.equal(failure.reason, 'restore_failed')
    assert.deepEqual(failure.repair, { code: 'unsupported', dependencyId: 'primary', label: 'invalid.cif' })
    assert.match(failure.message, /invalid\.cif.*unsupported format/)
  }

  const overflow = await source('bounded.cif', '#' + 'x'.repeat(65536) + '\n' + cif)
  assert.match(checkpointFailure(await resolve(overflow)).message, /64 KiB/)
})
