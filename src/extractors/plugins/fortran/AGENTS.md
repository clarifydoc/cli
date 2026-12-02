# Fortran plugin

Reads fixed-form and free-form Fortran (`.f`, `.for`, `.f77`, `.f90`, `.f95`, `.f03`, `.f08`, `.fpp`) with a regex front end (`RegexLangSpec`, `source.ts`, `family: fortran`).

## Normalization

- Fixed and free form are normalized to one statement per line before patterns run.

## Calls

- Calls are `call` statements plus the function references the file can prove.
- The generic `name(` matcher is off: `a(i)` is usually an array element.
- A name a `use m, only: name` imports (a renamed `x => y` and an `operator(…)` are left out) that the unit does not declare itself and `name(` follows is a call with `mayBeElement`: the linker links it only when it resolves, without guessing, to a function or subroutine, so an array or variable of the module draws no edge. This is what lets a `test_*.f90` program or module (a test file by `testFilePatterns`) reach the module it tests; a bare `use m` proves nothing and stays no call.

## Dead code

- Dead code is judged by the declarative reachability spec built by [../shared/reachability-kit.ts](../shared/reachability-kit.ts).
