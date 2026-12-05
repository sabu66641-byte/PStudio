# PStudio Language Adapter API

Status: adapter contract v1. PS is the primary language; Python is additionally available as a bounded build-tool language.

## Product rule

PS remains PStudio's primary authored language. It is the default for new scripts,
the reference language for engine-facing examples, and the first language whose
semantics are guaranteed across editor analysis, browser preview, and the C++17
native backend. Additional languages are additive integrations; they do not replace
PS or silently change existing .ps projects.

## Adapter contract

A trusted adapter registers these fields during application startup:

- Stable lowercase language ID.
- Display name and unique source extensions.
- Whether it is the primary language (exactly one).
- Explicit capabilities such as parse-validate, emit-cpp17, native-module, or debug.
- An optional compile callback receiving source text and a normalized filename.

The callback returns a JSON-serializable result dictionary. Compiler errors should
be reported as structured diagnostics in a later diagnostics-contract revision,
not exposed as raw host exceptions. The current adapters return structured diagnostics for supported syntax failures.

## Integration boundary

The registry is deliberately in-process. A project file, uploaded archive, or
browser request cannot import Python modules, execute plugin code, or choose an
arbitrary filesystem path. New language adapters must be reviewed, installed as
trusted PStudio code, and registered at startup.

The /languages endpoint reports the installed adapters. /compile selects a language
by explicit ID or source extension; requests without either continue to select PS.
An extension/ID mismatch is rejected before compiler dispatch.

## Adding a language

1. Implement parsing/analysis and a compiler or explicitly supported backend.
2. Define semantics and capability flags; do not claim preview/native parity unless
   the conformance suite proves it.
3. Register a LanguageAdapter at startup with non-conflicting extensions.
4. Add fixtures for valid/invalid programs, diagnostics, project loading, and
   backend behavior.
5. Add editor syntax/completion integration from the same language descriptor.
6. Keep unsupported capabilities explicit. A language may be editable before it is
   executable, but the IDE must not present it as build-ready.

## PS-specific guarantees

- .ps remains the primary extension and default language.
- Existing /compile requests that omit language and filename remain PS-compatible.
- PS continues to compile to C++17 through PStudio's own compiler pipeline.
- Additional language adapters must not bypass PS's validation, source mapping,
  resource limits, or public execution restrictions.

## Built-in Python build-tool adapter

PStudio currently includes two built-in language adapters:

- **PS** — primary game/application language; .ps projects use the PStudio parser, semantic validator, browser preview path, and C++17 native-code generator.
- **Python** — secondary build-tool language; .py files are stored in projects, analyzed in the editor, and compiled to standard hash-based CPython .pyc artifacts. The artifact is tied to the CPython minor version reported by the build result.

Python source is parsed and compiled but never executed by the public PStudio service. This adapter is intended for local asset/build automation and external Python tooling, not as a replacement for PS game scripts or the browser game runtime. The editor provides Python file creation, diagnostics, build, and .pyc download. Existing scene ScriptAttachment continues to accept PS files only.

The Python compiler enforces a 128 KiB source limit and a 25,000-node AST limit. Syntax diagnostics use zero-based UTF-16 ranges. It does not import project code, install packages, or execute user-defined functions.


## Editor language service

- `POST /analyze` returns structured syntax/semantic diagnostics with zero-based UTF-16 ranges for PS and Python. PS analysis also returns compilation-local symbol IDs and identifier reference ranges.
- `POST /complete` returns prefix-filtered completions for PS built-ins, PStudio game/2D APIs, project functions/variables, PS types and keywords; Python keywords, built-ins and project functions are also included.
- `POST /definition` resolves the symbol under the UTF-16 cursor offset and returns its declaration range.
- `POST /references` returns declaration, read, write and call sites for the selected PS symbol.
- `POST /rename` returns a set of non-overlapping UTF-16 text edits for all references to the selected symbol. It validates identifier syntax and same-scope name collisions before returning edits; the editor applies the edit set as one operation.
- Definition navigation uses F12, reference search uses Shift+F12, and rename uses Ctrl+Shift+R. The toolbar also exposes all three actions.
- The current navigation/rename contract is scoped to the active PS file. Cross-file symbol resolution, atomic multi-file rename, import/module resolution and semantic overload ranking remain future LSP work.
