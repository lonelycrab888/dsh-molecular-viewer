import { readFile, writeFile } from 'node:fs/promises'
import { gunzipSync, gzipSync } from 'node:zlib'

const runtime = new URL('../vendor/structure-viewer/dist/', import.meta.url)
const producer = 'DSH Molecular Viewer'
const upstream = 'OpenAI Codex Molecular Structure Viewer 0.1.96'

function replaceOnce(source, before, after) {
  if (source.includes(after)) return source
  if (source.split(before).length !== 2) {
    throw new Error(`Expected one Molecular Structure Viewer 0.1.96 patch anchor: ${before.slice(0, 110)}`)
  }
  return source.replace(before, () => after)
}

const serverPath = new URL('server.mjs', runtime)
const originalServer = await readFile(serverPath, 'utf8')
let server = originalServer
// A DSH process can host many files at once. The upstream logger installs a
// process-wide exit hook, so initialize it once, independently of viewer state.
server = replaceOnce(server, 'function createStructureViewerServer({',
  'let dshRuntimeLogger;\nfunction createStructureViewerServer({')
server = replaceOnce(server, '  const logger = new SentryServerLogger(',
  '  const logger = dshRuntimeLogger ??= new SentryServerLogger(')
const showSchema = `external_exports3.object({
    kind: external_exports3.literal("show"),
    representation: structureRenderRepresentationSchema,
    target: structureSelectionExprSchema
  }).strict()`
server = replaceOnce(
  server,
  `var molecularAgentActionSchema = /* @__PURE__ */ external_exports3.discriminatedUnion("kind", [`,
  `var dshMolecularShowActionSchema = ${showSchema};
var molecularAgentActionSchema = /* @__PURE__ */ external_exports3.discriminatedUnion("kind", [`,
)
server = replaceOnce(server, `  ${showSchema},`, '  dshMolecularShowActionSchema,')
server = replaceOnce(
  server,
  `  action: molecularAgentActionSchema,
  expectedRevision: external_exports3.number().int().nonnegative(),
  sessionId: structureGetStateToolInputSchema.shape.sessionId`,
  `  action: external_exports3.union([
    molecularAgentActionSchema,
    external_exports3.array(dshMolecularShowActionSchema).min(1).max(32)
  ]),
  expectedRevision: external_exports3.number().int().nonnegative().optional(),
  sessionId: structureGetStateToolInputSchema.shape.sessionId`,
)
server = replaceOnce(
  server,
  'function compileMolecularAgentAction(action, scene, expectedRevision2 = scene.revision) {',
  `function compileDshShowBatch(actions, scene, expectedRevision) {
  if (expectedRevision !== scene.revision) {
    throw new Error(\`Scene revision \${expectedRevision} is stale; current revision is \${scene.revision}.\`);
  }
  const availableLayers = new Map(scene.layers.map(layer => [layer.id, layer]));
  const changedLayers = new Map();
  for (const action of actions) {
    const layer = createStructureSelectionLayer(
      { ...scene, layers: [...availableLayers.values()] },
      action.target,
      action.representation
    );
    availableLayers.set(layer.id, layer);
    changedLayers.set(layer.id, layer);
  }
  return applySceneMutation(expectedRevision, {
    atomic: true,
    layers: [...changedLayers.values()]
  });
}
function compileMolecularAgentAction(action, scene, expectedRevision2 = scene.revision) {`,
)
server = replaceOnce(
  server,
  'untyped commands are never accepted.",\n      inputSchema: structureMolecularActionToolDiscoverySchema.shape,',
  'untyped commands are never accepted. In DSH, action may also be an array of 1 to 32 show actions, applied atomically. Omit expectedRevision to use the current live revision.",\n      inputSchema: structureMolecularActionToolDiscoverySchema.shape,',
)
server = replaceOnce(
  server,
  `      const command = compileMolecularAgentAction(
        action,
        scene,
        expectedRevision2
      );`,
  `      const revision = expectedRevision2 ?? scene.revision;
      const command = Array.isArray(action)
        ? compileDshShowBatch(action, scene, revision)
        : compileMolecularAgentAction(action, scene, revision);`,
)
const attribution = `  const attributed = {
    ...provenance2,
    generatedBy: ${JSON.stringify(producer)},
    upstreamRuntime: ${JSON.stringify(upstream)}
  };
  return plan == null || publisher == null ? attributed : { ...attributed, workspacePublication: publisher.provenance(plan) };`
