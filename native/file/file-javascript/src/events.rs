//! Events that a component sends to the one around it.

use std::borrow::Cow;

use js_regex::{built, dynamic, escape, js_regex, JsRegex};
use lookup::LookupMap;
use model::{trim, trim_end};

use crate::index::{Index, Names};
use crate::records::{Event, Keyed, Param, Text};
use crate::shared::text_scan::LineStarts;

/// Where a file sends events whose names it does not write, and the names that stand elsewhere in it.
#[derive(Default)]
pub struct DynamicEmits<'t> {
    pub lines: Vec<u32>,
    pub literals: Vec<Text<'t>>,
}

// port: src/extractors/plugins/javascript/events.ts#extractEvents@498848847d99
pub fn extract_events<'t>(index: &Index<'t>) -> Vec<Event<'t>> {
    match emit_constants(index.text) {
        Cow::Borrowed(text) => events_of(text),
        Cow::Owned(text) => events_of(&text).into_iter().map(own).collect(),
    }
}

/// An event that keeps nothing of the text it was read from.
fn own(event: Event) -> Event<'static> {
    let own = |text: Text| Text::Owned(text.into_owned());
    let params = event.params.into_iter().map(|param| Param { name: own(param.name), of: param.of.map(own), ..Param::default() });
    Event { name: own(event.name), params: params.collect(), line: event.line, sites: event.sites }
}

fn events_of(text: &str) -> Vec<Event<'_>> {
    let mut events = Events { lines: LineStarts::of(text), list: Vec::new(), seen: Names::default() };
    events.of_signatures(text);
    events.of_arrays(text);
    events.of_calls(text);
    let outputs = events.of_outputs(text);

    let Events { lines, mut list, .. } = events;
    // An event stands where it is sent first, and every other place that sends it is named too.
    let mut sent: LookupMap<&str, Vec<u32>> = LookupMap::new();
    let mut record = |name, at| {
        let (sites, line) = (sent.entry(name).or_default(), lines.line(at));
        if sites.last() != Some(&line) {
            sites.push(line);
        }
    };
    for call in emit_call().match_all(text) {
        record(call.get(1).unwrap_or_default(), call.start());
    }
    for (name, field) in outputs {
        for call in output_emit(field).match_all(text) {
            record(name, call.start());
        }
    }
    for event in &mut list {
        if let Some(sites) = sent.get(&*event.name) {
            event.line = sites[0];
            if sites.len() > 1 {
                event.sites.clone_from(sites);
            }
        }
    }
    list
}

/// `emit(UPLOAD)` with `const UPLOAD = "upload"` in the file: the call with the text that it names. The ends of the lines stay. A
/// name that the file binds to no text, or twice, is left as it is written.
///
// port: src/extractors/plugins/javascript/events.ts#emitConstants@b9a438571657
fn emit_constants(source: &str) -> Cow<'_, str> {
    if !js_regex!(r"\bemit\s*\(\s*[A-Za-z_$]").test(source) {
        return source.into();
    }
    let mut constants: LookupMap<&str, Option<&str>> = LookupMap::new();
    let declared = js_regex!(
        r#"^[^\S\r\n\u2028\u2029]*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*(?:(['"])([\w:-]+)\2(?:\s+as\s+const)?\s*;?\s*$|[^\n]*)"#,
        "gm"
    );
    for constant in declared.match_all(source) {
        let value = constant.get(3);
        constants.entry(constant.get(1).unwrap_or_default()).and_modify(|value| *value = None).or_insert(value);
    }
    let calls = js_regex!(r"\bemit\s*\(\s*([A-Za-z_$][\w$]*)\s*(?=[,)])", "g");
    let named = |name: &str| constants.get(name).copied().flatten();
    if !calls.match_all(source).any(|call| call.get(1).and_then(named).is_some()) {
        return source.into();
    }
    let replaced = calls.replace_with(source, |call| {
        let name = call.get(1).unwrap_or_default();
        named(name).map_or(Cow::Borrowed(call.as_str()), |value| call.as_str().replacen(name, &format!("\"{value}\""), 1).into())
    });
    replaced.into()
}

/// The name of an event: `save`, `update:task`, `update:model-value`.
///
// port: src/extractors/plugins/javascript/events.ts#EVENT_NAME@fc12005cdd9d
const EVENT_NAME: &str = r"([\w:-]+)";

