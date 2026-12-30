//! Names that a function declares more than once, each for its own block: a call of such a name has the type of the
//! declaration that it sees.

use std::borrow::Cow;

use file_program::{member_calls, pair, uses, Call, Function};
use js_regex::{built, column, js_regex, JsRegex};
use lookup::{LookupMap, LookupSet};
use model::{is_word_byte, trim, Ordered};

use crate::initializer::{initializer_type, names_of, Constructors};
use crate::names::{is_declared_at, ranged};
use crate::syntax::short_declared;
use crate::text::Text;

/// The lines where a name is a parameter of a function without a name, by the name.
pub type LiteralLines<'t> = LookupMap<&'t str, LookupSet<u32>>;

/// The type that a line says of a name that it declares: `name := &Club{}`, `var name Club`, `name, ok := x.(*Car)`.
///
// port: src/extractors/plugins/go/classes.ts#statedDeclarationType@afbfd9b4ba06
fn stated_type<'t>(code: &'t str, name: &str, constructors: &Constructors<'t>) -> Option<Cow<'t, str>> {
    if code.contains("var") {
        let stated = built!(JsRegex::new(r"\bvar\s+([A-Za-z_]\w*)\s+([*\[\]\w.]+)\s*(?:=|$)", "g")).match_all(code).find(|found| found.get(1) == Some(name));
        if let Some(of) = stated.and_then(|found| found.get(2)) {
            return Some(of.into());
        }
    }
    if !code.contains(":=") {
        return None;
    }
    let lists = built!(JsRegex::new(r"(?:^|[\s(;])([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:=", "g")).match_all(code);
    let (names, value) = lists
        .filter_map(|found| Some((names_of(found.get(1)?), &code[found.end()..])))
        .find(|(names, value)| names.contains(&name) && !value.is_empty() && !value.starts_with(';'))?;
    let value = trim(value.split(';').next().unwrap_or_default());
    if let Some(of) = js_regex!(r"^[A-Za-z_][\w.]*\.\(\s*(\*?[A-Za-z_][\w.]*)\s*\)$").first_group(value) {
        return (names[0] == name).then(|| of.into());
    }
    if names.len() == 1 {
        initializer_type(value, 0, 1, Some(constructors))
    } else {
        None
    }
}

/// The lines that see a declaration, and the type that it says.
struct Block<'t> {
    from: u32,
    to: u32,
    of: Option<Cow<'t, str>>,
}

/// What a call of a name sees.
struct Seen<'t> {
    blocks: Vec<Block<'t>>,
    /// The type outside of the blocks. None where the name is declared only in blocks.
    outside: Option<Cow<'t, str>>,
}

impl<'t> Seen<'t> {
    fn at(&self, line: u32) -> Option<Cow<'t, str>> {
        let mut inner: Option<&Block> = None;
        for block in self.blocks.iter().filter(|block| (block.from..=block.to).contains(&line)) {
            if inner.is_none_or(|inner| block.from >= inner.from) {
                inner = Some(block);
            }
        }
        inner.map_or(&self.outside, |block| &block.of).clone()
    }

    fn give(&self, call: &mut Call<'t>, of: Option<Cow<'t, str>>) {
        if of.is_some() {
            call.facts_mut().receiver_type = of;
        } else if self.outside.is_some() {
            call.facts_mut().bound_locally = true;
        }
    }
}

/// `a, name := ` and `var name`, as far as a line is read for them.
fn declares(code: &str, name: &str) -> bool {
    let is_apart = |at: usize| code[..at].chars().next_back().is_none_or(|c| model::is_space(c) || matches!(c, ',' | '(' | ';'));
    (code.contains(":=") || code.contains("var")) && uses(code, name).any(|at| is_apart(at) && is_declared_at(code, at, name))
}

/// `clubs []*Club` in the head of a function: the type of an element of a name.
fn element_in_head(text: &Text, line: u32, name: &str) -> Option<String> {
    let row = line as usize - 1;
    let head = (row..(row + 3).min(text.count())).map(|row| text.raw(row)).collect::<Vec<_>>().join(" ");
    let is_begin = |at: &usize| *at == 0 || !is_word_byte(head.as_bytes()[at - 1]);
    let mut places = head.match_indices(name).map(|(at, _)| at).filter(is_begin);
    places.find_map(|at| built!(JsRegex::new(r"^\s+\[\]\*?([A-Za-z_][\w.]*)", "")).first_group(&head[at + name.len()..]).map(str::to_string))
}