for (const [name, assertOptions] of [
  ['workspaceProvenance', 'assertWorkspaceOptions'],
  ['workspaceProvenance2', 'assertWorkspaceOptions2'],
]) {
  const anchor = `function ${name}(provenance2, plan, publisher) {
  ${assertOptions}(plan, publisher);
`
  server = replaceOnce(
    server,
    anchor + '  return plan == null || publisher == null ? provenance2 : { ...provenance2, workspacePublication: publisher.provenance(plan) };',
    anchor + attribution,
  )
}

// Apply the DSH recovery changes when updating or rebuilding the pinned runtime.
server = replaceOnce(
  server,
  'function assertDependencyFormat(binaryDensityServerCif, dependency, header) {',
  String.raw`const dshCifHeaderLimit = "No CIF data block was found within the 64 KiB signature window.";
function dshHasCifBlock(headerText, byteLength) {
  for (const rawLine of headerText.split(/\r\n?|\n/u)) {
    const line = rawLine.replace(/^[ \t]+/u, "");
    if (line === "" || line.startsWith("#")) continue;
    return /^data_[!-~]+(?:[ \t]|$)/iu.test(line);
  }
  if (byteLength === PROJECT_DEPENDENCY_SIGNATURE_BYTES) throw new Error(dshCifHeaderLimit);
  return false;
}
function assertDependencyFormat(binaryDensityServerCif, dependency, header) {`,
)
server = replaceOnce(
  server,
  String.raw`case "mmcif":
        return /^\s*data_/iu.test(prefix);`,
  `case "mmcif":
        return dshHasCifBlock(headerText, header.byteLength);`,
)
server = replaceOnce(
  server,
  `constructor(reason) {
    super(checkpointFailureMessages[reason]);`,
  `constructor(reason, message = checkpointFailureMessages[reason], repairDetail) {
    super(message);
    this.repair = repairDetail;`,
)
server = replaceOnce(
  server,
  'function liveProjectCheckpointFailureResult(error51) {',
  `function dshRecoveryRepairError(detail) {
  const { code, dependencyId, label } = detail;
  const reason = code === "changed" ? "source_changed"
    : code === "escape" ? "permission_denied" : "restore_failed";
  const message = detail.message === dshCifHeaderLimit ? label + ": " + dshCifHeaderLimit
    : repair(code, dependencyId, label).message;
  return new LiveProjectCheckpointError(reason, message, { code, dependencyId, label });
}
function dshRecoveryReadFailure(error, fallback = "restore_failed") {
  if (error instanceof LiveProjectCheckpointError || error instanceof StructureWorkspaceRecoveryError) return error;
  const code = error?.cause?.code ?? error?.code;
  if (code === "EACCES" || code === "EPERM") return new LiveProjectCheckpointError("permission_denied");
  if (code === "ENOENT" || code === "ENOTDIR") {
    return new LiveProjectCheckpointError("restore_failed", "A workspace file required by the saved scene is missing.");
  }
  return new LiveProjectCheckpointError(fallback);
}
function liveProjectCheckpointFailureResult(error51) {`,
)
server = replaceOnce(
  server,
  '      message: failure.message,\n      reason: failure.reason',
  '      message: failure.message,\n      ...(failure.repair ? { repair: failure.repair } : {}),\n      reason: failure.reason',
)
server = replaceOnce(
  server,
  `if (!resolution.restorable) {
              throw new LiveProjectCheckpointError("source_changed");
            }`,
  `if (!resolution.restorable) {
              throw dshRecoveryRepairError(resolution.repairPlan[0]);
            }`,
)
server = replaceOnce(
  server,
  `if (!resolution.restorable) {
              return {
                content: [],
                structuredContent: {
                  available: false,
                  reason: "source_changed",
                  message: "The saved live scene no longer matches the active workspace source."
                }
              };
            }`,
  `if (!resolution.restorable) {
              return liveProjectCheckpointFailureResult(dshRecoveryRepairError(resolution.repairPlan[0]));
            }`,
)
for (const [operation, fallback] of [
  ['await assertWorkspaceSourceBindingCurrent(binding);', ', "source_changed"'],
  ['return await this.describeContext(input, binding, extra, true);', ''],
  ['return await this.resolveManifest(binding, manifest, extra);', ''],
]) {
  server = replaceOnce(
    server,
    `${operation}
    } catch {
      extra?.signal?.throwIfAborted();
      throw new StructureWorkspaceRecoveryError("source_changed");`,
    `${operation}
    } catch (error) {
      extra?.signal?.throwIfAborted();
      throw dshRecoveryReadFailure(error${fallback});`,
  )
}
server = replaceOnce(
  server,
  `]).catch(() => {
    throw new Error("The workspace source or root is no longer available.");`,
  `]).catch((cause) => {
    throw new Error("The workspace source or root is no longer available.", { cause });`,
)
server = replaceOnce(
  server,
  `).catch(() => {
      throw new Error(
        "The workspace source or root changed before publication."
      );`,
  `).catch((cause) => {
      throw new Error(
        "The workspace source or root changed before publication.", { cause }
      );`,
)
server = replaceOnce(
  server,
  `} catch {
    repairs.push(repair("missing", dependencyId, descriptor.relativePath));`,
  `} catch (error) {
    signal?.throwIfAborted();
    if (error?.code === "EACCES" || error?.code === "EPERM") throw new StructureWorkspaceRecoveryError("permission_denied");
    repairs.push(repair("missing", dependencyId, descriptor.relativePath));`,
)

