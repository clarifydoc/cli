//! Functions that a component is given in an object of options.
//!
//! `modal.open(ConfirmBox, { onConfirm: saveClub })`: the component reads them as its properties. A function that stands there
//! itself has no name of its own, so the one around the call stands for it.

use file_core::without_comments_and_strings;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{trim, trim_start};

use crate::node_utils::{is_capital, is_name};
use crate::records::{Analysis, Function, FunctionProp, Text, SETUP};
use crate::shared::text_scan::{matching_bracket, LineStarts};

// port: src/extractors/plugins/javascript/option-callbacks.ts#extractOptionCallbacks@b52f696b016c
// port: src/extractors/plugins/javascript/option-callbacks.ts#blank@42ea8aaebada
pub fn extract_option_callbacks<'t>(script: &str, analysis: &Analysis<'t>) -> Vec<FunctionProp<'t>> {
    if !js_regex!(r"\bon[A-Z]\w*\s*[:,}(]").test(script) {
        return Vec::new();
    }
    let mut imported: LookupMap<&str, &Text<'t>> = LookupMap::new();
    for import in &analysis.imports {
        for name in &import.specifiers {
            imported.insert(name, &import.source);
        }
    }
    if imported.is_empty() {
        return Vec::new();
    }
    let code = without_comments_and_strings(script, b"\"'`");
    let methods = analysis.classes.iter().flat_map(|class| &class.methods);
    let names = analysis.functions.iter().chain(methods).map(|function| function.name.rsplit('.').next().unwrap_or_default());
    let mut own = LookupSet::new();
    names.for_each(|name| {
        own.insert(name);
    });
    let options = Options { lines: LineStarts::of(&code), code: &code, own, functions: &analysis.functions };
    let mut props = Vec::new();
    for call in js_regex!(r"(?:^|[^\w$.])(?:[\w$]+(?:\.[\w$]+)*)\s*\(\s*([A-Z][\w$]*)\s*,\s*(?=\{)", "g").match_all(&*code) {
        let component = call.get(1).unwrap_or_default();
        let Some(source) = imported.get(component).filter(|source| !source.is_empty()) else { continue };
        for (prop, handler, line) in options.handed_at(call.end()) {
            props.push(FunctionProp {
                component: component.to_string().into(),
                prop: prop.to_string().into(),
                handler: handler.to_string().into(),
                line,
                import_source: Some((*source).clone()),
                ..FunctionProp::default()
            });
        }
    }
    props
}

/// What the options of a file are read with.
struct Options<'c, 'a> {
    /// The script without what its comments and strings say.
    code: &'c str,
    lines: LineStarts,
    own: LookupSet<&'a str>,
    functions: &'a [Function<'a>],
}

impl<'c, 'a: 'c> Options<'c, 'a> {
    /// The functions of the object that opens here: the key, the function and the line of each.
    fn handed_at(&self, open: usize) -> Vec<(&'c str, &'c str, u32)> {
        let mut handed = Vec::new();
        let Some(close) = matching_bracket(self.code, open, "") else { return handed };
        for entry in entries_of(self.code, open, close) {
            let value = self.code[entry.start..entry.end].len() - trim_start(&self.code[entry.start..entry.end]).len() + entry.start;
            if holds_props(entry.key) && self.code[value..].starts_with('{') {
                if let Some(close) = matching_bracket(self.code, value, "") {
                    handed.extend(entries_of(self.code, value, close).iter().filter_map(|entry| self.handed(entry)));
                }
            } else {
                handed.extend(self.handed(&entry));
            }
        }
        handed
    }

    /// `/^on[A-Z]\w*$/` is asked of the key.
    fn handed(&self, entry: &Entry<'c>) -> Option<(&'c str, &'c str, u32)> {
        let is_event = entry.key.strip_prefix("on").is_some_and(|name| is_capital(name) && !name.contains('$'));
        if !is_event {
            return None;
        }
        let line = self.lines.line(entry.start);
        let value = if entry.is_shorthand { entry.key } else { trim(&self.code[entry.start..entry.end]) };
        let function = js_regex!(r"^(?:async\s+)?(?:\([^()]*\)|[A-Za-z_$][\w$]*)\s*=>|^(?:async\s+)?function\b|^(?:async\s+)?[\w$]*\s*\([^()]*\)\s*\{");
        let handler = if is_name(value) {
            Some(value).filter(|name| self.own.contains(*name))
        } else {
            self.enclosing(line).filter(|name| !name.is_empty() && function.test(value))
        };
        handler.map(|handler| (entry.key, handler, line))
    }

    /// The shortest function around a line, the first of those that are as short.
    fn enclosing(&self, line: u32) -> Option<&'a str> {
        let around = self.functions.iter().filter(|function| function.name != SETUP && function.line <= line && line <= function.end_line);
        around.min_by_key(|function| function.end_line - function.line).map(|function| &*function.name)
    }
}

