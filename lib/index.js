// src/workbench.js
import { createHash as createHash2, randomUUID as randomUUID2 } from "node:crypto";
import { readFileSync as readFileSync2 } from "node:fs";
import { lstat as lstat2, mkdir as mkdir2, mkdtemp as mkdtemp2, readFile as readFile2, readdir, realpath as realpath3, rename, rm as rm2, stat as stat2, writeFile as writeFile2 } from "node:fs/promises";
import { homedir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import { basename, dirname, join as join2, relative as relative2, resolve as resolve2 } from "node:path";

// src/download.js
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";

// src/workbench-contract.js
var PLUGIN_ID = "dsh-molecular-viewer";
var WORKBENCH_TOOL = "molecular_workbench";
var WORKBENCH_ROUTE = "/api/dsh-molecular-viewer/workbench";
var WORKBENCH_URL = WORKBENCH_ROUTE.slice(1);
var MAX_STRUCTURE_BYTES = 40 * 1024 * 1024;
var STRUCTURE_EXTENSIONS = [
  "pdb",
  "cif",
  "mmcif",
  "mol",
  "sdf",
  "mol2",
  "pqr",
  "pdbqt",
  "gro",
  "xyz",
  "pdb.gz",
  "cif.gz",
  "mmcif.gz",
  "pdb.bgz",
  "cif.bgz",
  "mmcif.bgz",
  "pdb.bgzf",
  "cif.bgzf",
  "mmcif.bgzf"
];
var BINARY_STRUCTURE_EXTENSIONS = STRUCTURE_EXTENSIONS.filter((extension) => extension.includes("."));
function workbenchId(value) {
  return typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
}

// src/download.js
var reserved = new BlockList();
for (const [network, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3]
]) reserved.addSubnet(network, bits);
for (const [network, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]) {
  reserved.addSubnet(network, bits, "ipv6");
}
var globalIPv6 = new BlockList();
globalIPv6.addSubnet("2000::", 3, "ipv6");
function publicAddress({ address, family }) {
  if (family === 4) return !reserved.check(address);
  return family === 6 && globalIPv6.check(address, "ipv6") && !reserved.check(address, "ipv6");
}
async function get(url, signal) {
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Structure downloads require an HTTPS URL without credentials.");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const family = isIP(hostname);
  const addresses = family ? [{ address: hostname, family }] : await lookup(hostname, { all: true });
  const endpoint = addresses.find(publicAddress);
  if (!endpoint) throw new Error("Structure downloads require a public network address.");
  signal.throwIfAborted();
  return new Promise((resolve3, reject) => {
    const req = request(url, {
      agent: false,
      family: endpoint.family,
      lookup: (_host, _options, callback) => callback(null, endpoint.address, endpoint.family),
      headers: { "user-agent": "DSH-Molecular-Viewer (DeepSeek Harness plugin)" },
      signal
    }, resolve3);
    req.on("error", reject);
    req.end();
  });
}
async function readStructureBytes(stream, length) {
  const chunks = [];
  let size = 0;
  if (Number(length) > MAX_STRUCTURE_BYTES) throw new Error("Structure file exceeds the 40 MiB limit.");
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > MAX_STRUCTURE_BYTES) throw new Error("Structure file exceeds the 40 MiB limit.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
async function downloadStructureBytes(input, signal, label) {
  let url = new URL(input);
  const timeout = AbortSignal.timeout(45e3);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  for (let hop = 0; hop <= 5; hop += 1) {
    const response = await get(url, deadline);
    try {
      if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
        url = new URL(response.headers.location, url);
        continue;
      }
      if (response.statusCode !== 200) throw new Error(`${label} returned HTTP ${response.statusCode}.`);
      return { bytes: await readStructureBytes(response, response.headers["content-length"]), url };
    } finally {
      if (!response.complete) response.destroy();
    }
  }
  throw new Error(`${label} exceeded the redirect limit.`);
}

// src/workbench-engine.js
import { fileURLToPath, pathToFileURL } from "node:url";
var upstream = new URL("../vendor/structure-viewer/", import.meta.url);
async function connectWorkbench(root, stateDirectory) {
  const { createStructureViewerServer } = await import(new URL("dist/server.mjs", upstream));
  const server = createStructureViewerServer({
    stateDirectory,
    bundledExamplesDirectory: fileURLToPath(new URL("examples/", upstream))
  });
  const pending = /* @__PURE__ */ new Map();
  let nextId = 0;
  const transport = {
    async start() {
    },
    async send(message) {
      if (message.method === "roots/list") {
        queueMicrotask(() => transport.onmessage({
          jsonrpc: "2.0",
          id: message.id,
          result: { roots: [{ uri: pathToFileURL(root).href, name: "DSH workspace" }] }
        }));
      } else if ("id" in message) {
        const settle = pending.get(message.id);
        if (!settle) return;
        if (message.error) settle(new Error(message.error.message));
        else settle(null, message.result === void 0 ? void 0 : JSON.parse(JSON.stringify(message.result)));
      }
    },
    async close() {
      for (const settle of pending.values()) settle(new Error("The molecular workbench disconnected."));
      transport.onclose?.();
    }
  };
  await server.connect(transport);
  function request2(method, params, signal, timeoutMs = 18e4) {
    signal?.throwIfAborted();
    return new Promise((resolve3, reject) => {
      const id = ++nextId;
      function settle(error, result) {
        pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        if (error) reject(error);
        else resolve3(result);
      }
      function cancel() {
        if (!pending.has(id)) return;
        const reason = signal?.aborted ? "Request cancelled." : "Molecular workbench request timed out.";
        settle(new Error(reason));
        transport.onmessage({
          jsonrpc: "2.0",
          method: "notifications/cancelled",
          params: { requestId: id, reason }
        });
      }
      const timer = setTimeout(cancel, timeoutMs);
      timer.unref();
      pending.set(id, settle);
      signal?.addEventListener("abort", cancel, { once: true });
      transport.onmessage({ jsonrpc: "2.0", id, method, params });
    });
  }
  try {
    await request2("initialize", {
      protocolVersion: "2025-11-25",
      capabilities: { roots: { listChanged: false } },
      clientInfo: { name: "dsh-molecular-workbench", version: "0.1.0" }
    }, void 0, 1e4);
    transport.onmessage({ jsonrpc: "2.0", method: "notifications/initialized" });
    const { tools } = await request2("tools/list", {}, void 0, 1e4);
    return {
      request: request2,
      tools: new Map(tools.map((tool2) => [tool2.name, tool2])),
      call: (name, args, signal) => request2("tools/call", { name, arguments: args }, signal),
      close: () => server.close()
    };
  } catch (error) {
    await server.close();
    throw error;
  }
}