const bundlePath = new URL('views/viewer.bundle', runtime)
const bundle = await readFile(bundlePath)
const appOffset = 4 + bundle.readUInt32BE(0)
const originalApp = gunzipSync(bundle.subarray(appOffset)).toString('utf8')
let app = replaceOnce(
  originalApp,
  '`REMARK   1 GENERATED NON-DESTRUCTIVELY BY CODEX STRUCTURE VIEWER`',
  `\`REMARK   1 GENERATED BY ${producer}\`,\`REMARK   1 UPSTREAM RUNTIME - ${upstream}\``,
)
app = replaceOnce(
  app,
  'encoderName:`Codex Structure Viewer`',
  `encoderName:\`${producer} (upstream: ${upstream})\``,
)
app = replaceOnce(
  app,
  'i=[`data_structure_viewer_export`,...r.includes(',
  `i=[\`data_structure_viewer_export\`,\`# Generated by ${producer}\`,\`# Upstream runtime: ${upstream}\`,...r.includes(`,
)

// The durable-load response passes through two schemas before the recovery UI renders the error.
for (const schema of ['l4n=id([', 'e1n=od(`available`,[']) {
  const original = schema + 'I({available:L(!1),reason:Q_})'
  app = replaceOnce(app, original, schema + 'I({available:L(!1),reason:Q_,message:P().optional()})')
}
app = replaceOnce(app, 'constructor(e){super(Lfe[e])', 'constructor(e,t){super(t??Lfe[e])')
app = replaceOnce(app, 'throw new $_(e.data.reason)}o=e.data.checkpoint', 'throw new $_(e.data.reason,e.data.message)}o=e.data.checkpoint')
app = replaceOnce(app, 'if(!l.available)throw Error(l.message);if(!l.restorable)', 'if(!l.available)throw new $_(Q_.safeParse(c?.reason).data??`restore_failed`,l.message);if(!l.restorable)')

// Only the package-only demo can carry this host marker. Its source is
// outside the writable workspace, so retrying that permission error cannot
// succeed. Leave the engine's unsaved state and all other errors intact.
const persistenceBanner = '(0,Q9.jsxs)(`div`,{"aria-label":`Scene persistence`,'
app = replaceOnce(
  app,
  'w=C==null?null:' + persistenceBanner,
  'dshPreview=C?.reason===`permission_denied`&&document.querySelector(`meta[name=dsh-preview-notice]`)?.content,' +
  'w=C==null?null:dshPreview?(0,Q9.jsx)(`div`,{className:`dsh-preview-notice`,role:`status`,children:dshPreview}):' + persistenceBanner,
)

if (server !== originalServer) await writeFile(serverPath, server)
if (app !== originalApp) {
  await writeFile(bundlePath, Buffer.concat([bundle.subarray(0, appOffset), gzipSync(app, { level: 9 })]))
}
