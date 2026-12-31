//! All that is read of a file of a language with functions, types and calls, and its JSON.

use std::borrow::Cow;

use file_core::docs::Docs;
use file_core::facts::{CallList, Import, Reaches};
use file_core::{complexity, is_test, write_export, write_record, Answer, Blanked, Facts, File, FrameworkHints, OfText, References, Source, Spec, SETUP};
use js_regex::{js_regex, units};
use lookup::LookupMap;
use model::{is_space, Kind, Writer};

use crate::entities::merge;
use crate::forms::{Blankings, Forms};
use crate::functions::{of_lines, of_tree, setup, structure};
use crate::metrics;
use crate::parsed::{decode, Tree};
use crate::program::{Draft, Language, Program, Texts};
use crate::receivers;
use crate::taint::Taint;

/// The longest text that is parsed, in UTF-16 units.
// port: src/core/file-analyzer.ts#FRONT_END_MAX_CHARS@ef6622b047fa
const LONGEST_PARSED: usize = 2_000_000;

/// Why the functions and calls are those of the lines.
#[derive(Clone, Copy)]
struct Fallback {
    why: &'static str,
    /// How many errors the tree has, in a file that was parsed.
    errors: u32,
}

/// Reads a file: its analysis as JSON, or why there is none.
///
// port: src/core/file-analyzer.ts#readWithParser@9d3b81afc95c
pub fn read<L: Language>(file: &File, spec: &Spec, hints: &FrameworkHints) -> Result<String, Answer> {
    let source = Source::new(file.text);
    let mut of_text = OfText::new(&source, None, file, spec);
    let changed = L::source(file.text);
    let text = normalized(&changed);
    let parsed = if of_text.is_generated() {
        Err(Fallback { why: "generated", errors: 0 })
    } else if units(file.text) > LONGEST_PARSED {
        Err(Fallback { why: "too-large", errors: 0 })
    } else {
        Ok(L::parse(&text).ok_or("the tree could not be made".to_string())?)
    };
    let (tree, fallback) = match &parsed {
        // A tree with an error can give a function the calls of the next one.
        Ok(json) => match decode(json).map_err(|problem| problem.to_string())? {
            Ok(tree) => (Some(tree), None),
            Err(errors) => (None, Some(Fallback { why: "syntax-errors", errors })),
        },
        Err(fallback) => (None, Some(*fallback)),
    };
    // It parses the text itself, and in another spelling: whether that has an error is its own matter.
    let taint = (parsed.is_ok() && !of_text.is_minified() && !is_test(file, spec)).then(|| L::taint(&text)).flatten();
    let taint = taint.map(|mut taint| {
        let lines: Vec<&str> = changed.split('\n').map(|line| line.strip_suffix('\r').unwrap_or(line)).collect();
        of_text.add_tainted(std::mem::take(&mut taint.tainted), &lines);
        taint
    });
    let blankings = |source: &Source| Blankings::new(source.lines().iter().map(|line| &**line), &L::LEXICON, L::call_code);
    let written = blankings(&source);
    let read = matches!(changed, Cow::Owned(_)).then(|| blankings(&Source::new(&changed)));
    let written = written.forms();
    let read = read.as_ref().map(Blankings::forms);
    let texts = Texts { forms: read.as_ref().unwrap_or(&written), written: &written, text: &changed };
    Ok(analysis::<L>(file, spec, hints, texts, OfFile { of_text: &of_text, taint }, tree, fallback))
}

/// What is known of a file before its lines are read.
struct OfFile<'a, 't> {
    of_text: &'a OfText,
    taint: Option<Taint<'t>>,
}

/// The text without a mark of its byte order or of its end, and with `\n` at the end of each line.
///
// port: src/parsers/normalize-source.ts#normalizeSource@bc75fa70fda1
fn normalized(text: &str) -> Cow<'_, str> {
    let text = without_end_mark(text.strip_prefix('\u{feff}').unwrap_or(text));
    if text.contains('\r') {
        js_regex!(r"\r\n?", "g").replace(text, "\n").into()
    } else {
        text.into()
    }
}

/// `text` up to a Ctrl-Z that only blank space or another Ctrl-Z follows.
///
// port: src/parsers/normalize-source.ts#withoutEndMark@33c687db9a60
fn without_end_mark(text: &str) -> &str {
    let blank = text.trim_end_matches(|c| matches!(c, '\x1a' | '\0') || is_space(c)).len();
    text[blank..].find('\x1a').map_or(text, |mark| &text[..blank + mark])
}