// port: src/extractors/plugins/javascript/events.ts#EMIT_CALL_RE@fc69f2b1b78c
fn emit_call() -> &'static JsRegex {
    built!(JsRegex::new(&[r#"\bemit\s*\(\s*['"]"#, EVENT_NAME, r#"['"]"#].concat(), "g"))
}

fn quoted_name() -> &'static JsRegex {
    built!(JsRegex::new(&[r#"['"]"#, EVENT_NAME, r#"['"]"#].concat(), "g"))
}

/// The events of a text, each name once.
struct Events<'a> {
    lines: LineStarts,
    list: Vec<Event<'a>>,
    seen: Names<'a>,
}

impl<'a> Events<'a> {
    fn add(&mut self, name: &'a str, params: impl FnOnce() -> Vec<Param<'a>>, at: usize) -> bool {
        let is_new = self.seen.insert(name.into());
        if is_new {
            self.list.push(Event { name: name.into(), params: params(), line: self.lines.line(at), sites: Vec::new() });
        }
        is_new
    }

    /// `defineEmits<{ (e: 'refresh'): void; (e: 'select', id: number): void }>()`.
    ///
    // port: src/extractors/plugins/javascript/events.ts#extractDefineEmitsCallSignatures@cc996f2af021
    fn of_signatures(&mut self, text: &'a str) {
        for block in js_regex!(r"defineEmits\s*<\s*\{([\s\S]*?)\}\s*>", "g").match_all(text) {
            let inside = block.get(1).unwrap_or_default();
            let start = block.start() + block.as_str().find(inside).unwrap_or(0);
            // One signature may name several events: `e: 'create-one' | 'edit-one'`.
            let signature = js_regex!(r#"\(\s*\w+\s*:\s*((?:['"][\w:-]+['"]\s*\|\s*)*['"][\w:-]+['"])(.*?)\)\s*:"#, "g");
            for signature in signature.match_all(inside) {
                for name in quoted_name().match_all(signature.get(1).unwrap_or_default()) {
                    let params = || signature_params(signature.get(2).unwrap_or_default());
                    self.add(name.get(1).unwrap_or_default(), params, start + signature.start());
                }
            }
        }
    }

    /// `defineEmits(['name1', 'name2'])`.
    ///
    // port: src/extractors/plugins/javascript/events.ts#extractDefineEmitsArray@222d593404f2
    fn of_arrays(&mut self, text: &'a str) {
        for array in js_regex!(r"defineEmits\s*\(\s*\[([\s\S]*?)\]\s*\)", "g").match_all(text) {
            for name in quoted_name().match_all(array.get(1).unwrap_or_default()) {
                self.add(name.get(1).unwrap_or_default(), Vec::new, array.start());
            }
        }
    }

    // port: src/extractors/plugins/javascript/events.ts#extractEmitCalls@ccd3c2aede54
    fn of_calls(&mut self, text: &'a str) {
        for call in emit_call().match_all(text) {
            self.add(call.get(1).unwrap_or_default(), Vec::new, call.start());
        }
    }

    /// The outputs of a component of Angular: `read = output<Match>()`, `@Output() deleted = new EventEmitter<number>()`,
    /// `@Output('removed') remove = …`. The names, each with the field that holds it.
    ///
    // port: src/extractors/plugins/javascript/events.ts#extractAngularOutputs@bbf4c772f919
    fn of_outputs(&mut self, text: &'a str) -> Vec<(&'a str, &'a str)> {
        if !js_regex!(r#"from\s+['"]@angular\/core['"]"#).test(text) {
            return Vec::new();
        }
        let outputs = js_regex!(
            r#"(?:@Output\(\s*(?:['"]([\w-]+)['"]\s*)?\)\s*(?:(?:public|private|protected|readonly)\s+)*([A-Za-z_$][\w$]*)(?:\s*(?:[!?]\s*)?:[^=;\n]+)?|(?:(?:public|private|protected|readonly)\s+)*([A-Za-z_$][\w$]*)\s*=\s*(?:output|outputFromObservable)\s*(?:<[\s\S]{0,600}?>\s*)?\()"#,
            "g"
        );
        let mut fields = Vec::new();
        for output in outputs.match_all(text) {
            let field = output.first_of(2..=3).unwrap_or_default();
            let name = output.get(1).unwrap_or(field);
            if self.add(name, Vec::new, output.start()) {
                fields.push((name, field));
            }
        }
        fields
    }
}

/// Where the output that a field holds is sent: `this.read.emit(`, or `.next(`.
///
// port: src/extractors/plugins/javascript/events.ts#outputEmitRe@912827f9575a
fn output_emit(field: &str) -> std::rc::Rc<JsRegex> {
    dynamic(&[r"\b(?:this\.)?", &escape(field), r"\.(?:emit|next)\s*\("].concat(), "g").expect("a name is a pattern")
}

/// What a signature takes behind the name of the event: `, id: number, label: string`.
///
// port: src/extractors/plugins/javascript/events.ts#parseCallSignatureParams@ef0bec532745
fn signature_params(raw: &str) -> Vec<Param<'_>> {
    let parts = raw.split(',').skip(1).map(trim).filter(|part| !part.is_empty());
    let params = parts.map(|part| {
        let (name, of) = part.split_once(':').map_or((part, ""), |(name, of)| (trim(name), trim(of)));
        Param { name: name.into(), of: Some(of).filter(|of| !of.is_empty()).map(Text::Borrowed), ..Param::default() }
    });
    params.collect()
}

/// The lines on which a component sends an event that it does not name (`$emit(button.event)`), and the texts that it gives to a
/// key `event`. A constant that the file binds to a text is a name.
///
// port: src/extractors/plugins/javascript/events.ts#dynamicEmitFacts@283fdac52538
pub fn dynamic_emit_facts<'t>(source: &'t str) -> DynamicEmits<'t> {
    let text = emit_constants(source);
    let mut lines = Vec::new();
    if js_regex!(r"\bemit\s*\(").test(&*text) {
        let starts = LineStarts::of(&text);
        let calls = js_regex!(r"(?:\$emit|(?<![\w$.])emit)\s*\(\s*([A-Za-z_$][\w$]*(?:\.[\w$]+)*)\s*[,)]", "g");
        lines.extend(calls.match_all(&*text).map(|call| starts.line(call.start())));
        lines.dedup();
    }
    let mut literals = Found::default();
    event_literals(source).for_each(|name| literals.add(name.into()));
    DynamicEmits { lines, literals: literals.list }
}

/// The texts of the keys `event`.
fn event_literals(text: &str) -> impl Iterator<Item = &str> {
    js_regex!(r#"(?<![\w$])event\s*:\s*['"]([\w:-]+)['"]"#, "g").match_all(text).filter_map(|key| key.get(1))
}

/// Texts in the order in which they came, each once.
#[derive(Default)]
struct Found<'t> {
    list: Vec<Text<'t>>,
    seen: Names<'t>,
}

impl<'t> Found<'t> {
    fn add(&mut self, text: Text<'t>) {
        if self.seen.insert(text.clone()) {
            self.list.push(text);
        }
    }
}

/// What a script gives to a name, up to the end of the statement: `const buttons = [ … ]`.
///
// port: src/extractors/plugins/javascript/events.ts#declarationText@89867f0dd95e
fn declaration_text<'s>(script: &'s str, name: &str) -> &'s str {
    let head = dynamic(&[r"\b(?:const|let|var)\s+", &escape(name), r"\b[^=\n]*="].concat(), "").expect("a name is a pattern");
    let Some(head) = head.exec(script, 0) else { return "" };
    let (bytes, start) = (script.as_bytes(), head.end());
    let (mut depth, mut quote, mut at) = (0, None, start);
    while let Some(&byte) = bytes.get(at) {
        if let Some(open) = quote {
            if byte == b'\\' {
                at += 1;
            } else if byte == open {
                quote = None;
            }
            at += 1;
            continue;
        }
        match byte {
            b'\'' | b'"' | b'`' => quote = Some(byte),
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth -= 1,
            b';' if depth <= 0 => return &script[start..at],
            b'\n' if depth <= 0 && !goes_on(&script[start..at]) => return &script[start..at],
            _ => {}
        }
        at += 1;
    }
    &script[start..]
}

