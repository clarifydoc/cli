//! Tests of bats. `@test "parks the club" { … }` is no syntax of the shell, so the head of each test is written as that of a
//! function before the text is parsed, and the function gets the title for its name afterwards. `run kickoff` is written
//! as `kickoff`, and `load kit` as what it does, a `source`. Only such a line changes, and what it holds stays where it is.

use std::borrow::Cow;

use file_core::{File, Import, Runs, TestCase};
use file_syntax::{Found, Prepared};
use js_regex::{js_regex, units};
use lookup::LookupMap;
use model::trim;

use crate::path::{group_of, scripts};

// port: src/extractors/plugins/bash/bats.ts#isBatsFile@af863f5b60d7
pub fn is_bats(path: &str) -> bool {
    path.ends_with(".bats")
}

// port: src/extractors/plugins/bash/bats.ts#batsSource@5d4adb6986f6
pub fn prepare(file: &File) -> Option<Prepared> {
    if !is_bats(file.path) {
        return None;
    }
    // What this needs is there: it has been asked for.
    let mut tests = Tests { scripts: scripts(file).unwrap_or_default(), titles: LookupMap::new(), runs: Vec::new(), text_end: None };
    let mut text = String::with_capacity(file.text.len() + file.text.len() / 8);
    for (row, line) in (1..).zip(file.text.split('\n')) {
        if row > 1 {
            text.push('\n');
        }
        text.push_str(&tests.line(line, row));
    }
    let Tests { titles, runs, .. } = tests;
    Some(Prepared { text, finish: Box::new(move |found| name_tests(found, titles, runs)) })
}

struct Tests<'t> {
    /// Those that a command finds through the `PATH` of the test.
    scripts: LookupMap<&'t str, &'t str>,
    /// By the names that the tests have as functions.
    titles: LookupMap<String, String>,
    runs: Vec<Import<'static>>,
    /// The line that ends the text which is handed to a command: until then nothing is one.
    text_end: Option<&'t str>,
}

impl<'t> Tests<'t> {
    /// A line as the grammar is to read it.
    fn line(&mut self, line: &'t str, row: u32) -> Cow<'t, str> {
        if let Some(end) = self.text_end {
            self.text_end = self.text_end.filter(|_| trim(line) != end);
            return line.into();
        }
        if line.contains("<<") {
            self.text_end = js_regex!(r#"(?<!<)<<-?\s*(?:"([^"]+)"|'([^']+)'|\\?(\w+))"#).exec(line, 0).and_then(group_of);
        }
        if line.contains("@test") {
            if let Some(test) = js_regex!(r#"^(\s*)@test\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')\s*\{(.*)$"#).exec(line, 0) {
                let name = format!("__bats_test_{}", self.titles.len() + 1);
                let part = |n| test.get(n).unwrap_or("");
                let head = [part(1), &name, "() {", part(4)].concat();
                self.titles.insert(name, title(test.get(2).unwrap_or(part(3))));
                return head.into();
            }
        }
        if line.contains("run") {
            if let Some(run) = js_regex!(
                r#"^((?:[ \t]*[A-Za-z_]\w*=(?:"[^"\n]*"|'[^'\n]*'|[^\s"']*)(?=[ \t]))*[ \t]*)run((?:\s+(?:!|-\d+|--[A-Za-z-]+))*)(?=\s+[^\s;|&<>()])"#
            )
            .exec(line, 0)
            {
                let (before, rest) = (run.get(1).unwrap_or(""), &line[run.end()..]);
                match js_regex!(r#"^\s+["']?((?:\$\{?BATS_TEST_DIRNAME\}?\/|\.{1,2}\/)?(?:[\w.+-]+\/)+[\w+-]+)["']?(?:\s|$)"#).first_group(rest) {
                    Some(script) => self.runs.push(runs(script_path(script), row)),
                    None => self.on_path(rest, row),
                }
                return [before, &" ".repeat(units(&line[before.len()..run.end()])), rest].concat().into();
            }
        }
        self.on_path(line, row);
        if line.contains("load") {
            if let Some(load) = js_regex!(r#"^(\s*)load(?:\s+(?:"([^"$`\\]+)"|'([^'$`\\]+)'|([^\s"'$`\;|&<>()]+)))\s*(?:#.*)?$"#).exec(line, 0) {
                let name = [2, 3, 4].into_iter().find_map(|n| load.get(n)).unwrap_or("");
                let ending = if name.ends_with(".bash") || name.ends_with(".sh") { "" } else { ".bash" };
                return [load.get(1).unwrap_or(""), "source \"${BATS_TEST_DIRNAME}/", name, ending, "\""].concat().into();
            }
        }
        line.into()
    }

    /// The script that the first word of a command names.
    fn on_path(&mut self, command: &str, row: u32) {
        if self.scripts.is_empty() {
            return;
        }
        let word = js_regex!(r"^[ \t]*([\w.+-]+)(?=[ \t;|&]|$)").first_group(command);
        if let Some(script) = word.and_then(|word| self.scripts.get(word)) {
            self.runs.push(runs(script.to_string(), row));
        }
    }
}

fn runs(source: String, line: u32) -> Import<'static> {
    Import { runs: Some(Runs::BeforeTheLine), ..Import::new(source, line) }
}

fn title(written: &str) -> String {
    let title = js_regex!(r"\\(.)", "g").replace(written, "$1");
    trim(&js_regex!(r"\s+", "g").replace(&*title, " ")).to_string()
}

/// A path as the imports of a script have it: `./` is the folder of the test, and one without is from where the test runs.
// port: src/extractors/plugins/bash/bats.ts#scriptPath@25ac52611a0d
fn script_path(written: &str) -> String {
    let Some(own) = js_regex!(r"^\$\{?BATS_TEST_DIRNAME\}?\/").exec(written, 0) else {
        return js_regex!(r"^\.\/(?!\.\.?\/)").replace(written, "");
    };
    let rest = &written[own.end()..];
    [if rest.starts_with("../") { "" } else { "./" }, rest].concat()
}

/// Says of the functions which are tests, and adds what those run.
fn name_tests(found: &mut Found, titles: LookupMap<String, String>, runs: Vec<Import<'static>>) {
    found.imports.extend(runs);
    for function in &mut found.functions {
        // A test that could not be read as a function is still a command of the file.
        function.calls.retain(|call| !js_regex!(r"^__bats_test_\d+$").test(&*call.name));
        if let Some(title) = titles.get(function.name).filter(|title| !title.is_empty()) {
            function.title = Some(title.clone());
            function.test = Some(TestCase::Case);
        } else if matches!(function.name, "setup" | "teardown" | "setup_file" | "teardown_file" | "setup_suite" | "teardown_suite") {
            function.test = Some(TestCase::Hook);
        }
    }
}
