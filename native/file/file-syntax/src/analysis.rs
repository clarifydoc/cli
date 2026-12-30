//! All that is read of a file with a grammar, and its JSON.

use std::borrow::Cow;

use file_core::docs::{DocComments, Docs};
use file_core::{type_references, DataSource, File, FrameworkHints, OfText, Record, Source, Spec, LISTS, SETUP};
use file_tree::{LanguageFn, Reader, Tree};
use js_regex::{js_regex, units};
use lookup::LookupSet;
use model::{trim_start, Kind, Writer};

use crate::calls::classify;
use crate::complexity::Complexity;
use crate::found::{write_function, write_import, Found, Function};

/// What a language with a grammar gives. Its [`Spec`] says the rest: `Spec::read` calls [`analysis`] with this.
pub struct Syntax {
    pub grammar: LanguageFn,
    /// What the language makes of a text before it is parsed. Nothing: it is parsed as it is.
    pub prepare: Option<fn(&File) -> Option<Prepared>>,
    /// Walks the tree, once where that is possible, and gives what it finds.
    pub read: for<'t> fn(&'t Tree<'t>) -> Found<'t>,
    pub complexity: fn() -> &'static Complexity,
    /// The names of what sends requests: such a call is one, as is each member of it.
    pub request_roots: &'static [&'static str],
    pub docs: Option<&'static DocComments>,
}

/// A text that a language has changed before it is parsed. The lines stay where they are.
pub struct Prepared {
    pub text: String,
    /// What is still to be done with what was found, once it is known what each call is (`postExtract` in TypeScript).
    pub finish: Box<dyn FnOnce(&mut Found)>,
}

/// Reads a file: its analysis as JSON, or why it has none.
// port: src/core/file-analyzer.ts#analyzeFileOutcome@4cdd8aa22739
pub fn analysis(file: &File, spec: &Spec, hints: &FrameworkHints, syntax: &Syntax) -> Result<String, String> {
    let (prepared, finish) = syntax.prepare.and_then(|prepare| prepare(file)).map(|prepared| (prepared.text, prepared.finish)).unzip();
    let text = prepared.as_deref().unwrap_or(file.text);
    let mut reader = Reader::new(syntax.grammar).map_err(|error| error.to_string())?;
    let tree = reader.read(text).ok_or("the runtime gives no tree")?;

    let mut found = (syntax.read)(&tree);
    if let Some(why) = found.failed {
        return Err(why.to_string());
    }
    for import in &mut found.imports {
        if let Some((_, name)) = file.renamed.iter().find(|(written, _)| *written == import.source) {
            import.source = Cow::Borrowed(name);
            import.rewritten = true;
        }
    }
    if !found.outside.is_empty() {
        let calls = std::mem::take(&mut found.outside);
        found.functions.insert(0, Function { calls, ..Function::new(SETUP, 1, 1) });
    }
    found.functions.iter_mut().for_each(|function| function.calls.restore());
    classify(&mut found.functions, &found.imports, syntax.request_roots);
    let frameworks = hints.of(found.imports.iter().map(|import| &*import.source));
    if let Some(finish) = finish {
        finish(&mut found);
    }
    found.sources.extend(directives(text));
    if let Some(docs) = syntax.docs {
        // Of the file as it is written: a language that changes the text leaves the lines where they are.
        let docs = Docs::new(file.text, docs);
        for function in found.functions.iter_mut().filter(|function| !function.called().starts_with('<')) {
            function.doc = docs.above(function.line);
        }
    }
    let of_text = OfText::new(&Source::new(file.text), prepared.as_deref().map(Source::new).as_ref(), file, spec);

    // The keys stand as the TypeScript writes them, so that the two give the same bytes.
    // port: src/types/analysis.ts#createEmptyAnalysis@5cfc02d7eac7
    let mut out = Writer::default();
    out.open(Kind::Object);
    out.key("filePath").text(file.path);
    out.key("language").text(file.language);
    out.key("frameworks").list(frameworks, |out, framework| out.text(framework));
    out.key("projectId").text(file.project);
    out.key("imports").list(&found.imports, write_import);
    out.key("exports").list([(); 0], |_, ()| ());
    out.key("functions").list(&found.functions, write_function);
    for key in LISTS {
        let sources: &[DataSource] = if key == "dataSources" { &found.sources } else { &[] };
        out.key(key).list(sources, |out, source| {
            out.open(Kind::Object);
            source.write(out);
            out.close(Kind::Object);
        });
    }
    of_text.write_lines(&mut out);
    if tree.has_error() {
        write_errors(&mut out, &tree, units(text));
    }
    of_text.write_flags(&mut out);
    let measured: Vec<&Function> = found.functions.iter().filter(|function| is_measured(function.called())).collect();
    let complexity = (syntax.complexity)();
    out.some_list("complexities", &measured, |out, function| {
        let measured = complexity.of(&tree, function.line, function.end_line);
        out.open(Kind::Object);
        out.key("functionName").text(function.called());
        out.key("complexity").whole(1 + measured.branches);
        out.key("line").whole(function.line.into());
        out.key("endLine").whole(function.end_line.into());
        out.key("cognitive").whole(measured.cognitive);
        out.key("nestingDepth").whole(measured.depth);
        out.key("paramCount").whole(0);
        out.close(Kind::Object);
    });
    of_text.write_issues(&mut out, file.path);
    // port: src/core/file-analyzer.ts#mergeTypeRefs@5c2a59d395a9
    let mut references = type_references(
        found.functions.iter().map(|function| (function.called(), function.calls.iter().map(|call| (call.name, call.line)))),
        file.owner.unwrap_or(spec).builtin_types,
    );
    let mut seen = LookupSet::default();
    references.retain(|reference| seen.insert((reference.name, reference.line, reference.symbol.clone())));
    if !references.is_empty() {
        out.key("typeReferences").open(Kind::List);
        references.iter().for_each(|reference| reference.write(&mut out, file.path));
        out.close(Kind::List);
    }
    out.close(Kind::Object);
    Ok(out.finish())
}