/// Whether a statement goes on behind its line: `/(?:=>|[,=?:+|&(])\s*$/`.
fn goes_on(line: &str) -> bool {
    let line = trim_end(line);
    line.ends_with("=>") || line.ends_with([',', '=', '?', ':', '+', '|', '&', '('])
}

/// The texts that a template gives to each tag with its bindings (`<ButtonGroup :buttons="buttons">`): those of the keys
/// `event` in the expression, and in what the script declares under the names in it.
///
// port: src/extractors/plugins/javascript/events.ts#tagEventLiterals@7da8abfe442c
pub fn tag_event_literals<'t>(template: &'t str, script: &str) -> Keyed<'t, Vec<Text<'t>>> {
    let mut tags: Keyed<Vec<Text>> = Keyed::default();
    if !js_regex!(r"(?:^|\s)(?::|v-bind)").test(template) {
        return tags;
    }
    let binding = js_regex!(r#"(?:^|\s)(?::[\w.-]+|v-bind(?::[\w.-]+)?)\s*=\s*(?:"([^"]*)"|'([^']*)')"#, "g");
    for tag in js_regex!(r#"<([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)\/?\s*>"#, "g").match_all(template) {
        let name = tag.get(1).unwrap_or_default();
        let mut found = Found::default();
        for binding in binding.match_all(tag.get(2).unwrap_or_default()) {
            let expression = binding.first_of(1..=2).unwrap_or_default();
            event_literals(expression).for_each(|literal| found.add(literal.into()));
            literals_of_names(expression, script, 1, &mut Names::default(), &mut found);
        }
        if !found.list.is_empty() {
            let mut all = Found::default();
            tags.get(name).into_iter().flatten().cloned().chain(found.list).for_each(|literal| all.add(literal));
            tags.set(name, all.list);
        }
    }
    tags
}

/// The texts of what the script declares under the names in a text, and of what stands under the names in that, three deep.
fn literals_of_names<'s>(text: &str, script: &'s str, depth: u32, seen: &mut Names<'s>, found: &mut Found) {
    let text = js_regex!(r"\.\.\.", "g").replace(text, " ");
    for name in js_regex!(r"(?<![\w$.])[A-Za-z_$][\w$]*", "g").match_all(&*text).map(|name| name.as_str()) {
        if !seen.insert(Text::Owned(name.to_owned())) {
            continue;
        }
        let declared = declaration_text(script, name);
        event_literals(declared).for_each(|literal| found.add(Text::Owned(literal.to_owned())));
        if depth < 3 && !declared.is_empty() {
            literals_of_names(declared, script, depth + 1, seen, found);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    #[test]
    fn an_event_has_the_places_that_send_it() {
        let text = r#"import { output } from "@angular/core";
const SAVED = "saved" as const;
const LOST = "lost";
let LOST2 = "x";
defineEmits<{ (e: 'pick' | 'drop', id: number, club: Club): void; (e: 'close'): void }>();
defineEmits(['pick', 'open-club']);
class Table {
  read = output<Match>();
  @Output('removed') remove = new EventEmitter<number>();
  go() {
    this.read.emit(1);
    this.remove.next(2);
    this.read.emit(3); this.read.emit(4);
    emit(SAVED); emit(LOST, 1); emit(LOST2);
    emit('close');
  }
  end() { emit("close"); }
}
"#;
        with_tree(text, |index| {
            let events = extract_events(index);
            let line = |event: &Event| {
                let params: Vec<_> = event.params.iter().map(|param| format!("{}:{}", param.name, param.of.as_deref().unwrap_or("-"))).collect();
                format!("{} {} {:?} {:?}", event.line, event.name, event.sites, params.join(","))
            };
            let expected = [
                r#"5 pick [] "id:number,club:Club""#,
                r#"5 drop [] "id:number,club:Club""#,
                r#"15 close [15, 17] """#,
                r#"6 open-club [] """#,
                r#"14 saved [] """#,
                r#"14 lost [] """#,
                r#"11 read [11, 13] """#,
                r#"12 removed [] """#,
            ];
            assert_eq!(events.iter().map(line).collect::<Vec<_>>(), expected);
        });
    }

    #[test]
    fn a_name_bound_twice_stays_a_name() {
        assert_eq!(emit_constants("const UP = 'up';\nemit(UP, 1)"), "const UP = 'up';\nemit(\"up\", 1)");
        assert_eq!(emit_constants("const UP = 'up';\nconst UP = 'down';\nemit(UP)"), "const UP = 'up';\nconst UP = 'down';\nemit(UP)");
        assert_eq!(emit_constants("const UP = goal;\nemit(UP)"), "const UP = goal;\nemit(UP)");
        assert_eq!(emit_constants("const e = 'up'; \nemit(e)"), "const e = 'up'; \n\"up\"mit(e)");
    }

    #[test]
    fn events_sent_by_data() {
        let text =
            "const UP = \"up\"\n$emit(a.b); emit(UP); emit(row, 1)\nx.emit(row); this.$emit(row)\nconst k = {event: \"a\", b: {event: \"b\"}, event : \"a\"}";
        let facts = dynamic_emit_facts(text);
        assert_eq!((facts.lines, facts.literals), (vec![2, 3], vec!["a".into(), "b".into()]));
    }

    #[test]
    fn the_events_of_a_tag_are_those_of_its_bindings() {
        let template = "<Kit :rows=\"[{event: 'one'}, ...more]\"/><p :a='none'>x</p><Kit v-bind='{event: \"one\"}'></Kit>";
        let script = "const more = [\n  { event: 'two', at: `;` },\n  ...rest,\n];\nlet rest = [{ event: 'three' }];\nconst none =\n [{ event: 'four' }];";
        let tags = tag_event_literals(template, script);
        assert_eq!(tags.get("Kit").map(|events| events.join(" ")).as_deref(), Some("one two three"));
        assert!(tags.get("p").is_none());
    }
}
