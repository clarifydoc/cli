# COBOL plugin

Reads `.cbl` / `.cob` / `.cpy` / `.dcl` (any case) with a regex front end (`RegexLangSpec`, `index.ts`), `family: mainframe`. The family is the one place a mainframe program is found by name from another file type: JCL and BMS plugins join it later through the same `CallInfo.entry`.

## Structure

- [manifest.ts](manifest.ts) — static tier: extensions, `caseInsensitiveNames`, `importsShareScope`, `textualInclude`, `entryQualifierJoin`, `importsNameDeclarations` and `resolveImport` (a `COPY` names a copybook by its stem).
- [source.ts](source.ts) — `normalizeCobol`: columns 1–6 and 73–80 dropped, column 7 `*` `/` `D` a comment, `-` a continuation joined onto its statement line, `*>` cut (quotes respected), directives blanked, `PROGRAM-ID.` joined with a name written on the next line. Every line keeps its number and column (seven spaces stand for columns 1–7). Free form: a `>>SOURCE FORMAT FREE` directive, or a letter in columns 1–6 of a statement line. Idempotent.
- [read.ts](read.ts) — the whole file as tokens (words, quoted literals, punctuation, the sentence-ending period): functions, calls, imports and `VALUE` strings, memoized per `lines` array. [index.ts](index.ts) hands them to the spec's hooks (`postProcessFunctions`, `extractImports`, `extractModuleValues`); `PROGRAM-ID` is the only function pattern, so the export exists.
- [db2.ts](db2.ts) — embedded DB2: `EXEC SQL … END-EXEC` blocks of the normalized lines (literals blanked, one linear pass); `cobolTables` (`extractClasses`) and `cobolDataSources` (`extractDataSources`).
- [entities.ts](entities.ts) — `CobolTableEntities`: its `reconcileProject` drops a member's table the project's schema scripts already state.
- [resolve.ts](resolve.ts) — `resolveCopybook`: the one COBOL file whose stem is the name, in any case, with or without extension; two files or none → none (the copybook of another environment is never guessed).
- [meta.ts](meta.ts) — the preprocess (normalization; a `.cbl` that is XML is skipped).

## What is a function

- `PROGRAM-ID. NAME.` is the exported program, named upper-case; a paragraph (`NAME.` opening a sentence of procedure code) and a section (`NAME SECTION.`) are unexported. A span ends where the next header starts, so none nests in another; the program ends at its first paragraph, and a section calls its paragraphs (running it runs them).
- Paragraphs exist only in procedure code: after `PROCEDURE DIVISION`, or in a file with no division header in which some sentence opens with a statement verb (a procedure copybook). Not procedure code: a data copybook, `EXEC SQL INCLUDE` / `DECLARE`, statement words in a literal or after `USAGE`. Statements before the first paragraph of a headerless copybook are `<setup>`.

## Calls and imports

- `PERFORM name` is a call (`OF`/`IN` qualifier dropped). `PERFORM a THRU z` is a call per unit written from `a` through `z` in the file (through a section `z`'s paragraphs); a reversed range or a name the file does not declare gives the two ends only. Inline `PERFORM UNTIL` / `n TIMES` / with its statements below is no call. Nothing inside `EXEC … END-EXEC` is a PERFORM or CALL.
- `GO TO a, b c DEPENDING ON item` is a jump (`CallInfo.jump`) to each name, never the item; without `DEPENDING` only the first name. Core copies `jump` onto the link; the relation stays `calls`.
- `CALL "X"` and `EXEC CICS LINK|XCTL PROGRAM('X')` are `CallInfo.entry: "literal"`; `CALL ITEM` and `PROGRAM(ITEM)` are `entry: "data-name"`, resolved through `FileAnalysis.moduleValues` (data items with a quoted-identifier `VALUE` that no `MOVE … TO`, `SET`, `INTO`, `ACCEPT` or `INITIALIZE` of the file assigns; a name with two different `VALUE`s, or one the file assigns and calls, is in `FileAnalysis.ambiguousModuleValues` instead, and the link stays unresolved wherever a file of the closure lists it). `EXEC CICS SEND|RECEIVE MAP(m) [MAPSET(s)]` is an entry call of `m` with `CallInfo.entryQualifiers` `[s]` (the mapset defaults to `m`, as CICS does), each a literal or a data name; the target is a BMS map exported as `SET/MAP` (`../bms/AGENTS.md`), so a map name never reaches a program and a program name never reaches a map. `SEND TEXT` / `CONTROL` / `PAGE`, a `RECEIVE` with no `MAP` and a mapset or map written any other way state no call. A `VALUE 'NAME    '` padded with blanks is the name. `XCTL` also sets `CallInfo.transfer` (control does not return); core uses it for screen navigation (`../../../core/AGENTS.md`, `screen-callers.ts`).
- `COPY name` / `COPY 'NAME.CPY'` is an import (`REPLACING` and `OF lib` read to the period). `EXEC SQL INCLUDE member` is one too: the DB2 precompiler includes the member textually, so a project book it names joins the include closure like a COPY, and a member no project book answers to (`SQLCA`) resolves to nothing, as `COPY DFHAID` does.

## Linking (core, generic facts)

`textualInclude` and `CallInfo.entry` / `jump` are described in [../../../core/AGENTS.md](../../../core/AGENTS.md).

## DB2 and DCLGEN members

- `.dcl` is a COBOL file (a DCLGEN member: the table declaration and its host structure, no paragraphs), so `EXEC SQL INCLUDE DCLCLUB` resolves to it through the stem index like a copybook; `SQLCA` still resolves to nothing.
- `EXEC SQL DECLARE schema.table TABLE ( col type, … ) END-EXEC` is a `table` class named as written (schema kept), its columns read by the SQL plugin's `CREATE TABLE` reader (`extractSqlClasses`, handed a synthetic statement — no second column reader). The data model holds a table once: `CobolTableEntities.reconcileProject` drops a member's table when a non-COBOL file declares it (qualified name equal, or the script leaves the schema off) and keeps the first of several members (a `.dcl` before a `.cpy`, then by path); a table only members declare stays. The match is per sub-project (`projectId`); a script that writes a bare name drops a member of any schema of that name.
- `SELECT` / `WITH` / `INSERT` / `UPDATE` / `DELETE` / `MERGE` and a cursor `DECLARE c CURSOR [WITH HOLD] FOR SELECT …` are `database` data sources (line of `EXEC SQL`; verb access, joined tables as joined reads) read by the shared `statementAccesses`. States nothing: `INCLUDE`, `WHENEVER`, `COMMIT`, `OPEN` / `FETCH` / `CLOSE`, a cursor of a prepared statement, `DECLARE … TABLE` as an access, a table inside a quoted literal or a SQL comment (`--`, slash-star, kept out quote-aware), the DB2 catalogue (`SYSIBM.` and kin). A block never closed (`END-EXEC` past column 72) ends where the next `EXEC SQL` opens.
- Several blocks on one line are each read. A temporary table's defining `AS (SELECT …)` is a read; `FROM NEW|OLD|FINAL TABLE (INSERT …)` reads the wrapped statement and never a table called `NEW`. A table declaration's column list is split at top-level commas into one column per line before the SQL plugin's reader sees it.