/// How many errors a tree has, and which part of the text is in them. What is below an error is not looked at.
// port: src/core/coverage.ts#parseErrorsOf@c87fa101b127
fn write_errors(out: &mut Writer, tree: &Tree, length: usize) {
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
    out.key("parseErrors").open(Kind::Object);
    out.key("nodes").whole(errors);
    out.key("missing").whole(missing);
    out.key("ratio").fraction((inside.min(length) as f64 / length.max(1) as f64 * 1000.0).round() / 1000.0);
    out.close(Kind::Object);
}

/// Whether the complexity of a function with this name is one of its own.
// port: src/core/complexity-analyzer.ts#computeComplexity@32a54c12e44f
// port: src/extractors/shared/call-graph.ts#HANDED_ON_NAME@611c0e17a6cc
fn is_measured(name: &str) -> bool {
    !name.starts_with('<') || name != SETUP && !js_regex!(r"^<.+@\d+(?:#\d+)?>$").test(name)
}

/// What the first line of a file says of where it runs.
// port: src/core/file-analyzer.ts#detectDirectives@1de31fde5e9a
fn directives(text: &str) -> impl Iterator<Item = DataSource<'_>> {
    let line = trim_start(text).split('\n').next().unwrap_or_default();
    let said = [("use client", "React Server Component: client boundary"), ("use server", "React Server Component: server action")];
    said.into_iter()
        .filter(move |(name, _)| {
            line.match_indices(name).any(|(at, _)| {
                matches!((line[..at].chars().next_back(), line[at + name.len()..].chars().next()), (Some('\''), Some('\'')) | (Some('"'), Some('"')))
            })
        })
        .map(|(name, target)| DataSource { kind: "prop", name: name.into(), target: target.into(), line: 1, ..DataSource::default() })
}
