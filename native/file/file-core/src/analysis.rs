//! All that is read of one file, and its JSON.

use std::ops::Range;

use model::{Kind, Value, Writer};

use crate::code::Blanked;
use crate::facts::{Function, Param};
use crate::flags;
use crate::frameworks::FrameworkHints;
use crate::functions::{functions, setup};
use crate::indented::indented;
use crate::lines::Texts;
use crate::marks::Marks;
use crate::measures::{complexities, type_references};
use crate::security::scan;
use crate::spec::{imports, Spec};
use crate::Source;

/// A file and what the project says of it.
#[derive(Clone, Copy)]
pub struct File<'a> {
    pub text: &'a str,
    pub path: &'a str,
    pub language: &'a str,
    /// The part of the project the file lies in.
    pub project: &'a str,
    /// The folders that the project has declared test code.
    pub test_directories: &'a [&'a str],
}

/// The analysis of a file as JSON, with the places that a rewritten import changes.
#[derive(Default)]
pub struct Written {
    pub json: String,
    imports: Vec<ImportPlace>,
}

/// Where the source of an import stands with its quotes, and where the import ends.
struct ImportPlace {
    source: Range<usize>,
    end: usize,
}

impl Written {
    /// Lays the JSON out with a value on each line. No import can be rewritten any more.
    pub fn indent(&mut self) {
        self.json = indented(&self.json);
        self.imports.clear();
    }

    /// Gives imports another source, in their order: each is the number of the import and the new text.
    pub fn rewrite(&mut self, sources: &[(usize, &str)]) -> Result<(), String> {
        let mut json = Writer::default();
        let mut from = 0;
        let mut empty = Vec::new();
        for (n, source) in sources {
            let place = self.imports.get(*n).filter(|place| place.source.start >= from).ok_or_else(|| format!("no import {n} is next"))?;
            json.json(&self.json[from..place.source.start]);
            json.text(source);
            json.json(&self.json[place.source.end..place.end]);
            json.json(",\"rewritten\":true");
            from = place.end;
            if source.is_empty() {
                empty.push(*n);
            }
        }
        json.json(&self.json[from..]);
        self.json = json.finish();
        self.imports.clear();
        self.warn(&empty);
        Ok(())
    }

    /// States the imports that name nothing.
    ///
    // port: src/core/fileanalysis-validator.ts#validateFileAnalysis@16b1b45a4df8
    fn warn(&mut self, empty: &[usize]) {
        if empty.is_empty() {
            return;
        }
        let end = self.json.pop();
        let warnings: Vec<String> = empty.iter().map(|n| format!("{{\"field\":\"imports[{n}].source\",\"message\":\"empty import source\"}}")).collect();
        self.json.push_str(&format!(",\"extractorWarnings\":[{}]", warnings.join(",")));
        self.json.extend(end);
    }
}