// src/workbench-renderers.js
import { randomUUID } from "node:crypto";
var RECOVERY_CHALLENGE_MS = 1e4;
var WorkbenchRenderers = class {
  #viewers = /* @__PURE__ */ new Map();
  #recoveries = /* @__PURE__ */ new Map();
  hasSurface(id) {
    return this.#viewers.has(id);
  }
  attach(id, token, ifVacant = false) {
    let viewer = this.#viewers.get(id);
    if (ifVacant && viewer) return false;
    this.#recoveries.delete(id);
    if (!viewer) {
      viewer = { mounts: /* @__PURE__ */ new Map(), claiming: Promise.resolve() };
      this.#viewers.set(id, viewer);
    }
    if (!viewer.mounts.has(token)) {
      if (viewer.mounts.size >= 1024) throw new Error("Too many attached molecular viewer surfaces.");
      viewer.mounts.set(token, { lastEvent: "attached" });
    }
    return true;
  }
  detach(id, token) {
    if (this.#recoveries.get(id)?.token === token) this.#recoveries.delete(id);
    const viewer = this.#viewers.get(id);
    if (!viewer?.mounts.delete(token)) return;
    if (viewer.mounts.size === 0) this.#viewers.delete(id);
  }
  // A live frame must answer a new challenge after attachment loss. Never
  // resurrect a surface from a late RPC, a cached engine status or a timer.
  offerRecovery(id, token, state) {
    const last = state.lastRendererObservation;
    if (this.hasSurface(id) || !state.rendererIncarnationId || last?.mounted?.status !== "mounted" || !last.mounted.hydrated || last.rendered?.status !== "ready") return;
    const recovery = {
      token,
      id: randomUUID(),
      incarnation: state.rendererIncarnationId,
      expires: performance.now() + RECOVERY_CHALLENGE_MS
    };
    this.#recoveries.set(id, recovery);
    return recovery.id;
  }
  async resume(id, token, recoveryId, validate) {
    const recovery = this.#recoveries.get(id);
    if (!recovery || recovery.id !== recoveryId || recovery.token !== token || performance.now() >= recovery.expires) return false;
    if (!await validate()) return false;
    if (this.#recoveries.get(id) !== recovery || performance.now() >= recovery.expires || !this.attach(id, token, true)) return false;
    const mount = this.#viewers.get(id).mounts.get(token);
    mount.incarnation = recovery.incarnation;
    mount.lastEvent = "reattached";
    return true;
  }
  async rpc(id, token, method, params, invoke) {
    const viewer = this.#viewers.get(id);
    const mount = viewer?.mounts.get(token);
    if (!mount) throw new Error("This molecular viewer surface is no longer attached.");
    const name = method === "tools/call" ? params.name : void 0;
    if (name === "structure.claim_renderer") {
      const task = viewer.claiming.then(async () => {
        if (viewer.mounts.get(token) !== mount) throw new Error("This molecular viewer surface was replaced.");
        const result2 = await invoke();
        const data2 = result2.structuredContent;
        const claim = params.arguments?.existingOnly ? data2?.claim : data2;
        if (!result2.isError && claim?.rendererIncarnationId && viewer.mounts.get(token) === mount) {
          mount.incarnation = claim.rendererIncarnationId;
          mount.lastEvent = "claimed";
          for (const older of viewer.mounts.keys()) {
            if (older === token) break;
            viewer.mounts.delete(older);
          }
        }
        return result2;
      });
      viewer.claiming = task.then(() => {
      }, () => {
      });
      return task;
    }
    const result = await invoke();
    if (viewer.mounts.get(token) !== mount) return result;
    const data = result.structuredContent;
    if (name === "structure.load_live_project_checkpoint" || name === "structure.resolve_live_project_checkpoint") {
      if (data?.available === false && data.reason !== "no_checkpoint") {
        mount.recoveryFailure = { reason: data.reason, message: data.message, ...data.repair && { repair: data.repair } };
        mount.lastEvent = "recovery-failed";
      } else if (data?.available === true || data?.reason === "no_checkpoint") {
        delete mount.recoveryFailure;
      }
    } else if (name === "structure.acknowledge_renderer_hydrated" && data?.ready) {
      delete mount.recoveryFailure;
      mount.lastEvent = "hydrated";
    } else if (name === "structure.report_viewer_readiness" && data?.accepted) {
      mount.lastEvent = data.renderState === "ready" ? "rendered" : "render-failed";
    }
    return result;
  }
  lifecycle(id, state) {
    const mounts = this.#viewers.get(id)?.mounts;
    const attached = Boolean(mounts?.size);
    let current;
    let newest;
    for (const mount of mounts?.values() ?? []) {
      newest = mount;
      if (mount.incarnation && mount.incarnation === state?.rendererIncarnationId) current = mount;
    }
    const surface = current ?? newest;
    const recoveryFailure = surface?.recoveryFailure;
    const mounted = !!current && state.mounted?.status === "mounted" && state.mounted.hydrated === true;
    const renderState = recoveryFailure || surface?.lastEvent === "render-failed" ? "error" : current ? state.rendered?.status ?? "pending" : "pending";
    const viewerReady = mounted && renderState === "ready";
    const surfaceState = viewerReady ? "ready" : renderState === "error" ? "render-failed" : mounted ? "rendering" : attached ? "mounting" : "awaiting-surface";
    return {
      viewerReady,
      mountState: mounted ? "mounted" : "mount-pending",
      renderState,
      surfaceState,
      // Keep the last engine observation for diagnostics, separate from the
      // live surface. Its render revision does not prove that a frame exists.
      ...!current && state?.rendererIncarnationId && {
        lastRendererObservation: { mounted: state.mounted, rendered: state.rendered },
        mounted: { status: "pending", hydrated: false, observedAtMs: null },
        rendered: { status: "pending", renderRevision: null, observedAtMs: null }
      },
      lastRendererEvent: surface?.lastEvent ?? "no-attached-surface",
      ...recoveryFailure && { recoveryFailure }
    };
  }
};

// src/workbench-guidance.js
var workbenchGuidance = [
  "Use molecular_workbench for the live DSH structure. Use an explicit viewerId from a user selection handoff or open result. A handoff describes what the user selected at capture time, even if the live selection or active viewer has since changed. If a fresh read is needed, target that viewerId and check the relevant revision. If multiple structures plausibly match, ask which one.",
  "After open, if viewerReady is false, call wait once with its viewerId. If it is still pending, ask the user to show that workbench. Use context with relevant sections for orientation, structure.query for exact atom/residue/chain/object identities, and structure.analyze for computed results. Call help for the exact operation schema. Use guide for worked workflows.",
  "For residue solvent exposure, analyze kind sasa with selections[0] spanning the complete occluding molecular context and selections[1] limited to the requested protein residues. Use options.sasaAggregation=residue. Report absolute SASA in \xC5\xB2, or relative exposure in percent using tien_2013_maximum with a 1.4 \xC5 probe. Keep surrounding atoms in the first selection even for a single-chain question. Check the current SASA budget before claiming a result.",
  "For complete results, continue query and analysis cursors on the same viewer and revision. Report truncation explicitly. Read get_state before edits, pass its sceneRevision as expectedRevision, and advance to the returned appliedRevision. If a revision conflicts or a mutation times out after dispatch, read current state and reconcile before resubmitting."
].join("\n");
var guides = {
  selection: {
    title: "Select and inspect exact targets",
    steps: [
      "Use action context with sections such as overview, selection, inventory, annotations, or results for current orientation. A compact response may omit or truncate data.",
      "Use structure.query with expression, level, and the current sceneRevision to enumerate exact identities. Preserve object ID, assembly instance, author chain and residue number, insertion code, and alternate location where relevant. Use typed residue_range, allOf, within, or exact atom_ids instead of ambiguous labels.",
      "For a question sent from a preview, read its attached selection and revisions first. Use that viewerId for any live call. Exact atom_ids in the attachment describe the captured atoms. Treat a changed revision as a new live observation and distinguish it from the original question."
    ]
  },
  analysis: {
    title: "Choose a scientific operation",
    steps: [
      "Use structure.measure for distance, angle or dihedral overlays, structure.control_viewer with measure_residue_distance for the closest heavy-atom pair between two residues, and structure.analyze for contacts, clashes, hydrogen bonds, SASA, buried area or RMSD.",
      "Scope interaction partners by object, chain, residue and instance. For buried area the two selections must be atom-disjoint. Keep the two-partner SASA loss and the one-sided interface area distinct. For hydrogen bonds preserve donor/acceptor identities and the returned distance, geometry, assumptions and provenance.",
      "For conformer comparison, add structures into the same viewer with distinct object IDs, list them, then align matching selections. Report the alignment method, matched count and RMSD with the reported scores. Use topic sasa for residue exposure."
    ]
  },
  sasa: {
    title: "Measure residue solvent exposure with the full occluding structure",
    steps: [
      "Use residue aggregation. The first selection supplies all occluding atoms in the relevant molecular object or assembly. The second selection reports residues of interest only. Intersect the requested chain with the protein component to exclude waters and other nonprotein output rows while keeping surrounding atoms in the occluder selection.",
      "Use minAreaSquareAngstrom for an absolute threshold and report areaSquareAngstrom in \xC5\xB2. Use minRelativeExposurePercent and relativeSasaReference=tien_2013_maximum for percent exposure with probeRadiusAngstrom=1.4. Both thresholds are strictly greater than the requested value. Relative results can be null for unsupported residue types.",
      "Verify object and chain IDs, the scene revision and scene capabilities.budgets.sasaAtoms before adapting this example. If the full context exceeds the budget, report the limit. A reduced occluder context measures a different structure. Retain probe, samples, selection scope, normalization and result completeness when reporting."
    ],
    example: {
      action: "run",
      operation: "structure.analyze",
      arguments: {
        kind: "sasa",
        selections: [
          { kind: "all", objectId: "primary" },
          { kind: "allOf", expressions: [
            { kind: "chain", objectId: "primary", chain: "A" },
            { kind: "component", objectId: "primary", component: "protein" }
          ] }
        ],
        options: { sasaAggregation: "residue", probeRadiusAngstrom: 1.4, sasaSamples: 240 }
      }
    }
  },
  paging: {
    title: "Finish paginated and revision-bound reads",
    steps: [
      "For query and retained analysis results pass the returned nextCursor to the same operation on the same viewer. Retain the same query expression and level, or analysis kind and scope, and the bound revision. Stop when nextCursor is absent or null. If the cursor expires or the revision conflicts, restart from a fresh scoped read.",
      "For long text, list_documents then read_document using nextOffset and the document expectedRevision through eof. For source bytes use read_source with nextOffsetDecimal and its source revision through eof. Scene, document and source revisions are different types of identity.",
      "Check resultCount, truncation and retainedRowCount where available. If results remain incomplete or expired, report the observed coverage instead of inferring the rest."
    ]
  },
  revisions: {
    title: "Apply scene edits safely",
    steps: [
      "Read structure.get_state and use data.state.sceneRevision as arguments.expectedRevision on revision-guarded operations. Advance to data.state.appliedRevision after success. Validate exact object and residue IDs before editing.",
      "Use structure.apply_scene for coordinated styling or camera changes. Use dryRun where supported when targets are uncertain. If a revision conflicts, read state again and decide if the original edit still applies.",
      "After an acknowledged failure or an unknown outcome, check the current scene or job receipt before retrying. In particular, do not repeat a potentially committed mutation or publication blindly."
    ]
  }
};
var guideTopics = Object.keys(guides);
function workbenchGuide(topic) {
  if (topic !== void 0 && !Object.hasOwn(guides, topic)) {
    throw new Error(`Choose a workbench guide topic from ${guideTopics.join(", ")}.`);
  }
  const entry = guides[topic];
  return entry ? { topic, ...structuredClone(entry) } : { topics: guideTopics.map((key) => ({ topic: key, title: guides[key].title })) };
}

// src/starter-examples.js
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
var exampleDirectory = new URL("../vendor/structure-viewer/examples/", import.meta.url);
var contract = JSON.parse(readFileSync(new URL("starter-examples.json", exampleDirectory), "utf8"));
var starters = new Map(contract.examples.map((example) => [example.id, example]));
async function verifiedInput(source, signal) {
  const name = `${source.accession}.pdb`;
  const bytes = await readFile(new URL(name, exampleDirectory), { signal });
  const digest = createHash("sha256").update(bytes).digest("hex");
  const atomCount = bytes.toString("ascii").match(/^(?:ATOM  |HETATM)/gm)?.length ?? 0;
  if (digest !== source.sha256 || bytes.length !== source.byteLength || atomCount !== source.atomCount) {
    throw new Error(`Bundled source drift for ${source.accession} (expected PDB revision ${source.revision.date}).`);
  }
  return { name, bytes };
}
function bundledGfp(signal) {
  const source = starters.get("gfp-publication-image").sources.find((item) => item.accession === "1EMA");
  return verifiedInput(source, signal);
}
function starterHighlights(results) {
  const metrics = {};
  for (const { tool: tool2, data } of results) {
    if (!data) continue;
    if (tool2 === "structure.analyze" && data.kind === "contacts" && Number.isInteger(data.resultCount)) {
      metrics.contacts = data.resultCount;
    } else if (tool2 === "structure.analyze" && data.kind === "buried_area") {
      const area = data.rows?.[0]?.interfaceAreaSquareAngstrom;
      if (Number.isFinite(area)) metrics.interfaceArea = area;
    } else if (tool2 === "structure.align_structures") {
      for (const key of ["alignedCount", "rmsd", "tmScoreMobile", "tmScoreReference"]) {
        if (Number.isFinite(data[key])) metrics[key] = data[key];
      }
    } else if (tool2 === "structure.render_image" && data.status === "completed" && data.mediaType === "image/png" && typeof data.artifactPath === "string") {
      metrics.image = data.artifactPath;
    }
  }
  return metrics;
}
async function prepareStarter(root, starter, signal) {
  const inputs = await Promise.all(starter.sources.map((source) => verifiedInput(source, signal)));
  const base = join(root, "structure-viewer-examples");
  await mkdir(base, { mode: 448 }).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  if (!(await lstat(base)).isDirectory() || await realpath(base) !== base) {
    throw new Error("The examples directory must be inside the local workspace.");
  }
  const directory = await mkdtemp(join(base, `${starter.id}-`));
  try {
    for (const input of inputs) {
      await writeFile(join(directory, input.name), input.bytes, { flag: "wx", mode: 384, signal });
    }
    if (starter.id === "gfp-publication-image") await mkdir(join(directory, "structure-viewer"), { mode: 448 });
    return { directory, path: join(directory, inputs[0].name) };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
function bind(value, bindings) {
  if (typeof value === "string" && value.startsWith("$")) {
    if (Object.hasOwn(bindings, value)) return bindings[value];
    if (value.startsWith("$WORKSPACE/")) return join(bindings.$WORKSPACE, value.slice(11));
    throw new Error(`Missing starter result binding ${value}.`);
  }
  if (Array.isArray(value)) return value.map((item) => bind(item, bindings));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, bind(item, bindings)]));
  }
  return value;
}
async function runStarter(starter, { workspace, sessionId, engine, signal, progress }) {
  const bindings = { $WORKSPACE: workspace, $VIEWER_SESSION_ID: sessionId };
  const completed = [];
  for (const step of starter.orderedToolSequence.slice(1)) {
    signal?.throwIfAborted();
    await progress(step);
    const result = await engine.call(step.tool, bind(step.request, bindings), signal);
    const summary = result.content?.filter((part) => part.type === "text").map((part) => part.text).join("\n") ?? "";
    const data = result.structuredContent;
    if (result.isError || data?.applied === false || step.tool === "structure.render_image" && data?.status !== "completed") {
      throw new Error(summary || `Starter failed in ${step.tool}.`);
    }
    for (const [field, name] of Object.entries(step.resultBindings ?? {})) {
      const resolved = field.split(".").reduce((record, key) => record?.[key], result);
      if (resolved !== void 0) bindings[name] = resolved;
    }
    if (step.tool === "structure.analyze" || step.tool === "structure.align_structures" || step.tool === "structure.render_image") {
      const state = data?.state;
      completed.push({
        tool: step.tool,
        summary,
        data: state?.analysis ?? state?.alignment ?? data?.result ?? {}
      });
    }
  }
  return completed;
}