fn blocks<'t>(function: &Function<'t>, text: &Text<'t>, name: &str, constructors: &Constructors<'t>) -> Vec<Block<'t>> {
    let mut blocks = Vec::new();
    let mut open: Vec<(i32, Block<'t>)> = Vec::new();
    let mut depth = 0;
    for line in function.line..=function.end_line {
        let code = text.code(line as usize - 1);
        if line > function.line && declares(code, name) {
            let is_head = js_regex!(r"^\s*(?:for|if|switch|select)\b").test(code);
            let of = match ranged(code) {
                Some((element, over)) if element == name => element_in_head(text, function.line, over).map(Cow::Owned),
                _ => stated_type(code, name, constructors),
            };
            // What a head declares lives in the block that it opens, all else in the block that it stands in.
            open.push((if is_head { depth } else { depth - 1 }, Block { from: line, to: function.end_line, of }));
        }
        for byte in code.bytes() {
            match byte {
                b'{' => depth += 1,
                b'}' => {
                    depth -= 1;
                    while let Some((_, block)) = open.pop_if(|(outer, _)| depth <= *outer) {
                        blocks.push(Block { to: line, ..block });
                    }
                }
                _ => {}
            }
        }
    }
    blocks.extend(open.into_iter().map(|(_, block)| block));
    blocks
}

/// Gives each call of a member of a name the type that the name has there: the one outside of the blocks that declare it
/// too (`outside`), or that of the inner block. Calls that see other types are calls of their own.
///
// port: src/extractors/plugins/go/classes.ts#typeShadowedCalls@2f26cb0791ed
pub fn type_shadowed<'t>(
    function: &mut Function<'t>,
    text: &Text<'t>,
    name: &'t str,
    outside: Option<Cow<'t, str>>,
    constructors: &Constructors<'t>,
    literal_lines: &LiteralLines<'t>,
) {
    let of_name = |call: &Call| pair(&call.name).is_some_and(|(head, _)| head == name) && call.receiver_type().is_none();
    if !function.calls.iter().any(of_name) {
        return;
    }
    let seen = Seen { blocks: blocks(function, text, name, constructors), outside };
    let literal_lines = literal_lines.get(name);
    let mut sites: Ordered<&str, Vec<(u32, usize)>> = Ordered::default();
    for line in function.line + 1..=function.end_line {
        if literal_lines.is_some_and(|lines| lines.contains(&line)) {
            continue;
        }
        for (at, member) in member_calls(text.code(line as usize - 1), name) {
            if sites.get(member).and_then(|sites| sites.last()).is_none_or(|last| last.0 != line) {
                sites.push(member, (line, at));
            }
        }
    }
    let mut added = Vec::new();
    for call in function.calls.list.iter_mut().filter(|call| of_name(call)) {
        let own = seen.at(call.line);
        seen.give(call, own.clone());
        let mut known = vec![own];
        let member = pair(&call.name).map_or("", |(_, member)| member);
        for (line, at) in sites.get(member).into_iter().flatten().filter(|(line, _)| *line != call.line) {
            let of = seen.at(*line);
            if !known.contains(&of) {
                known.push(of.clone());
                let mut more = call.clone();
                (more.line, more.column) = (*line, column(text.code(*line as usize - 1), *at) as u32);
                more.facts_mut().receiver_type = None;
                more.facts_mut().bound_locally = false;
                seen.give(&mut more, of);
                added.push(more);
            }
        }
    }
    function.calls.extend(added);
}

