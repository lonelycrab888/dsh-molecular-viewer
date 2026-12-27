import { MAX_STRUCTURE_BYTES, STRUCTURE_EXTENSIONS } from './workbench-contract.js'

export function validateStructureFile(file) {
  if (!STRUCTURE_EXTENSIONS.some(ext => file.name.toLowerCase().endsWith('.' + ext))) return 'unsupported'
  if (!file.size) return 'empty'
  if (file.size > MAX_STRUCTURE_BYTES) return 'large'
  return null
}

// DSH 0.4 file resources retain the leading slash of an absolute POSIX path
// after the session ID. Only the host supplies a trusted workspace root.
export function previewAddress(sessionId, source, root) {
  const parts = source.split(/[\\/]/)
  if (parts.some(part => !part || part === '.' || part === '..' || /[:\0]/.test(part))) {
    throw new Error('Invalid workspace path.')
  }
  if (root) parts.unshift(...root.replace(/[\\/]+$/, '').split(/[\\/]/))
  const encode = part => encodeURIComponent(part).replaceAll('%3A', ':')
  return `dsh-resource://file/session/${encode(sessionId)}/${parts.map(encode).join('/')}`
}

// A selected residue may already exist before the tool opens. Repeating a
// poll, clearing the selection or clicking the first endpoint cannot finish it.
export function pickResidue(state, residue) {
  if (!residue) return state.lastId == null ? state : { ...state, lastId: null, mismatch: false }
  if (state.lastId === residue.id || state.second) return state
  if (!state.first) return { first: residue, lastId: residue.id }
  const mismatch = state.first.objectId !== residue.objectId
  if (mismatch || state.first.id === residue.id) return { ...state, mismatch, lastId: residue.id }
  return { first: state.first, second: residue, lastId: residue.id }
}

export function residueName(residue, atom) {
  const number = residue.authSeqId ?? residue.residueNumber
  return `${residue.compId} ${residue.chain ? residue.chain + ':' : ''}${number}${residue.insertionCode ?? ''}${atom ? ' ' + atom : ''}`
}

// A sequence click is an intersection of a residue with identity predicates.
// For arbitrary expressions keep the engine's description, including unions.
export function selectionLabel(expression) {
  if (expression?.kind !== 'allOf' || !Array.isArray(expression.expressions)) return
  const terms = expression.expressions
  const residues = terms.filter(item => item.kind === 'residue')
  if (residues.length !== 1) return
  const [residue] = residues
  const comp = terms.find(item => item.kind === 'property' && item.property === 'compId' && item.operator === 'eq')
  if (!comp?.value || residue.residue == null) return
  const name = residueName({ ...residue, residueNumber: residue.residue, compId: comp.value })
  return [name, residue.objectId, residue.instanceId].filter(Boolean).join(' · ')
}
