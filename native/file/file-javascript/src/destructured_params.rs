//! Parameters that take an object or a list apart.
//!
//! The name of such a parameter is its pattern as it is written: `({ table, onSave = noop }: { table: Table })`. Here stands which
//! names it binds and which types its annotation gives them.

use file_tree::Node;
use js_regex::{dynamic, escape, js_regex};
use lookup::{LookupMap, LookupSet};
use model::{trim, trim_start};

use crate::di::names_receiver_type;
use crate::index::{Index, Names};
use crate::records::{Local, Param};
use crate::syntax::{fields, kinds, Steps};

mod more {
    file_tree::kinds! {
        crate::family();
        kinds: extends_type_clause, intersection_type, object_type;
        fields: ;
    }
}

/// Members in the order in which they are written. One that comes twice keeps its first place and has its last type.
#[derive(Default)]
struct Members {
    rows: Vec<(String, String)>,
    places: LookupMap<String, usize>,
}

impl Members {
    fn set(&mut self, key: &str, of: &str) {
        match self.places.get(key) {
            Some(place) => self.rows[*place].1 = of.to_string(),
            None => {
                self.places.insert(key.to_string(), self.rows.len());
                self.rows.push((key.to_string(), of.to_string()));
            }
        }
    }

    fn get(&self, key: &str) -> Option<&str> {
        self.places.get(key).map(|place| self.rows[*place].1.as_str())
    }
}

/// The parts of a text between the signs of `separators` that stand in no bracket and in no string. The `>` of an arrow closes
/// nothing. A quote behind a backslash ends no string.
///
// port: src/extractors/plugins/javascript/destructured-params.ts#splitDepth@903c698cc472
fn split_depth<'a>(text: &'a str, separators: &[u8], with_angles: bool) -> Vec<&'a str> {
    let bytes = text.as_bytes();
    let (mut parts, mut start, mut depth, mut quote) = (Vec::new(), 0, 0, None);
    for (at, byte) in bytes.iter().copied().enumerate() {
        let before = at.checked_sub(1).map(|before| bytes[before]);
        if let Some(open) = quote {
            if byte == open && before != Some(b'\\') {
                quote = None;
            }
            continue;
        }
        match byte {
            b'\'' | b'"' | b'`' => quote = Some(byte),
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth -= 1,
            b'<' if with_angles => depth += 1,
            b'>' if with_angles && before != Some(b'=') => depth -= 1,
            _ if depth == 0 && separators.contains(&byte) => {
                parts.push(&text[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    parts.push(&text[start..]);
    parts
}

/// Where the `{` at `from` is closed. Strings count for nothing.
///
// port: src/extractors/plugins/javascript/destructured-params.ts#closingBrace@d5cbfb821444
fn closing_brace(text: &str, from: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let (mut depth, mut quote) = (0, None);
    for at in from..bytes.len() {
        let byte = bytes[at];
        if let Some(open) = quote {
            if byte == open && (at == 0 || bytes[at - 1] != b'\\') {
                quote = None;
            }
            continue;
        }
        match byte {
            b'\'' | b'"' | b'`' => quote = Some(byte),
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Some(at);
                }
            }
            _ => {}
        }
    }
    None
}

/// What stands between the braces of a text that begins and ends with one.
fn inside_braces(text: &str) -> Option<&str> {
    trim(text).strip_prefix('{')?.strip_suffix('}')
}

/// A name that a pattern binds, with the members on the way to its value: `store` with `a.store` of `{ a: { store } }`.
struct Bound<'a> {
    name: &'a str,
    path: Vec<&'a str>,
}

/// What a pattern of an object binds at any depth. The rest, a key in brackets and a pattern of a list bind nothing here.
///
// port: src/extractors/plugins/javascript/destructured-params.ts#patternPaths@ad2db9f78945
fn pattern_paths(pattern: &str) -> Vec<Bound<'_>> {
    let mut out = Vec::new();
    for part in inside_braces(pattern).map(|body| split_depth(body, b",", false)).unwrap_or_default() {
        if let Some(head) = js_regex!(r"^\s*([A-Za-z_$][\w$]*)\s*:\s*\{").exec(part, 0) {
            // Behind the pattern in it there is a default (`= {}`) or nothing.
            let open = head.end() - 1;
            let close = closing_brace(part, open).filter(|close| js_regex!(r"^\s*(?:=[\s\S]*)?$").test(&part[close + 1..]));
            let (Some(close), Some(key)) = (close, head.get(1)) else { continue };
            out.extend(pattern_paths(&part[open..=close]).into_iter().map(|mut inner| {
                inner.path.insert(0, key);
                inner
            }));
            continue;
        }
        if let Some(found) = js_regex!(r"^\s*([A-Za-z_$][\w$]*)\s*(?::\s*([A-Za-z_$][\w$]*)\s*)?(?:=[\s\S]*)?$").exec(part, 0) {
            let key = found.get(1).unwrap_or_default();
            out.push(Bound { name: found.get(2).unwrap_or(key), path: vec![key] });
        }
    }
    out
}

