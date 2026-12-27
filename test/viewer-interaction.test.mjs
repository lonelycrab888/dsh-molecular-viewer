import assert from 'node:assert/strict'
import test from 'node:test'
import { MAX_STRUCTURE_BYTES, STRUCTURE_EXTENSIONS, WORKBENCH_ROUTE, WORKBENCH_URL, workbenchResourceUrl } from '../src/workbench-contract.js'
import { starterHighlights } from '../src/starter-examples.js'
import { pickResidue, previewAddress, residueName, selectionLabel, validateStructureFile } from '../src/viewer-interaction.js'

const ser = { id: 's2', objectId: 'primary', compId: 'SER', chain: 'A', residueNumber: 2 }
const gly = { id: 'g4', objectId: 'primary', compId: 'GLY', chain: 'A', residueNumber: 4 }

test('starter highlights use structured values and omit raw tables, transforms and unfinished renders', () => {
  const metrics = starterHighlights([
    { tool: 'structure.analyze', data: { kind: 'contacts', resultCount: 0, rows: [] } },
    { tool: 'structure.analyze', data: { kind: 'buried_area', rows: [{ interfaceAreaSquareAngstrom: 3, totalSasaLossSquareAngstrom: 6 }] } },
    { tool: 'structure.align_structures', data: { alignedCount: 2, rmsd: 0, matrix: [1], tmScoreMobile: 0.7, tmScoreReference: 0.6 } },
    { tool: 'structure.render_image', data: { status: 'failed', mediaType: 'image/png', artifactPath: 'missing.png' } },
  ])
  assert.deepEqual(metrics, { contacts: 0, interfaceArea: 3, alignedCount: 2, rmsd: 0, tmScoreMobile: 0.7, tmScoreReference: 0.6 })
  assert.deepEqual(starterHighlights([{ tool: 'structure.analyze', summary: 'Result text only' }]), {})
  assert.deepEqual(starterHighlights([{ tool: 'structure.render_image',
    data: { status: 'completed', mediaType: 'image/png', artifactPath: 'results/gfp.png' } }]), { image: 'results/gfp.png' })
})

test('import validation matches the shared extensions and inclusive file size limit', () => {
  for (const ext of STRUCTURE_EXTENSIONS) {
    const file = { name: 'sample.' + ext.toUpperCase(), size: MAX_STRUCTURE_BYTES }
    assert.equal(validateStructureFile(file), null, file.name)
    assert.equal(validateStructureFile({ ...file, size: MAX_STRUCTURE_BYTES + 1 }), 'large')
    assert.equal(validateStructureFile({ ...file, size: 0 }), 'empty')
  }
  for (const name of ['sample.mmCIF.exe', 'pdb', 'xyz.gzip', 'bad.gz', 'sample.pdb.zip']) {
    assert.equal(validateStructureFile({ name, size: 1 }), 'unsupported')
  }
})

test('file preview addresses encode each Windows or POSIX path segment exactly once', () => {
  const uri = 'dsh-resource://file/session/a%20b/.dsh-molecular-sources/test%231%25/%E7%BB%93%E6%9E%84%20A.pdb'
  const path = '.dsh-molecular-sources/test#1%/结构 A.pdb'
  assert.equal(previewAddress('a b', path), uri)
  assert.equal(previewAddress('a b', path.replaceAll('/', '\\')), uri)
  for (const invalid of ['.', './a', '../a', '/tmp/a', 'x/../a', 'x//a', 'C:\\folder\\a', '\\\\share\\a', 'file://x/a']) {
    assert.throws(() => previewAddress('id', invalid), /Invalid workspace path/)
  }
})

test('host-generated file resources use absolute DSH paths while copied sources stay relative', () => {
  const prefix = 'dsh-resource://file/session/a:b/'
  assert.equal(previewAddress('a:b', '结构 #1%.pdb', '/data/test? c/'),
    prefix + '/data/test%3F%20c/%E7%BB%93%E6%9E%84%20%231%25.pdb')
  assert.equal(previewAddress('a:b', 'dir\\A.pdb', 'D:\\models\\'), prefix + 'D:/models/dir/A.pdb')
  assert.equal(previewAddress('a:b', 'dir/A.pdb', '\\\\server\\share'), prefix + '//server/share/dir/A.pdb')
  assert.equal(previewAddress('a:b', 'gfp.png', '/'), prefix + '/gfp.png')
  assert.throws(() => previewAddress('a:b', '../test.pdb', '/data'), /Invalid workspace path/)
})

test('workbench requests keep a Web deployment prefix and resolve from Desktop', () => {
  for (const base of ['https://example.org/dsh/', 'https://example.org/', 'dsh-app://app/']) {
    const resource = new URL(workbenchResourceUrl('frame', 's#1', 'id'), base)
    assert.equal(resource.href, base + WORKBENCH_ROUTE.slice(1) + '/resource?action=frame&sessionId=s%231&viewerId=id')
    assert.equal(new URL(WORKBENCH_URL + '/api', base).href, base + WORKBENCH_ROUTE.slice(1) + '/api')
  }
})

test('the active residue is the first endpoint and a repeat or clear cannot complete the pair', () => {
  const start = pickResidue({}, ser)
  assert.equal(start.first, ser)
  assert.equal(pickResidue(start, { ...ser }), start)
  const cleared = pickResidue(start, null)
  assert.equal(cleared.first, ser)
  const same = pickResidue(cleared, ser)
  assert.equal(same.second, undefined)
  const complete = pickResidue(same, gly)
  assert.equal(complete.second, gly)
  assert.equal(pickResidue(complete, ser), complete)
})

test('a different structure is flagged without losing the first endpoint', () => {
  const wrong = { ...gly, id: 'other-g', objectId: 'other' }
  const mismatch = pickResidue(pickResidue({}, ser), wrong)
  assert.equal(mismatch.mismatch, true)
  assert.equal(mismatch.first, ser)
  assert.equal(mismatch.second, undefined)
  const pair = pickResidue(mismatch, gly)
  assert.equal(pair.first, ser)
  assert.equal(pair.second, gly)
  assert.ok(!pair.mismatch)
})

test('start over ignores only the previous endpoint, including when the next pick is immediate', () => {
  const reset = { lastId: ser.id }
  assert.equal(pickResidue(reset, ser), reset)
  assert.equal(pickResidue(reset, gly).first, gly)
  assert.equal(pickResidue(pickResidue(reset, null), ser).first, ser)
})

test('displayed endpoints preserve author numbering, insertion codes and atom identity', () => {
  assert.equal(residueName(ser), 'SER A:2')
  assert.equal(residueName({ ...gly, insertionCode: 'B', authSeqId: 0 }, 'CA'), 'GLY A:0B CA')
  assert.equal(residueName({ ...gly, chain: '' }, 'N'), 'GLY 4 N')
})

test('a compact label requires an unambiguous residue predicate and leaves complex selections intact', () => {
  const residue = { kind: 'residue', chain: 'A', residue: 2, objectId: 'primary', instanceId: 'ASM-1' }
  const comp = { kind: 'property', property: 'compId', value: 'SER', operator: 'eq' }
  const expression = { kind: 'allOf', expressions: [residue, comp] }
  assert.equal(selectionLabel(expression), 'SER A:2 · primary · ASM-1')
  assert.equal(selectionLabel({ ...expression, kind: 'anyOf' }), undefined)
  assert.equal(selectionLabel({ kind: 'allOf', expressions: [residue, comp, residue] }), undefined)
  assert.equal(selectionLabel({ kind: 'atom_ids', atomIds: ['1'] }), undefined)
  assert.equal(selectionLabel(), undefined)
})
