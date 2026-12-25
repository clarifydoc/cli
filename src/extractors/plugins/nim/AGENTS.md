# Nim plugin

Reads `.nim` / `.nims` source with a regex front end (`RegexLangSpec`, `source.ts`, `family: nim`).

## Routes and clients

- Jester `routes:` blocks and Prologue routes.
- Karax `ajaxGet` / `ajaxPost` calls are api-calls.
- SQL is read in strings.

## Blanking

- Command-call syntax is read; block comments and `"""` strings are blanked. A routine that ends in such a string keeps its lines (`LITERAL_END` in [source.ts](source.ts) marks the last one): its SQL belongs to the routine.

## Packages and dead code

- nimble `requires` lines name the packages.
- Dead code is judged by the declarative reachability spec built by [../shared/reachability-kit.ts](../shared/reachability-kit.ts).
