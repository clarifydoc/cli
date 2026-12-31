//! The types that a file declares, with their fields and what an interface asks for.

use std::borrow::Cow;

use file_core::undecorated;
use file_program::{Class, ClassKind, Function};
use js_regex::js_regex;
use model::{cut, trim};

use crate::fields::{fields, owned_fields, starts_exported};
use crate::generics::{declared_return, type_parameter_names};
use crate::initializer::is_predeclared;
use crate::signature::{grouped_params, method_lists, stated_result};
use crate::syntax::{bracket_delta, statements};
use crate::text::Text;

/// The structs, interfaces and other types with a name, alone and in groups. One that a function declares is not told, and
/// what a comment or a string holds is none, nor a brace of one.
///
// port: src/extractors/plugins/go/classes.ts#scanTypeDeclarations@8ac7d5a832ef
pub fn types<'t>(text: &Text<'t>) -> Vec<Class<'t>> {
    let mut all = Vec::new();
    let mut in_group = false;
    let mut row = 0;
    while row < text.count() {
        let line = text.forms.kept(row);
        if line.starts_with("type") && js_regex!(r"^type\s*\(\s*$").test(line) {
            in_group = true;
        } else if in_group && line.starts_with(')') {
            in_group = false;
        } else if in_group || line.starts_with("type") {
            let end = declaration(text, row, line, &mut all);
            row = row.max(end.saturating_sub(1));
        }
        row += 1;
    }
    all
}

/// Reads what a line declares. Gives its last line, from 1.
///
// port: src/extractors/plugins/go/classes.ts#TYPE_DECL_RE@e335faf96171
fn declaration<'t>(text: &Text<'t>, row: usize, line: &'t str, all: &mut Vec<Class<'t>>) -> usize {
    let head = js_regex!(r"^(?:type\s+|\s+)([A-Za-z_]\w*)(?:\[((?:[^[\]]|\[[^[\]]*\])*)\])?\s+(struct|interface)\s*\{").exec(line, 0);
    let Some(head) = head else { return named_type(text, row, line, all) };
    let end = text.forms.block_end(row);
    let name = head.get(1).unwrap_or_default();
    let list = head.get(2).unwrap_or_default();
    let mut class = declared(name, row, end);
    class.type_parameters = type_parameter_names(list).into_iter().map(Cow::Borrowed).collect();
    let segments = segments(text, row, head.end() - 1, end);
    if head.get(3) == Some("struct") {
        for segment in &segments {
            class.fields.extend(match segment.text {
                Cow::Borrowed(text) => fields(text),
                Cow::Owned(ref text) => owned_fields(text),
            });
        }
        // The methods of an embedded type are the struct's too.
        class.embeds = class.fields.iter().filter(|field| !field.markers.is_empty()).map(|field| field.name.clone()).collect();
    } else {
        class.kind = Some(ClassKind::Interface);
        class.structural = true;
        for segment in &segments {
            if let Some(name) = js_regex!(r"^([A-Za-z_]\w*)\s*\(").first_group(&*segment.text) {
                class.methods.push(method(name.len(), segment, list));
            } else if js_regex!(r"^[A-Za-z_][\w.]*$").test(trim(&segment.text)) {
                class.embeds.push(crate::signature::part_of(&segment.text, |text| trim(text).rsplit('.').next().unwrap_or_default()));
            } else {
                // A set of types: no list of methods says what the interface is.
                class.structural = false;
            }
        }
    }
    all.push(class);
    end
}

fn declared<'t>(name: &'t str, row: usize, end: usize) -> Class<'t> {
    Class { name: name.into(), is_exported: starts_exported(name), line: row as u32 + 1, end_line: end as u32, ..Class::default() }
}

