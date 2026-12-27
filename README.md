# Molecular Structure Viewer

[简体中文](README.zh.md)

Open, inspect, compare, and analyze molecular structures from a DeepSeek Harness conversation, right sidebar, or workspace-file preview. The workbench uses the Mol* runtime from Codex Molecular Structure Viewer 0.1.96. WebGL rendering runs in the local browser. The DSH Host brokers workspace-file access and saves published artifacts.

## Inline 3D viewer

Ask the agent to open a PDB or mmCIF file in the molecular workbench, or click a recognized structure in the workspace file browser. The workbench also accepts RCSB PDB IDs, public HTTPS structure files, inline PDB/mmCIF text, and three bundled starter workflows.

- **View the structure.** Drag to rotate and scroll to zoom. The header shows the structure name and render status. Use **Enter full screen** to see the sequence and controls while keeping the camera and selection. **Open in sidebar** and **Return to chat** restore the saved scene under the same workbench ID. Collapsing a card with unsaved changes requires confirmation.
- **Measure.** Choose **Measure** and pick two different residues in the same structure. A single selected residue counts as the first endpoint. Use **Start over** to replace it. The result shows the closest heavy atoms and their distance in Å. Use **Measure again** for a new pair. The Measurements inspector also supports atom-based distance, angle and dihedral measurements and geometry guides.
- **Ask about selection.** Pick a selection or start typing first. The form captures the first available selection. Expand the file and atom count for details. Further picks only replace the captured selection when you choose **Refresh selection**. Press `Ctrl/⌘ + Enter` or click **Send to chat** to send the question, selection, originating viewer ID and revisions. `Esc` closes the form before leaving full screen. The draft text stays in the open workbench.
- **Compact layouts.** Some labels shorten in narrow cards and sidebars. Hover over an icon for its full name. The toolbar follows the light or dark theme while the model keeps its own scene colors and background.
- Load and align named objects, operate on assemblies and models, derive structures, and query atoms and residues. Inspect contacts, clashes, hydrogen bonds, RMSD, SASA, buried area, density, trajectories, validation and quality annotations, assembly symmetry, and public motif matches.
- Edit representations, lighting, clipping, camera, ribbons, annotations, and animation. Use scene snapshots, undo and redo, and source-checked project save and restore. Export images, MP4, scenes, selected coordinates, split-model archives, visible geometry, and analysis CSV with provenance.

## Agent tools

| `molecular_workbench` action | Behavior |
| --- | --- |
| `open` | Open a workspace file, imported source, or bundled `exampleId`. Set `placement: "sidebar"` for a new sidebar workbench. |
| `examples` | List the three packaged starter workflows, IDs, and prompts. |
| `context` | Read the active selection, annotations, measurements, and analysis summaries. |
| `status` / `viewers` | Read renderer and recovery status or list the current conversation's workbenches. |
| `guide` | Read guidance on operation choice, exact selections, residue SASA, pagination, and scene revisions. For a worked example use `{"action":"guide","topic":"sasa"}`. |
| `wait` | Wait for the existing viewer to mount and render. Defaults to 8 seconds, with a 15-second maximum. |
| `operations` / `help` | Find an operation and read its exact input schema. |
| `run` | Run a typed `structure.*` operation. Use `structure.get_state` to obtain the current scene revision before revision-guarded changes. |

To inspect a live scene, call `molecular_workbench` with `{"action":"run","operation":"structure.get_state"}`. Passing the operation name as `action`, or passing only `operation`, also works. Use `operations`, `help`, or `guide` before opening a viewer. For residue SASA, use the complete molecular environment as the first selection and the residues to report as the second selection.

Opening the same unchanged source in the same DSH conversation and workspace reuses the existing viewer ID across turns. Pass a stable `openIntentId` UUID when retrying a request. Use `reopen: true` with a fresh `openIntentId` to create a separate workbench deliberately. Repeat that UUID to retry the same creation.

The DSH card appears as soon as the opening tool returns, including for calls made from `run_code`. `open` reports session creation and rendering readiness separately. If `viewerReady` is false, call `wait` with the returned `viewerId` and continue once it reports true. Readiness follows the renderer that owns the current scene when you move the workbench between the card and the sidebar. If the viewer still needs a visible DSH surface, show the existing card or sidebar and use the same ID. A scene command sent before readiness returns a lifecycle code without entering the renderer queue. `status` reports `surfaceState`, `mountState`, and `renderState` without sending a scene command.

**Idle and reconnect behavior.** The viewer does not require periodic interaction. `observationAgeMs` measures time since the last engine state update. If the connection drops, `mounted` and `rendered` describe the current connection and `lastRendererObservation` retains the previous engine report. Keep the card or sidebar visible and call `wait` with the same `viewerId`. The workbench tries to reconnect the original frame. Unsaved changes and outstanding commands block automatic reloads. If another window controls this viewer, the original frame waits for it to release control.

If an upgrade invalidates the bundled `gfp-1ema` file reference, opening the original card verifies the installed example again and renews the reference under the same viewer ID. Workspace files with the same name retain their original path and file identity checks.

Compare structures by opening one viewer, then running `structure.add_structure` and `structure.align_structures` in that same viewer. Pass `viewerId` when targeting a particular card.

For `structure.molecular_action`, use a single typed action or an array of 1 to
32 `show` actions in `arguments.action`. A batch adds all requested
representations as one undoable change. If any target is invalid, the whole
batch fails. Omit `arguments.expectedRevision` to use the live scene revision,
or pass a revision to reject changes made since your read.