/// Names that several blocks declare with other types, and nothing else does.
///
// port: src/extractors/plugins/go/classes.ts#typeBlockLocalCalls@81abf790891a
#[inline(never)]
pub fn type_block_names<'t>(
    function: &mut Function<'t>,
    text: &Text<'t>,
    declared: &Ordered<&'t str, ()>,
    receiver: Option<&str>,
    constructors: &Constructors<'t>,
    literal_lines: &LiteralLines<'t>,
) {
    let known: LookupSet<&str> =
        function.params.iter().map(|param| &*param.name).chain(function.locals.iter().map(|local| &*local.name)).chain(receiver).chain(["_"]).collect();
    let names: Vec<&'t str> = declared.rows().iter().map(|(name, ())| *name).filter(|name| !known.contains(name)).collect();
    if names.is_empty() {
        return;
    }
    // The lines that declare a name, by the name.
    let mut lines: LookupMap<&str, Vec<&'t str>> = LookupMap::new();
    for row in function.body_rows(text.count()) {
        let code = text.code(row);
        let short = if code.contains(":=") { short_declared(code) } else { Vec::new() };
        let long = if code.contains("var") {
            built!(JsRegex::new(r"\bvar\s+([A-Za-z_]\w*)", "g")).match_all(code).filter_map(|found| found.get(1)).collect()
        } else {
            Vec::new()
        };
        for name in short.into_iter().chain(long) {
            let lines = lines.entry(name).or_default();
            if lines.last().is_none_or(|last| !std::ptr::eq(*last, code)) {
                lines.push(code);
            }
        }
    }
    for name in names {
        let mut first: Option<Cow<str>> = None;
        let mut differs = |of: &Cow<'t, str>| {
            let of = without_mark(of.clone());
            first.get_or_insert_with(|| of.clone()) != &of
        };
        let stated = lines.get(name).into_iter().flatten().filter_map(|code| stated_type(code, name, constructors));
        // Each of them is looked at: the first is the one that the others are held against.
        if stated.filter(|of| differs(of)).count() > 0 {
            type_shadowed(function, text, name, None, constructors, literal_lines);
        }
    }
}

fn without_mark(of: Cow<str>) -> Cow<str> {
    if of.starts_with(['*', '&']) {
        of[1..].to_string().into()
    } else {
        of
    }
}

/// `switch v := x.(type) { case *Club: v.Promote() }`: in a clause of one type the name has that type.
///
// port: src/extractors/plugins/go/classes.ts#typeSwitchCalls@4aa2d3253c59
#[inline(never)]
pub fn type_switches<'t>(function: &mut Function<'t>, text: &Text<'t>) {
    for line in function.line..=function.end_line {
        let plain = text.plain(line as usize - 1);
        if !plain.contains("switch") {
            continue;
        }
        let Some(name) = js_regex!(r"^\s*switch\s+([A-Za-z_]\w*)\s*:=\s*.+\.\(\s*type\s*\)\s*\{\s*$").first_group(plain) else { continue };
        let (clauses, end) = clauses(text, line, function.end_line);
        let mut added = Vec::new();
        for call in function.calls.list.iter_mut() {
            let Some((_, member)) = pair(&call.name).filter(|(head, _)| *head == name) else { continue };
            if call.receiver_type().is_some() || call.line <= line || call.line > end {
                continue;
            }
            let member = member.to_string();
            let own = clauses.iter().find(|clause| (clause.from..=clause.to).contains(&call.line)).map(|clause| clause.of);
            if let Some(own) = own {
                call.facts_mut().receiver_type = Some(own.into());
            }
            let mut known: Vec<&str> = own.into_iter().collect();
            for clause in &clauses {
                if known.contains(&clause.of) {
                    continue;
                }
                let is_member = |(_, called): &(usize, &str)| *called == member;
                let site =
                    (clause.from..=clause.to).find_map(|line| member_calls(text.code(line as usize - 1), name).find(is_member).map(|(at, _)| (line, at)));
                if let Some((line, at)) = site {
                    known.push(clause.of);
                    let mut more = call.clone();
                    (more.line, more.column) = (line, column(text.code(line as usize - 1), at) as u32);
                    more.facts_mut().receiver_type = Some(clause.of.into());
                    more.facts_mut().bound_locally = false;
                    added.push(more);
                }
            }
        }
        function.calls.extend(added);
    }
}

/// A clause of a switch that names one type.
struct Clause<'t> {
    from: u32,
    to: u32,
    of: &'t str,
}

