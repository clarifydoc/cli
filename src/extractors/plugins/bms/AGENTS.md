# BMS plugin

Reads `.bms` mapsets (CICS Basic Mapping Support, assembler macros) with a regex front end (`RegexLangSpec`, `index.ts`), `family: mainframe`, so a COBOL `SEND MAP` / `RECEIVE MAP` reaches the map through `CallInfo.entry` + `entryQualifiers` (see [../cobol/AGENTS.md](../cobol/AGENTS.md)).

## Structure

- [manifest.ts](manifest.ts) — static tier: `.bms`, family, case-insensitive names, `importTarget: false`.
- [source.ts](source.ts) — `normalizeBms`: columns 1–71 are the statement, a non-blank in column 72 continues it on the next line from column 16 (joined onto the first line, the others left empty; a literal open at column 71 continues exactly), columns 73–80 are dropped, `*` or `.*` in column 1 is a comment. Every line keeps its number.
- [read.ts](read.ts) — `readBms` (memoized per `lines` array): `[label] DFHMSD|DFHMDI|DFHMDF operands`, operand field up to the first blank outside a quote or parentheses (the rest is remarks), keys split with `splitTopLevel`.
- [index.ts](index.ts) / [meta.ts](meta.ts) — the spec's hooks (`postProcessFunctions`, `extractScreens`) and the preprocess.

## What it states

- `SQUAD DFHMSD …` opens mapset `SQUAD` (`DFHMSD TYPE=FINAL` closes it); `PITCH DFHMDI SIZE=(24,80)` is a map of the open mapset, an EXPORTED function named `SQUAD/PITCH`. The mapset is in the name, so a same-named map in another mapset is another function and a program or paragraph named `PITCH` is never the target. A map outside any mapset is unexported (no program can name its mapset). A `DFHMDI` with no label names no map.
- `DFHMDF` fields are not calls: each is a component of the map's `ScreenInfo` (`formType: "BMSMap"`, `dimensions` from `SIZE=(rows,cols)`): `POS`, `LENGTH` (position and `maxLength`), `INITIAL` (caption), `ATTRB` (`PROT` / `ASKIP` read-only, shown as display, otherwise input; `DRK` not visible). An unlabeled field is `R<row>C<col>`. Nothing is added to `FileAnalysis`.
- Every `DFHMDI` is a `ScreenInfo`, including a map no program sends (intended). A field with no `ATTRB` (or without `UNPROT` / `NUM`) is protected (the BMS default is ASKIP), and `LENGTH` defaults to the length of `INITIAL`. The same `SET/MAP` written twice in one file: the first is the map, the later one is unexported and named `SET/MAP#<line>` so the fact ids stay distinct and the call keeps its one target (the same pair in two files stays ambiguous and unlinked).
- No calls, no imports. The program that sends a map is the COBOL caller's link to the `SET/MAP` function, whose file is the screen's file.
- The program that sends a map is the map screen's `invokedBy` (core's `screen-callers.ts`: the link lands on the function named like the screen); the labelled mainframe fixture is `test-fixtures/sample-mainframe-league`, asserted in [../cobol/fixture.test.ts](../cobol/fixture.test.ts).
