//! The modules that Node has itself.

// port: src/extractors/plugins/javascript/node-builtins.ts#NODE_BUILTINS@00ff82e9b511
const NODE_BUILTINS: [&str; 43] = [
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
    "test",
];

/// Whether an import names a module of Node: `path`, `fs/promises`, `node:test`.
///
// port: src/extractors/plugins/javascript/node-builtins.ts#isNodeBuiltinImport@5a4d73cf9fc5
pub fn is_node_builtin_import(source: &str) -> bool {
    source.starts_with("node:") || NODE_BUILTINS.contains(&source.split('/').next().unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_module_of_node_is_known_by_its_first_part() {
        assert!(["path", "fs/promises", "node:squad", "test"].into_iter().all(is_node_builtin_import));
        assert!(!["", "./path", "paths", "@club/fs", "Path"].into_iter().any(is_node_builtin_import));
    }
}
