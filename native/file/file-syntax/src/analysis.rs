//! All that is read of a file with a grammar, and its JSON.

use std::borrow::Cow;
use std::sync::LazyLock;

use file_core::docs::{DocComments, Docs};
use file_core::{called_types, is_test, write_record, Answer, DataSource, Facts, File, FrameworkHints, Function, OfText, References, Source, Spec, SETUP};
use file_tree::{LanguageFn, Tree};
use js_regex::{js_regex, units};
use lookup::LookupSet;
use model::{trim_start, Kind, Writer};

use crate::calls::classify;
use crate::complexity::Complexity;
use crate::found::Found;

/// What a language with a grammar gives. Its [`Spec`] says the rest: `Spec::read` calls [`analysis`] with this.
pub struct Syntax {
    pub grammar: LanguageFn,
    pub prepare: Option<Prepare>,
    /// Walks the tree, once where that is possible, and gives what it finds.
    pub read: for<'t> fn(&'t Tree<'t>) -> Found<'t>,
    pub complexity: LazyLock<Complexity>,
    /// The names of what sends requests: such a call is one, as is each member of it.
    pub request_roots: &'static [&'static str],
    pub docs: Option<&'static DocComments>,
}

/// What a language makes of a text before it is parsed, nothing where it is parsed as it is, or the paths of the files that
/// are needed for that.
pub type Prepare = fn(&File) -> Result<Option<Prepared>, Vec<String>>;

/// A text that a language has changed before it is parsed. The lines stay where they are.
pub struct Prepared {
    pub text: String,
    /// What is still to be done with what was found, once it is known what each call is (`postExtract` in TypeScript).
    pub finish: Box<dyn FnOnce(&mut Found)>,
}

/// Reads a file: its analysis as JSON, or why there is none yet.
// port: src/core/file-analyzer.ts#readWithGrammar@321086e5d36a
pub fn analysis(file: &File, spec: &Spec, hints: &FrameworkHints, syntax: &Syntax) -> Result<String, Answer> {
    let prepared = syntax.prepare.map_or(Ok(None), |prepare| prepare(file)).map_err(Answer::Asks)?;
    let (prepared, finish) = prepared.map(|prepared| (prepared.text, prepared.finish)).unzip();
    let text = prepared.as_deref().unwrap_or(file.text);
    let tree = file_tree::read(syntax.grammar, text)?;

    let mut found = (syntax.read)(&tree);
    if let Some(why) = found.failed {
        return Err(why.to_string().into());
    }
    for import in &mut found.imports {
        if let Some((_, name)) = file.renamed.iter().find(|(written, _)| *written == import.source) {
            import.source = Cow::Borrowed(name);
            import.rewritten = true;
        }
    }
    if !found.outside.is_empty() {
        let calls = std::mem::take(&mut found.outside);
        found.functions.insert(0, Function::setup(calls));
    }
    found.functions.iter_mut().for_each(|function| function.calls.restore_on_types());
    classify(&mut found.functions, &found.imports, syntax.request_roots);
    let frameworks = hints.of(found.imports.iter().map(|import| &*import.source));
    if let Some(finish) = finish {
        finish(&mut found);
    }
    found.sources.extend(directives(text).map(|(name, target)| DataSource {
        kind: "prop",
        name: name.into(),
        target: Some(target.into()),
        line: 1,
        ..DataSource::default()
    }));
    if let Some(docs) = syntax.docs {
        // Of the file as it is written: a language that changes the text leaves the lines where they are.
        let docs = Docs::new(file.text, docs);
        for function in found.functions.iter_mut().filter(|function| !function.name.starts_with('<')) {
            function.doc = docs.above(function.line);
        }
    }
    let mut facts = Facts::new(file.path, is_test(file, spec), file.builtin_types);
    facts.list("dataSources", &found.sources);
    let of_text = OfText::new(&Source::new(file.text), prepared.as_deref().map(Source::new).as_ref(), file, spec);

    // The keys stand as the TypeScript writes them, so that the two give the same bytes.
    // port: src/types/analysis.ts#createEmptyAnalysis@5cfc02d7eac7
    let mut out = Writer::default();
    out.open(Kind::Object);
    out.key("filePath").text(file.path);
    out.key("language").text(file.language);
    out.key("frameworks").list(frameworks, |out, framework| out.text(framework));
    out.key("projectId").text(file.project);
    out.key("imports").list(&found.imports, write_record);
    out.key("exports").empty_list();
    out.key("functions").list(&found.functions, write_record);
    facts.write_lists(&mut out);
    of_text.write_lines(&mut out);
    if tree.has_error() {
        let errors = parse_errors(&tree);
        out.key("parseErrors").object(|out| {
            out.key("nodes").whole(errors.nodes.into());
            out.key("missing").whole(errors.missing.into());
            out.key("ratio").fraction(errors.ratio);
        });
    }
    of_text.write_flags(&mut out);
    let measured: Vec<&Function> = found.functions.iter().filter(|function| is_measured(&function.name)).collect();
    out.some_list("complexities", &measured, |out, function| {
        let measured = syntax.complexity.of(&tree, function.line, function.end_line);
        out.object(|out| {
            out.key("functionName").text(&function.name);
            out.key("complexity").whole(1 + measured.branches);
            out.key("line").whole(function.line.into());
            out.key("endLine").whole(function.end_line.into());
            out.key("cognitive").whole(measured.cognitive);
            out.key("nestingDepth").whole(measured.depth);
            out.key("paramCount").whole(0);
        });
    });
    of_text.write_issues(&mut out, file.path);
    // port: src/core/file-analyzer.ts#mergeTypeRefs@5c2a59d395a9
    let mut references = References::new(file.path, file.builtin_types);
    let mut seen = LookupSet::default();
    for function in &found.functions {
        for (name, line) in called_types(function.calls.iter().map(|call| (&*call.name, call.line)), file.builtin_types) {
            if seen.insert((name, line, &*function.name)) {
                references.called(name, line, &function.name, None);
            }
        }
    }
    references.write(&mut out);
    out.close(Kind::Object);
    Ok(out.finish())
}