// port: src/core/regex-extractor.ts#extractWithRegex@7a83b8d36ec7
// port: src/core/regex-file.ts#analyzeRegexFile@7ad83ae1cc50
fn analysis<'t, L: Language>(
    file: &File<'t>,
    spec: &Spec,
    hints: &FrameworkHints,
    texts: Texts<'t>,
    OfFile { of_text, taint }: OfFile,
    tree: Option<Tree<'t>>,
    fallback: Option<Fallback>,
) -> String {
    let forms = texts.forms;
    let program = L::Reading::new(texts, file);
    let mut draft = Draft { is_parsed: tree.is_some(), ..Draft::default() };
    let mut outside = None;
    let mut flow = Vec::new();
    match tree {
        Some(tree) => {
            draft.functions = of_tree::<L>(forms, &program, tree.functions);
            outside = Some(tree.outside);
            flow = tree.flow;
        }
        None => draft.functions = of_lines::<L>(forms, &program),
    }
    structure(&program, &mut draft);
    let mut imports = program.imports();
    // port: src/extractors/plugins/shared/regex-base.ts#deriveExportsFromFnClasses@b2e56af745a9
    let exported = draft.functions.iter().filter(|function| function.is_exported).map(|function| (function.name.clone(), "function", function.line));
    let exports: Vec<_> = exported.chain(draft.classes.iter().map(|class| (class.name.clone(), "class", class.line))).collect();
    let in_test = is_test(file, spec);
    let mut facts = Facts::new(file.path, in_test, file.builtin_types);
    if !in_test {
        program.routes(&mut draft, &mut facts);
    }
    let data = program.data_sources(&draft, &mut facts);
    program.finish(&mut draft);
    if let Some(setup) = setup::<L>(forms, &draft, outside, &data) {
        draft.functions.insert(0, setup);
    }
    program.lists(&draft, &mut facts);
    let found = program.entities(&mut draft);
    let relations = merge(&mut draft.classes, found);
    facts.list("entityRelations", &relations);
    receivers::restore::<L>(&mut draft, &imports, file.builtin_types);
    if L::FOLLOWS_IMPORTS {
        follow_imports(&mut draft, &imports);
    }
    facts.after();
    program.settle(&mut draft, &imports, &mut facts);
    for import in &mut imports {
        if let Some((_, name)) = file.renamed.iter().find(|(written, _)| *written == import.source) {
            import.source = Cow::Borrowed(name);
            import.rewritten = true;
        }
    }
    // Of the file as it is written: a long line is cut in the lines that are read.
    let docs = Docs::new(file.text, L::DOCS);
    draft.functions.iter_mut().filter(|function| !function.name.starts_with('<')).for_each(|function| function.doc = docs.above(function.line));
    for class in &mut draft.classes {
        class.doc = docs.above(class.line);
        class.methods.iter_mut().for_each(|method| method.doc = docs.above(method.line));
    }

    // The keys stand as the TypeScript writes them, so that the two give the same bytes.
    // port: src/types/analysis.ts#createEmptyAnalysis@5cfc02d7eac7
    // port: src/core/output-writer.ts#serializeFileAnalysis@94c93c3b5578
    let mut out = Writer::default();
    out.open(Kind::Object);
    out.key("filePath").text(file.path);
    out.key("language").text(file.language);
    out.key("frameworks").list(frameworks(hints, &imports), |out, framework| out.text(framework));
    out.key("projectId").text(file.project);
    out.key("imports").list(&imports, write_record);
    out.key("exports").open(Kind::List);
    exports.iter().for_each(|(name, kind, line)| write_export(&mut out, name, kind, *line));
    out.close(Kind::List);
    out.key("functions").list(&draft.functions, write_record);
    out.key("classes").list(&draft.classes, write_record);
    facts.write_first_lists(&mut out);
    out.some_list("moduleValueFlow", &flow, write_record);
    facts.write_further_lists(&mut out);
    out.key("frontEnd").object(|out| {
        out.key("parser").text("tree-sitter");
        out.key("grammar").text(L::GRAMMAR);
        if let Some(Fallback { why, errors }) = fallback {
            out.key("fallback").text(why);
            if errors > 0 {
                out.key("syntaxErrors").whole(errors.into());
            }
        }
    });
    facts.write_own_lists(&mut out);
    program.flags(&mut out);
    of_text.write_lines(&mut out);
    of_text.write_flags(&mut out);
    // Behind `vendored`: a file with one of the other two flags has none.
    if let Some(taint) = taint {
        taint.write(&mut out);
    }
    of_text.write_issues(&mut out, file.path);
    let mut references = References::new(file.path, file.builtin_types);
    references.classes(&draft.classes, &relations);
    draft.functions.iter().for_each(|function| references.function(function));
    references.write(&mut out);
    write_complexities::<L>(&mut out, forms, &draft);
    write_warnings(&mut out, &imports);
    out.close(Kind::Object);
    out.finish()
}