/// `type Status int`, `type Handler func(c Club) error`: a type over another that is no struct and no interface. Another name
/// for a type (`type A = B`) is no type of its own.
///
// port: src/extractors/plugins/go/classes.ts#namedTypeDeclaration@743f83bd0c7a
// port: src/extractors/plugins/go/classes.ts#NAMED_TYPE_RE@f880a9db2f6d
// port: src/extractors/plugins/go/classes.ts#TYPE_PARAMETER_LIST_RE@ec1a68b9288f
// port: src/extractors/plugins/go/classes.ts#NAMED_UNDERLYING_RE@2b1bcdfafab1
fn named_type<'t>(text: &Text<'t>, row: usize, line: &'t str, all: &mut Vec<Class<'t>>) -> usize {
    let found = js_regex!(r"^(?:type\s+|\s+)([A-Za-z_]\w*)(?:\[((?:[^[\]]|\[[^[\]]*\])*)\])?\s+(=\s*)?(\S.*)$").exec(line, 0);
    let Some(found) = found else { return 0 };
    let is_alias = found.get(3).is_some();
    let over = found.get(4).unwrap_or_default();
    if !is_alias && js_regex!(r"^(?:struct|interface)\b").test(over) {
        return 0;
    }
    let mut end = row + 1;
    let mut depth = bracket_delta(line);
    while depth > 0 && end < text.count() {
        depth += bracket_delta(text.forms.kept(end));
        end += 1;
    }
    if is_alias {
        return end;
    }
    let mut class = declared(found.get(1).unwrap_or_default(), row, end);
    class.kind = Some(ClassKind::Type);
    class.order = vec![("kind", "memberSpanOnly")];
    let list = found.get(2);
    let is_length = list.is_some_and(|list| !js_regex!(r"^\s*[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*\s+[A-Za-z_~[]").test(list));
    if !is_length {
        class.type_parameters = type_parameter_names(list.unwrap_or_default()).into_iter().map(Cow::Borrowed).collect();
        let over = js_regex!(r"^(?:[A-Za-z_]\w*\.)?([A-Za-z_]\w*)(?:\[[^\]]*\])?$").first_group(trim(over));
        class.defined_over = over.filter(|over| !is_predeclared(over)).map(Cow::Borrowed);
    }
    all.push(class);
    end
}

/// A member of a struct or an interface, on one line.
struct Segment<'t> {
    text: Cow<'t, str>,
    line: usize,
    end_line: usize,
}

/// The members of a body, without comments: a line can have several, and one of several lines is joined.
///
// port: src/extractors/plugins/go/classes.ts#bodySegments@82b35801bd4e
fn segments<'t>(text: &Text<'t>, row: usize, open: usize, end: usize) -> Vec<Segment<'t>> {
    let mut all = Vec::new();
    let head = text.forms.kept(row);
    if end == row + 1 {
        if let Some(close) = head.rfind('}').filter(|close| *close > open) {
            add_members(&mut all, head[open + 1..close].into(), end, end);
        }
        return all;
    }
    add_members(&mut all, head[open + 1..].into(), row + 1, row + 1);
    // A member that goes on, the line that it begins on, and how many brackets of it are open.
    let mut joined: Option<(String, usize, i32)> = None;
    for row in row + 1..end.saturating_sub(1).min(text.count()) {
        let line = text.forms.kept(row);
        let delta = bracket_delta(line);
        joined = match joined.take() {
            Some((mut member, from, depth)) => {
                member.push(' ');
                member.push_str(trim(line));
                if depth + delta > 0 {
                    Some((member, from, depth + delta))
                } else {
                    add_members(&mut all, member.into(), from, row + 1);
                    None
                }
            }
            None if delta > 0 => Some((trim(line).to_string(), row + 1, delta)),
            None => {
                add_members(&mut all, line.into(), row + 1, row + 1);
                None
            }
        };
    }
    if end > row + 1 {
        let last = text.forms.kept(end - 1);
        if let Some(close) = last.rfind('}').filter(|close| *close > 0) {
            add_members(&mut all, last[..close].into(), end, end);
        }
    }
    all
}

fn add_members<'t>(all: &mut Vec<Segment<'t>>, members: Cow<'t, str>, line: usize, end_line: usize) {
    fn parts(members: &str) -> impl Iterator<Item = &str> {
        statements(members).into_iter().map(trim).filter(|part| !part.is_empty())
    }
    let mut add = |text| all.push(Segment { text, line, end_line });
    match members {
        Cow::Borrowed(members) => parts(members).for_each(|part| add(part.into())),
        Cow::Owned(members) => parts(&members).for_each(|part| add(part.to_string().into())),
    }
}

