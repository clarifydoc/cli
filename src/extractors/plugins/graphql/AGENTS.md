# GraphQL plugin

Reads `.graphql`, `.gql` and `.graphqls` with a regex front end (`RegexLangSpec`); an API-contract language (`apiContract`).

## Schema files

- A schema gives routes and entities through [../shared/graphql-sdl.ts](../shared/graphql-sdl.ts). Spring's `.graphqls` beside its resolvers is read the same way.
- The schema is read by its grammar, not by its lines: a type on one line, a brace on the next line and arguments without commas are all read. Comments are blanked and never taken out, so each type and route keeps its line. A body or a field that is not whole ends where the next type or field begins.
- `ID`, `String`, `Int`, `Float` and `Boolean` are no type references; a `scalar` of the schema's own is one.
- A schema's classes are data shapes (`declaresSchemaTypes`): they stay out of the symbol linker's indexes and type catalogs.

## Operation documents

- An operation document a client keeps beside its code (`query GetUser { user(id: 1) { … } }`) gives one api-call per root field, as an inline `gql` template does (`extractGqlDocumentCalls`, [../shared/graphql-operations.ts](../shared/graphql-operations.ts)).
- The call's column is the operation keyword's column.

## In Rust

- `readInRust`: [native/file/file-graphql](../../../../native/file/file-graphql/src/lib.rs) reads the same facts for `CLARIFYDOC_ENGINE=rust`. A change of what is read here or in the two shared files is made there too; `scripts/ported-functions.mjs` names what is behind.