/// Whether a key of the options holds the properties of the component.
///
// port: src/extractors/plugins/javascript/option-callbacks.ts#PROPS_KEYS@0e817a2d4701
// port: src/extractors/plugins/javascript/held-functions.ts#PROPS_KEYS@97c18def3d07
pub fn holds_props(key: &str) -> bool {
    matches!(key, "props" | "componentProps" | "propsData" | "attrs")
}

/// An entry of an object: its key, and where its value stands. That of a method begins at the name.
struct Entry<'c> {
    key: &'c str,
    is_shorthand: bool,
    start: usize,
    end: usize,
}

/// The entries of the object between two braces, without those of the objects in it.
///
// port: src/extractors/plugins/javascript/option-callbacks.ts#entriesOf@3f9e7f91fad2
fn entries_of(code: &str, open: usize, close: usize) -> Vec<Entry<'_>> {
    let mut entries = Vec::new();
    let mut take = |start: usize, end: usize| {
        let piece = trim_start(&code[start..end]);
        let at = end - piece.len();
        if let Some(key) = js_regex!(r"^([A-Za-z_$][\w$]*)\s*(:|,|$|\()").exec(piece, 0) {
            let sign = key.get(2).unwrap_or_default();
            entries.push(Entry {
                key: key.get(1).unwrap_or_default(),
                is_shorthand: !matches!(sign, ":" | "("),
                start: if sign == ":" { at + key.end() } else { at },
                end,
            });
        }
    };
    let (mut depth, mut start) = (0, open + 1);
    for (at, byte) in code.as_bytes()[..close].iter().enumerate().skip(open + 1) {
        match byte {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth -= 1,
            b',' if depth == 0 => {
                take(start, at);
                start = at + 1;
            }
            _ => {}
        }
    }
    take(start, close);
    entries
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::records::{Class, Import};

    fn function(name: &str, line: u32, end_line: u32) -> Function<'_> {
        Function { name: name.into(), line, end_line, ..Function::default() }
    }

    fn read(script: &str) -> Vec<String> {
        let analysis = Analysis {
            imports: vec![Import { source: "./EditDialog.vue".into(), specifiers: vec!["EditDialog".into()], ..Import::default() }],
            functions: vec![function(SETUP, 1, 9), function("openAll", 1, 9), function("club.open", 2, 6), function("club.close", 2, 6)],
            classes: vec![Class { methods: vec![function("Club.saveClub", 1, 1)], ..Class::default() }],
            ..Analysis::default()
        };
        let told = |of: FunctionProp| format!("{} {} {} {} {}", of.component, of.prop, of.handler, of.line, of.import_source.unwrap_or_default());
        extract_option_callbacks(script, &analysis).into_iter().map(told).collect()
    }

    #[test]
    fn a_function_of_the_file_is_handed_to_a_dialog() {
        assert_eq!(read("modals.open(EditDialog, { size: 1, onSave: saveClub, onMiss: other })"), ["EditDialog onSave saveClub 1 ./EditDialog.vue"]);
        assert_eq!(read("$q.show ( EditDialog , { onOpen: open })"), ["EditDialog onOpen open 1 ./EditDialog.vue"]);
        assert_eq!(read("open(CarDialog, { onSave: saveClub }); open(EditDialog, [onSave])"), [""; 0]);
    }

    #[test]
    fn a_function_without_a_name_is_told_by_the_one_around_it() {
        for value in
            ["onSave: (club) => 1", "onSave: async club => 1", "onSave: function () {}", "onSave: async function () {}", "async() { }, onSave() { a(b, c) }"]
        {
            assert_eq!(read(&["\n\nopen(EditDialog, {\n", value, " })"].concat()), ["EditDialog onSave club.open 4 ./EditDialog.vue"], "{value}");
        }
        assert_eq!(read("open(EditDialog, { onSave: make(1), on$: () => 1, onsave: () => 1 }, onX(1))"), [""; 0]);
        assert_eq!(read("\n\n\n\n\n\n\n\n\n\nopen(EditDialog, { onSave: () => 1 })"), [""; 0]);
    }

    #[test]
    fn the_properties_may_stand_in_an_object_of_their_own() {
        for key in ["props", "componentProps", "propsData", "attrs"] {
            let script = ["open(EditDialog, { ", key, ": { onSave: saveClub, deep: { onLost: saveClub } }, onOpen: open })"].concat();
            assert_eq!(read(&script), ["EditDialog onSave saveClub 1 ./EditDialog.vue", "EditDialog onOpen open 1 ./EditDialog.vue"], "{key}");
        }
        assert_eq!(read("open(EditDialog, { data: { onSave: saveClub } })"), [""; 0]);
    }
}
