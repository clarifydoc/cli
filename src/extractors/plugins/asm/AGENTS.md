# Assembler plugin

Reads x86 assembler (`.asm`, any case) with a regex front end (`RegexLangSpec`): MASM, the 16-bit cmacros (`cProc`), the VxD macros (`BeginProc`) and the NASM spellings of the same statements. `family: cfam`, because C and assembler call each other by name. `.inc` is as often PHP's or a make fragment's, so it is read only where an assembler file includes it (`includedFragments`, `ownFilesOnly`).

## Files

- [manifest.ts](manifest.ts) — static tier: `caseInsensitiveNames` (`call KickOff` reaches `KICKOFF PROC`), `importsShareScope` (an `include` pastes the file in).
- [includes.ts](includes.ts) — a leaf, asked by discovery: how an include is written and which file it means, in any letter case. Ported to Rust (`native/link/link-asm`): change both.
- [source.ts](source.ts) — `codeLines`: the lines with comments, `COMMENT` blocks, macro bodies and `IF 0` arms blanked. Nothing moves to another line.
- [read.ts](read.ts) — the reader: procedures, labels that are functions, calls, jumps, addresses handed on, includes. What counts as which is in its doc comment.
- [linked-names.ts](linked-names.ts) — the project pass that binds calls across object files by name: assembler to assembler, assembler to C, C to assembler. It never touches a call from C to C.
- [module-definitions.ts](module-definitions.ts) — which program a folder belongs to and what that program exports, from its `.def`. Read from disk through `insideRoot`; the manifest does not track these files.

## Rules

- **A name is no proof across programs.** A tree of programs defines the same private routine many times, also under the names of system functions. The pass links into another program only what its `.def` exports, a `SERVICE` (from assembler alone), or code of a folder no `.def` covers; never two equally near.
- **Confidence.** `INFERRED` where the folder, the program or an export says so and the name has one answer; `AMBIGUOUS` where the nearest of several was taken, or nothing states which program the target belongs to.
- **Names.** A public `_kickOff` is listed as `kickOff`, as C writes it. A label is a function only where something enters it.
- **Macros are not expanded.** A call written inside a macro body, or a procedure a project's own macro declares, is not seen.
