# Elm plugin

Reads `.elm` source with a regex front end (`RegexLangSpec`, `index.ts`, `family: elm`). No project marker: an `elm.json`
sits beside source folders of a larger repository whose backend manifest already roots the project.

## Structure

- A declaration starts at column 0 and ends where the next column-0 line begins (`blockEnds`). `blank` removes `--` and nested `{- -}` comments (strings and character literals are skipped by it, so `"--"` is no comment) before any reading.
- `name args =` is a function; its `name : A -> B` signature above it types the parameters and the return type (only when the arrows match the argument count). The header's `exposing` list sets `isExported`; `(..)` exposes all.
- `type alias X =` is a class, `type X = A | B` a class of kind `enum`.

## Imports and calls

- `import A.B as C exposing (f)` is two rows: the module bound under its alias (or its full name), and the exposed names. The compiler's packages (`externalModulePrefixes`, `PACKAGE_MODULES`) never link to a project file.
- Application is juxtaposition, so the call pattern reads every applied name; `keepKnownCalls` keeps a qualified name whose module the file imports (package modules excluded) and a bare name the file declares or an `exposing` list binds. Parameters, record fields and prelude functions are dropped. `exposing (..)` of a project module is stated as `inScope: { module }` (a third row), so core resolves a bare call to what that module declares; with one open, a bare name is kept only where it heads an application and is no parameter, `let` binding or Html name (`HTML_EXPOSED`). A compiler package opened whole states nothing.

## HTTP requests (`http.ts`)

- A request is a record with `url` and `expect` (or `resolver`): `Http.get { … }`, `Http.request { method = "PUT", … }`, a project helper (`Api.getCar { … }`), or a record bound by name and handed to a helper (`postCar params`, one row per use). A record without `expect`/`resolver` (a menu item) and a `{ model | url = … }` update are no requests; comments are blanked first.
- The verb is the `method` literal, else the verb word of the helper's name (`postTrackedCar` → POST). A name with neither states nothing.
- The URL is read from its `++` parts: literals are text, a name before the first literal is the base (`flags.apiRoot`) and dropped, a later name is `{name}`; a name bound in the same declaration and a one-expression function of the file are resolved; `Url.Builder.absolute [ "a", b ] []` is `/a/{b}`. The query string is cut. A URL that does not begin with `/` or `http(s)://` is not stated.
- The row is the api-call at the helper's name (`line`, `column`); core's route linker joins it to the backend's routes (code or an API contract) as for any client.
