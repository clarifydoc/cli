//! All that is read of one file, and its JSON.

use model::{is_test_path, Kind, Value, Writer};

use crate::code::Blanked;
use crate::facts::{Function, Param};
use crate::flags;
use crate::frameworks::FrameworkHints;
use crate::functions::{functions, setup};
use crate::lines::Texts;
use crate::marks::Marks;
use crate::measures::{complexities, type_references};
use crate::security::scan;
use crate::source::Source;
use crate::spec::{imports, Spec};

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
    /// The files that the reading has asked for.
    pub other_files: &'a [OtherFile<'a>],
}

/// Another file of the project, by the path it was asked for with.
#[derive(Debug, PartialEq)]
pub struct OtherFile<'a> {
    pub path: &'a str,
    /// Nothing where there is no such file.
    pub text: Option<&'a str>,
}

/// What a reading comes to.
#[derive(Debug, PartialEq)]
pub enum Answer {
    /// The analysis.
    Json(String),
    /// These files are needed first: the same file is to be read again with them.
    Asks(Vec<String>),
}

/// Reads a file of a language: its analysis as JSON, once the other files it needs are there.
pub fn read(file: &File, spec: &Spec, hints: &FrameworkHints) -> Answer {
    let mut asks: Vec<String> = spec.other_files.map(|of| of(file)).unwrap_or_default();
    asks.retain(|path| file.other_files.iter().all(|other| other.path != path));
    if asks.is_empty() {
        Answer::Json(analysis(file, spec, hints))
    } else {
        Answer::Asks(asks)
    }
}

// port: src/core/regex-extractor.ts#extractWithRegex@75acc6731223
fn analysis(file: &File, spec: &Spec, hints: &FrameworkHints) -> String {
    let source = Source::new(file.text);
    let marks = Marks::of(file.text);
    let flags = flags::of(&source, &marks);
    // No language that is read here has names of tests of its own or folders that are packages.
    let is_test = is_test_path(file.path, file.test_directories.iter().copied(), |_| false, |_| true);
    let issues = scan(&source, &marks, &flags, is_test);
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
    out.open(Kind::Object);
    out.key("filePath").text(file.path);
    out.key("language").text(file.language);
    out.key("frameworks").list(hints.of(imports.iter().map(|import| &*import.source)), |out, framework| out.text(framework));
    out.key("projectId").text(file.project);
    out.key("imports").list(&imports, |out, import| {
        out.open(Kind::Object);
        out.key("source").text(&import.source);
        out.key("specifiers").list(&import.specifiers, |out, name| out.text(name));
        out.key("isDefault").boolean(false);
        out.key("isNamespace").boolean(false);
        out.key("isType").boolean(false);
        out.key("line").whole(import.line.into());
        out.close(Kind::Object);
    });
    // port: src/extractors/plugins/shared/regex-base.ts#deriveExportsFromFnClasses@b2e56af745a9
    out.key("exports").list(&functions[exported..], |out, function| {
        out.open(Kind::Object);
        out.key("name").text(function.name);
        out.key("kind").text("function");
        out.key("line").whole(function.line.into());
        out.close(Kind::Object);
    });
    out.key("functions").list(functions.iter().enumerate(), |out, (n, function)| write_function(out, function, n >= exported));
    for empty in ["classes", "routes", "dataSources", "dataMutations", "subComponents", "interactiveElements", "templateTree", "events", "screens"] {
        out.key(empty).list([(); 0], |_, ()| ());
    }
    out.key("lineCount").whole(flags.lines as i64);
    // port: src/core/file-flags.ts#stampFlags@f9db33a858c9
    for (key, is) in [("minified", flags.minified), ("vendored", flags.vendored), ("generated", flags.generated)] {
        if is {
            out.key(key).boolean(true);
        }
    }
    out.some_list("securityIssues", &issues, |out, issue| {
        out.open(Kind::Object);
        issue.category.write(out.key("category"), &());
        issue.severity.write(out.key("severity"), &());
        out.key("message").text(&issue.message);
        out.key("filePath").text(file.path);
        out.key("line").whole(issue.line as i64);
        out.key("snippet").text(&issue.snippet);
        if let Some(cwe) = issue.cwe {
            out.key("cwe").text(cwe);
        }
        out.close(Kind::Object);
    });
    out.some_list("typeReferences", &type_references(&functions), |out, reference| {
        out.open(Kind::Object);
        out.key("rawType").text(reference.name);
        out.key("typeName").text(reference.name);
        out.key("usageKind").text("instantiation");
        out.key("sourceFile").text(file.path);
        out.key("sourceLine").whole(reference.line.into());
        out.key("sourceSymbol").text(reference.function);
        out.key("confidence").text("INFERRED");
        out.close(Kind::Object);
    });
    let measured: Vec<_> = functions[exported..].iter().zip(complexities).collect();
    out.some_list("complexities", &measured, |out, (function, complexity)| {
        out.open(Kind::Object);
        out.key("functionName").text(function.name);
        out.key("complexity").whole((*complexity).into());
        out.key("line").whole(function.line.into());
        out.key("endLine").whole(function.end_line.into());
        out.key("paramCount").whole(function.params.len() as i64);
        out.key("approximate").boolean(true);
        out.close(Kind::Object);
    });
    out.close(Kind::Object);
    out.finish()
}

