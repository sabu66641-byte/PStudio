# PStudio Language Adapter API

Status: adapter contract v1 (PS is the only built-in compiler adapter today).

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
not exposed as raw host exceptions.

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
