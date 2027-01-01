//! The names that a template of Vue binds for what stands in an element: the variables of a loop, and what a slot gives.

use std::rc::Rc;

use file_core::{one_space_a_unit, without_comments_and_strings};
use js_regex::{dynamic, js_regex};
use lookup::LookupMap;
use model::{is_space, trim};

use crate::records::Keyed;
use crate::template_tree::VOID_ELEMENTS;

/// Names that hold in an element.
#[derive(Debug, PartialEq)]
pub struct TemplateScope<'x> {
    pub names: Vec<&'x str>,
    pub of: ScopeOf<'x>,
}

#[derive(Debug, PartialEq)]
pub enum ScopeOf<'x> {
    /// A loop over this expression.
    Loop(&'x str),
    Slot(Slot<'x>),
}

/// What a component gives to one of its slots.
#[derive(Debug, PartialEq)]
pub struct Slot<'x> {
    pub component: &'x str,
    pub name: &'x str,
    /// Which property each name holds. None where one name holds them all (`#default="props"`).
    pub props: Option<Keyed<'x, &'x str>>,
}

/// The scopes that hold at a tag, those of the tag itself among them.
pub type Scopes<'x> = Rc<[Rc<TemplateScope<'x>>]>;

/// The scopes of a template.
#[derive(Default)]
pub struct TemplateScopes<'x> {
    /// By the place where a tag opens, for those with some.
    pub at: LookupMap<usize, Scopes<'x>>,
    /// The loops, each with the bytes of its element.
    pub loops: Vec<(Rc<TemplateScope<'x>>, usize, usize)>,
}

/// A tag that is open.
struct Open<'x> {
    tag: &'x str,
    scopes: Scopes<'x>,
    is_custom: bool,
    the_loop: Option<usize>,
}

// port: src/extractors/plugins/javascript/template-scopes.ts#templateScopes@29990c6d4066
pub fn template_scopes(template: &str) -> TemplateScopes<'_> {
    let mut found = TemplateScopes::default();
    if !js_regex!(r"\bv-for\s*=|\bv-slot\b|\s#[\w-]+|\sv-slot:").test(template) {
        return found;
    }
    let mut open: Vec<Open> = Vec::new();
    for token in js_regex!(r#"<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)\s*>"#, "g").match_all(template) {
        let (tag, attributes) = (token.get(2).unwrap_or_default(), token.get(3).unwrap_or_default());
        if token.get(1) == Some("/") {
            if let Some(at) = open.iter().rposition(|open| open.tag == tag) {
                // An element ends where its tag is closed. One that nothing closes is its opening tag.
                if let Some(the_loop) = open[at].the_loop {
                    found.loops[the_loop].2 = token.end();
                }
                open.truncate(at);
            }
            continue;
        }
        let is_custom = js_regex!(r"^[A-Z]").test(tag) || tag.contains('-') || js_regex!(r"[a-z][A-Z]").test(tag);
        let mut own = Vec::new();
        let mut the_loop = None;
        if let Some(scope) = loop_scope(attributes).map(Rc::new) {
            the_loop = Some(found.loops.len());
            found.loops.push((scope.clone(), token.start(), token.end()));
            own.push(scope);
        }
        own.extend(slot_scope(attributes, || {
            if tag == "template" {
                open.iter().rev().find(|open| open.is_custom).map(|open| open.tag)
            } else {
                is_custom.then_some(tag)
            }
        }));
        let inherited = open.last().map(|open| open.scopes.clone()).unwrap_or_default();
        let scopes = if own.is_empty() { inherited } else { inherited.iter().cloned().chain(own).collect() };
        if !scopes.is_empty() {
            found.at.insert(token.start(), scopes.clone());
        }
        if token.get(4) != Some("/") && !VOID_ELEMENTS.contains(&&*tag.to_lowercase()) {
            open.push(Open { tag, scopes, is_custom, the_loop });
        }
    }
    found
}

fn loop_scope(attributes: &str) -> Option<TemplateScope<'_>> {
    let written = js_regex!(r#"(?:^|\s)v-for\s*=\s*(?:"([^"]*)"|'([^']*)')"#).exec(attributes, 0)?;
    let parts = js_regex!(r"^\s*(?:\(([^)]*)\)|([A-Za-z_$][\w$]*))\s+(?:in|of)\s+([\s\S]+?)\s*$").exec(written.first_of(1..=2)?, 0)?;
    let names: Vec<&str> = parts.first_of(1..=2)?.split(',').map(trim).filter(|name| is_plain_name(name)).collect();
    (!names.is_empty()).then_some(TemplateScope { names, of: ScopeOf::Loop(parts.get(3)?) })
}

