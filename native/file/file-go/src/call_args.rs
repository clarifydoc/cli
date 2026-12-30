//! What a call is handed as a literal of a type: `Save(ctx, &league.Club{…})` says which type the function gets.

use std::borrow::Cow;
use std::cell::OnceCell;

use file_program::{Function, Param};
use js_regex::js_regex;
use lookup::LookupMap;
use model::{is_word, is_word_byte, split_top_level, trim, trim_start, Split};

use crate::syntax::cut_at_slashes;
use crate::text::Text;

/// The structs of a file by their names, each with the types of its fields.
type Structs = LookupMap<String, LookupMap<String, String>>;

/// The calls of a file as they are read for what they are handed.
pub struct CallArgs<'a, 't> {
    text: &'a Text<'t>,
    structs: OnceCell<Structs>,
}

impl<'a, 't> CallArgs<'a, 't> {
    pub fn new(text: &'a Text<'t>) -> Self {
        CallArgs { text, structs: OnceCell::new() }
    }

    /// Tells each call of a function that is handed a literal, or the address of a field that stands for one, what it is
    /// handed.
    ///
    // port: src/extractors/plugins/go/call-args.ts#addArgs@78a23fe6d419
    // port: src/extractors/plugins/go/call-args.ts#withCompositeArgs@3a6d392f679f
    // port: src/extractors/plugins/go/call-args.ts#withCompositeArgsInClasses@850746d091ee
    pub fn add(&self, function: &mut Function<'t>) {
        let text = self.text;
        let addresses = addresses(text, function);
        let Function { calls, params, .. } = function;
        for call in &mut calls.list {
            let row = call.line as usize - 1;
            let line = text.raw(row);
            if !line.contains(['{', '&']) && !addresses.iter().any(|(name, _)| uses_word(line, name)) {
                continue;
            }
            let Some(at) = line.match_indices(&*call.name).map(|(at, _)| at).find(|at| line[at + call.name.len()..].starts_with('(')) else { continue };
            if at > 0 && (is_word_byte(line.as_bytes()[at - 1]) || line.as_bytes()[at - 1] == b'.') {
                continue;
            }
            // The call may go on for some lines.
            let rows = text.forms.rows(text.forms.text, row, row + 20);
            let Some(inner) = arguments(&rows[at + call.name.len()..]) else { continue };
            let arguments: Vec<Cow<str>> = split_top_level(inner, Split { quotes: "\"`", trim: true, ..Split::default() })
                .into_iter()
                .map(|argument| self.literal(argument, params, &addresses))
                .collect();
            if arguments.iter().any(|argument| !argument.is_empty()) {
                call.facts_mut().arguments = arguments;
            }
        }
    }

    /// An argument as the literal that it is or stands for: `&league.Club{…}`. Empty for any other.
    fn literal(&self, argument: &str, params: &[Param], addresses: &[(&str, &str)]) -> Cow<'t, str> {
        if let Some(head) = js_regex!(r"^(&\s*[A-Za-z_]\w*(?:\.[A-Z]\w*)?)\s*\{").first_group(argument) {
            return Cow::Owned(["&", trim_start(&head[1..]), "{…}"].concat());
        }
        self.addressed(argument, params, addresses).map_or(Cow::Borrowed(""), |of| Cow::Owned(["&", &of, "{…}"].concat()))
    }

    /// The struct whose address is taken through the fields of a parameter: `&in.Body.Club`.
    ///
    // port: src/extractors/plugins/go/call-args.ts#addressedType@ad04ee540b75
    fn addressed(&self, argument: &str, params: &[Param], addresses: &[(&str, &str)]) -> Option<String> {
        let argument = addresses.iter().find(|(name, _)| *name == argument).map_or(argument, |(_, address)| address);
        let path = js_regex!(r"^&([A-Za-z_]\w*)((?:\.[A-Za-z_]\w*)+)$").exec(argument, 0)?;
        let pointed = |of: &str| of.strip_prefix('*').unwrap_or(of).to_string();
        let param = params.iter().find(|param| param.name == path.get(1).unwrap_or_default())?;
        let mut of = pointed(param.of.as_deref()?);
        for field in path.get(2)?[1..].split('.') {
            of = pointed(&self.field(&of, field)?);
        }
        let is_type = self.structs().contains_key(&of) || js_regex!(r"^[a-z_]\w*\.[A-Z]\w*$").test(&*of);
        is_type.then_some(of)
    }

    /// The type of a field of a struct, which is named or written out.
    ///
    // port: src/extractors/plugins/go/call-args.ts#fieldsOf@eb2c3d87ff30
    fn field(&self, of: &str, name: &str) -> Option<String> {
        let Some(body) = js_regex!(r"^struct\s*\{([\s\S]*)\}$").first_group(trim(of)) else {
            return self.structs().get(of)?.get(name).cloned();
        };
        let body = js_regex!(r"`[^`]*`", "g").replace(body, " ");
        let fields = js_regex!(r"([A-Za-z_]\w*)\s+(\*?[\w.]+)", "g").match_all(&*body);
        fields.filter(|field| field.get(1) == Some(name)).last().and_then(|field| field.get(2)).map(str::to_string)
    }

    // port: src/extractors/plugins/go/call-args.ts#structsOf@1e30dec71459
    fn structs(&self) -> &Structs {
        self.structs.get_or_init(|| {
            let mut all = Structs::new();
            for row in 0..self.text.count() {
                let line = self.text.raw(row);
                let Some(name) = line.starts_with("type").then(|| js_regex!(r"^type\s+([A-Za-z_]\w*)\s+struct\s*\{\s*$").first_group(line)).flatten() else {
                    continue;
                };
                let mut fields = LookupMap::new();
                for line in (row + 1..self.text.count()).map(|row| self.text.raw(row)).take_while(|line| !trim_start(line).starts_with('}')) {
                    let line = js_regex!(r"`[^`]*`", "g").replace(line, "");
                    let line = trim(cut_at_slashes(&line));
                    if let Some(field) = js_regex!(r"^([A-Za-z_]\w*)\s+(\*?[\w.]+)$").exec(line, 0) {
                        fields.insert(field.get(1).unwrap_or_default().to_string(), field.get(2).unwrap_or_default().to_string());
                    } else if let Some(embedded) = js_regex!(r"^\*?((?:[a-z_]\w*\.)?([A-Z]\w*))$").exec(line, 0) {
                        fields.insert(embedded.get(2).unwrap_or_default().to_string(), embedded.get(1).unwrap_or_default().to_string());
                    }
                }
                all.insert(name.to_string(), fields);
            }
            all
        })
    }
}