/// The clauses of the switch whose head stands on a line, and the line that it ends on.
fn clauses<'t>(text: &Text<'t>, head: u32, last: u32) -> (Vec<Clause<'t>>, u32) {
    let mut all: Vec<Clause<'t>> = Vec::new();
    let mut open: Option<(u32, &'t str)> = None;
    let mut depth = 1;
    let mut end = last;
    for line in head + 1..=last {
        let code = text.code(line as usize - 1);
        if depth == 1 {
            if let Some(arm) = js_regex!(r"^\s*(?:case\s+(.+?)\s*:|default\s*:)").exec(code, 0) {
                all.extend(open.take().map(|(from, of)| Clause { from, to: line - 1, of }));
                let one = arm.get(1).filter(|types| !types.contains(',')).map(trim);
                let is_name = |of: &&str| *of != "nil" && js_regex!(r"^\*?[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?$").test(*of);
                open = one.filter(is_name).map(|of| (line, of));
            }
        }
        depth += code.bytes().map(|byte| i32::from(byte == b'{') - i32::from(byte == b'}')).sum::<i32>();
        if depth <= 0 {
            end = line;
            break;
        }
    }
    all.extend(open.map(|(from, of)| Clause { from, to: end, of }));
    (all, end)
}

/// A type without what makes it a pointer or a collection, and without its type arguments.
fn bare(of: &str) -> &str {
    of.trim_start_matches(['*', '&', '[', ']']).split('[').next().unwrap_or_default()
}

/// A type that a function declares hides the package's one of its name from that line on: no class stands for it, so its
/// locals and calls say nothing.
///
// port: src/extractors/plugins/go/classes.ts#hideShadowedTypes@42bf368f3a48
pub fn hide_types<'t>(function: &mut Function<'t>, text: &Text<'t>) {
    let mut hidden: LookupMap<&str, u32> = LookupMap::new();
    for line in function.line..=function.end_line {
        let mut code = text.plain((line as usize).wrapping_sub(1));
        if !code.contains("type") {
            continue;
        }
        if line == function.line {
            code = code.find('{').map_or("", |open| &code[open + 1..]);
        }
        for name in js_regex!(r"(?:^|[;{])\s*type\s+([A-Za-z_]\w*)(?:\[[^\]]*\])?\s+(?:=\s*)?[\w*\[\]]", "g").match_all(code).filter_map(|found| found.get(1)) {
            hidden.entry(name).or_insert(line);
        }
    }
    if hidden.is_empty() {
        return;
    }
    let calls = &function.calls;
    let is_kept = |of: &str| hidden.get(of).is_none_or(|from| calls.iter().any(|call| call.name == of && call.line < *from));
    let (kept, gone): (Vec<_>, Vec<_>) = std::mem::take(&mut function.locals).into_iter().partition(|local| is_kept(bare(&local.of)));
    function.locals = kept;
    for local in gone {
        if !function.untyped_locals.contains(&local.name) {
            function.untyped_locals.push(local.name);
        }
    }
    let hides = |name: &str, line: u32| hidden.get(name).is_some_and(|from| line >= *from);
    function.calls.retain(|call| !hides(&call.name, call.line) && !hides(bare(call.receiver_type().unwrap_or_default()), call.line));
    function.calls.forget_held();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;
    use file_program::Local;

    fn told(function: &Function) -> Vec<String> {
        let of = |call: &Call| {
            format!(
                "{} {}:{} {}{}",
                call.name,
                call.line,
                call.column,
                call.receiver_type().unwrap_or("-"),
                if call.facts().bound_locally { " local" } else { "" }
            )
        };
        function.calls.iter().map(of).collect()
    }

    fn with_calls(source: &str, calls: &[(&'static str, u32)], change: impl for<'t> Fn(&mut Function<'t>, &Text<'t>)) -> Vec<String> {
        with_text(source, |text| {
            let mut function = Function::new("f", 1, text.count() as u32);
            calls.iter().for_each(|(name, line)| function.calls.push(Call::new(*name, *line, 0)));
            change(&mut function, text);
            told(&function)
        })
    }

    #[test]
    fn a_line_says_the_type_of_a_name() {
        let mut constructors = Constructors::new();
        constructors.insert("NewClub".into(), vec![Some("*Club".into())]);
        for (code, of) in [
            ("var c Club", Some("Club")),
            ("a := 1; c := &Club{}; x", Some("*Club")),
            ("if c, ok := x.(*Car); ok {", Some("*Car")),
            ("c, ok := x.(*Car)", Some("*Car")),
            ("ok, c := x.(*Car)", None),
            ("c := NewClub(1)", Some("*Club")),
            ("c, d := NewClub(1), 2", None),
            ("c = &Club{}", None),
            ("x.c := &Club{}", None),
            ("d := &Club{}", None),
        ] {
            assert_eq!(stated_type(code, "c", &constructors).as_deref(), of, "{code}");
        }
    }

    #[test]
    fn a_call_sees_the_declaration_of_its_block() {
        let source = "func (c *Car) Service(parts []Part) {\n c.Go()\n for _, c := range parts {\n  c.Go(); c.Fit()\n }\n if x {\n  c := load()\n  c.Go()\n }\n c.Go(); c.Fit()\n}";
        let all = ["c.Go 2:0 Car", "c.Fit 4:0 Part", "x.Go 2:0 -", "c.Go 4:2 Part", "c.Go 8:2 - local", "c.Fit 10:9 Car"];
        assert_eq!(with_calls(source, &[("c.Go", 2), ("c.Fit", 4), ("x.Go", 2)], shadow_of_a_car), all);
    }

    fn shadow_of_a_car<'t>(function: &mut Function<'t>, text: &Text<'t>) {
        type_shadowed(function, text, "c", Some("Car".into()), &Constructors::new(), &LiteralLines::new());
    }

    fn block_names<'t>(function: &mut Function<'t>, text: &Text<'t>) {
        let mut declared = Ordered::default();
        ["c", "one"].into_iter().for_each(|name| declared.set(name, ()));
        type_block_names(function, text, &declared, None, &Constructors::new(), &LiteralLines::new());
    }

    #[test]
    fn a_name_of_several_blocks_has_the_type_of_each() {
        let source =
            "func f() {\n if x {\n  c := &Club{}\n  c.Go()\n } else {\n  var c Car\n  c.Go()\n }\n { c := load(); c.Go() }\n one := Club{}; one.Go()\n}";
        assert_eq!(with_calls(source, &[("c.Go", 4), ("one.Go", 10)], block_names), ["c.Go 4:0 *Club", "one.Go 10:0 -", "c.Go 7:2 Car", "c.Go 9:16 -"]);
    }

    #[test]
    fn a_clause_of_a_switch_says_the_type() {
        let source = "func f() {\n switch v := x.(type) {\n case *Club:\n  v.Go()\n case Car, Bay:\n  v.Go()\n case kit.Kit: v.Go()\n case nil:\n  v.Go()\n default:\n  v.Stop()\n }\n v.Go()\n}";
        let all = ["v.Go 6:0 -", "v.Stop 11:0 -", "v.Go 13:0 -", "v.Go 4:2 *Club", "v.Go 7:15 kit.Kit"];
        assert_eq!(with_calls(source, &[("v.Go", 6), ("v.Stop", 11), ("v.Go", 13)], type_switches), all);
    }

    #[test]
    fn a_type_of_a_function_hides_another() {
        let source = "func f(type Bay) {\n c := Car{}\n type Club struct{ n int }; type Car = int\n k := Club{}\n k.Go()\n}";
        with_text(source, |text| {
            let mut function = Function::new("f", 1, 6);
            [("Car", 2), ("Club", 4), ("k.Go", 5), ("Bay", 5)].iter().for_each(|(name, line)| function.calls.push(Call::new(*name, *line, 0)));
            function.calls[2].facts_mut().receiver_type = Some("*Club".into());
            function.calls.hold(Call::new("k.String", 5, 0));
            function.locals = vec![
                Local { name: "c".into(), of: "Car".into(), ..Local::default() },
                Local { name: "k".into(), of: "[]*Club[int]".into(), ..Local::default() },
            ];
            hide_types(&mut function, text);
            assert_eq!(told(&function), ["Car 2:0 -", "Bay 5:0 -"]);
            assert_eq!((function.locals.len(), &function.untyped_locals[..], function.calls.held().count()), (1, &[Cow::Borrowed("k")][..], 0));
        });
    }
}
