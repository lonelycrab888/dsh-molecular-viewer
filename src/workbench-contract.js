export const PLUGIN_ID = 'dsh-molecular-viewer'
export const WORKBENCH_TOOL = 'molecular_workbench'
export const WORKBENCH_ROUTE = '/api/dsh-molecular-viewer/workbench'
// The DSH host registers an absolute route. Browser requests use the document
// base so Web deployments under a path prefix reach that same route.
export const WORKBENCH_URL = WORKBENCH_ROUTE.slice(1)
export const WORKBENCH_TAB = 'dsh-molecular-workbench'
export const WORKBENCH_PREVIEW = 'dsh-molecular-viewer/molstar'
export const MAX_STRUCTURE_BYTES = 40 * 1024 * 1024

export const STRUCTURE_EXTENSIONS = [
  'pdb', 'cif', 'mmcif', 'mol', 'sdf', 'mol2', 'pqr', 'pdbqt', 'gro', 'xyz',
  'pdb.gz', 'cif.gz', 'mmcif.gz', 'pdb.bgz', 'cif.bgz', 'mmcif.bgz', 'pdb.bgzf', 'cif.bgzf', 'mmcif.bgzf',
]

export const BINARY_STRUCTURE_EXTENSIONS = STRUCTURE_EXTENSIONS.filter(extension => extension.includes('.'))

export function workbenchId(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)
}

// A synchronized scene can still exist only in the running frame. The same
// durability rule applies to automatic reloads and explicit sidebar moves.
export function canReloadScene(state) {
  const applied = state.sceneApplied?.sceneRevision
  const saved = state.durablySaved?.sceneRevision
  return !state.pendingCommands && !state.deliveredCommands &&
    (applied == null || (saved != null && saved >= applied))
}

export function workbenchResourceUrl(action, sessionId, viewerId) {
  const query = new URLSearchParams({ action, sessionId, viewerId })
  return `${WORKBENCH_URL}/resource?${query}`
}
