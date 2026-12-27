import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

function remoteWorkspace() {
  return Object.assign(new Error('The molecular viewer needs a local DSH workspace. Import a local copy there to preview this structure.'), { code: 'remote_workspace' })
}

function unavailableWorkspace() {
  return Object.assign(new Error('Open the owning DSH conversation and check that its local workspace is still authorized.'), { code: 'workspace_unavailable' })
}

export async function localWorkspaceRoot(workingDirectory, agent, signal) {
  // ensure() returns the local fallback even when the session targets an execution host.
  if (workingDirectory.host?.(agent.session)) throw remoteWorkspace()
  return realpath(await workingDirectory.ensure(agent, signal))
}

export async function sourcePath(root, address) {
  const file = await realpath(resolve(root, address))
  const portion = relative(root, file)
  if (portion === '..' || portion.startsWith('..' + sep) || isAbsolute(portion)) {
    throw Object.assign(new Error('This structure is outside the current DSH workspace. Use Import structures beside the DSH composer, or open its containing directory as a DSH workspace and retry.'), { code: 'outside_workspace' })
  }
  if (!(await stat(file)).isFile()) throw new Error('Choose a regular structure file.')
  return file
}

function sessionPath(sessionId, address) {
  const url = new URL(address)
  const [, scope, owner, ...parts] = url.pathname.split('/')
  if (url.protocol !== 'dsh-resource:' || url.host !== 'file' || url.username || url.password ||
      scope !== 'session' || decodeURIComponent(owner) !== sessionId || !parts.length) {
    throw new Error('This file address does not belong to the current DSH conversation.')
  }
  // Never interpret a remote path as a same-named file on the local machine.
  if (url.searchParams.has('host')) throw remoteWorkspace()
  return parts.map(decodeURIComponent).join('/')
}

export async function resolvePreviewFile(ctx, { sessionId, address }, signal) {
  signal?.throwIfAborted()
  if (!sessionId || typeof sessionId !== 'string' || typeof address !== 'string') {
    throw new Error('Open the file from a DSH conversation.')
  }
  const source = sessionPath(sessionId, address)
  const agent = ctx.agents.get(sessionId)
  if (agent && agent.id !== sessionId) throw unavailableWorkspace()
  const cwd = agent && await localWorkspaceRoot(ctx.workingDirectory, agent, signal)
  const files = ctx.workspaceFiles
  // 0.2.2-rc.5 has no lookup. 0.3 has scopeOf but still takes a string.
  // A failed lookup must never fall back to a self-issued scope.
  const scope = typeof files.scopeOf === 'function'
    ? await files.scopeOf(sessionId, signal)
    : cwd && { sessionId, workspaceRoot: cwd }
  if (scope?.sessionId !== sessionId) throw unavailableWorkspace()

  const hasRoots = Array.isArray(scope.roots)
  if (!hasRoots && scope.roots !== undefined) throw unavailableWorkspace()
  const roots = hasRoots
    ? scope.roots.filter(binding => binding?.host?.kind === 'local').map(binding => binding.rootDir)
    : [scope.workspaceRoot]
  if (hasRoots && !roots.length && scope.roots.some(binding => binding?.host?.kind === 'exec-host')) throw remoteWorkspace()

  // A stored session has no live cwd. Only a single local binding is unambiguous.
  if (!cwd && roots.length !== 1) throw unavailableWorkspace()
  const local = roots.filter(dir => typeof dir === 'string' && isAbsolute(dir))
  const authorized = await Promise.all(local.map(dir => dir === cwd ? dir : realpath(dir)))
  const root = cwd ? authorized.find(dir => dir === cwd) : authorized[0]
  if (!root) throw unavailableWorkspace()
  signal?.throwIfAborted()
  const path = await sourcePath(root, source)
  const { version } = await files.stat(scope, hasRoots ? { path } : path, signal)
  signal?.throwIfAborted()
  if (typeof version !== 'string') throw new Error('DSH did not return a file version. Refresh the file preview.')
  return { root, path, version }
}
