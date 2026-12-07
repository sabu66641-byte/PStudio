# Standalone Web Build and Browser Asset Storage

**Status:** Implemented in branch `feat/opfs-standalone-web-build-20261207`; pending current-main CI and merge.

## Exporting a game

1. Open a PStudio project and wait until its scene and assets are loaded.
2. Select **Export Web** in the editor toolbar.
3. PStudio validates each game PS script through the existing `/game/prepare` pipeline and embeds the validated script ASTs in the package manifest.
4. The exporter creates a ZIP64 archive containing:
   - `index.html`, the minimal standalone player shell (no editor, inspector or project-management UI);
   - `game.json`, project metadata, scene data, source project files, validated script ASTs and asset metadata;
   - all current game runtime modules, including 2D, 3D, environment, GENESIS, physics, ECS and the GLTF parser worker;
   - binary project assets in separate archive entries, while small image/audio assets already represented as data URLs remain inline in the manifest.
5. Extract the archive and serve the directory over HTTP(S). Open `index.html`.

The standalone player uses Three.js r187, matching the editor's current runtime. The GLTF worker URL is resolved relative to the package's `static/` directory. When a validated manifest is present, the game runtime uses its bundled ASTs and does not call the editor server's `/game/prepare` endpoint.

## Hosting and network requirements

This is a **hosted Web build**, not an offline application bundle. The player imports Three.js r187, its add-ons and optional BVH support from the declared public CDNs. A connection to those CDNs is required unless the host separately mirrors the exact dependency files and adjusts the import map. Serve the package over HTTP(S), not by opening `file://`; module scripts and Web Workers require a web origin. WebGPU also requires a secure context and compatible browser/hardware; the runtime may use its supported WebGL2 path where available.

The ZIP contains browser-readable project source and scripts as well as validated ASTs. It is not a DRM or anti-cheat boundary. Do not put credentials, private signing keys, server secrets or other confidential data in a client project.

## Browser asset storage

`PStudioAssetStore` keeps the existing IndexedDB record format readable and adds an OPFS-first backend for binary model assets:

- New binary assets are written to OPFS when the API is available and permitted.
- IndexedDB stores the asset metadata and OPFS file key. If OPFS is unavailable or a supported storage failure occurs, the same asset is stored as a Blob in IndexedDB.
- Existing IndexedDB Blob records without a backend marker continue to load.
- Large Blobs are read directly and bypass the in-memory resource cache.
- The store checks browser-reported quota, requests persistent storage when supported and exposes backend, quota, usage, available bytes and persistence status to the editor.
- OPFS replacement writes a new file before updating the metadata record and reclaiming the old file. Failed metadata writes remove the new orphan file, preserving the previous record.

Project metadata remains separate from binary asset storage. Image/audio assets that the editor already stores as data URLs remain inline in the project manifest and are preserved by Web export. Binary model assets are copied into the build archive.

## Acceptance boundary

Automated tests validate ZIP64 structure, asset packaging, current runtime-file coverage, OPFS preference and fallback, legacy IndexedDB compatibility, quota handling, storage events, Three.js revision pinning and the standalone PS AST path. They do not replace opening a generated archive on multiple real browsers, testing GLB/GLTF projects with external textures, validating mobile WebGL2/WebGPU behavior, measuring memory on constrained devices or verifying a production CDN mirror. Those checks must not be reported as passed until their actual run artifacts exist.