/// The names that parameters bind: that of each, and those of the patterns.
///
// port: src/extractors/plugins/javascript/destructured-params.ts#paramNameSet@ea574c372e15
pub fn param_name_set<'t>(params: &[Param<'t>]) -> Names<'t> {
    let mut names = Names::default();
    for param in params {
        for bound in pattern_paths(&param.name) {
            names.insert(bound.name.to_string().into());
        }
        names.insert(param.name.clone());
    }
    names
}

/// The members of an object type as it is written, without those that are functions: `{ table: Table; onDone?: () => void }`.
/// A member that is an object type is one, for a pattern in the pattern.
///
// port: src/extractors/plugins/javascript/destructured-params.ts#objectTypeMembers@afac26cff039
fn object_type_members(body: &str) -> Members {
    let mut out = Members::default();
    for (key, of) in type_member_parts(body) {
        let is_object = of.starts_with('{') && of.ends_with('}');
        if !of.is_empty() && !of.contains(['=', '(']) && (is_object || !of.contains('{')) {
            out.set(&key, &of);
        }
    }
    out
}

/// Every member of an object type with its type, which says nothing of `undefined` and `null`.
///
// port: src/extractors/plugins/javascript/destructured-params.ts#typeMemberParts@72b4223635d4
fn type_member_parts(body: &str) -> Vec<(String, String)> {
    let Some(inner) = inside_braces(body) else { return Vec::new() };
    // A union goes on in the next line: `kind:\n | 'a'` is one member.
    let flat = js_regex!(r"\/\*[\s\S]*?\*\/|\/\/[^\n]*", "g").replace(inner, "");
    let flat = js_regex!(r"\s*\n\s*([|&])", "g").replace(flat.as_str(), " $1");
    let flat = js_regex!(r"([|&:])[ \t]*\n\s*", "g").replace(flat.as_str(), "$1 ");
    let member = js_regex!(r#"^\s*(?:readonly\s+)?['"]?([A-Za-z_$][\w$]*)['"]?\s*\??\s*:\s*([\s\S]+?)\s*$"#);
    let parts = split_depth(&flat, b";,\n", true);
    parts
        .into_iter()
        .filter_map(|part| {
            let found = member.exec(part, 0)?;
            let of = js_regex!(r"^\|\s*").replace(found.get(2)?, "");
            let of = js_regex!(r"\s*\|\s*(?:undefined|null)\b", "g").replace(of.as_str(), "");
            Some((found.get(1)?.to_string(), trim(&of).to_string()))
        })
        .collect()
}

/// The members that can be read, and the others with an empty type.
///
// port: src/extractors/plugins/javascript/destructured-params.ts#declaredMembers@093e3d173e45
fn declared_members(body: &str) -> Members {
    let mut out = object_type_members(body);
    for (key, _) in type_member_parts(body) {
        if out.get(&key).is_none() {
            out.set(&key, "");
        }
    }
    out
}

/// The object types that a file declares: the members that each has of its own, and the types that it takes others from.
#[derive(Default)]
pub struct ObjectTypes {
    own: LookupMap<String, Members>,
    bases: LookupMap<String, Vec<String>>,
}

impl ObjectTypes {
    fn add(&mut self, name: &str, members: Members, bases: Vec<String>) {
        self.own.insert(name.to_string(), members);
        if !bases.is_empty() {
            self.bases.insert(name.to_string(), bases);
        }
    }

    fn read<'t>(&mut self, node: Node<'t>) {
        let (k, m, f) = (kinds(), more::kinds(), fields());
        let Some(name) = node.text_of(f.name).filter(|name| !name.is_empty()) else { return };
        if node.is(k.interface_declaration) {
            let Some(body) = node.child(f.body) else { return };
            let clauses = node.named_children().filter(|child| child.is(m.extends_type_clause));
            let bases = clauses.flat_map(Node::named_children).filter_map(|base| {
                let named = if base.is(k.generic_type) { base.text_of(f.name) } else { base.is(k.type_identifier).then(|| base.text()) };
                named.filter(|named| !named.is_empty()).map(str::to_string)
            });
            self.add(name, declared_members(body.text()), bases.collect());
        } else if node.is(k.type_alias_declaration) {
            let Some(value) = node.child(f.value) else { return };
            if value.is(m.object_type) {
                self.add(name, declared_members(value.text()), Vec::new());
            } else if value.is(m.intersection_type) {
                let (mut members, mut bases) = (Members::default(), Vec::new());
                for part in split_depth(value.text(), b"&", true).into_iter().map(trim) {
                    if part.starts_with('{') {
                        declared_members(part).rows.iter().for_each(|(key, of)| members.set(key, of));
                    } else if !part.is_empty() {
                        bases.push(part.to_string());
                    }
                }
                self.add(name, members, bases);
            }
        }
    }

    /// The first answer for a type and those that it takes members from, each asked once: a type comes before its bases, and of
    /// two bases the last one comes first. `ask` is given nothing for one that the file does not declare.
    fn find<'a, R>(&'a self, name: &str, ask: impl Fn(Option<&'a Members>) -> Option<R>) -> Option<R> {
        let (mut open, mut seen) = (vec![name], LookupSet::default());
        while let Some(name) = open.pop() {
            if !seen.insert(name) {
                continue;
            }
            if let Some(answer) = ask(self.own.get(name)) {
                return Some(answer);
            }
            open.extend(self.bases.get(name).into_iter().flatten().map(String::as_str));
        }
        None
    }

    /// The type of a member, which is empty for one that is declared but not read.
    fn member(&self, name: &str, key: &str) -> Option<&str> {
        self.find(name, |members| members?.get(key))
    }

    /// Whether a type may have members that nobody can name here: another file declares one of its bases.
    ///
    // port: src/extractors/plugins/javascript/destructured-params.ts#OPEN@0f19357258fc
    fn is_open(&self, name: &str) -> bool {
        self.find(name, |members| members.is_none().then_some(())).is_some()
    }
}

