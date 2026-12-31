//! What a body says of the types of its names: `let club: Arc<Club> = …`, `let club = Club::new()`, `let club = load(id)?`.

use std::borrow::Cow;
use std::cell::LazyCell;

use file_core::docs::one_spaced;
use file_core::one_space_a_unit;
use file_program::{add_once, AliasFlow, Body, Flowed, Forms, Local, Param};
use js_regex::{js_regex, JsRegex};
use lookup::{LookupMap, LookupSet};
use model::{trim, Ordered};

use crate::initializer::{initializer_call, initializer_type, SourceCall};

/// What the lines of a body bind each name to.
#[derive(Default)]
struct Bindings<'t> {
    /// The types that are said of it.
    types: Ordered<&'t str, Vec<Cow<'t, str>>>,
    unknown: LookupSet<&'t str>,
    calls: Ordered<&'t str, Vec<SourceCall>>,
    /// The names that it takes its value from, and how many times it does.
    heads: Ordered<&'t str, (Vec<&'t str>, usize)>,
    flow: AliasFlow<'t>,
}

/// What a name is bound to by a pattern: `let (a, b)`, `for x in`, `|x, y|`.
// port: src/extractors/plugins/rust/locals.ts#PATTERN_BINDINGS@133b03a7b09c
fn patterns() -> [&'static JsRegex; 3] {
    [
        js_regex!(r"\blet\s+(?:mut\s+)?([(\[{&][^=]*|[A-Z]\w*(?:::\w+)*\s*[({][^=]*)=", "g"),
        js_regex!(r"\bfor\s+(.+?)\s+in\b", "g"),
        js_regex!(r"\|([^|]*)\|", "g"),
    ]
}

impl<'t> Bindings<'t> {
    fn is_known(&self, name: &'t str) -> bool {
        self.types.contains(name) || self.unknown.contains(name)
    }

    fn bind(&mut self, name: &'t str, of: Option<&'t str>, is_scoped: bool) {
        if name == "_" || name == "self" {
            return;
        }
        let of = of.map(one_spaced);
        self.flow.bind(name, of.clone(), is_scoped);
        match of {
            Some(of) => add_once(self.types.get_or_set(name, Vec::new), of),
            None => {
                self.unknown.insert(name);
            }
        }
    }

    /// The names of a pattern: nothing is known of them.
    fn bind_pattern(&mut self, pattern: &'t str) {
        for name in js_regex!(r"\b([a-z_]\w*)\b", "g").match_all(pattern).filter_map(|name| name.get(1)) {
            if name != "mut" && name != "ref" {
                self.bind(name, None, false);
            }
        }
    }

    /// `let name: of = value`.
    fn bind_let(&mut self, name: &'t str, of: Option<&'t str>, value: Option<&'t str>, is_ended: bool) {
        let value = value.filter(|value| !is_typed_by_place(value));
        let stated = of.map(trim).or_else(|| value.and_then(initializer_type));
        let value = value.filter(|_| stated.is_none_or(str::is_empty));
        // A value whose statement goes on below can be more than the name that it begins with.
        if let Some(head) = value.filter(|_| is_ended).and_then(other_name).filter(|head| *head != name && !is_value_word(head)) {
            let heads = self.heads.get_or_set(name, Default::default);
            add_once(&mut heads.0, head);
            heads.1 += 1;
            self.flow.alias(name, head);
            self.flow.bind(name, None, true);
        } else if let Some(call) = value.and_then(initializer_call) {
            self.flow.bind(name, None, true);
            add_once(self.calls.get_or_set(name, Vec::new), call);
        } else {
            self.bind(name, stated, true);
        }
    }

