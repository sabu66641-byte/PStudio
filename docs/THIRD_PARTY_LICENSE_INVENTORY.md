# Third-party software and asset license inventory

**Status:** Preliminary inventory — not a complete redistribution notice.  
**Last reviewed:** 2026-12-09  
**Purpose:** Track the direct dependencies and remotely loaded codec assets that must be accounted for before distributing PStudio binaries or publishing a complete license grant.

## Directly declared dependencies

| Dependency | Declared version | License reference checked | Distribution note |
|---|---|---|---|
| Three.js | `0.187.0` in `package.json`; also loaded by the browser GLTF/KTX2/DRACO loader modules from the matching Three.js release | MIT — [upstream r187 LICENSE](https://github.com/mrdoob/three.js/blob/r187/LICENSE) | Preserve copyright and MIT permission notice when redistributing copies or substantial portions. The npm package is currently declared as a development dependency even though browser modules are loaded from a CDN. |
| three-mesh-bvh | `0.10.0` in `package.json` | MIT — [upstream v0.10.0 LICENSE](https://github.com/gkjohnson/three-mesh-bvh/blob/v0.10.0/LICENSE) | Preserve copyright and MIT permission notice when redistributing copies or substantial portions. It is currently declared as a development dependency. |
| Flask | `>=3.1.3,<4.0` in `requirements.txt` | BSD-3-Clause — checked against [upstream 3.1.3 LICENSE](https://github.com/pallets/flask/blob/3.1.3/LICENSE.txt) | The requirement is a version range, not a lock. Record the exact deployed version and re-check its license before each release. |
| Gunicorn | `>=22.0,<24.0` in `requirements.txt` | MIT — checked against [upstream 23.0.0 LICENSE](https://github.com/benoitc/gunicorn/blob/23.0.0/LICENSE) | The requirement is a version range, not a lock. Record the exact deployed version and re-check its license before each release. |

The current repository does not include a `package-lock.json`, a Python lock file, or a root-level `LICENSE`, `NOTICE`, `COPYING`, or third-party license bundle. This inventory is based on direct declarations and upstream license files; it does not prove the exact set of transitive packages installed on Render or in a developer environment.

## Browser-loaded codecs and remote assets

The GLTF worker loads codec-related files from the Three.js r187 distribution:

- Meshopt decoder module from `three@0.187.0/examples/jsm/libs/meshopt_decoder.module.js`.
- KTX2 loader and Basis transcoder resources from `three@0.187.0/examples/jsm/loaders/KTX2Loader.js` and `three@0.187.0/examples/jsm/libs/basis/`.
- Draco loader and decoder resources from `three@0.187.0/examples/jsm/loaders/DRACOLoader.js` and `three@0.187.0/examples/jsm/libs/draco/`.

The upstream Three.js loader modules and codec payloads must not be assumed to share the same licensing terms merely because they are served from the same package path. Separate upstream notices and redistribution terms for the Meshopt, Basis Universal and Draco payloads remain to be verified and captured before self-hosting or bundling them.

Remote CDN delivery is also a runtime availability and supply-chain dependency. Before a release that claims offline support or reproducible builds, pin the exact codec artifacts, verify their integrity, record their licenses, and decide whether to self-host them.

## Content and bundled assets

The repository-wide asset inventory is not complete. Models, textures, fonts, audio, sample projects, shaders, icons, screenshots, generated examples and other bundled content must be inventoried by file and source. A software dependency license does not automatically grant rights to unrelated artwork or sample assets.

## Release requirements

Before publishing a complete third-party notice or distributing a compiled application:

1. Resolve and record exact installed versions for Node and Python dependencies; add appropriate lock files where the build process supports them.
2. Capture the exact license text and required notices for each shipped dependency and codec payload.
3. Inventory each bundled model, texture, font, sound, shader, sample and other non-code asset with source, creator, license, attribution text and redistribution restrictions.
4. Generate a versioned third-party notice bundle from the verified inventory and include it in the application / distribution artifact.
5. Re-check notices whenever dependencies, remote codec sources or bundled assets change.

This document is an engineering inventory, not a project-wide software license, EULA, trademark grant or legal opinion. The PStudio engine license and end-user terms are separate decisions. User-created projects remain distinct from PStudio's own code and from third-party content embedded in those projects.