/// `/^[A-Za-z_$][\w$]*$/`.
pub fn is_plain_name(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.first().is_some_and(|first| !first.is_ascii_digit()) && bytes.iter().all(|byte| model::is_word_byte(*byte) || *byte == b'$')
}

fn slot_scope<'x>(attributes: &'x str, owner: impl FnOnce() -> Option<&'x str>) -> Option<Rc<TemplateScope<'x>>> {
    let slot = js_regex!(r#"(?:^|\s)(?:v-slot(?::([\w-]+))?|#([\w-]+))\s*=\s*(?:"([^"]*)"|'([^']*)')"#).exec(attributes, 0)?;
    let (component, name, raw) = (owner()?, slot.first_of(1..=2).unwrap_or("default"), slot.first_of(3..=4).unwrap_or_default());
    let (names, props) = match slot_params(raw) {
        Some(params) => (params.iter().map(|(name, _)| *name).collect(), Some(params.into_iter().collect())),
        None => (vec![Some(trim(raw)).filter(|name| is_plain_name(name))?], None),
    };
    Some(Rc::new(TemplateScope { names, of: ScopeOf::Slot(Slot { component, name, props }) }))
}

/// `{ save, label: caption = "x" }`: each name with the property that it holds.
// port: src/extractors/plugins/javascript/template-scopes.ts#slotParams@e5dfece9232f
fn slot_params(raw: &str) -> Option<Vec<(&str, &str)>> {
    let inner = trim(raw).strip_prefix('{')?.strip_suffix('}')?;
    let mut params: Vec<(&str, &str)> = Vec::new();
    for part in inner.split(',') {
        let Some(param) = js_regex!(r"^\s*([A-Za-z_$][\w$]*)\s*(?::\s*([A-Za-z_$][\w$]*))?\s*(?:=.*)?$", "s").exec(part, 0) else { continue };
        let Some(prop) = param.get(1) else { continue };
        let name = param.get(2).unwrap_or(prop);
        match params.iter_mut().find(|(known, _)| *known == name) {
            Some(known) => known.1 = prop,
            None if name != "__proto__" => params.push((name, prop)),
            None => {}
        }
    }
    (!params.is_empty()).then_some(params)
}

/// A variable of a loop over what has a name in the script.
pub struct LoopVariable<'x> {
    pub name: &'x str,
    pub source: String,
    /// The type of the list, where the script states one.
    pub source_type: Option<String>,
    /// Where its element begins and ends in the template.
    pub start: usize,
    pub end: usize,
}

/// The first name of a loop holds the entry; the others are of no use here.
// port: src/extractors/plugins/javascript/template-scopes.ts#templateLoopVariables@2d25a4cf175b
pub fn template_loop_variables<'x>(template: &'x str, script: &str) -> Vec<LoopVariable<'x>> {
    if !js_regex!(r"\bv-for\s*=").test(template) {
        return Vec::new();
    }
    let loops = template_scopes(template).loops.into_iter();
    loops
        .filter_map(|(scope, start, end)| {
            let ScopeOf::Loop(source) = scope.of else { return None };
            if !js_regex!(r"^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*$").test(source) {
                return None;
            }
            let source = js_regex!(r"\?\.", "g").replace(source, ".");
            Some(LoopVariable { name: scope.names[0], source_type: script_type(script, &source), source, start, end })
        })
        .collect()
}