    fn read_statement(&mut self, statement: &'t str, is_ended: bool) {
        let told = js_regex!(r"\blet\s+(?:mut\s+)?([A-Za-z_]\w*)\s*(?::\s*([^=;]+?))?\s*(?:=\s*(.*))?$").exec(statement, 0);
        // port: src/extractors/plugins/rust/locals.ts#WRITE@f0c314c4836f
        let write = js_regex!(r"(?:^|[{}])\s*([a-z_]\w*)\s*((?:[-+*/%&|^]|<<|>>)?)=(?![=>])\s*(.*)$").exec(statement, 0);
        let mut advanced = 0;
        if let Some(told) = &told {
            self.flow.advance(&statement[..told.start()]);
            advanced = told.start();
            // `if let` takes a pattern.
            if !js_regex!(r"\b(?:if|while)\s+let\b").test(&statement[..told.start() + "let".len()]) {
                self.bind_let(told.get(1).unwrap_or_default(), told.get(2).filter(|of| !of.is_empty()), told.get(3), is_ended);
            }
        }
        for pattern in patterns() {
            pattern.match_all(statement).filter_map(|found| found.get(1)).for_each(|pattern| self.bind_pattern(pattern));
        }
        if let Some((name, value)) = write.as_ref().and_then(|write| Some((write.span(1)?, write.get(3)?))) {
            self.flow.advance(statement.get(advanced..name.start).unwrap_or(""));
            advanced = name.start;
            let is_plain = write.as_ref().and_then(|write| write.get(2)).is_none_or(str::is_empty);
            let of = if is_plain && !is_typed_by_place(value) { initializer_type(value) } else { None };
            self.flow.bind(&statement[name], of.map(Into::into), false);
        }
        self.flow.advance(&statement[advanced..]);
        if is_ended {
            self.flow.end_statement();
        }
        if let Some(pattern) = js_regex!(r"\b(?:if|while)\s+let\s+(.+?)=").first_group(statement) {
            self.bind_pattern(pattern);
        }
    }
}

/// Whether a value is of the type that its place asks for (`Default::default()`, in a wrapper or borrowed as well): it says none.
///
// port: src/extractors/plugins/rust/locals.ts#TYPED_BY_PLACE@69326081a2c2
fn is_typed_by_place(value: &str) -> bool {
    value.contains("Default::default")
        && js_regex!(r"^(?:&\s*(?:mut\s+)?)?(?:(?:std::(?:sync|rc|boxed)::)?(?:Arc|Rc|Box)::new\(\s*)?(?:(?:std|core)::default::)?Default::default\s*\(")
            .test(value)
}

/// A word that names no value of the body.
// port: src/extractors/plugins/rust/locals.ts#RUST_VALUE_WORDS@1d82819131d7
fn is_value_word(word: &str) -> bool {
    matches!(word, "self" | "true" | "false" | "super" | "crate")
}

/// The name whose value a value is: `club`, `&mut club`, `club.clone()`, `Arc::clone(&club)`.
///
// port: src/extractors/plugins/rust/locals.ts#ALIASED@aaa541349f57
fn other_name(value: &str) -> Option<&str> {
    let found =
        js_regex!(r"^(?:(?:&\s*(?:mut\s+)?)?([a-z_]\w*)(?:\.clone\(\))?|(?:std::(?:sync|rc)::)?(?:Arc|Rc)::(?:clone|downgrade)\(\s*&?\s*([a-z_]\w*)\s*\))\s*$")
            .exec(value, 0)?;
    let span = found.span(1).or_else(|| found.span(2))?;
    Some(&value[span])
}