fn write_function(out: &mut Writer, function: &Function, exported: bool) {
    out.open(Kind::Object);
    out.key("name").text(function.name);
    out.key("params").list(&function.params, |out, Param { name, default }| {
        out.open(Kind::Object);
        out.key("name").text(name);
        out.key("type").null();
        out.key("defaultValue");
        match default {
            Some(default) => out.text(default),
            None => out.null(),
        }
        out.close(Kind::Object);
    });
    out.key("returnType").null();
    out.key("isAsync").boolean(false);
    out.key("isExported").boolean(exported);
    out.key("decorators").list([(); 0], |_, ()| ());
    out.key("calls").list(&function.calls, |out, call| {
        out.open(Kind::Object);
        out.key("name").text(&call.name);
        out.key("kind").text("internal");
        out.key("target").null();
        out.key("line").whole(call.line.into());
        out.key("column").whole(call.column.into());
        out.close(Kind::Object);
    });
    out.key("line").whole(function.line.into());
    out.key("endLine").whole(function.end_line.into());
    out.close(Kind::Object);
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A language whose files name others, `needs <path>` on a line of its own, and those others again.
    const LEAGUE: Spec = Spec { other_files: Some(needed), ..Spec::NONE };

    fn needed(file: &File) -> Vec<String> {
        let others = file.other_files.iter().filter_map(|other| other.text);
        let lines = std::iter::once(file.text).chain(others).flat_map(str::lines);
        lines.filter_map(|line| line.strip_prefix("needs ")).map(str::to_string).collect()
    }

    #[test]
    fn a_file_is_read_once_the_files_it_needs_are_there() {
        let ask = |text, other_files: &[OtherFile]| {
            read(&File { text, path: "cup", language: "league", project: "root", test_directories: &[], other_files }, &LEAGUE, &FrameworkHints::default())
        };
        let text = "needs club\nneeds gone\n";
        let asks = |paths: &[&str]| Answer::Asks(paths.iter().map(|path| path.to_string()).collect());
        assert_eq!(ask(text, &[]), asks(&["club", "gone"]));
        let club = || OtherFile { path: "club", text: Some("needs player\nneeds club") };
        let gone = || OtherFile { path: "gone", text: None };
        assert_eq!(ask(text, &[club(), gone()]), asks(&["player"]));
        let player = OtherFile { path: "player", text: Some("") };
        assert!(matches!(ask(text, &[club(), gone(), player]), Answer::Json(json) if json.starts_with(r#"{"filePath":"cup""#)));
        assert!(matches!(ask("", &[]), Answer::Json(_)));
    }
}