/// The type that a script states for a list, by its name or by `props.<name>`. None where it states several, or one that is
/// not whole on what is read.
// port: src/extractors/plugins/javascript/template-scopes.ts#scriptType@cc3a106998c9
fn script_type(script: &str, chain: &str) -> Option<String> {
    let name = match chain.split_once('.') {
        None => chain,
        Some(("props", name)) if !name.contains('.') => name,
        Some(_) => return None,
    };
    if script.is_empty() || !js_regex!(r"^\w+$").test(name) {
        return None;
    }
    let mut types: Vec<&str> = Vec::new();
    // A bracket in a string or a comment is none.
    let flat = &*blank_strings_and_comments(script);
    let depths = depth_map(flat);
    let declared = dynamic(&format!(r"(?:const|let|var)\s+{name}\s*:\s*"), "g").ok()?;
    for found in declared.match_all(flat).filter(|found| depths[found.start()] == 0) {
        types.push(read_type(flat, script, found.end(), "=")?);
    }
    let held = dynamic(&format!(r"(?:const|let|var)\s+{name}\s*=\s*(?:ref|shallowRef)\s*<"), "g").ok()?;
    let held = held.match_all(flat).filter(|found| depths[found.start()] == 0);
    types.extend(held.filter_map(|found| balanced_angle(script, found.end() - 1)).filter(|of| !of.is_empty()));
    let props = js_regex!(r"defineProps\s*<\s*\{").exec(flat, 0).filter(|props| depths[props.start()] == 0);
    if let Some(body) = props.and_then(|props| Some(props.end()..balanced_braces(flat, props.end() - 1)?)) {
        let (flat, script) = (&flat[body.clone()], &script[body]);
        let depths = depth_map(flat);
        let member = dynamic(&format!(r"(?:readonly\s+)?{name}\??\s*:\s*"), "y").ok()?;
        for at in (0..flat.len()).filter(|at| depths[*at] == 0 && (*at == 0 || b";,\n".contains(&flat.as_bytes()[at - 1]))) {
            let name = at + flat[at..].bytes().take_while(|byte| matches!(byte, b' ' | b'\t')).count();
            if let Some(found) = member.exec_at(flat, name) {
                types.push(read_type(flat, script, found.end(), ";,")?);
            }
        }
    }
    let first = *types.first()?;
    types.iter().all(|of| *of == first).then(|| first.to_string())
}

// port: src/extractors/plugins/javascript/template-scopes.ts#blankStringsAndComments@04f2b6cff689
fn blank_strings_and_comments(text: &str) -> String {
    without_comments_and_strings(text, b"\"'`")
}

/// How many brackets are open at each byte.
// port: src/extractors/plugins/javascript/template-scopes.ts#depthMap@be6d2a803033
fn depth_map(flat: &str) -> Vec<u32> {
    let mut depth = 0u32;
    let depths = flat.bytes().map(|byte| {
        if matches!(byte, b'}' | b')' | b']') {
            depth = depth.saturating_sub(1);
        }
        let here = depth;
        depth += u32::from(matches!(byte, b'{' | b'(' | b'['));
        here
    });
    depths.collect()
}

/// A type up to the first of these signs that stands in no bracket of it, or to the end of its line. None where it is not whole.
// port: src/extractors/plugins/javascript/template-scopes.ts#readType@20c0d721b15e
fn read_type<'x>(flat: &str, original: &'x str, from: usize, stops: &str) -> Option<&'x str> {
    let bytes = flat.as_bytes();
    let of_member = stops.contains(',');
    let mut depth = 0;
    let mut at = from;
    while let Some(&byte) = bytes.get(at) {
        match byte {
            b'=' if bytes.get(at + 1) == Some(&b'>') => at += 1,
            b'<' | b'(' | b'[' | b'{' => depth += 1,
            b'>' if at == 0 || bytes[at - 1] != b'=' => depth -= 1,
            b')' | b']' | b'}' => {
                depth -= 1;
                if depth < 0 {
                    return if of_member { finish_type(original, from, at, flat) } else { None };
                }
            }
            _ if depth == 0 && (stops.as_bytes().contains(&byte) || byte == b'\n') => return finish_type(original, from, at, flat),
            _ => {}
        }
        if depth < 0 {
            return None;
        }
        at += 1;
    }
    if of_member {
        finish_type(original, from, flat.len(), flat)
    } else {
        None
    }
}

// port: src/extractors/plugins/javascript/template-scopes.ts#finishType@3020a85eac4f
fn finish_type<'x>(original: &'x str, from: usize, to: usize, flat: &str) -> Option<&'x str> {
    let of = trim(&original[from..to]);
    if of.is_empty() || js_regex!(r"[|&<,(=:]$").test(of) {
        return None;
    }
    // One that goes on in the next line is read in part.
    let rest = one_space_a_unit(&original[to..], &flat[to..]);
    let next = model::first_units(&rest, 80);
    let next = next.strip_prefix([';', ',']).unwrap_or(next).trim_start_matches(is_space);
    (!next.starts_with(['|', '&'])).then_some(of)
}