/// The object types that the file declares, each with what it takes from others of the file: `interface Mine extends Base`,
/// `type Mine = Base & { club: Club }`. What another file declares adds no member.
///
// port: src/extractors/plugins/javascript/destructured-params.ts#objectTypesOf@7a37a54d1c78
pub fn object_types_of(index: &Index) -> ObjectTypes {
    let mut types = ObjectTypes::default();
    // Only a pattern of a parameter asks for them.
    if js_regex!(r"\(\s*\{").test(index.text) {
        for child in index.tree.root().named_children() {
            if child.is(kinds().export_statement) {
                child.named_children().for_each(|inner| types.read(inner));
            } else {
                types.read(child);
            }
        }
    }
    types
}

/// A name that is most likely a parameter of a generic type (`T`, `TProps`), and no class.
///
// port: src/extractors/plugins/javascript/destructured-params.ts#GENERIC_PARAMETER@39df3ca6a91e
fn is_generic_parameter(name: &str) -> bool {
    js_regex!(r"^[A-Z]$|^T[A-Z]\w*$").test(name)
}

/// Whether a type is written as one name, with dots or without.
fn is_type_name(text: &str) -> bool {
    js_regex!(r"^[A-Za-z_$][\w$.]*$").test(text)
}

/// What an annotation stands for: `Readonly<Props>` and `Pick<Props, "table">` have the members of their first argument,
/// `Props<Item>` those of `Props`.
///
// port: src/extractors/plugins/javascript/destructured-params.ts#unwrapAnnotation@19a903215221
// port: src/extractors/plugins/javascript/destructured-params.ts#TRANSPARENT_WRAPPERS@e535441d987a
fn unwrap_annotation(of: &str) -> &str {
    let mut of = trim(of);
    for _ in 0..4 {
        let Some(found) = js_regex!(r"^([A-Za-z_$][\w$.]*)\s*<([\s\S]*)>$").exec(of, 0) else { break };
        let (Some(name), Some(arguments)) = (found.get(1), found.get(2)) else { break };
        if !matches!(name, "Readonly" | "Partial" | "Required" | "NonNullable" | "Pick" | "Omit") {
            return name;
        }
        of = trim(split_depth(arguments, b",", true)[0]);
    }
    of
}

