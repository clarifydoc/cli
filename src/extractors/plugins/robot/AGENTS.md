# Robot Framework plugin

Reads `.robot` and `.resource` files with a regex front end (`RegexLangSpec`, `index.ts`, `family: robot`). Every Robot file is test code (`testFilePatterns`).

## Structure

- `rows.ts` splits a file into sections (`*** Settings ***`, `Variables`, `Test Cases`/`Tasks`, `Keywords`) and rows of cells (a tab or two or more spaces, or ` | `); a `...` row continues the one above; comments and empty lines are no row. Read once per lines array.
- A column-0 name in Test Cases is a test: a function with `testCase: { kind: "case" }`, keeping its plain title (`testCase.path` holds the file stem) unless a keyword of the same file has that title (case-insensitively; Robot allows both), where the test is named `suite › title` so ids stay unique per file. The manifest says `testCasesAreNoLinkTarget`, so the symbol linker keeps a test out of its definition index and out of the exports: a call of a keyword with the same title never resolves to it. A column-0 name in Keywords is a user keyword (a plain function); `[Arguments]  ${a}  ${b}=1` are its parameters.
- `Suite Setup`, `Suite Teardown`, `Test Setup`, `Test Teardown` (and templates) in Settings are functions marked `kind: "hook"` calling their keyword.

## Calls

- A body row's keyword is its first cell after `${x}=` assignment cells, the cell after the condition of an inline `IF` / `ELSE IF`, or the keyword a `[Setup]` / `[Teardown]` / `[Template]` names. `FOR`, `END`, `TRY`, `RETURN`, `VAR`… start no call. Keywords passed as arguments (`Run Keyword If  cond  Kw`) are not read.
- Robot ignores case, spaces and underscores in a keyword name: a call is spelled as the keyword of the same file it matches (also an embedded-argument keyword, `Club ${name} scores`). Across files only case is folded (`caseInsensitiveNames`); `importsShareScope` puts an imported file's keywords in scope by bare name.
- A file that imports a `.py` library states the snake_case spelling of each multi-word call it does not define (`Kickoff Match` → `kickoff_match`, the Python function name) as `CallInfo.fallbackName`: one call row, the linker tries the second spelling only when the first links nothing.

## Imports and HTTP

- `Library  x.py` and `Resource  y.resource` (`${CURDIR}/` dropped, relative to the file); a bare library name, a variable or absolute path, a URL is none.
- RequestsLibrary: `GET`/`POST`/`PUT`/`PATCH`/`DELETE`/`HEAD`/`OPTIONS`, their `On Session` forms and `… Request alias /path` with a literal path are api-calls. A leading `${BASE}` is dropped, `${id}` after text is `{id}`, a query is cut, a session's literal base path (`Create Session  alias  http://host/base`) is prefixed. A URL that is only a variable is left.
