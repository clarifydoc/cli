# JCL plugin

Reads `.jcl` and `.prc` (procedure members) in any case with a regex front end (`RegexLangSpec`, `index.ts`), `family: mainframe`: a step starts a COBOL program by name through `CallInfo.entry`, which core resolves to an exported program symbol of the family ([../cobol/AGENTS.md](../cobol/AGENTS.md)).

## Structure

- [manifest.ts](manifest.ts) — static tier: extensions, `family`, `caseInsensitiveNames` (`PGM=kickoff` is `KICKOFF`), `importsNameDeclarations` and `resolveImport` (`EXEC PROC=` names a member by its stem). No `importsShareScope`: a procedure shares nothing with the caller's steps.
- [source.ts](source.ts) — `normalizeJcl`: one statement per line, on the line it starts. Columns 73–80 dropped; the operands field ends at the first blank outside quotes (the rest is a comment); a field ending in a comma continues in the next `//` line, `//*` comments between skipped, joined linearly; `//*`, `/*`, `IF`/`ELSE`/`ENDIF` and null statements blank. In-stream data (`DD *`, `DD DATA`, `DLM=`) is never read as statements: `DD *` ends at `/*` or the next `//` line, `DD DATA`/`DLM=` only at its delimiter (the normalized statement says `DD *`, so a second normalization stays the same). Under a `SYSTSIN` DD each `RUN PROGRAM(X)` line survives as the synthetic statement `//  @RUN X`. Idempotent.
- [read.ts](read.ts) — the steps, calls and imports of the normalized text, memoized per `lines` array. [index.ts](index.ts) hands them to the spec's hooks.
- [resolve.ts](resolve.ts) — `resolveProcedure`: the one `.prc` file whose stem is the member (any case); with none, the one `.jcl`; two of a kind or none → none.
- [meta.ts](meta.ts) — the preprocess; a `.prc` with no `//` statement (a database procedure) is skipped.

## What is read

- `//NAME EXEC …` is an unexported function, named by the step (`<step N>` when unnamed), ending before the next step, `JOB`, `PROC` or `PEND`. A step is never a program: the exported-program lookup cannot reach it, so a step named like its program, or a COBOL paragraph of that name, is never the target.
- `EXEC PGM=NAME` is an `entry: "literal"` call (the column when the operand is on the statement's first line). No call for the IBM utilities (sort, IDCAMS, IEFBR14, IEBGENER, the linker and compilers, SDSF, FTP, DB2 and TSO utilities: `UTILITIES` in `read.ts`) — a project program named `SORT` is not what `PGM=SORT` runs — nor for a symbolic `PGM=&NAME`, a referback `PGM=*.STEP.DD` or a name over eight characters.
- `EXEC PROC=NAME` and `EXEC NAME,…` (the implicit form) import the procedure member; a procedure written in the same file (`//NAME PROC` … `PEND`) is no import. Its steps stay functions of their own file.
- A TSO step (`PGM=IKJEFT01`, `IKJEFT1A`, `IKJEFT1B`) whose `SYSTSIN` holds `RUN PROGRAM(X)` makes an `entry` call of that step (a DB2 batch program run); `DSNTIAUL`, `DSNTEP2` and the other DB2 utilities are builtins, and the line under another step or another DD is no call.
- Not read: `INCLUDE MEMBER=`, `JCLLIB` search order, `SET` symbols (`PGM=&PROG`), a quoted operand continued at column 16. A step is the unit; the job and the datasets are not facts here.