/// What stands between a `<` and the `>` that closes it.
// port: src/extractors/plugins/javascript/template-scopes.ts#balancedAngle@9aaa962ec4ad
fn balanced_angle(text: &str, open: usize) -> Option<&str> {
    let bytes = text.as_bytes();
    let mut depth = 0;
    for at in open..bytes.len() {
        match bytes[at] {
            b'<' => depth += 1,
            b'>' if at == 0 || bytes[at - 1] != b'=' => {
                depth -= 1;
                if depth == 0 {
                    return Some(trim(&text[open + 1..at]));
                }
            }
            b'\n' if depth == 0 => return None,
            _ => {}
        }
    }
    None
}

/// Where the brace at `open` is closed.
// port: src/extractors/plugins/javascript/template-scopes.ts#balancedBraces@c77c29a034be
fn balanced_braces(text: &str, open: usize) -> Option<usize> {
    let mut depth = 0;
    let closes = |byte: u8| {
        depth += i32::from(byte == b'{') - i32::from(byte == b'}');
        byte == b'}' && depth == 0
    };
    text.as_bytes()[open..].iter().copied().position(closes).map(|at| open + at)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(template: &str, tag: &str) -> Vec<String> {
        let scopes = template_scopes(template);
        let at = template.find(tag).expect("the tag is there");
        scopes.at.get(&at).map(|scopes| scopes.iter().flat_map(|scope| scope.names.iter().map(|name| name.to_string())).collect()).unwrap_or_default()
    }

    #[test]
    fn a_name_holds_in_the_element_that_binds_it() {
        let template = "<ul><li v-for=\"(club, i) in clubs\"><Kit #default=\"{ save, on: off = 1 }\"><b/></Kit><i/></li><p/></ul>";
        assert_eq!(
            (names(template, "<li"), names(template, "<Kit"), names(template, "<b")),
            (vec!["club".into(), "i".into()], vec!["club".into(), "i".into(), "save".into(), "off".into()], names(template, "<Kit"))
        );
        assert_eq!((names(template, "<i/"), names(template, "<p"), names(template, "<ul")), (names(template, "<li"), vec![], vec![]));
    }

    #[test]
    fn a_slot_is_one_of_the_component_that_it_stands_in() {
        let template = "<Kit><div><template #row=\"props\"><b/></template></div></Kit><div #x=\"a\"></div>";
        let scopes = template_scopes(template);
        let row = scopes.at.get(&template.find("<b").unwrap()).unwrap();
        assert_eq!((row[0].names.clone(), &row[0].of), (vec!["props"], &ScopeOf::Slot(Slot { component: "Kit", name: "row", props: None })));
        assert!(names(template, "<div #x").is_empty());
        assert_eq!(slot_params("{ a: b, c: b }"), Some(vec![("b", "c")]));
    }

    #[test]
    fn a_loop_has_the_type_that_the_script_states() {
        let of = |source: &str, script: &str| {
            template_loop_variables(&format!("<a v-for='c in {source}'></a>"), script).pop().map(|found| (found.source, found.source_type))
        };
        let some = |source: &str, of: &str| Some((source.to_string(), Some(of.to_string())));
        assert_eq!(of("clubs", "const clubs: Record<string, Club>[] = []"), some("clubs", "Record<string, Club>[]"));
        assert_eq!(of("clubs", "const clubs = shallowRef<Club[]>([])"), some("clubs", "Club[]"));
        assert_eq!(of("props?.clubs", "defineProps<{ kit: string; readonly clubs?: Club[] }>()"), some("props.clubs", "Club[]"));
        assert_eq!(of("clubs", "defineProps<{\n  clubs: (a: Kit) => Club\n}>()"), some("clubs", "(a: Kit) => Club"));
        let none = Some(("clubs".to_string(), None));
        assert_eq!(of("clubs", "const clubs: Club |\n Kit = 1"), none);
        assert_eq!(of("clubs", "const clubs: Club\n | Kit = 1"), none);
        assert_eq!(of("clubs", "const clubs: Club[] = 1; let clubs: Kit = 2"), none);
        assert_eq!(of("clubs", "if (a) { const clubs: Club[] = 1 }"), none);
        assert_eq!((of("rows()", ""), of("a.b.c", "const c: Kit = 1")), (None, Some(("a.b.c".into(), None))));
    }

    #[test]
    fn a_loop_goes_as_far_as_its_element() {
        let template = "<ul><li v-for='c in clubs'>a</li><br v-for='k of kits'></ul>";
        let found: Vec<_> = template_loop_variables(template, "").iter().map(|found| &template[found.start..found.end]).collect();
        assert_eq!(found, ["<li v-for='c in clubs'>a</li>", "<br v-for='k of kits'>"]);
    }
}