/// The names of a body whose type it says. One that is bound to two types has none, nor one that is bound to something unknown
/// as well.
///
// port: src/extractors/plugins/rust/locals.ts#extractRustLocalTypes@c5025a1ccf67
// port: src/extractors/plugins/rust/locals.ts#LET_RE@d991a9918417
pub fn locals<'t>(forms: &'t Forms<'t>, body: &Body<'t>, params: &[Param<'t>]) -> Vec<Local<'t>> {
    let mut bindings = Bindings::default();
    for param in params.iter().filter(|param| param.of.as_deref().is_some_and(|of| !of.is_empty())) {
        bindings.flow.bind(forms.keep(param.name.clone()), param.of.clone(), false);
    }
    for (raw, code) in body.raw.iter().zip(body.lines()) {
        // port: src/extractors/plugins/rust/locals.ts#WRITE_LINE@2f9c1e72557c
        let writes = |line: &str| line.contains('=') && js_regex!(r"(?:^|[{}])\s*[a-z_]\w*\s*(?:[-+*/%&|^]|<<|>>)?=(?![=>])").test(line);
        if !code.contains("let") && !code.contains("for") && !code.contains('|') && !writes(code) {
            // It binds nothing, and can open and close blocks.
            if code.contains(['{', '}']) {
                bindings.flow.advance(&one_space_a_unit(raw, code));
            }
            continue;
        }
        let code = forms.keep(one_space_a_unit(raw, code));
        let mut statements = code.split(';').peekable();
        while let Some(statement) = statements.next() {
            bindings.read_statement(statement, statements.peek().is_some());
        }
    }
    told(&bindings, body, params)
}

fn told<'t>(bindings: &Bindings<'t>, body: &Body<'t>, params: &[Param<'t>]) -> Vec<Local<'t>> {
    let mut out = Vec::new();
    let param = |name: &str| params.iter().find(|param| param.name == name);
    for (name, calls) in bindings.calls.rows().iter().filter(|(name, _)| !bindings.is_known(name)) {
        for call in calls {
            out.push(Local { name: (*name).into(), from: Some(call.from.clone().into()), awaited: call.is_awaited, ..Local::default() });
        }
    }
    let assigned = LazyCell::new(|| times_assigned(body.text));
    for (name, (heads, count)) in bindings.heads.rows() {
        let &[head] = &heads[..] else { continue };
        if bindings.is_known(name) || bindings.calls.contains(name) || param(name).is_some() || assigned.get(name) != Some(count) {
            continue;
        }
        let local = Local { name: (*name).into(), ..Local::default() };
        match bindings.flow.type_of(name) {
            Flowed::Type(of) if !of.is_empty() => out.push(Local { of: of.to_owned().into(), ..local }),
            // The second binding of the parameter is its own.
            Flowed::Untyped if bindings.flow.bindings(head) != 2 || param(head).is_none_or(|param| param.of.as_deref().is_none_or(str::is_empty)) => {}
            _ => out.push(Local { alias_of: Some(head.into()), ..local }),
        }
    }
    for (name, types) in bindings.types.rows() {
        let [of] = &types[..] else { continue };
        if bindings.unknown.contains(name) || bindings.calls.contains(*name) || param(name).is_some_and(|param| param.of.as_ref() != Some(of)) {
            continue;
        }
        out.push(Local { name: (*name).into(), of: of.clone(), ..Local::default() });
    }
    out
}