// src/viewer-interaction.js
function previewAddress(sessionId, source, root) {
  const parts = source.split(/[\\/]/);
  if (parts.some((part) => !part || part === "." || part === ".." || /[:\0]/.test(part))) {
    throw new Error("Invalid workspace path.");
  }
  if (root) parts.unshift(...root.replace(/[\\/]+$/, "").split(/[\\/]/));
  const encode = (part) => encodeURIComponent(part).replaceAll("%3A", ":");
  return `dsh-resource://file/session/${encode(sessionId)}/${parts.map(encode).join("/")}`;
}
function residueName(residue, atom) {
  const number = residue.authSeqId ?? residue.residueNumber;
  return `${residue.compId} ${residue.chain ? residue.chain + ":" : ""}${number}${residue.insertionCode ?? ""}${atom ? " " + atom : ""}`;
}
function selectionLabel(expression) {
  if (expression?.kind !== "allOf" || !Array.isArray(expression.expressions)) return;
  const terms = expression.expressions;
  const residues = terms.filter((item) => item.kind === "residue");
  if (residues.length !== 1) return;
  const [residue] = residues;
  const comp = terms.find((item) => item.kind === "property" && item.property === "compId" && item.operator === "eq");
  if (!comp?.value || residue.residue == null) return;
  const name = residueName({ ...residue, residueNumber: residue.residue, compId: comp.value });
  return [name, residue.objectId, residue.instanceId].filter(Boolean).join(" \xB7 ");
}

