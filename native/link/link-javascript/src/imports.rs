use js_regex::js_regex;
use link_api::{ForeignImport, ImportCx, ImportedFile};
use model::{FileId, Language};

/// Node's built-in modules, imported by their bare name (`assert`, `fs/promises`) or with `node:` before it: the list of
/// `src/extractors/plugins/javascript/node-builtins.ts`.
const NODE_BUILTINS: &[&str] = &[
    "assert",
    "async_hooks",
    "buffer",
    "child_process",
    "cluster",
    "console",
    "constants",
    "crypto",
    "dgram",
    "diagnostics_channel",
    "dns",
    "domain",
    "events",
    "fs",
    "http",
    "http2",
    "https",
    "inspector",
    "module",
    "net",
    "os",
    "path",
    "perf_hooks",
    "process",
    "punycode",
    "querystring",
    "readline",
    "repl",
    "stream",
    "string_decoder",
    "sys",
    "test",
    "timers",
    "tls",
    "trace_events",
    "tty",
    "url",
    "util",
    "v8",
    "vm",
    "wasi",
    "worker_threads",
    "zlib",
];

/// Whether an import names a module of Node.
// port: src/extractors/plugins/javascript/node-builtins.ts#isNodeBuiltinImport@5a4d73cf9fc5
pub(crate) fn standard_import(_: FileId, source: &str, _: &dyn Fn(&str) -> bool) -> bool {
    let first = source.split('/').next().unwrap_or("");
    source.starts_with("node:") || NODE_BUILTINS.contains(&first)
}

/// A module of Node is no file of the project: `import assert from "assert"` never means an `assert.js` that lies there.
/// The general rules have every other import.
// port: src/extractors/plugins/javascript/node-builtins.ts#jsImportedFile@b87f2c059c7e
pub(crate) fn imported_file(importing: FileId, source: &str, _: ImportCx) -> ImportedFile {
    if standard_import(importing, source, &|_| false) {
        ImportedFile::Outside
    } else {
        ImportedFile::Unknown
    }
}

/// A web component imports a method of an Apex class as a function, from a module that no file is:
/// `@salesforce/apex/ClubController.getClubs`, with the namespace of a package before the class (`league.ClubController`).
// port: src/extractors/plugins/javascript/apex-imports.ts#apexImportTarget@c166aeb65d56
pub(crate) fn foreign_import_target(source: &str) -> Option<ForeignImport<'_>> {
    let found = js_regex!(r"^@salesforce\/apex(?:Continuation)?\/(?:[\w]+\.)*([A-Za-z]\w*)\.([A-Za-z]\w*)$").exec(source, 0)?;
    Some(ForeignImport { language: Language::Apex, type_name: found.get(1)?, member: found.get(2)? })
}