/// The name of a parameter as a whole that has none, because it is taken apart.
///
// port: src/extractors/plugins/javascript/destructured-params.ts#paramLocal@bd8b90fb6872
fn param_local(index: usize) -> String {
    format!("$param{index}")
}

/// The members of a type: as it is written in place, or as the file declares it.
enum Level<'a> {
    Written(Members),
    Declared(&'a ObjectTypes, String),
}

impl<'a> Level<'a> {
    fn of(index: &'a Index, of: &str) -> Option<Level<'a>> {
        if of.starts_with('{') {
            return Some(Level::Written(object_type_members(of)));
        }
        let types = index.object_types();
        types.own.contains_key(of).then(|| Level::Declared(types, of.to_string()))
    }

    fn get(&self, key: &str) -> Option<&str> {
        match self {
            Level::Written(members) => members.get(key),
            Level::Declared(types, name) => types.member(name, key),
        }
    }

    fn is_open(&self) -> bool {
        matches!(self, Level::Declared(types, name) if types.is_open(name))
    }
}

/// What an annotation says of a name that a pattern binds.
enum Stated {
    /// Its type, which is empty for a member that is not read.
    Type(String),
    /// A type of another file on the way, and how many members lead to it.
    HandedOn(String, usize),
    Nothing,
}

fn stated_by(index: &Index, members: Option<&Level>, path: &[&str]) -> Stated {
    let mut inner: Option<Level> = None;
    for (at, key) in path.iter().enumerate() {
        let Some(of) = (if at == 0 { members } else { inner.as_ref() }).and_then(|level| level.get(key)).map(str::to_string) else { break };
        if at + 1 == path.len() {
            return Stated::Type(of);
        }
        inner = Level::of(index, &of);
        if inner.is_none() {
            return if is_type_name(&of) && !is_generic_parameter(&of) { Stated::HandedOn(of, at + 1) } else { Stated::Nothing };
        }
    }
    Stated::Nothing
}

fn typed<'t>(name: &str, of: &str) -> Local<'t> {
    Local { name: name.to_string().into(), of: of.to_string().into(), ..Local::default() }
}

fn read_off<'t>(name: &str, from: String) -> Local<'t> {
    Local { name: name.to_string().into(), from: Some(from.into()), member: true, ..Local::default() }
}

/// The names that patterns of parameters bind, each with the type that the annotation gives it. A name whose type stands in
/// another file is a member of a local with the type of the annotation (`$param0.table`). One that the body declares again is
/// left out.
///
// port: src/extractors/plugins/javascript/destructured-params.ts#destructuredParamTypes@fa6f42cc7c3a
pub(crate) fn destructured_param_types<'t>(index: &Index<'t>, params: &[Param<'t>], body: Option<Node<'t>>) -> Vec<Local<'t>> {
    let mut out: Vec<Local> = Vec::new();
    for (number, param) in params.iter().enumerate() {
        let Some(annotation) = param.of.as_deref().filter(|of| !of.is_empty() && trim_start(&param.name).starts_with('{')) else { continue };
        let of = unwrap_annotation(annotation);
        let members = Level::of(index, of);
        let may_have_more = is_type_name(of) && !is_generic_parameter(of) && members.as_ref().is_none_or(Level::is_open);
        let mut is_anchored = false;
        for Bound { name, path } in pattern_paths(&param.name) {
            if out.iter().any(|local| local.name == name) || body.is_some_and(|body| is_declared_in(body.text(), name)) {
                continue;
            }
            match stated_by(index, members.as_ref(), &path) {
                Stated::HandedOn(of, depth) => {
                    let local = format!("{}_{}", param_local(number), path[..depth].join("_"));
                    let from = format!("{local}.{}", path[depth..].join("."));
                    if !out.iter().any(|known| known.name == local) {
                        out.push(typed(&local, &of));
                    }
                    out.push(read_off(name, from));
                }
                Stated::Type(of) => {
                    if !of.is_empty() && !of.starts_with('{') {
                        out.push(typed(name, &of));
                    }
                }
                Stated::Nothing => {
                    if may_have_more && path.len() == 1 {
                        if !is_anchored {
                            out.push(typed(&param_local(number), of));
                            is_anchored = true;
                        }
                        out.push(read_off(name, format!("{}.{}", param_local(number), path[0])));
                    }
                }
            }
        }
    }
    out
}

fn is_declared_in(body: &str, name: &str) -> bool {
    dynamic(&format!(r"\b(?:const|let|var)\s+{}\b", escape(name)), "").expect("a name is a pattern").test(body)
}