/// The names of a function that hold the address of a field: `club := &in.Body.Club`. One that is given two holds none.
fn addresses<'t>(text: &Text<'t>, function: &Function) -> Vec<(&'t str, &'t str)> {
    let mut all: Vec<(&str, &str)> = Vec::new();
    for row in (function.line as usize).max(1) - 1..(function.end_line as usize).min(text.count()) {
        let line = text.raw(row);
        if !line.contains(":=") || !line.contains('&') {
            continue;
        }
        let Some(found) = js_regex!(r"^\s*([A-Za-z_]\w*)\s*:=\s*(&[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+)\s*$").exec(line, 0) else { continue };
        let name = found.get(1).unwrap_or_default();
        match all.iter_mut().find(|known| known.0 == name) {
            Some(known) => known.1 = "",
            None => all.push((name, found.get(2).unwrap_or_default())),
        }
    }
    all
}

/// Whether a line has a name as a word of its own: `\bname\b`.
fn uses_word(line: &str, name: &str) -> bool {
    line.match_indices(name).any(|(at, _)| !line[..at].ends_with(is_word) && !line[at + name.len()..].starts_with(is_word))
}

/// What stands between the brackets of a call. None where nothing closes them.
///
// port: src/extractors/plugins/go/call-args.ts#argText@3d6bf95208d1
fn arguments(text: &str) -> Option<&str> {
    let bytes = text.as_bytes();
    let (mut depth, mut at) = (0, 0);
    while let Some(byte) = bytes.get(at) {
        match byte {
            b'(' | b'{' | b'[' => depth += 1,
            b')' | b'}' | b']' => {
                depth -= 1;
                if depth == 0 {
                    return Some(&text[1..at]);
                }
            }
            b'"' | b'`' => at += 1 + bytes[at + 1..].iter().position(|other| other == byte)?,
            _ => {}
        }
        at += 1;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;
    use file_program::Call;

    /// What the calls of `names` are told, in a function over the whole text.
    fn told(source: &str, params: &[(&'static str, &'static str)], calls: &[(&'static str, u32)]) -> Vec<Vec<String>> {
        with_text(source, |text| {
            let mut function = Function::new("Kick", 1, text.count() as u32);
            function.params = params.iter().map(|(name, of)| Param { name: (*name).into(), of: Some((*of).into()) }).collect();
            function.calls.list = calls.iter().map(|(name, line)| Call::new(*name, *line, 0)).collect();
            CallArgs::new(text).add(&mut function);
            function.calls.iter().map(|call| call.facts().arguments.iter().map(|argument| argument.to_string()).collect()).collect()
        })
    }

    #[test]
    fn a_literal_is_told() {
        assert_eq!(
            told("save(ctx, & league.Club{Name: \"a)\"},\n a)\nsave(&Club{}, Club{})", &[], &[("save", 1), ("save", 3)]),
            [vec!["", "&league.Club{…}", ""], vec!["&Club{…}", ""]]
        );
        // Nothing is told of a value, a member's call that has another name, or a call that does not end.
        let none: [Vec<String>; 3] = [vec![], vec![], vec![]];
        assert_eq!(told("save(gin.H{})\na.save(&Club{})\nsave(&Club{}", &[], &[("save", 1), ("save", 2), ("save", 3)]), none);
    }

    #[test]
    fn the_address_of_a_field_is_told() {
        let source = "club := &in.Body.Club\nsave(club)\nsave(&in.ID)\nsave(&in.Body.Car)\nsave(&in.Body)\ntype Body struct {\n\tleague.Club `json:\"a\"`\n\tCar *Car // b\n}\ntype Car struct {\n}";
        let params = [("in", "*struct{ ID int64 `path:\"id\"`\n Body Body }")];
        assert_eq!(
            told(source, &params, &[("save", 2), ("save", 3), ("save", 4), ("save", 5)]),
            [vec!["&league.Club{…}".to_string()], vec![], vec!["&Car{…}".into()], vec!["&Body{…}".into()]]
        );
        let twice = source.replacen("save(club)", "\n club := &in.Body.Car\nsave(club)", 1);
        assert_eq!(told(&twice, &params, &[("save", 4)]), [Vec::<String>::new()]);
    }
}