/// A method that an interface asks for. `list` has the interface's type parameters.
///
// port: src/extractors/plugins/go/classes.ts#methodSpec@959fd4295667
fn method<'t>(name_end: usize, segment: &Segment<'t>, list: &str) -> Function<'t> {
    let name = cut(&segment.text, 0..name_end);
    let (params, results) = method_lists(&segment.text);
    let declared = declared_return(&results, &[list]);
    Function {
        params: grouped_params(&params),
        return_type: stated_result(&results).filter(|of| !of.is_empty()).map(|of| crate::signature::part_of(of, undecorated)),
        is_exported: starts_exported(&name),
        order: Vec::from_iter(declared.is_some().then_some(("declaredReturnType", "returnType"))),
        declared_return: declared,
        ..Function::new(name, segment.line as u32, segment.end_line as u32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    fn told(source: &str) -> Vec<String> {
        let tell = |class: &Class| {
            let mut told = format!("{}-{} {} {:?}", class.line, class.end_line, class.name, class.kind);
            for (sign, names) in [(" [", &class.type_parameters), (" embeds ", &class.embeds)] {
                told += &if names.is_empty() { String::new() } else { format!("{sign}{}", names.join(",")) };
            }
            told += if class.structural { " structural" } else { "" };
            told += &class.defined_over.as_ref().map_or(String::new(), |over| format!(" over {over}"));
            for field in &class.fields {
                told += &format!("; {} {}", field.name, field.of.as_deref().unwrap_or_default());
            }
            for method in &class.methods {
                let params: Vec<String> = method.params.iter().map(|param| format!("{} {}", param.name, param.of.as_deref().unwrap_or("-"))).collect();
                told += &format!(
                    "; {}-{} {}({}) {:?} {:?}",
                    method.line,
                    method.end_line,
                    method.name,
                    params.join(", "),
                    method.return_type,
                    method.declared_return
                );
            }
            told
        };
        with_text(source, |text| types(text).iter().map(tell).collect())
    }

    #[test]
    fn a_struct_has_fields() {
        let source = "type Club struct {\n\tkit.Base // a\n\ta, b int; c Bay\n\td map[string]struct {\n\t\te int\n\t}\n\tf interface {\n\t} }\ntype Car[T any, U Like[T]] struct{ Seat *T }";
        assert_eq!(told(source), ["1-8 Club None embeds Base; Base kit.Base; a int; b int; c Bay", "9-9 Car None [T,U; Seat *T"]);
    }

    #[test]
    fn an_interface_asks_for_methods() {
        let source = "type (\n\tStore[T any] interface {\n\t\tkit.Reader\n\t\tFind(id int, a,\n\t\t\tb string) ([]T, error)\n\t\tGet() (T, error)\n\t}\n\tNumber interface { ~int | ~string }\n)\n\tLate struct {}";
        let all = [
            "2-7 Store Some(Interface) [T embeds Reader structural; 4-5 Find(id int, a string, b string) Some(\"T\") Some(\"[]T\"); 6-6 Get() Some(\"T\") Some(\"T\")",
            "8-8 Number Some(Interface)",
        ];
        assert_eq!(told(source), all);
    }

    #[test]
    fn a_type_is_made_over_another() {
        let source = "type Status int\ntype Clubs []Club\ntype Kick func(\n\ta int,\n) error\ntype Level kit.Base[int]\ntype A = struct {\n\tB int\n}\ntype Grid [3]Club\ntype Set[T any] map[T]bool\ntype Box[N] Car";
        let all = [
            "1-1 Status Some(Type)",
            "2-2 Clubs Some(Type)",
            "3-5 Kick Some(Type)",
            "6-6 Level Some(Type) over Base",
            "10-10 Grid Some(Type)",
            "11-11 Set Some(Type) [T",
            "12-12 Box Some(Type)",
        ];
        assert_eq!(told(source), all);
    }

    #[test]
    fn a_comment_or_a_string_declares_nothing() {
        let source = "type Match struct { /* one of { */\n\tRow /* é */ int // {\n\tTag string /* was:\n\tGhost string\n\t*/\n}\n/*\ntype Ghost struct {}\n*/\nconst page = `\ntype Phantom struct {`\ntype Whistle struct { Loud bool }";
        assert_eq!(told(source), ["1-6 Match None; Row int; Tag string", "12-12 Whistle None; Loud bool"]);
    }
}