/// What the grammar does not read of a text.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ParseErrors {
    pub nodes: u32,
    pub missing: u32,
    /// The part of the text that is in the errors, to three places.
    pub ratio: f64,
}

/// How many errors a tree has. What is below an error is not looked at.
// port: src/core/coverage.ts#parseErrorsOf@c87fa101b127
pub fn parse_errors(tree: &Tree) -> ParseErrors {
    let (mut errors, mut missing, mut inside) = (0, 0, 0);
    let mut nodes = tree.nodes();
    while let Some(node) = nodes.next() {
        if node.is_error() {
            errors += 1;
            inside += units(node.text());
            nodes.pass(node);
        } else if node.is_missing() {
            missing += 1;
        }
    }
    let length = units(tree.text());
    ParseErrors { nodes: errors, missing, ratio: (inside.min(length) as f64 / length.max(1) as f64 * 1000.0).round() / 1000.0 }
}

/// Whether the complexity of a function with this name is one of its own.
// port: src/core/complexity-analyzer.ts#computeComplexity@32a54c12e44f
// port: src/extractors/shared/call-graph.ts#HANDED_ON_NAME@611c0e17a6cc
pub fn is_measured(name: &str) -> bool {
    !name.starts_with('<') || name != SETUP && !js_regex!(r"^<.+@\d+(?:#\d+)?>$").test(name)
}

/// What the first line of a file says of where it runs: the directive, and what it means.
// port: src/core/file-analyzer.ts#detectDirectives@1de31fde5e9a
pub fn directives(text: &str) -> impl Iterator<Item = (&'static str, &'static str)> + use<'_> {
    let line = trim_start(text).split('\n').next().unwrap_or_default();
    let said = [("use client", "React Server Component: client boundary"), ("use server", "React Server Component: server action")];
    said.into_iter().filter(move |(name, _)| {
        line.match_indices(name).any(|(at, _)| {
            matches!((line[..at].chars().next_back(), line[at + name.len()..].chars().next()), (Some('\''), Some('\'')) | (Some('"'), Some('"')))
        })
    })
}