/// Reads a file of a language.
///
// port: src/core/regex-extractor.ts#extractWithRegex@75acc6731223
pub fn read(file: &File, spec: &Spec, hints: &FrameworkHints) -> Written {
    let source = Source::new(file.text);
    let marks = Marks::of(file.text);
    let flags = flags::of(&source, &marks);
    let issues = scan(&source, &marks, &flags, flags::is_test_file(file.path, file.test_directories));
    let texts = Texts::of(&source);
    let lines = texts.lines();
    let mut blanked = Blanked::default();
    let mut functions = functions(&lines, spec, &mut blanked);
    let imports = imports(&lines, spec);
    let setup = setup(&lines, &functions, spec, &mut blanked);
    let complexities = complexities(&lines, &functions, &mut blanked);
    let exported = usize::from(setup.is_some());
    if let Some(setup) = setup {
        functions.insert(0, setup);
    }

    // The keys stand as the TypeScript writes them, so that the two give the same bytes.
    // port: src/types/analysis.ts#createEmptyAnalysis@5cfc02d7eac7
    // port: src/core/output-writer.ts#serializeFileAnalysis@94c93c3b5578
    let mut out = Writer::default();
    let mut places = Vec::new();
    out.open(Kind::Object);
    text(&mut out, "filePath", file.path);
    text(&mut out, "language", file.language);
    list(&mut out, "frameworks", hints.of(imports.iter().map(|import| &*import.source)), |out, framework| out.text(framework));
    text(&mut out, "projectId", file.project);
    list(&mut out, "imports", &imports, |out, import| {
        out.open(Kind::Object);
        out.key("source");
        let start = out.len();
        out.text(&import.source);
        let source = start..out.len();
        list(out, "specifiers", &import.specifiers, |out, name| out.text(name));
        flag(out, "isDefault", false);
        flag(out, "isNamespace", false);
        flag(out, "isType", false);
        whole(out, "line", import.line);
        places.push(ImportPlace { source, end: out.len() });
        out.close(Kind::Object);
    });
    // port: src/extractors/plugins/shared/regex-base.ts#deriveExportsFromFnClasses@b2e56af745a9
    list(&mut out, "exports", &functions[exported..], |out, function| {
        out.open(Kind::Object);
        text(out, "name", function.name);
        text(out, "kind", "function");
        whole(out, "line", function.line);
        out.close(Kind::Object);
    });
    list(&mut out, "functions", functions.iter().enumerate(), |out, (n, function)| write_function(out, function, n >= exported));
    for empty in ["classes", "routes", "dataSources", "dataMutations", "subComponents", "interactiveElements", "templateTree", "events", "screens"] {
        list(&mut out, empty, [(); 0], |_, ()| ());
    }
    whole(&mut out, "lineCount", flags.lines as u32);
    for (key, is) in [("minified", flags.minified), ("vendored", flags.vendored), ("generated", flags.generated)] {
        if is {
            flag(&mut out, key, true);
        }
    }
    some_list(&mut out, "securityIssues", &issues, |out, issue| {
        out.open(Kind::Object);
        out.key("category");
        issue.category.write(out, &());
        out.key("severity");
        issue.severity.write(out, &());
        text(out, "message", &issue.message);
        text(out, "filePath", file.path);
        whole(out, "line", issue.line as u32);
        text(out, "snippet", &issue.snippet);
        if let Some(cwe) = issue.cwe {
            text(out, "cwe", cwe);
        }
        out.close(Kind::Object);
    });
    some_list(&mut out, "typeReferences", &type_references(&functions), |out, reference| {
        out.open(Kind::Object);
        text(out, "rawType", reference.name);
        text(out, "typeName", reference.name);
        text(out, "usageKind", "instantiation");
        text(out, "sourceFile", file.path);
        whole(out, "sourceLine", reference.line);
        text(out, "sourceSymbol", reference.function);
        text(out, "confidence", "INFERRED");
        out.close(Kind::Object);
    });
    some_list(&mut out, "complexities", &complexities, |out, complexity| {
        out.open(Kind::Object);
        text(out, "functionName", complexity.function);
        whole(out, "complexity", complexity.value);
        whole(out, "line", complexity.line);
        whole(out, "endLine", complexity.end_line);
        whole(out, "paramCount", complexity.params as u32);
        flag(out, "approximate", true);
        out.close(Kind::Object);
    });
    out.close(Kind::Object);
    Written { json: out.finish(), imports: places }
}

fn write_function(out: &mut Writer, function: &Function, exported: bool) {
    out.open(Kind::Object);
    text(out, "name", function.name);
    list(out, "params", &function.params, |out, Param { name, default }| {
        out.open(Kind::Object);
        text(out, "name", name);
        out.key("type");
        out.null();
        out.key("defaultValue");
        match default {
            Some(default) => out.text(default),
            None => out.null(),
        }
        out.close(Kind::Object);
    });
    out.key("returnType");
    out.null();
    flag(out, "isAsync", false);
    flag(out, "isExported", exported);
    list(out, "decorators", [(); 0], |_, ()| ());
    list(out, "calls", &function.calls, |out, call| {
        out.open(Kind::Object);
        text(out, "name", &call.name);
        text(out, "kind", "internal");
        out.key("target");
        out.null();
        whole(out, "line", call.line);
        whole(out, "column", call.column);
        out.close(Kind::Object);
    });
    whole(out, "line", function.line);
    whole(out, "endLine", function.end_line);
    out.close(Kind::Object);
}

fn text(out: &mut Writer, key: &str, value: &str) {
    out.key(key);
    out.text(value);
}

fn whole(out: &mut Writer, key: &str, value: u32) {
    out.key(key);
    out.whole(i64::from(value));
}

fn flag(out: &mut Writer, key: &str, value: bool) {
    out.key(key);
    out.boolean(value);
}

fn list<T>(out: &mut Writer, key: &str, items: impl IntoIterator<Item = T>, mut write: impl FnMut(&mut Writer, T)) {
    out.key(key);
    out.open(Kind::List);
    for item in items {
        out.item();
        write(out, item);
    }
    out.close(Kind::List);
}

/// A list that is not written where it is empty.
fn some_list<T>(out: &mut Writer, key: &str, items: &[T], write: impl FnMut(&mut Writer, &T)) {
    if !items.is_empty() {
        list(out, key, items, write);
    }
}