// src/workspace-preview.js
import { realpath as realpath2, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
function remoteWorkspace() {
  return Object.assign(new Error("The molecular viewer needs a local DSH workspace. Import a local copy there to preview this structure."), { code: "remote_workspace" });
}
function unavailableWorkspace() {
  return Object.assign(new Error("Open the owning DSH conversation and check that its local workspace is still authorized."), { code: "workspace_unavailable" });
}
async function localWorkspaceRoot(workingDirectory, agent, signal) {
  if (workingDirectory.host?.(agent.session)) throw remoteWorkspace();
  return realpath2(await workingDirectory.ensure(agent, signal));
}
async function sourcePath(root, address) {
  const file = await realpath2(resolve(root, address));
  const portion = relative(root, file);
  if (portion === ".." || portion.startsWith(".." + sep) || isAbsolute(portion)) {
    throw Object.assign(new Error("This structure is outside the current DSH workspace. Use Import structures beside the DSH composer, or open its containing directory as a DSH workspace and retry."), { code: "outside_workspace" });
  }
  if (!(await stat(file)).isFile()) throw new Error("Choose a regular structure file.");
  return file;
}
function sessionPath(sessionId, address) {
  const url = new URL(address);
  const [, scope, owner, ...parts] = url.pathname.split("/");
  if (url.protocol !== "dsh-resource:" || url.host !== "file" || url.username || url.password || scope !== "session" || decodeURIComponent(owner) !== sessionId || !parts.length) {
    throw new Error("This file address does not belong to the current DSH conversation.");
  }
  if (url.searchParams.has("host")) throw remoteWorkspace();
  return parts.map(decodeURIComponent).join("/");
}
async function resolvePreviewFile(ctx, { sessionId, address }, signal) {
  signal?.throwIfAborted();
  if (!sessionId || typeof sessionId !== "string" || typeof address !== "string") {
    throw new Error("Open the file from a DSH conversation.");
  }
  const source = sessionPath(sessionId, address);
  const agent = ctx.agents.get(sessionId);
  if (agent && agent.id !== sessionId) throw unavailableWorkspace();
  const cwd = agent && await localWorkspaceRoot(ctx.workingDirectory, agent, signal);
  const files = ctx.workspaceFiles;
  const scope = typeof files.scopeOf === "function" ? await files.scopeOf(sessionId, signal) : cwd && { sessionId, workspaceRoot: cwd };
  if (scope?.sessionId !== sessionId) throw unavailableWorkspace();
  const hasRoots = Array.isArray(scope.roots);
  if (!hasRoots && scope.roots !== void 0) throw unavailableWorkspace();
  const roots = hasRoots ? scope.roots.filter((binding) => binding?.host?.kind === "local").map((binding) => binding.rootDir) : [scope.workspaceRoot];
  if (hasRoots && !roots.length && scope.roots.some((binding) => binding?.host?.kind === "exec-host")) throw remoteWorkspace();
  if (!cwd && roots.length !== 1) throw unavailableWorkspace();
  const local = roots.filter((dir) => typeof dir === "string" && isAbsolute(dir));
  const authorized = await Promise.all(local.map((dir) => dir === cwd ? dir : realpath2(dir)));
  const root = cwd ? authorized.find((dir) => dir === cwd) : authorized[0];
  if (!root) throw unavailableWorkspace();
  signal?.throwIfAborted();
  const path = await sourcePath(root, source);
  const { version } = await files.stat(scope, hasRoots ? { path } : path, signal);
  signal?.throwIfAborted();
  if (typeof version !== "string") throw new Error("DSH did not return a file version. Refresh the file preview.");
  return { root, path, version };
}

// src/workbench.js
var workbenchActions = /* @__PURE__ */ new Set(["open", "viewers", "status", "wait", "context", "operations", "help", "run", "examples", "guide"]);
var shorthandOperations = /* @__PURE__ */ new Map([
  ["status", "structure.get_viewer_status"],
  ["context", "structure.get_context"]
]);
var SELECTION_DRAFT_TTL_MS = 15 * 60 * 1e3;
var MAX_SELECTION_DRAFTS = 64;
var MAX_READY_WAIT_MS = 15e3;
var openIntentUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
var rendererIndependent = /* @__PURE__ */ new Set(["structure.get_render_job_control", "structure.cancel_render"]);
var blockedOpen = /* @__PURE__ */ new Set(["structure.open", "structure.open_from_chat", "structure.open_in_side_pane"]);
var publishingOperations = /* @__PURE__ */ new Set([
  "structure.export",
  "structure.render_image",
  "structure.render_movie",
  "structure.load_public_density"
]);
var CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' blob:",
  "style-src 'unsafe-inline' blob:",
  "img-src data: blob:",
  "worker-src blob:",
  "font-src data:",
  "media-src blob: data:",
  "base-uri 'none'",
  "form-action 'none'",
  "sandbox allow-scripts allow-downloads"
].join("; ");
function profileDirectory() {
  return resolve2(process.env.DSH_HOME || join2(homedir(), ".dsh"), "cache", "dsh-molecular-workbench");
}
function importSource(input) {
  if (/^(?:pdb:)?[1-9][a-z0-9]{3}$/i.test(input)) {
    const id = input.replace(/^pdb:/i, "").toUpperCase();
    return { url: `https://files.rcsb.org/download/${id}.cif`, name: `${id}.cif` };
  }
  if (/^https:\/\//i.test(input)) return { url: input };
  if (/^data_\S+/i.test(input)) return { text: input, name: "inline.cif" };
  if (/^(?:ATOM  |HETATM|HEADER|TITLE )/m.test(input)) return { text: input, name: "inline.pdb" };
  return void 0;
}
function safeDownloadName(url, bytes) {
  const name = basename(decodeURIComponent(url.pathname)).replace(/[^a-z0-9._-]/gi, "_").slice(-150);
  if (STRUCTURE_EXTENSIONS.some((extension) => name.toLowerCase().endsWith(`.${extension}`))) return name;
  const start = bytes.toString("utf8", 0, 1024).trimStart();
  if (/^(?:#.*\n)*data_/i.test(start)) return "download.cif";
  if (/^(?:HEADER|TITLE |ATOM  |HETATM|MODEL )/m.test(start)) return "download.pdb";
  throw new Error("The download needs a supported filename extension or recognizable PDB/mmCIF text.");
}
async function importStructure(root, source, signal) {
  let bytes;
  let name = source.name;
  if (source.url) {
    const download = await downloadStructureBytes(source.url, signal, "Molecular structure");
    bytes = download.bytes;
    name ??= safeDownloadName(download.url, bytes);
  } else {
    if (Buffer.byteLength(source.text) > MAX_STRUCTURE_BYTES) throw new Error("Structure file exceeds the 40 MiB limit.");
    bytes = Buffer.from(source.text);
  }
  return stageStructure(root, name, bytes, signal);
}
async function stageStructure(root, name, bytes, signal) {
  signal?.throwIfAborted();
  const base = join2(root, ".dsh-molecular-sources");
  await mkdir2(base, { mode: 448 }).catch((error) => {
    if (error.code !== "EEXIST") throw error;
  });
  if (!(await lstat2(base)).isDirectory() || await realpath3(base) !== base) {
    throw new Error("The molecular source directory must be a local workspace directory.");
  }
  const directory = await mkdtemp2(join2(base, "source-"));
  try {
    const file = join2(directory, name);
    await writeFile2(file, bytes, { flag: "wx", mode: 384, signal });
    return { file, directory };
  } catch (error) {
    await rm2(directory, { recursive: true, force: true });
    throw error;
  }
}
async function stageDemo(root, signal) {
  const { name, bytes } = await bundledGfp(signal);
  return stageStructure(root, name, bytes, signal);
}
function scene(record, turn) {
  return {
    kind: "workbench",
    id: record.id,
    title: record.title,
    placement: record.placement,
    openedAt: record.openedAt,
    deliveredAt: record.deliveredAt ?? record.openedAt,
    ...record.starterId ? { starterId: record.starterId } : {},
    ...turn === void 0 ? {} : { turn }
  };
}
function makeDirectory(owner) {
  return join2(profileDirectory(), createHash2("sha256").update(owner).digest("hex"));
}
function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}
async function parseBody(request2) {
  if (request2.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new Error("The request requires application/json.");
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request2.body ?? []) {
    size += chunk.length;
    if (size > 32 * 1024 * 1024) throw new Error("The workbench request exceeds 32 MiB.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}
function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}
function visibleTo(tool2, audience) {
  return tool2?._meta?.ui?.visibility?.includes(audience);
}
function publicResult(action, result) {
  const text = result.content?.filter((part) => part.type === "text").map((part) => part.text).join("\n");
  const ok = !result.isError && result.structuredContent?.applied !== false;
  return {
    ok,
    action,
    summary: text || (!ok ? "The molecular operation failed." : "Molecular operation completed."),
    ...result.structuredContent === void 0 ? {} : { data: result.structuredContent }
  };
}
async function writePrivateJson(directory, file, value) {
  const temporary = join2(directory, `record-${randomUUID2()}.tmp`);
  try {
    await writeFile2(temporary, JSON.stringify(value), { mode: 384, flag: "wx" });
    await rename(temporary, join2(directory, file));
  } finally {
    await rm2(temporary, { force: true });
  }
}
async function readLastDistance(directory) {
  try {
    return JSON.parse(await readFile2(join2(directory, "last-distance.json"), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return void 0;
  }
}
async function callForViewer(engine, record, operation, input, signal) {
  return engine.call(operation, { ...input, sessionId: record.sessionId }, signal);
}
async function issuePresentation(engine, args, signal) {
  const presentation = await engine.call("structure.open_from_chat", args, signal);
  const sessionId = presentation.structuredContent?.viewerSessionId;
  const template = presentation._meta?.["openai/outputTemplate"];
  if (presentation.isError || !sessionId || !template) throw new Error(publicResult("open", presentation).summary);
  return { sessionId, template, presentation };
}
async function runForViewer(engine, record, directory, operation, input, signal) {
  const result = await callForViewer(engine, record, operation, input, signal);
  if (!result.isError && result.structuredContent?.applied !== false && operation === "structure.control_viewer" && input.action === "measure_residue_distance") {
    const measurement = result.structuredContent?.state;
    const revised = await callForViewer(engine, record, "structure.get_context", {
      sections: ["overview"],
      maxItems: 1
    }, signal);
    const geometryRevision = revised.structuredContent?.geometryRevision;
    if (measurement?.measurement && Number.isInteger(geometryRevision)) {
      await writePrivateJson(directory, "last-distance.json", {
        geometryRevision,
        summary: publicResult("run", result).summary,
        measurement
      });
    }
  }
  if (!result.isError && operation === "structure.get_context") {
    const lastDistance = await readLastDistance(directory);
    if (lastDistance && lastDistance.geometryRevision === result.structuredContent?.geometryRevision) {
      return {
        ...result,
        content: [...result.content ?? [], { type: "text", text: `Last closest-heavy-atom measurement: ${lastDistance.summary}` }],
        structuredContent: { ...result.structuredContent, lastResidueDistance: lastDistance.measurement }
      };
    }
  }
  return result;
}
async function selectedResidue(engine, record, signal) {
  const context = await callForViewer(engine, record, "structure.get_context", {
    sections: ["selection"],
    maxItems: 1
  }, signal);
  if (context.isError) throw new Error(publicResult("context", context).summary);
  const selected = context.structuredContent?.sections?.selection?.selected;
  if (!selected?.atomCount) return null;
  const result = await callForViewer(engine, record, "structure.query", {
    expression: { kind: "current", target: "selection" },
    level: "residue",
    limit: 2,
    sceneRevision: context.structuredContent.revision
  }, signal);
  const query = result.structuredContent?.state?.query;
  return query?.rows?.length === 1 && !query.nextCursor ? query.rows[0] : null;
}
function rpcParams(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Expected a molecular operation argument object.");
  }
  return value;
}
function operationName(value) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error('Supply a nonempty operation name, such as "structure.get_state".');
  }
  const name = value.trim();
  return name.includes(".") ? name : `structure.${name}`;
}
function normalizeToolCall(value) {
  const args = rpcParams(value);
  let action = args.action;
  let operation = args.operation;
  if (action === void 0 && operation !== void 0) {
    action = "run";
  } else if (typeof action === "string" && action.trim() && !workbenchActions.has(action) && operation === void 0) {
    operation = action;
    action = "run";
  }
  if (!workbenchActions.has(action)) {
    throw new Error('Choose a workbench action, such as "open" or "operations", or specify an operation such as "structure.get_state".');
  }
  if (action === "run" || action === "help") operation = operationName(operation);
  else operation = shorthandOperations.get(action);
  if (args.arguments !== void 0 && args.params !== void 0) {
    throw new Error('Supply operation parameters in one field, either "arguments" or "params".');
  }
  const input = args.arguments !== void 0 ? args.arguments : args.params;
  if (input === void 0) return { ...args, action, operation };
  const { viewerId, ...parameters } = rpcParams(input);
  if (args.viewerId !== void 0 && viewerId !== void 0 && args.viewerId !== viewerId) {
    throw new Error("Supply one consistent viewerId for the operation.");
  }
  return { ...args, action, operation, viewerId: args.viewerId ?? viewerId, arguments: parameters };
}
var tool = {
  name: WORKBENCH_TOOL,
  description: [
    "Open and control the live Mol* Molecular Structure Workbench in DSH.",
    'Use open with a workspace file path, RCSB PDB ID, public HTTPS URL, inline PDB/mmCIF, or exampleId "gfp-1ema".',
    "Repeated opens of the same unchanged source in the same conversation reuse its workbench. Use reopen with a fresh openIntentId for a separate viewer. After open, if viewerReady is false, call wait once for that viewerId before scene operations. If it is still pending, ask the user to show the existing card in DSH and resume after rendering is ready. Compare structures by adding them to that same viewer.",
    "Use context after the user selects or measures something in the viewer. Prefer this tool for new interactive visualizations.",
    'Use action "operations" to list operations or action "help" with an operation name to obtain its input schema. Use action guide for operation choice, selection, residue SASA, pagination and revision workflows. These actions work before opening a viewer.',
    'Use action examples to list packaged starters. Pass a starter exampleId to open and run it in one workbench. For example, inspect a live viewer with {"action":"run","operation":"structure.get_state"}. The operation name can also be passed as action, or by itself in operation.',
    "For revision-guarded operations, read structure.get_state after viewerReady is true. Use only successful live results when reporting plugin measurements or exports."
  ].join(" "),
  parameters: {
    type: "object",
    additionalProperties: false,
    properties: {
      action: { type: "string", description: "open, viewers, status, wait, context, operations, help, run, examples, or guide. Also accepts a structure.* operation name as a shortcut." },
      topic: { type: "string", enum: guideTopics, description: "Workflow topic for action guide. Omit for the index." },
      source: { type: "string", description: "A workspace file, RCSB PDB ID, public HTTPS URL, or inline PDB/mmCIF text." },
      exampleId: { type: "string", description: "Use gfp-1ema for the bundled structure. Use action examples for the three guided workflows." },
      viewerId: { type: "string", description: "DSH viewer ID from open or viewers. Defaults to the active viewer." },
      placement: { type: "string", enum: ["inline", "sidebar"], description: "Initial location for a newly opened viewer. Defaults to inline." },
      waitTimeoutMs: { type: "integer", minimum: 0, maximum: MAX_READY_WAIT_MS, description: "Maximum time to wait for rendering with action wait. Defaults to 8000 milliseconds." },
      openIntentId: { type: "string", description: "Optional UUID for the open request. Reuse it for retries." },
      reopen: { type: "boolean", description: "Create a separate workbench with a fresh openIntentId." },
      operation: { type: "string", description: "For help, run, or when action is omitted. For example, structure.get_state." },
      arguments: { type: "object", additionalProperties: true, description: "Operation arguments. The workbench supplies sessionId." },
      params: { type: "object", additionalProperties: true, description: "Alias for arguments. Supply only one of these fields." }
    }
  },
  output: {
    schema: {
      type: "object",
      required: ["ok", "action", "summary"],
      additionalProperties: true,
      properties: {
        ok: { type: "boolean" },
        action: { type: "string" },
        summary: { type: "string" },
        scene: { type: "object", additionalProperties: true },
        data: { type: "object", additionalProperties: true }
      }
    },
    render: (_args, value) => [{
      type: "text",
      text: value.data === void 0 ? value.summary : `${value.summary}
${JSON.stringify(value.data)}`
    }],
    presentationMeta: (_args, value) => ({
      plugin: PLUGIN_ID,
      ok: value.ok,
      action: value.action,
      summary: value.summary,
      scene: value.scene ?? null,
      waitingForViewer: value.data?.retryable === true
    })
  }
};
function registerWorkbench(ctx, turns) {
  const engines = /* @__PURE__ */ new Map();
  const exampleChecks = /* @__PURE__ */ new Map();
  const previewOpens = /* @__PURE__ */ new Map();
  const openRequests = /* @__PURE__ */ new Map();
  const starterRuns = /* @__PURE__ */ new Map();
  const renderers = new WorkbenchRenderers();
  const hostInstanceId = randomUUID2();
  const selectionDrafts = /* @__PURE__ */ new Map();
  const latest = /* @__PURE__ */ new Map();
  async function resolveRoot(agent, signal) {
    return localWorkspaceRoot(ctx.workingDirectory, agent, signal);
  }
  function engineFor(directory, root) {
    let engine = engines.get(directory);
    if (!engine) {
      engine = connectWorkbench(root, join2(directory, "engine"));
      engines.set(directory, engine);
      engine.catch(() => engines.delete(directory));
    }
    return engine;
  }
  async function readPrivateJson(directory, file) {
    return readFile2(join2(directory, file), "utf8").then(JSON.parse, (error) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
  }
  async function getRecord(owner, id, root) {
    if (typeof owner !== "string" || !owner || !workbenchId(id)) throw new Error("Unknown molecular workbench.");
    const directory = join2(makeDirectory(owner), id);
    const record = JSON.parse(await readFile2(join2(directory, "viewer.json"), "utf8").catch((error) => {
      if (error.code === "ENOENT") throw new Error("Unknown molecular workbench.");
      throw error;
    }));
    if (record.owner !== owner || record.id !== id || root && record.root !== root) {
      throw new Error("Unknown molecular workbench.");
    }
    const location = await readPrivateJson(directory, "placement.json");
    if (location) record.placement = location.placement;
    return { record, directory };
  }
  async function activate(record) {
    const current = { id: record.id, title: record.title };
    latest.set(record.owner, current);
    await writePrivateJson(makeDirectory(record.owner), "latest.json", current);
  }
  function activeRecord(owner) {
    let current = latest.get(owner);
    if (!current) {
      try {
        current = JSON.parse(readFileSync2(join2(makeDirectory(owner), "latest.json"), "utf8"));
        latest.set(owner, current);
      } catch {
        return void 0;
      }
    }
    return current;
  }
  async function listRecords(owner, root) {
    const ownerDirectory = makeDirectory(owner);
    const files = await readdir(ownerDirectory).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const records = await Promise.all(files.filter(workbenchId).map((id) => getRecord(owner, id, root).catch(() => null)));
    return records.filter(Boolean).sort((left, right) => right.record.openedAt - left.record.openedAt);
  }
  async function openWorkbench(owner, root, input, signal, previewAddress2) {
    const { path } = input;
    const id = randomUUID2();
    const directory = join2(makeDirectory(owner), id);
    const args = {
      ...path ? { path } : { exampleId: input.exampleId },
      openIntentId: input.openIntentId ?? randomUUID2()
    };
    await mkdir2(directory, { recursive: true, mode: 448 });
    try {
      const engine = await engineFor(directory, root);
      const issued = await issuePresentation(engine, args, signal);
      const record = {
        id,
        owner,
        root,
        openedAt: Date.now(),
        ...issued,
        args,
        previewAddress: previewAddress2,
        sourceKey: input.sourceKey,
        starterId: input.starterId,
        cardTurn: input.cardTurn,
        title: starters.get(input.starterId)?.title ?? (input.exampleId === "gfp-1ema" ? "Green fluorescent protein (1EMA)" : basename(path)),
        placement: input.placement ?? "inline"
      };
      await writePrivateJson(directory, "viewer.json", record);
      await activate(record);
      if (args.exampleId === "gfp-1ema") exampleChecks.set(id, Promise.resolve(record));
      return record;
    } catch (error) {
      const engine = engines.get(directory);
      engines.delete(directory);
      await (await engine?.catch(() => null))?.close();
      await rm2(directory, { recursive: true, force: true });
      throw error;
    }
  }
  async function stageLegacyDemo(record) {
    const agent = ctx.agents.get(record.owner);
    if (agent?.id !== record.owner || !canStageDemo(agent)) return;
    const root = await resolveRoot(agent).catch(() => void 0);
    if (root !== record.root || renderers.hasSurface(record.id)) return;
    return stageDemo(record.root);
  }
  function setupRecord(record, directory) {
    if (record.args.exampleId !== "gfp-1ema" || record.args.path || record.previewAddress) return record;
    const pending = exampleChecks.get(record.id);
    if (pending) return pending;
    const check = (async () => {
      const checkpoints = await readdir(join2(directory, "live-project-checkpoints-v1")).catch((error) => error.code === "ENOENT" ? [] : null);
      if (checkpoints?.length !== 0 || renderers.hasSurface(record.id)) return record;
      const engine = await engineFor(directory, record.root);
      const uri = record.presentation._meta["openai/viewerFile"].primaryFile.uri;
      const prepared = await stageLegacyDemo(record).catch((error) => {
        if (!["EACCES", "EPERM", "EROFS", "ENOENT", "ENOSPC"].includes(error.code)) throw error;
      });
      if (!prepared) {
        try {
          await engine.request("resources/read", { uri });
          return record;
        } catch (error) {
          if (!errorText(error).includes("[STRUCTURE_VIEWER_CHAT_RESOURCE_UNAVAILABLE]") || renderers.hasSurface(record.id)) throw error;
        }
      }
      let committed = false;
      try {
        const source = prepared ? { path: await sourcePath(record.root, prepared.file) } : { exampleId: "gfp-1ema" };
        const args = { ...source, openIntentId: randomUUID2() };
        const issued = await issuePresentation(engine, { ...args, reopen: true });
        const { record: current } = await getRecord(record.owner, record.id);
        if (current.sessionId !== record.sessionId || renderers.hasSurface(record.id)) return current;
        const refreshed = {
          ...current,
          ...issued,
          args,
          sourceKey: current.sourceKey ?? JSON.stringify(["example", "gfp-1ema"]),
          openIntentAliases: [...current.openIntentAliases ?? [], current.args.openIntentId]
        };
        await writePrivateJson(directory, "viewer.json", refreshed);
        committed = true;
        return refreshed;
      } finally {
        if (prepared && !committed) await rm2(prepared.directory, { recursive: true, force: true });
      }
    })();
    exampleChecks.set(record.id, check);
    check.catch(() => exampleChecks.delete(record.id));
    return check;
  }
  function canStageDemo(agent) {
    const mode = ctx.sandboxPolicy?.resolve({ session: agent.session })?.mode;
    return !!mode && mode !== "read-only";
  }
  function requireWorkspaceWrite(agent) {
    const policy = ctx.sandboxPolicy.resolve({ session: agent.session });
    if (policy.mode === "read-only") {
      throw Object.assign(new Error("The DSH session is read-only. This operation writes a workspace artifact."), { code: "workspace_read_only" });
    }
  }
  async function prepareSource(root, args) {
    if (Boolean(args.source) === Boolean(args.exampleId)) {
      throw new Error("Supply one workspace source file or exampleId.");
    }
    if (args.exampleId) {
      return { key: JSON.stringify(["example", args.exampleId]), starter: starters.get(args.exampleId) };
    }
    const imported = importSource(args.source.trim());
    const hasLocalAccessionFile = imported?.name && imported.url && await stat2(resolve2(root, args.source)).then((info2) => info2.isFile(), () => false);
    if (imported && !hasLocalAccessionFile) {
      const address = imported.url ? new URL(imported.url).href : imported.text;
      return { imported, key: createHash2("sha256").update(address).digest("hex") };
    }
    const path = await sourcePath(root, args.source);
    const info = await stat2(path, { bigint: true });
    const version = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
    return { path, modifiedAt: Number(info.ctimeMs), key: JSON.stringify(["file", path, version]) };
  }
  async function createAgentWorkbench(agent, root, args, source, turn, signal) {
    const input = { ...args, path: source.path, sourceKey: source.key, cardTurn: turn };
    const copyDemo = args.exampleId === "gfp-1ema" && canStageDemo(agent);
    if (!source.imported && !source.starter && !copyDemo) return openWorkbench(agent.id, root, input, signal);
    requireWorkspaceWrite(agent);
    let prepared;
    if (copyDemo) prepared = await stageDemo(root, signal);
    else if (source.starter) prepared = await prepareStarter(root, source.starter, signal);
    else prepared = await importStructure(root, source.imported, signal);
    try {
      return await openWorkbench(agent.id, root, {
        ...input,
        path: await sourcePath(root, prepared.path ?? prepared.file),
        starterId: source.starter?.id
      }, signal);
    } catch (error) {
      await rm2(prepared.directory, { recursive: true, force: true });
      throw error;
    }
  }
  function matchesSource(record, source, args) {
    if (record.sourceKey) return record.sourceKey === source.key;
    if (source.path) return record.args.path === source.path && source.modifiedAt <= record.openedAt;
    return !!args.exampleId && record.args.exampleId === args.exampleId;
  }
  async function readViewerStatus(engine, record, signal) {
    const result = await callForViewer(engine, record, "structure.get_viewer_status", {}, signal);
    if (result.isError || !result.structuredContent) {
      const { summary } = publicResult("status", result);
      if (!summary.includes("viewer session is not available to this connection")) throw new Error(summary);
      const state2 = {
        sessionId: record.sessionId,
        accepted: false,
        rendererIncarnationId: null,
        mounted: { status: "pending", hydrated: false, observedAtMs: null },
        rendered: { status: "pending", renderRevision: null, observedAtMs: null },
        pendingCommands: 0,
        deliveredCommands: 0,
        lastFailure: null
      };
      return { ...state2, ...renderers.lifecycle(record.id, state2) };
    }
    const state = result.structuredContent;
    return { ...state, ...renderers.lifecycle(record.id, state) };
  }
  async function recoverCommandPoll(engine, record, token, args, recoveryId, signal) {
    if (args?.sessionId !== record.sessionId || typeof token !== "string" || !openIntentUuid.test(token)) {
      return json({ error: "Invalid molecular viewer poll." }, 400);
    }
    if (recoveryId === void 0) {
      const state = await readViewerStatus(engine, record, signal);
      signal.throwIfAborted();
      const challenge = renderers.offerRecovery(record.id, token, state);
      if (challenge) return json({ recoveryId: challenge });
      return;
    }
    const ok = await renderers.resume(record.id, token, recoveryId, async () => {
      const result = await callForViewer(engine, record, "structure.validate_renderer", { renderer: args.renderer }, signal);
      return !signal.aborted && !result.isError && result.structuredContent?.active === true;
    });
    if (!ok) return json({ error: "The renderer attachment changed during recovery." }, 409);
  }
  function pendingViewer(action, record, status) {
    const failed = status.surfaceState === "render-failed";
    const code = status.recoveryFailure ? "viewer_recovery_failed" : failed ? "viewer_render_failed" : status.mountState === "mounted" ? "viewer_render_pending" : "viewer_mount_pending";
    const summary = status.recoveryFailure?.message ?? (failed ? "Rendering failed. Use Retry on the existing workbench, then check its status." : status.surfaceState === "awaiting-surface" ? 'No renderer is connected. Keep the existing card or sidebar visible and use action "wait" with the same viewerId.' : 'The existing workbench is loading. Use action "wait" or continue once viewerReady is true.');
    return {
      ok: false,
      action,
      summary,
      data: {
        code,
        retryable: !failed,
        viewerId: record.id,
        ...status
      }
    };
  }
  async function waitForViewer(engine, record, args, signal) {
    const timeout = args.waitTimeoutMs ?? 8e3;
    if (!Number.isInteger(timeout) || timeout < 0 || timeout > MAX_READY_WAIT_MS) {
      throw new Error(`waitTimeoutMs must be an integer from 0 to ${MAX_READY_WAIT_MS}.`);
    }
    const deadline = performance.now() + timeout;
    for (; ; ) {
      const status = await readViewerStatus(engine, record, signal);
      if (status.viewerReady) {
        return { ok: true, action: args.action, summary: "The workbench is mounted and rendered.", data: { viewerId: record.id, ...status } };
      }
      const remaining = deadline - performance.now();
      if (status.renderState === "error" || remaining <= 0) return pendingViewer(args.action, record, status);
      await delay(Math.min(250, remaining), void 0, { signal });
      if (!status.accepted && exampleChecks.has(record.id)) record = (await getRecord(record.owner, record.id)).record;
    }
  }
  async function openForAgent(agent, root, args, turn, signal) {
    signal?.throwIfAborted();
    const intent = args.openIntentId?.toLowerCase();
    if (intent !== void 0 && !openIntentUuid.test(intent)) throw new Error("openIntentId must be a UUID.");
    if (args.reopen && !intent) throw new Error("Supply a fresh openIntentId UUID when reopen is true.");
    const source = await prepareSource(root, args);
    const lock = JSON.stringify([agent.id, root]);
    const waiting = openRequests.get(lock);
    const task = (async () => {
      await waiting?.catch(() => {
      });
      signal?.throwIfAborted();
      const records = (await listRecords(agent.id, root)).filter(({ record: record2 }) => !record2.previewAddress);
      const replay = intent && records.find(({ record: record2 }) => record2.args.openIntentId === intent || record2.openIntentAliases?.includes(intent));
      if (replay && !matchesSource(replay.record, source, args)) {
        throw new Error("This openIntentId belongs to another source or file revision. Use a new UUID.");
      }
      const existing = replay || !args.reopen && records.find(({ record: record2 }) => matchesSource(record2, source, args));
      if (existing) {
        const { record: record2, directory } = existing;
        const engine = await engineFor(directory, root);
        const live = await readViewerStatus(engine, record2, signal);
        const present = !live.viewerReady && record2.cardTurn !== turn;
        if (intent && record2.args.openIntentId !== intent && !record2.openIntentAliases?.includes(intent)) {
          record2.openIntentAliases = [...record2.openIntentAliases ?? [], intent];
        }
        if (present) {
          record2.cardTurn = turn;
          record2.deliveredAt = Math.max(Date.now(), (record2.deliveredAt ?? record2.openedAt) + 1);
        }
        record2.sourceKey = source.key;
        await writePrivateJson(directory, "viewer.json", record2);
        await activate(record2);
        return { record: record2, reused: true, present, live };
      }
      const record = await createAgentWorkbench(agent, root, { ...args, openIntentId: intent }, source, turn, signal);
      return { record, reused: false, present: true, live: {
        viewerReady: false,
        mountState: "presentation-issued",
        renderState: "pending",
        surfaceState: "awaiting-surface"
      } };
    })();
    openRequests.set(lock, task);
    try {
      return await task;
    } finally {
      if (openRequests.get(lock) === task) openRequests.delete(lock);
    }
  }
  async function starterStatus(directory) {
    return starterRuns.get(directory)?.state ?? await readPrivateJson(directory, "starter-result.json") ?? { phase: "pending" };
  }
  async function maybeStartExample(engine, record, directory, live) {
    const existing = await starterStatus(directory);
    if (!live.viewerReady || existing.phase !== "pending" || starterRuns.has(directory)) return existing;
    const starter = starters.get(record.starterId);
    if (!starter) throw new Error("The starter definition is unavailable.");
    const controller = new AbortController();
    const task = { controller, state: { phase: "running", step: 1, total: starter.orderedToolSequence.length } };
    starterRuns.set(directory, task);
    void runStarter(starter, {
      workspace: dirname(record.args.path),
      sessionId: record.sessionId,
      engine,
      signal: controller.signal,
      progress: (step) => {
        task.state = { ...task.state, step: step.order, operation: step.tool };
      }
    }).then(
      (results) => {
        task.state = { phase: "complete", results };
      },
      (error) => {
        task.state = { phase: "error", error: errorText(error), step: task.state.step };
      }
    ).then(() => writePrivateJson(directory, "starter-result.json", task.state)).then(() => starterRuns.delete(directory)).catch((error) => {
      task.state = { phase: "error", error: errorText(error) };
    });
    return task.state;
  }
  async function captureSelection(engine, record, signal) {
    const status = await readViewerStatus(engine, record, signal);
    if (!status.viewerReady) throw new Error(pendingViewer("context", record, status).summary);
    const result = await callForViewer(engine, record, "structure.get_context", {
      sections: ["selection"],
      maxItems: 64,
      maxBytes: 32768
    }, signal);
    const context = result.structuredContent;
    if (result.isError || !context) throw new Error(publicResult("context", result).summary);
    const selected = context.sections?.selection?.selected;
    if (!selected?.atomCount) return { selectionId: null };
    const exact = Array.isArray(selected.atomIds) && selected.atomIds.length === selected.atomCount && !selected.atomIdsTruncated;
    const source = record.args.path ? relative2(record.root, record.args.path) : record.args.exampleId;
    const snapshot = {
      viewerId: record.id,
      surface: record.previewAddress ? "file-preview" : "workbench",
      structure: record.title,
      source,
      revision: context.revision,
      geometryRevision: context.geometryRevision,
      summary: selected.summary,
      atomCount: selected.atomCount,
      expression: exact ? { kind: "atom_ids", atomIds: selected.atomIds } : selected.expression,
      exactAtomIds: exact
    };
    const now = Date.now();
    for (const [key, draft] of selectionDrafts) {
      if (draft.expires <= now) selectionDrafts.delete(key);
    }
    if (selectionDrafts.size >= MAX_SELECTION_DRAFTS) selectionDrafts.delete(selectionDrafts.keys().next().value);
    const selectionId = randomUUID2();
    selectionDrafts.set(selectionId, { owner: record.owner, snapshot, expires: now + SELECTION_DRAFT_TTL_MS });
    return {
      selectionId,
      structure: record.title,
      source,
      summary: selected.summary,
      label: selectionLabel(selected.expression),
      atomCount: selected.atomCount
    };
  }
  async function askAboutSelection(record, selectionId, question, signal) {
    if (typeof question !== "string" || !question.trim() || question.length > 1e3) {
      throw new Error("Enter a question of up to 1,000 characters.");
    }
    const agent = ctx.agents.get(record.owner);
    if (!agent || await resolveRoot(agent, signal) !== record.root) {
      throw new Error("Open the owning DSH conversation before asking about a selection.");
    }
    const draft = selectionDrafts.get(selectionId);
    if (!draft || draft.owner !== record.owner || draft.snapshot.viewerId !== record.id || draft.expires <= Date.now()) {
      throw Object.assign(new Error("This selection draft is unavailable. Capture the selection again."), { code: "selection_expired" });
    }
    signal?.throwIfAborted();
    selectionDrafts.delete(selectionId);
    agent.followup({
      id: randomUUID2(),
      role: "user",
      source: { kind: "user" },
      content: [{ type: "text", text: `${question.trim()}

DSH molecular workbench selection at the time of this question:
${JSON.stringify(draft.snapshot)}` }]
    });
  }
  async function operationHelp(args, root) {
    const catalog = await engineFor(join2(profileDirectory(), "catalog"), root);
    const operations = [...catalog.tools.values()].filter((item2) => visibleTo(item2, "model") && !blockedOpen.has(item2.name));
    if (args.action === "operations") {
      return {
        ok: true,
        action: args.action,
        summary: "Molecular workbench operations.",
        data: { operations: operations.map(({ name }) => name) }
      };
    }
    const item = requireOperation(catalog, args.operation);
    const schema = structuredClone(item.inputSchema);
    if (schema.properties) delete schema.properties.sessionId;
    if (schema.required) schema.required = schema.required.filter((key) => key !== "sessionId");
    return {
      ok: true,
      action: args.action,
      summary: item.description ?? item.name,
      data: { name: item.name, inputSchema: schema }
    };
  }
  function requireOperation(engine, operation) {
    if (blockedOpen.has(operation)) {
      throw new Error('Use action "open" with a source or exampleId to open a molecular structure.');
    }
    const item = engine.tools.get(operation);
    if (!visibleTo(item, "model")) {
      throw new Error(`Unknown operation ${JSON.stringify(operation)}. Use action "operations" to list supported operations.`);
    }
    return item;
  }
  async function execute(args, exec) {
    const agent = exec.agent;
    if (!agent) throw new Error("Open the molecular workbench from a DSH conversation.");
    const owner = agent.id;
    const turn = turns.get(agent.session);
    const root = await resolveRoot(agent, exec.signal);
    if (args.action === "guide") return {
      ok: true,
      action: args.action,
      summary: "Molecular workbench workflow guide.",
      data: workbenchGuide(args.topic)
    };
    if (args.action === "operations" || args.action === "help") return operationHelp(args, root);
    if (args.action === "examples") return {
      ok: true,
      action: args.action,
      summary: "Molecular workbench starter examples.",
      data: { examples: [...starters.values()].map(({ id, title, prompt }) => ({ id, title, prompt })) }
    };
    if (args.action === "open") {
      const { record: record2, reused, present, live } = await openForAgent(agent, root, args, turn, exec.signal);
      return {
        ok: true,
        action: args.action,
        summary: `${reused ? "Reusing" : "Opening"} ${record2.title} in the Molecular Structure Workbench. ${live.viewerReady ? "The viewer is ready." : 'The card has been issued. Use action "wait" for this viewerId before scene operations.'}`,
        data: {
          viewerId: record2.id,
          title: record2.title,
          placement: record2.placement,
          reused,
          sessionReady: live.accepted !== false,
          viewerReady: live.viewerReady,
          surfaceState: live.surfaceState,
          viewerOpen: {
            disposition: reused ? "reused" : "created",
            intentId: args.openIntentId ?? record2.args.openIntentId,
            mountState: live.mountState,
            renderState: live.renderState
          },
          ...record2.starterId ? { starterId: record2.starterId } : {}
        },
        ...present ? { scene: scene(record2, turn) } : {}
      };
    }
    const listViewers = args.action === "viewers" || args.operation === "structure.list_viewers";
    const records = args.viewerId !== void 0 && !listViewers ? [await getRecord(owner, args.viewerId, root)] : await listRecords(owner, root);
    if (listViewers) {
      return {
        ok: true,
        action: args.action,
        summary: "Molecular workbenches in this DSH conversation.",
        data: { viewers: records.map(({ record: record2 }) => ({
          viewerId: record2.id,
          title: record2.title,
          placement: record2.placement,
          openedAt: record2.openedAt
        })) }
      };
    }
    const active = activeRecord(owner);
    const current = records.find((item) => item.record.id === active?.id) ?? records[0];
    if (!current) throw new Error("Open a molecular workbench first.");
    const engine = await engineFor(current.directory, root);
    const { record, directory } = current;
    if (args.action === "wait") return waitForViewer(engine, record, args, exec.signal);
    const { operation } = args;
    requireOperation(engine, operation);
    if (operation === "structure.get_viewer_status") {
      const status = await readViewerStatus(engine, record, exec.signal);
      return {
        ok: true,
        action: args.action,
        summary: status.viewerReady ? "The workbench is mounted and rendered." : pendingViewer(args.action, record, status).summary,
        data: { viewerId: record.id, ...status, ...record.starterId ? { starter: await starterStatus(directory) } : {} }
      };
    }
    const input = args.arguments ?? (args.action === "context" ? { sections: ["overview", "selection", "annotations", "results"] } : {});
    if (publishingOperations.has(operation) || operation === "structure.project" && input.action === "save") {
      requireWorkspaceWrite(agent);
    }
    if (!rendererIndependent.has(operation)) {
      const status = await readViewerStatus(engine, record, exec.signal);
      if (!status.viewerReady) return pendingViewer(args.action, record, status);
    }
    const result = await runForViewer(engine, record, directory, operation, input, exec.signal);
    const reply = publicResult(args.action, result);
    if (reply.ok && operation === "structure.get_state" && !Number.isInteger(reply.data?.state?.sceneRevision)) {
      return {
        ok: false,
        action: args.action,
        summary: "The renderer did not return a scene revision. Check the existing workbench status before issuing scene changes.",
        data: { code: "viewer_state_unavailable", viewerId: record.id }
      };
    }
    if (reply.ok && record.starterId && operation === "structure.get_context") {
      reply.data = { ...reply.data, starter: await starterStatus(directory) };
    }
    return reply;
  }
  async function openPreview(input, signal) {
    const { sessionId } = input;
    const { root, path, version } = await resolvePreviewFile(ctx, input, signal);
    const previewKey = `${path}\0${version}`;
    const identity = JSON.stringify([sessionId, root, previewKey]);
    let pending = previewOpens.get(identity);
    if (!pending) {
      pending = (async () => {
        const previous = (await listRecords(sessionId, root)).find((item) => item.record.previewAddress === previewKey);
        const record = previous?.record ?? await openWorkbench(sessionId, root, { path, placement: "sidebar" }, void 0, previewKey);
        if (previous) await activate(record);
        return { scene: scene(record), version };
      })();
      previewOpens.set(identity, pending);
      void pending.finally(() => previewOpens.delete(identity)).catch(() => {
      });
    }
    return pending;
  }
  ctx.tools.register({
    ...tool,
    execute: async (value, exec) => {
      let action = "invalid_input";
      try {
        const args = normalizeToolCall(value);
        action = args.action;
        return await execute(args, exec);
      } catch (error) {
        return {
          ok: false,
          action,
          summary: errorText(error),
          ...["outside_workspace", "remote_workspace"].includes(error.code) ? { data: { code: error.code } } : {}
        };
      }
    }
  });
  ctx.effect(() => ctx.systemPrompt.section({
    name: "molecular-workbench:live-context",
    order: 8501,
    text: (context) => {
      if (!context.agent) return "";
      const current = activeRecord(context.agent.id);
      return current ? `${workbenchGuidance}
The default active workbench is ${JSON.stringify(current.title)} (viewerId ${current.id}). An explicit viewer in the user request takes precedence.` : workbenchGuidance;
    }
  }));
  ctx.effect(() => {
    const disposeResources = ctx.connection.fetch.register({
      path: `${WORKBENCH_ROUTE}/resource`,
      methods: ["GET"],
      requestBody: "buffered",
      fetch: async (request2) => {
        try {
          const query = new URL(request2.url).searchParams;
          const action = query.get("action");
          const { record, directory } = await getRecord(query.get("sessionId"), query.get("viewerId"));
          if (action === "location") return json({ placement: record.placement });
          if (action === "setup") {
            const setup = await setupRecord(record, directory);
            const { path, ...publicArgs } = setup.args;
            return json({
              args: publicArgs,
              result: setup.presentation,
              title: setup.title,
              starterId: setup.starterId,
              lastDistance: (await readLastDistance(directory))?.measurement,
              examples: [...starters.values()].map(({ id, title }) => ({ id, title }))
            });
          }
          if (action === "frame") {
            const engine = await engineFor(directory, record.root);
            const resources = await engine.request("resources/read", { uri: record.template }, request2.signal);
            const html = resources.contents[0].text;
            if (!html.includes("<head>")) throw new Error("The molecular viewer HTML has no document head.");
            const policy = CSP.replace("; sandbox allow-scripts allow-downloads", "");
            const secured = html.replace("<head>", `<head><meta http-equiv="Content-Security-Policy" content="${policy.replaceAll('"', "&quot;")}">`);
            return new Response(secured, {
              headers: {
                "content-type": "text/html; charset=utf-8",
                "cache-control": "no-store",
                "content-security-policy": CSP,
                "referrer-policy": "no-referrer",
                "x-content-type-options": "nosniff"
              }
            });
          }
          return json({ error: "Unknown molecular workbench resource." }, 404);
        } catch (error) {
          return json({ error: errorText(error) }, 400);
        }
      }
    });
    const disposeImport = ctx.connection.fetch.register({
      path: `${WORKBENCH_ROUTE}/import`,
      methods: ["POST"],
      requestBody: "streaming",
      fetch: async (request2) => {
        async function upload() {
          if (request2.headers.get("content-type") !== "application/octet-stream") return json({ error: "Upload a structure file." }, 415);
          const { searchParams } = new URL(request2.url, "http://localhost");
          const agent = ctx.agents.get(searchParams.get("sessionId"));
          if (!agent) return json({ error: "Open the owning DSH conversation before importing files." }, 404);
          requireWorkspaceWrite(agent);
          const root = await resolveRoot(agent, request2.signal);
          const name = (searchParams.get("name") ?? "").replace(/[^a-z0-9._-]/gi, "_").slice(-150);
          if (!STRUCTURE_EXTENSIONS.some((ext) => name.toLowerCase().endsWith(`.${ext}`))) {
            return json({ error: "Choose a supported molecular structure file." }, 400);
          }
          if (Number(request2.headers.get("content-length")) > MAX_STRUCTURE_BYTES) {
            return json({ error: "Structure file exceeds the 40 MiB limit." }, 413);
          }
          const chunks = [];
          let size = 0;
          for await (const chunk of request2.body ?? []) {
            size += chunk.length;
            if (size > MAX_STRUCTURE_BYTES) return json({ error: "Structure file exceeds the 40 MiB limit." }, 413);
            chunks.push(chunk);
          }
          if (size === 0) return json({ error: "The structure file is empty." }, 400);
          const { file } = await stageStructure(root, name, Buffer.concat(chunks, size), request2.signal);
          const source = relative2(root, file);
          return json({ source, address: previewAddress(agent.id, source, root) });
        }
        return upload().catch((error) => json({ error: errorText(error), code: error.code }, 400));
      }
    });
    const disposeApi = ctx.connection.fetch.register({
      path: `${WORKBENCH_ROUTE}/api`,
      methods: ["POST"],
      requestBody: "buffered",
      fetch: async (request2) => {
        async function run() {
          const {
            action,
            sessionId,
            viewerId,
            address,
            method,
            params,
            picks,
            question,
            selectionId,
            placement,
            exampleId,
            token,
            hostId,
            ifVacant,
            recoveryId
          } = await parseBody(request2);
          if (action === "preview") return json(await openPreview({ sessionId, address }, request2.signal));
          const { record, directory } = await getRecord(sessionId, viewerId);
          if (action === "activate") {
            if (activeRecord(sessionId)?.id !== viewerId) await activate(record);
            return json({ ok: true });
          }
          if (action === "placement") {
            if (placement !== "inline" && placement !== "sidebar") throw new Error("Unknown workbench placement.");
            await writePrivateJson(directory, "placement.json", { placement });
            return json({ ok: true, previous: record.placement });
          }
          if (action === "detach-renderer") {
            renderers.detach(record.id, token);
            return json({ ok: true });
          }
          if (action === "attach-renderer") {
            if (typeof token !== "string" || !openIntentUuid.test(token)) throw new Error("Invalid renderer ID.");
            request2.signal.throwIfAborted();
            const ok = (!ifVacant || hostId === hostInstanceId) && renderers.attach(record.id, token, !!ifVacant);
            return json({ ok, hostId: hostInstanceId });
          }
          const engine = await engineFor(directory, record.root);
          if (action === "status") {
            const state = await readViewerStatus(engine, record, request2.signal);
            const starter = record.starterId ? await maybeStartExample(engine, record, directory, state) : void 0;
            const publicStarter = starter?.phase === "complete" ? {
              phase: "complete",
              metrics: starterHighlights(starter.results),
              results: starter.results.map(({ tool: tool2, summary }) => ({ tool: tool2, summary }))
            } : starter;
            const metrics = publicStarter?.metrics;
            if (metrics?.image) {
              const image = relative2(record.root, resolve2(record.root, metrics.image));
              metrics.imageAddress = previewAddress(sessionId, image, record.root);
            }
            const { viewerReady, mountState, renderState, surfaceState } = state;
            return json({
              hostId: hostInstanceId,
              state,
              viewerReady,
              mountState,
              renderState,
              surfaceState,
              temporary: record.args.exampleId === "gfp-1ema",
              starter: publicStarter
            });
          }
          if (action === "launch-example") {
            const starter = starters.get(exampleId);
            const agent = ctx.agents.get(record.owner);
            if (!starter || !agent || await resolveRoot(agent, request2.signal) !== record.root) {
              throw new Error("Open the owning DSH conversation before starting a packaged example.");
            }
            requireWorkspaceWrite(agent);
            request2.signal.throwIfAborted();
            agent.followup({
              id: randomUUID2(),
              role: "user",
              source: { kind: "user" },
              content: [{ type: "text", text: `${starter.prompt}

Run the packaged DSH starter with molecular_workbench action "open" and exampleId "${starter.id}". The workbench runs the example after mounting.` }]
            });
            return json({ ok: true });
          }
          if (action === "capture-selection") return json(await captureSelection(engine, record, request2.signal));
          if (action === "ask-selection") {
            await askAboutSelection(record, selectionId, question, request2.signal);
            return json({ ok: true });
          }
          if (action === "selected-residue") return json({ residue: await selectedResidue(engine, record, request2.signal) });
          if (action === "residue-distance") {
            if (!Array.isArray(picks) || picks.length !== 2 || !picks[0]?.objectId || picks[0].objectId !== picks[1]?.objectId) {
              throw new Error("Choose two residues from the same loaded structure.");
            }
            const [first, second] = picks;
            if (first.id === second.id) throw new Error("Choose two distinct residues.");
            if (activeRecord(sessionId)?.id !== viewerId) await activate(record);
            const result = await runForViewer(engine, record, directory, "structure.control_viewer", {
              action: "measure_residue_distance",
              objectId: first.objectId,
              chain: first.chain,
              residue: first.residueNumber,
              insertionCode: first.insertionCode,
              instanceId: first.instanceId,
              chainB: second.chain,
              residueB: second.residueNumber,
              insertionCodeB: second.insertionCode,
              instanceIdB: second.instanceId
            }, request2.signal);
            const measured = publicResult("residue-distance", result);
            return measured.ok ? json(measured) : json({ error: measured.summary }, 400);
          }
          if (action !== "rpc") return json({ error: "Unknown molecular workbench operation." }, 400);
          if (hostId !== hostInstanceId) return json({ error: "The molecular workbench host restarted.", code: "renderer_host_restarted" }, 409);
          const invoke = () => engine.request(method, params, request2.signal);
          if (method === "tools/call" && visibleTo(engine.tools.get(params?.name), "app") && !blockedOpen.has(params.name)) {
            if (params.name === "structure.wait_for_viewer_command" && (recoveryId !== void 0 || !renderers.hasSurface(record.id))) {
              const response = await recoverCommandPoll(engine, record, token, params.arguments, recoveryId, request2.signal);
              if (response) return response;
            }
            return json({ result: await renderers.rpc(record.id, token, method, params, invoke) });
          }
          if (method === "resources/read" && typeof params?.uri === "string") {
            return json({ result: await renderers.rpc(record.id, token, method, params, invoke) });
          }
          return json({ error: "Unknown molecular workbench renderer operation." }, 400);
        }
        return run().catch((error) => json({ error: errorText(error), code: error.code }, 400));
      }
    });
    return async () => {
      await Promise.all([disposeApi(), disposeImport(), disposeResources()]);
      for (const task of starterRuns.values()) task.controller.abort();
      await Promise.all([...engines.values()].map((engine) => engine.then((item) => item.close()).catch(() => {
      })));
      engines.clear();
      exampleChecks.clear();
    };
  });
}

// src/index.js
var inject = ["tools", "connection", "systemPrompt", "workingDirectory", "agents", "workspaceFiles", "sandboxPolicy"];
function apply(ctx) {
  const turns = /* @__PURE__ */ new WeakMap();
  ctx.on("session/event", (session, event) => {
    if (event.type === "turn/start") turns.set(session, event.data.turn);
    if (event.type === "turn/end") turns.delete(session);
  }, { global: true });
  registerWorkbench(ctx, turns);
}
export {
  apply,
  inject
};
