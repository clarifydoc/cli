use js_regex::js_regex;
use link_api::{ForeignImport, ImportCx, ImportedFile};
use model::{FileId, Language};
use std::borrow::Cow;

/// Node's built-in modules, imported by their bare name (`assert`, `fs/promises`) or with `node:` before it: the list of
/// `src/extractors/plugins/javascript/node-builtins.ts`, sorted.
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
pub(crate) fn standard_import(_: &str, source: &str, _: &dyn Fn(&str) -> bool) -> bool {
    source.starts_with("node:") || NODE_BUILTINS.binary_search(&source.split('/').next().unwrap_or("")).is_ok()
}

/// A module of Node is no file of the project: `import assert from "assert"` never means an `assert.js` that lies there.
/// The general rules have every other import.
// port: src/extractors/plugins/javascript/node-builtins.ts#jsImportedFile@b87f2c059c7e
pub(crate) fn imported_file(_: FileId, source: &str, _: ImportCx) -> ImportedFile {
    if standard_import("", source, &|_| false) {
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

/// The package that an import names, by the key that its name compares under: `@league/kit` for `@league/kit/pads`. None
/// for a path and for the aliases `@/` and `~` of one.
// port: src/extractors/plugins/javascript/package-manifests.ts#npmPackageManager.importKey@612abeea30f1
pub(crate) fn import_key(source: &str) -> Option<Cow<'_, str>> {
    if source.starts_with(['.', '/', '~']) || source.starts_with("@/") {
        return None;
    }
    let mut parts = source.splitn(3, '/');
    let first = parts.next().unwrap_or(source);
    let name = if first.starts_with('@') { &source[..first.len() + 1 + parts.next()?.len()] } else { first };
    Some(name.to_lowercase().into())
}
