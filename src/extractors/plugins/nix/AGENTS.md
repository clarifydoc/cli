# Nix plugin

Reads `.nix` source with a regex front end (`RegexLangSpec`, `index.ts`, `family: nix`). No project marker: a `flake.nix`
or `default.nix` sits beside the code it packages, which its own language's manifest already roots.

## Structure

- A binding `name = { a, b ? 1, ... }:` / `name = x: y:` (also `a.b.name =`) is a function; `functionHead` reads the head across lines, so a binding holding an attribute set (`{ a = 1; }`), a URL (`http://…`) or `lib.mkIf …` is none. The file's own head (`{ pkgs }:` at the top) is no function: its statements are `<setup>`.
- A binding ends at the `;` that closes it, counting brackets and `let … in` (`bindingEnd`).
- `blank` removes comments, `"…"` and `''…''` strings (with their `${…}`) before any reading: shell scripts in an indented string are no calls.
- A flake's `outputs` is a function like any other; there is no entry-point kind for it.

## Calls

- Application is juxtaposition, so the call pattern reads every applied name; `keepKnownCalls` keeps those the file knows: a function it binds, an import's alias (`common.mkImage`), an `inherit`-ed name. Builtins, `pkgs.*`, `lib.*`, parameters and list items (`[ a b ]`) are dropped. It runs in `postProcessFunctions` and, for `<setup>` (made after it), in `extractValueFlow`.
- A list item that is also a bound function (`[ mkPlayer other ]`) still reads as a call: a known gap.

## Imports

- `import ./x.nix`, `callPackage ./x.nix {}` and `inherit (import ./x.nix) a b;`; `x = import ./x.nix` binds `x` (namespace). A path without `.nix` is the directory's `default.nix`. `<nixpkgs>`, `inputs.x` and flake inputs are no imports.