/// The members of a parameter whose type is written in place, `(ports: { repo: ClubRepo }) => …`, as names of the body:
/// `ports.repo`. Only a member of one class is one, and none is where the body gives the parameter another value.
///
// port: src/extractors/plugins/javascript/destructured-params.ts#inlineParamMembers@9df45ee31c9f
pub(crate) fn inline_param_members<'t>(params: &[Param<'t>], body: Option<Node<'t>>) -> Vec<Local<'t>> {
    let mut out = Vec::new();
    let text = body.map_or("", Node::text);
    for param in params {
        let Some(annotation) = param.of.as_deref().filter(|of| !of.is_empty() && model::destructuring::is_identifier(&param.name)) else { continue };
        let of = unwrap_annotation(annotation);
        if of.starts_with('{') && of.ends_with('}') && !is_given_again(text, &param.name) {
            inline_members_of(&param.name, of, 0, &mut out);
        }
    }
    out
}

/// Whether a body writes a parameter, declares its name again or has a function with such a parameter.
fn is_given_again(body: &str, name: &str) -> bool {
    let n = escape(name);
    let written = format!(r"(?<![\w$.]){n}\s*(?:[-+*/%&|^]|\*\*|<<|>>>?|&&|\|\||\?\?)?=(?![=>])");
    let declared = format!(r"\b(?:const|let|var)\s+{n}\b");
    let taken = format!(r"\(\s*{n}\s*(?::[^,)]*)?\)\s*=>|(?<![\w$.]){n}\s*=>");
    dynamic(&format!("{written}|{declared}|{taken}"), "").expect("a name is a pattern").test(body)
}