/// How many times a body assigns to each name.
fn times_assigned(text: &str) -> LookupMap<&str, usize> {
    let mut out = LookupMap::new();
    for found in js_regex!(r"(?<![\w.>!<=])(\w+)\s*(?:[-+*/%&|^]|<<|>>)?=(?!=)", "g").match_all(text) {
        *out.entry(found.get(1).unwrap_or_default()).or_default() += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{record, with_forms};
    use crate::text::{plain, plain_line};

    fn read(text: &str, params: &[Param]) -> String {
        with_forms(text, |forms| {
            let params: Vec<Param> = params.to_vec();
            let body = Body::of(forms, &plain(forms), plain_line, (0, forms.count() as u32), None);
            locals(forms, &body, &params).iter().map(record).collect::<Vec<_>>().join("\n")
        })
    }

    fn param<'t>(name: &'t str, of: &'t str) -> Param<'t> {
        Param { name: name.into(), of: Some(of.into()), ..Param::default() }
    }

    #[test]
    fn a_let_says_a_type() {
        let text = "let a: Arc<dyn  Store> = b; let mut c = Club::new(1);\nlet d = load(\"x\")?; let e = club.kit().await;\nlet (f, c) = g;\nif let Some(h) = i {}\nfor j in k {}";
        let read = read(text, &[]);
        let all = [
            r#"{"name":"d","type":"","from":"load(\"\")","awaited":true}"#,
            r#"{"name":"e","type":"","from":"club.kit()"}"#,
            r#"{"name":"a","type":"Arc<dyn Store>"}"#,
        ];
        assert_eq!(read, all.join("\n"));
    }

    #[test]
    fn a_sign_between_quotes_is_as_wide_as_in_utf_16() {
        assert_eq!(read("let ß = 1; let a = club.find('é', '█', \"🏆\"); // é", &[]), r#"{"name":"a","type":"","from":"club.find(' ', ' ', \"\")"}"#);
    }

    #[test]
    fn a_line_goes_on_behind_two_slashes_in_a_string() {
        assert_eq!(read("log(\"https://club\"); let kit: Kit = pick(); // let car: Car = pick();", &[]), r#"{"name":"kit","type":"Kit"}"#);
        let blocks = "if on {\nlet ball: Ball = pick(); let ball: Kit = pick();\nif url.is(\"https://\") {\n}\nlet own = ball;\n}";
        assert_eq!(read(blocks, &[]), r#"{"name":"own","type":"Kit"}"#);
        assert_eq!(read("let car = b\"kit\"; let ball = r\"kit\"; let bay = b'k';", &[]), "");
    }

    #[test]
    fn a_name_can_have_the_value_of_another() {
        let text = "let a = club; let b = &mut kit;\nlet c = Arc::clone(&club);\nlet d = league\n  .first();\nlet e = kit;\ne = other;";
        let read = read(text, &[param("club", "Club")]);
        let all = [r#"{"name":"a","type":"","aliasOf":"club"}"#, r#"{"name":"b","type":"","aliasOf":"kit"}"#, r#"{"name":"c","type":"","aliasOf":"club"}"#];
        assert_eq!(read, all.join("\n"));
    }

    #[test]
    fn a_head_that_is_bound_again_gives_its_nearest_type() {
        let text = "let club = Kit::new();\nlet a = club;\nif won { club = load; }\nlet b = club;";
        assert_eq!(read(text, &[param("club", "Club")]), r#"{"name":"a","type":"Kit"}"#);
    }

    #[test]
    fn a_default_says_no_type() {
        for path in ["Default", "std::default::Default", "core::default::Default"] {
            assert_eq!(read(&format!("let a = {path}::default(); let b = Arc::new({path}::default());\nlet c = &{path}::default();"), &[]), "", "{path}");
        }
        assert_eq!(read("let a: Kit = Default::default();", &[]), r#"{"name":"a","type":"Kit"}"#);
        assert_eq!(read("let a = league::Default { size: 1 };", &[]), r#"{"name":"a","type":"league::Default"}"#);
        let read = read("let a = Kit::new(); let b = a; a = Default::default(); let c = a;", &[]);
        assert_eq!(read, "{\"name\":\"b\",\"type\":\"Kit\"}\n{\"name\":\"a\",\"type\":\"Kit\"}");
    }

    #[test]
    fn a_name_of_two_types_has_none() {
        assert_eq!(read("let a = Club::new(); let a = Kit::new();\nlet b = Kit;\nlet b = load(b);", &[]), "");
        assert_eq!(read("let a = Club::new();", &[param("a", "Kit")]), "");
    }

    #[test]
    fn a_name_is_counted_where_it_is_assigned() {
        let read = times_assigned("a = b; a += 1; a == b; b<<=2; self.b = 1; a2 = a >= b; x=y=1");
        assert_eq!(["a", "b", "a2", "x", "y"].map(|name| read.get(name).copied()), [Some(2), Some(1), Some(1), Some(1), None]);
    }
}
