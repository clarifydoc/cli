# SystemVerilog plugin

Reads `.sv` and `.svh` with a regex front end (`RegexLangSpec`, `index.ts`, `family: systemverilog`). `.v` (Verilog) is the V language plugin's and is not read here. Comments and strings are blanked first (`blank`, `codeLines`).

## Structure

- `module`, `macromodule`, `interface` (kind `interface`), `program`, `package` and `class` are classes; `blockEnds` finds their `end…` keyword and each function's `endfunction` / `endtask` in one stack pass. A nested unit takes its own members.
- `function` / `task` are members of the unit around them (`FunctionInfo.params` with direction dropped, a `-> ` return type before the name). A prototype (`extern`, `pure`, a DPI `import`) has no body and is none.
- Every module, interface and program has a constructor member named like it (`isConstructor`) owning the calls of the unit's own statements outside its functions.

## Calls

- An instantiation (`type #(…) inst (…);`, `type inst (…);`, an array `inst [3:0] (…)`) is a call of the module type, found on a line that starts with a non-keyword name; a `#(` list may span lines (`matchingBracket`). The linker reaches the instantiated module's constructor (strategy `constructor`/`direct`, `INFERRED` across files: modules are by name, never imported).
- `pkg::f(x)` is read `pkg.f` (a member of the package class), in a function and in a module's own statements. Keywords, `$system` tasks and `` `macros `` are not calls.
- Left: gate primitives are skipped by name, a wildcard `import pkg::*` does not bring the package's functions into bare-call scope, hierarchical references (`i_xbar.method()`), `bind`, and calls inside always/assign blocks other than `pkg::f`.

## Imports

- `` `include "x.svh" `` and `import pkg::*;` / `import pkg::name;`. `resolve.ts`: an include is searched from the importing file's folder upward (each folder and its `include/`), then by a unique path suffix; a package is the one file declaring it (`ctx.declaredBy`).
