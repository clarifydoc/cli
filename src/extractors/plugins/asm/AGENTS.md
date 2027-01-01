# Assembler plugin

Reads x86 assembler (`.asm`, any case) with a regex front end (`RegexLangSpec`): MASM, the 16-bit cmacros (`cProc`), the VxD macros (`BeginProc`) and the NASM spellings of the same statements. `family: cfam`, because C and assembler call each other by name. `.inc` is as often PHP's or a make fragment's, so it is read only where an assembler file includes it (`includedFragments`, `ownFilesOnly`).

## Files

- [manifest.ts](manifest.ts) — static tier: `caseInsensitiveNames` (`call KickOff` reaches `KICKOFF PROC`), `importsShareScope` (an `include` pastes the file in).
- [includes.ts](includes.ts) — a leaf, asked by discovery: how an include is written and which file it means, in any letter case. Ported to Rust (`native/link/link-asm`): change both.
- [source.ts](source.ts) — `readSource`: the lines with comments, `COMMENT` blocks, macro bodies and `IF 0` arms blanked (nothing moves to another line), and the macros apart.
- [read.ts](read.ts) — the reader: procedures, labels that are functions, calls (direct and through a table of the file), jumps, addresses handed on, structures, includes. What counts as which is in its doc comment.
- [interrupts.ts](interrupts.ts) — the system service an `int` calls, from the number put in `ah` or `ax` just before.
- [macros.ts](macros.ts) — pure: which calls one use of a macro makes. [macro-uses.ts](macro-uses.ts) finds the macros a file sees (its own, else those of its includes) and reads the uses, from disk through `insideRoot`.
- [linked-names.ts](linked-names.ts) — the project pass that binds calls across object files by name: assembler to assembler, assembler to C, C to assembler. It never touches a call from C to C.
- [module-definitions.ts](module-definitions.ts) — which program a folder belongs to and what that program exports, from its `.def`. Read from disk through `insideRoot`; the manifest does not track these files.

## Rules

- **A name is no proof across programs.** A tree of programs defines the same private routine many times, also under the names of system functions. The pass links into another program only what its `.def` exports, a `SERVICE` (from assembler alone), or code of a folder no `.def` covers; never two equally near.
- **Confidence.** `INFERRED` where the folder, the program or an export says so and the name has one answer; `AMBIGUOUS` where the nearest of several was taken, or nothing states which program the target belongs to.
- **Names.** A public `_kickOff` is listed as `kickOff`, as C writes it. A label is a function only where something enters it.
- **A table is of the file.** `call matchTable[bx]` reaches each procedure the table lists, as `INFERRED` (`CallInfo.linkAs`); a table another file declares, a table an `EQU` also names and a number without a register link nothing.
- **Macros are expanded one level, for calls alone.** A file's own macro counts, else the one its includes define; where two of them define it differently, nothing is linked. The link names the macro (`SymbolLink.viaMacro`) and is never `EXTRACTED`. A call inside a macro the macro uses, and a procedure a project's own macro declares, are not seen. The keywords of the cmacros and of the VxD macros are read as statements, never expanded.
- **A system service is an unresolved call** (`int 21h/3Dh open file`), as C's call of a library function is, marked `CallInfo.systemCall`; core lists the marked ones in `ProjectAnalysis.systemCalls`. A value two paths may set names none.