/// What an analysis says that cannot be so. A damaged text can import nothing; all else is as it has to be.
///
// port: src/core/fileanalysis-validator.ts#validateFileAnalysis@16b1b45a4df8
fn write_warnings(out: &mut Writer, imports: &[Import]) {
    let nameless: Vec<_> = imports.iter().enumerate().filter(|(_, import)| import.source.is_empty()).map(|(at, _)| at).collect();
    out.some_list("extractorWarnings", &nameless, |out, at| {
        out.object(|out| {
            out.key("field").text(&format!("imports[{at}].source"));
            out.key("message").text("empty import source");
        });
    });
}

/// A bare call of a name that the file imports is one of what it loads there. A name that it declares itself is its own.
///
// port: src/core/regex-file.ts#importedNameCalls@9e1b12a741c8
fn follow_imports<'t>(draft: &mut Draft<'t>, imports: &[Import<'t>]) {
    let mut imported: LookupMap<Cow<'t, str>, Cow<'t, str>> = LookupMap::new();
    for import in imports {
        for name in &import.specifiers {
            imported.entry(name.clone()).or_insert_with(|| import.source.clone());
        }
    }
    for own in draft.functions.iter().map(|function| &function.name).chain(draft.classes.iter().map(|class| &class.name)) {
        imported.remove(own);
    }
    if imported.is_empty() {
        return;
    }
    let follow = |calls: &mut CallList<'t>| {
        for call in calls.iter_mut().filter(|call| call.target().is_none()) {
            // An import of nothing names no file.
            if let Some(source) = imported.get(&call.name).filter(|source| !source.is_empty()) {
                call.facts_mut().reaches = Reaches::CrossFile { target: source.clone(), confidence: "EXTRACTED" };
            }
        }
    };
    draft.members_mut().for_each(|function| follow(&mut function.calls));
    draft.routes.iter_mut().for_each(|route| follow(&mut route.calls));
}

/// The frameworks that the imports tell of, by the names that the project has for them.
fn frameworks<'h>(hints: &'h FrameworkHints, imports: &[Import]) -> Vec<&'h str> {
    hints.of(imports.iter().map(|import| &*import.source))
}

// port: src/core/complexity-regex.ts#computeRegexComplexity@262c3bdf3cbc
fn write_complexities<L: Language>(out: &mut Writer, forms: &Forms, draft: &Draft) {
    let mut blanked = Blanked::default();
    let functions = draft.functions.iter().map(|function| (None, function));
    let methods = draft.classes.iter().flat_map(|class| class.methods.iter().map(|method| (Some(&*class.name), method)));
    // The body of a suite is its tests, and each of them is measured.
    let is_measured = |function: &crate::Function| {
        function.end_line >= function.line && function.name != SETUP && function.test.as_ref().is_none_or(|test| test.kind != "suite")
    };
    let measured: Vec<_> = functions.chain(methods).filter(|(_, function)| is_measured(function)).collect();
    out.some_list("complexities", &measured, |out, (class, function)| {
        out.object(|out| {
            match class {
                Some(class) => out.key("functionName").text(&[class, ".", &function.name].concat()),
                None => out.key("functionName").text(&function.name),
            }
            let measured = metrics::of::<L>(forms, function.line, function.end_line);
            let decisions = measured.as_ref().and_then(|measured| measured.decisions);
            let ways =
                decisions.map_or_else(|| complexity(&forms.raw, function.line, function.end_line, L::CONDITIONALS, &mut blanked), |decisions| 1 + decisions);
            out.key("complexity").whole(ways.into());
            out.key("line").whole(function.line.into());
            out.key("endLine").whole(function.end_line.into());
            if let Some(measured) = measured {
                out.key("cognitive").whole(measured.cognitive.into());
                out.key("nestingDepth").whole(measured.nesting_depth.into());
            }
            out.key("paramCount").whole(function.params.len() as i64);
            out.key("approximate").boolean(true);
        });
    });
}

#[cfg(test)]
mod tests {
    use super::normalized;

    #[test]
    fn a_text_ends_at_the_mark_of_its_end() {
        assert_eq!(normalized("\u{feff}club\r\nplayer\r"), "club\nplayer\n");
        assert_eq!(normalized("club\r\n\x1a"), "club\n");
        assert_eq!(normalized("club \x1a\n\0\x1a \0"), "club ");
        assert_eq!(normalized("club\x1aplayer\n\0"), "club\x1aplayer\n\0");
        assert_eq!(normalized("\x1a"), "");
    }
}