// port: src/extractors/plugins/javascript/destructured-params.ts#inlineMembersOf@95dde8610208
// port: src/extractors/plugins/javascript/destructured-params.ts#MAX_INLINE_DEPTH@c6a161da0d48
fn inline_members_of(path: &str, of: &str, depth: usize, out: &mut Vec<Local<'_>>) {
    for (key, of) in object_type_members(of).rows {
        let path = format!("{path}.{key}");
        if names_receiver_type(&of) {
            out.push(typed(&path, &of));
        } else if depth + 1 < 3 && of.starts_with('{') && of.ends_with('}') {
            inline_members_of(&path, &of, depth + 1, out);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn param<'t>(name: &'t str, of: &'t str) -> Param<'t> {
        Param { name: name.into(), of: Some(of.into()), ..Param::default() }
    }

    fn said(locals: &[Local]) -> Vec<String> {
        locals
            .iter()
            .map(|local| format!("{}: {}{}", local.name, local.of, local.from.as_deref().map(|from| format!(" = {from}")).unwrap_or_default()))
            .collect()
    }

    #[test]
    fn a_pattern_binds_names_at_any_depth() {
        let paths = |pattern| pattern_paths(pattern).iter().map(|bound| format!("{}={}", bound.name, bound.path.join("."))).collect::<Vec<_>>();
        assert_eq!(
            paths("{ club, size: n, a: { store, b: { c = '}' } = {} }, onSave = () => {}, ...rest }"),
            ["club=club", "n=size", "store=a.store", "c=a.b.c", "onSave=onSave"]
        );
        assert_eq!(paths(" { 'on-pick': pick, [key]: k, list: [first], a: { b } c } "), [""; 0]);
        assert!(paths("club").is_empty() && paths("[club]").is_empty() && paths("{").is_empty() && paths("}").is_empty());
        let names = param_name_set(&[param("club", ""), param("{ a: { store }, n }", "")]);
        assert!(["club", "store", "n", "{ a: { store }, n }"].iter().all(|name| names.contains(*name)) && !names.contains("a"));
    }

    #[test]
    fn a_text_is_cut_outside_of_brackets_and_strings() {
        assert_eq!(split_depth("a: Map<K, V>, b: () => C, 'd,\\',e', é", b",", true), ["a: Map<K, V>", " b: () => C", " 'd,\\',e'", " é"]);
        assert_eq!(split_depth("a = b < c, d", b",", false), ["a = b < c", " d"]);
        assert_eq!(split_depth("a), b", b",", true), ["a), b"]);
        assert_eq!(split_depth("", b",", true), [""]);
    }

    #[test]
    fn an_object_type_has_the_members_that_can_be_read() {
        let members = |body: &str| object_type_members(body).rows.into_iter().map(|(key, of)| format!("{key}={of}")).collect::<Vec<_>>();
        let body = "{ readonly club?: Club | undefined; 'kit': Kit, // the kit: one\n onDone: () => void\n kind:\n | 'a'\n | 'b'; deep: { inner: Inner }; both: A | { b: B }; club: Other }";
        assert_eq!(members(body), ["club=Other", "kit=Kit", "kind='a' | 'b'", "deep={ inner: Inner }"]);
        assert!(members("Club").is_empty() && members("{").is_empty());
    }

    #[test]
    fn a_type_has_the_members_of_its_bases() {
        let text = "interface Base { club: Club; kit: Kit }\nexport interface Mine extends Base { kit: Own; onDone: () => void }\n\
            type Both = Mine & { car: Car } & Pick<Far, 'a'>\ninterface Round extends Circle<string> { a: A }\ninterface Circle extends Round { b: B }\ntype Club = string\nplay({})";
        with_tree(text, |index| {
            let types = index.object_types();
            assert_eq!((types.member("Mine", "club"), types.member("Mine", "kit"), types.member("Mine", "onDone")), (Some("Club"), Some("Own"), Some("")));
            assert_eq!((types.is_open("Mine"), types.is_open("Both"), types.member("Both", "kit")), (false, true, Some("Own")));
            assert_eq!((types.member("Round", "b"), types.member("Circle", "a"), types.member("Round", "c")), (Some("B"), Some("A"), None));
            assert!(!types.own.contains_key("Club"));
        });
    }

    /// Two ways lead to each base: what is asked of it is asked once.
    #[test]
    fn of_two_bases_the_last_one_wins() {
        let pair = |n: usize| format!("interface Home{} extends Home{n}, Away{n} {{}}\ninterface Away{} extends Home{n}, Away{n} {{}}\n", n + 1, n + 1);
        let text = format!("interface Home0 {{ kit: Red; club: Club }}\ninterface Away0 {{ kit: Blue }}\n{}play({{}})", (0..60).map(pair).collect::<String>());
        with_tree(&text, |index| {
            let types = index.object_types();
            assert_eq!((types.member("Home60", "kit"), types.member("Home60", "club"), types.is_open("Home60")), (Some("Blue"), Some("Club"), false));
        });
    }

    #[test]
    fn an_annotation_types_what_a_pattern_binds() {
        let text = "import { Far } from './far'\ninterface Props { table: Table; deep: { club: Club }; far: Far; onDone: () => void }\ntype Open = Far & { kit: Kit }\nfunction play() { const kit = 1 }\nplay({})";
        with_tree(text, |index| {
            let body = index.of(kinds().statement_block).next();
            let of = |name, annotation| said(&destructured_param_types(index, &[param("first", "Club"), param(name, annotation)], body));
            assert_eq!(
                of("{ table, deep: { club: c }, onDone, none, far: { a: { b } } }", "Readonly<Props>"),
                ["table: Table", "c: Club", "$param1_far: Far", "b:  = $param1_far.a.b"]
            );
            assert_eq!(of("{ table: t = fallback, kit }", "{ table: Table; kit: Kit }"), ["t: Table"]);
            assert_eq!(of("{ kit, club, deep: { car } }", "Open"), ["$param1: Open", "club:  = $param1.club"]);
            assert_eq!(of("{ club, car }", "Props2<Item>"), ["$param1: Props2", "club:  = $param1.club", "car:  = $param1.car"]);
            assert_eq!(of("{ club }", "TProps"), [""; 0]);
            assert_eq!(of("club", "Props"), [""; 0]);
        });
    }

    #[test]
    fn the_members_of_a_type_in_place_are_names_of_the_body() {
        let of = |text: &str, annotation: &str| {
            with_tree(text, |index| said(&inline_param_members(&[param("ports", annotation)], index.of(kinds().statement_block).next())))
        };
        let annotation = "{ repo: ClubRepo; name: string; deep: { inner: Inner; more: { last: Last; most: { no: No } } } }";
        assert_eq!(
            of("function f() { ports.repo.save(); a.ports = 1; ports == b }", annotation),
            ["ports.repo: ClubRepo", "ports.deep.inner: Inner", "ports.deep.more.last: Last"]
        );
        for body in ["ports = x", "ports ??= x", "let ports", "(ports) => 1", "run(ports => 1)", "(ports: Club) => 1"] {
            assert_eq!(of(&format!("function f() {{ {body} }}"), annotation), [""; 0], "{body}");
        }
        assert_eq!(of("function f() {}", "Ports"), [""; 0]);
    }
}
