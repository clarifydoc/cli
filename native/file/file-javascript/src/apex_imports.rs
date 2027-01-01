//! Methods of Apex that a component of Lightning takes as functions: `import getClubs from '@salesforce/apex/ClubController.getClubs'`.

use file_core::{without_comments, File, SETUP};
use js_regex::{js_regex, units};
use lookup::LookupMap;

use crate::node_utils::owned;
use crate::prepare::{then_finish, Outcome};
use crate::records::{Analysis, Call, Calls, Function, Kind, Text};
use crate::shared::text_scan::LineStarts;

/// Whether a module is a method of Apex.
///
// port: src/extractors/plugins/javascript/apex-imports.ts#apexImportTarget@c166aeb65d56
fn is_apex(source: &str) -> bool {
    js_regex!(r"^@salesforce\/apex(?:Continuation)?\/(?:[\w]+\.)*([A-Za-z]\w*)\.([A-Za-z]\w*)$").test(source)
}

/// A method that a component is wired to is called when the component is shown.
///
// port: src/extractors/plugins/javascript/apex-imports.ts#withWiredAdapters@6087efa7783d
pub fn with_wired_adapters<'t>(prepared: Option<Outcome<'t>>, file: &File<'t>, language: &'static str) -> Option<Outcome<'t>> {
    let raw = file.text;
    if !raw.contains("@salesforce/apex") || !raw.contains("@wire") {
        return prepared;
    }
    then_finish(prepared, file, language, move |analysis, _| add_wired_adapter_calls(analysis, raw))
}

// port: src/extractors/plugins/javascript/apex-imports.ts#addWiredAdapterCalls@e06430c81891
// port: src/extractors/plugins/javascript/apex-imports.ts#WIRE@7be9381fbc39
fn add_wired_adapter_calls<'t>(analysis: &mut Analysis<'t>, raw: &'t str) {
    let mut bound: LookupMap<Text, Text> = LookupMap::default();
    for import in analysis.imports.iter().filter(|import| is_apex(&import.source)) {
        for name in &import.specifiers {
            bound.insert(name.clone(), import.source.clone());
        }
    }
    if bound.is_empty() {
        return;
    }
    let lines = LineStarts::of(raw);
    for wire in js_regex!(r"@wire\(\s*([A-Za-z_$][\w$]*)\s*[,)]", "g").match_all(&*without_comments(raw, b"\"'`")) {
        let name = wire.get(1).unwrap_or_default();
        let Some(target) = bound.get(name) else { continue };
        let line = lines.line(wire.start());
        let start = lines.start(line).unwrap_or(0);
        let column = units(&raw[start..wire.start()]) + wire.as_str().find(name).unwrap_or(0);
        let call = Call {
            name: owned(name),
            kind: Kind::CrossFile,
            target: Some(target.clone()),
            line,
            column: Some(column as u32),
            argument_count: Some(1),
            confidence: Some("EXTRACTED"),
            ..Call::default()
        };
        match analysis.functions.iter_mut().find(|function| function.name == SETUP) {
            Some(setup) => setup.calls.push(call),
            None => analysis.functions.insert(0, Function::setup(Calls::from(vec![call]))),
        }
    }
}