## Starter examples

In a writable DSH conversation, open **Starter examples** in the workbench toolbar. Selecting an entry sends a request to the current chat. You can also ask the agent to open a starter by its ID. The example uses pinned PDB files from the package and runs after the workbench renders. The result bar shows key metrics. Expand it to check the original analysis summaries. Once image export finishes, choose **View image** to open the PNG in the DSH sidebar.

| Example ID | Result |
| --- | --- |
| `mdm2-p53-interface` | 1YCR chain interface, contact count, buried surface area, and styled interface. |
| `adenylate-kinase-open-closed` | 4AKE and 1AKE alignment with matched residue count, RMSD, TM-scores, and the superposed structures. |
| `gfp-publication-image` | Annotated 1EMA GFP chromophore, 1600 × 1200 PNG and a render provenance sidecar. |

Inputs and any exported files are in the workspace under `structure-viewer-examples/`. The `gfp-1ema` ID opens the basic GFP structure. In a writable workspace, new GFP workbenches use a verified copy of 1EMA in `.dsh-molecular-sources/` to support scene checkpoints. A legacy package-only GFP card in a writable workspace also uses a verified copy on reopening if it has no saved scene or active renderer. It keeps the same workbench ID. Read-only sessions open the bundled example in **Preview only** mode without scene autosave. Moving this preview requires confirmation because it resets the view. Full screen preserves the current selection and camera.

## Data and recovery

The Host confines workbench file operations to the current DSH workspace. Choose **Import** beside the DSH composer or drop local files onto the button. The import list shows per-file progress and errors for batches of files up to 40 MiB each. **Preview** opens a file in the sidebar. Copy individual paths or choose **Copy all paths** to use the workspace-relative paths with `open` and `structure.add_structure`. **Clear list** keeps the files in the workspace.

Use a writable workspace to import an accession, HTTPS download, or inline coordinates. The imported copy is recorded in `.dsh-molecular-sources/` so the scene can reopen. Local files can be opened in read-only conversations. Exports are separate workspace files. Source files remain intact. Saved export and render sidecars identify DSH Molecular Viewer and the upstream OpenAI Codex Molecular Structure Viewer 0.1.96 runtime. Coordinate exports also carry the attribution in their own metadata.

The workbench keeps private recovery checkpoints in the local DSH cache. Reopening a card validates the source and dependencies. CIF and mmCIF files can start with comment lines, including the terms-of-use header in AlphaFold 3 output. Switch back to the original conversation to restore its saved scene. If a dependency is missing, changed, or has an unsupported format, the recovery message identifies the problem. The agent can read it with `molecular_workbench` → `status`. Save a structure project for long-term, portable recovery. Public density and annotations require their associated sources. Video encoding and performance depend on the browser and local hardware.

## v0.2.8 on DSH v0.4.0-rc.1

- Fixes `Cannot read properties of undefined (reading 'filter')` when previewing a structure from the file tree or import list. Each preview checks the session's access and file version with DSH. Reopening an unchanged file reuses its preview. A changed version opens a new preview. The adapter retains the older DSH 0.2.2-rc.5 and 0.3 interfaces.
- Imports and starter PNGs use absolute DSH file resource addresses. **Copy path** still gives you a workspace-relative path. Web requests preserve the deployment's path prefix.
- The viewer uses a workspace local to the DSH Host. Direct rendering from a remote execution host is currently unsupported. Switch to a local workspace and import a copy there.

## Install

Plugin **v0.2.8** requires **DSH v0.2.2-rc.5 or later**. The workbench uses DSH's shared connection for commands, viewer resources, and structure uploads in both Desktop and Web. The embedded renderer runs in a sandboxed frame.

Replace `/path/to/` in the commands below with the archive directory. For Desktop, open the updated DSH application once to initialize its profile, then fully quit it before installing or upgrading. Keep the archive in a stable location.

```sh
dsh plugin --profile desktop add /path/to/dsh-molecular-viewer-0.2.8.tgz
```

Restart Desktop after installation. For the Web interface, install into its own profile.

```sh
dsh plugin --profile web add /path/to/dsh-molecular-viewer-0.2.8.tgz
```

### Verify the installation

1. Click a local `.pdb` file in the workspace tree. Check that the model appears in the sidebar and reaches **Ready**. Reload the preview, then edit the file and reload again to check that the model updates.
2. In a writable workspace, use **Import** and then **Preview**. Run `gfp-publication-image` and choose **View image** to check that the exported PNG opens.
3. Open `gfp-1ema`, wait for `viewerReady: true`, then run `structure.list_structures` in the same workbench. Leave the card open for 90 seconds and repeat the command without dragging the structure. Select **Open in sidebar**, then **Return to chat**, and repeat the command.
4. Change the representation of an AlphaFold CIF, switch conversations, and return to the original card to check the saved representation.

## Development and licensing

Run `npm ci`, `npm run check`, and `npm run build` to build the Host and browser bundles. Run `npm test` for preview authorization, interaction, import, renderer and scene recovery regression tests. Create a `dist` directory at the project root and run `npm pack --pack-destination dist` to build the installation archive.

The Mol* runtime is pinned under [vendor/structure-viewer](vendor/structure-viewer/SOURCE.md), with its accompanying MIT license and third-party notices. The [supplemental notices](vendor/structure-viewer/licenses/README.md) include instructions for obtaining the Mediabunny 1.44.2 source code and the full react-remove-scroll-bar MIT notice.
