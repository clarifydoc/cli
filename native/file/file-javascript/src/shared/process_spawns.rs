//! Scripts that a file runs.

use file_core::spawned_scripts;
use js_regex::js_regex;

use crate::index::Index;
use crate::records::Import;

/// The scripts of the project that a file runs as processes of their own, each once: `fork("./worker.js")`.
///
// port: src/extractors/plugins/shared/process-spawns.ts#spawnImports@c8b77594f453
// port: src/extractors/plugins/shared/process-spawns.ts#SPAWN_CALLS@159083ea8915
// port: src/extractors/plugins/shared/process-spawns.ts#GATE@3bed8fa87941
pub fn spawn_imports<'t>(index: &Index<'t>) -> Vec<Import<'t>> {
    if !js_regex!(r"child_process|worker_threads|\bexeca\b|new\s+Worker\s*\(").test(index.text) {
        return Vec::new();
    }
    // A bare name is imported; `/x/.exec("a.js")` asks a pattern.
    let calls = js_regex!(
        r"(?:(?<![\w$.])|(?<=\b(?:child_process|childProcess|cp)\.))(?:fork|spawn|spawnSync|execFile|execFileSync|exec|execSync|execa|execaSync|execaNode|execaCommand)\s*\(|\bnew\s+Worker\s*\(",
        "g"
    );
    let scripts = spawned_scripts(index.text, calls).into_iter();
    scripts.map(|(path, at)| Import { source: path, line: index.line_of(at), executes: true, ..Import::default() }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    #[test]
    fn a_script_is_run() {
        let text = "import { fork, spawn } from 'node:child_process';
fork('./worker.js');
spawn('node', ['tools/import.mjs', path.join(__dirname, 'jobs', \"nightly.js\")]);
cp.execSync('python tools/gen.py --all'); /x/.exec('no.js'); spawn('git', ['status']);
new Worker(new URL('../resize.ts', import.meta.url)); fork('./worker.js');";
        let rows = with_tree(text, |index| {
            spawn_imports(index).iter().map(|import| format!("{} {} {}", import.line, import.source, import.executes)).collect::<Vec<_>>()
        });
        assert_eq!(rows, ["2 ./worker.js true", "3 ./jobs/nightly.js true", "4 tools/gen.py true", "5 ../resize.ts true"]);
        assert!(with_tree("fork('./worker.js')", |index| spawn_imports(index).is_empty()));
    }
}
