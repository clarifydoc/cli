//! Tests that go over a table: `for _, tt := range tests { tt.opt.String() }` with `tests := []struct{ opt Formation }{…}`.
//! The element has no type with a name, so a call through one of its fields has the type of that field.

use file_program::{Call, Function};
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{trim, trim_start, Ordered};

use crate::element_types::names_type;
use crate::initializer::names_of;
use crate::names::ranged;
use crate::syntax::{short_declared, statements};
use crate::text::Text;

/// The first and the last line of a loop, and the table that it goes over.
type Span<'a> = (usize, usize, &'a Table);

/// A table: the line that declares it, by its place, and the types of the fields whose type is one with a name.
#[derive(Default)]
pub struct Table {
    row: usize,
    fields: LookupMap<String, String>,
}

/// The tables of a file or of a function by their names.
pub type Tables<'t> = Ordered<&'t str, Vec<Table>>;

/// `tests := []struct {`, `var cases = map[string]struct {`: the name, and where the brace of the type opens.
fn table_head(code: &str) -> Option<(&str, usize)> {
    let found = js_regex!(r"^\s*(?:var\s+)?([A-Za-z_]\w*)\s*:?=\s*(?:\[\s*\]|map\s*\[[^\]]*\])\s*\*?\s*struct\s*\{").exec(code, 0)?;
    Some((found.get(1)?, found.end() - 1))
}

/// Reads the fields of the type whose brace is at `open` of a line. None where it does not close before `last`.
///
// port: src/extractors/plugins/go/table-rows.ts#readTable@28a335dd2b65
fn read_table(text: &Text, row: usize, open: usize, last: usize) -> Option<Table> {
    let mut members = Vec::new();
    let mut member = String::new();
    let mut depth = 0;
    for at in row..last {
        let code = text.code(at);
        let mut from = if at == row { open } else { 0 };
        for (place, byte) in code.bytes().enumerate().skip(from) {
            match byte {
                b'{' | b'(' | b'[' => {
                    depth += 1;
                    if depth == 1 {
                        from = place + 1;
                    }
                }
                b'}' | b')' | b']' => {
                    depth -= 1;
                    if depth == 0 {
                        member.push_str(&code[from..place]);
                        members.push(member);
                        let mut fields = LookupMap::new();
                        members.iter().flat_map(|member| statements(member)).for_each(|member| add_field(&mut fields, member));
                        return Some(Table { row, fields });
                    }
                }
                _ => {}
            }
        }
        member.push_str(&code[from..]);
        if depth == 1 {
            members.push(std::mem::take(&mut member));
        } else {
            member.push(' ');
        }
    }
    None
}

// port: src/extractors/plugins/go/table-rows.ts#addField@c2347ec15033
fn add_field(fields: &mut LookupMap<String, String>, member: &str) {
    let member = trim(member);
    let member = member.strip_suffix("\"\"").map_or(member, model::trim_end);
    let Some(named) = js_regex!(r"^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s+(\S.*)$").exec(member, 0) else { return };
    let of = trim(named.get(2).unwrap_or_default());
    if names_type(of) {
        let of = of.strip_prefix('*').map_or(of, trim_start);
        for name in names_of(named.get(1).unwrap_or_default()).into_iter().filter(|name| *name != "_") {
            fields.insert(name.to_string(), of.to_string());
        }
    }
}

/// The tables that the package's variables hold: `var tests = []struct{…}{…}`.
///
// port: src/extractors/plugins/go/table-rows.ts#goPackageTables@8d4236655de6
#[inline(never)]
pub fn package_tables<'t>(text: &Text<'t>) -> Tables<'t> {
    let mut tables = Tables::default();
    for row in 0..text.count() {
        let raw = text.raw(row);
        if !raw.starts_with("var") || !raw.contains("struct") || !js_regex!(r"^var\s").test(text.code(row)) {
            continue;
        }
        let Some((name, open)) = table_head(text.code(row)) else { continue };
        if let Some(table) = read_table(text, row, open, text.count()) {
            tables.push(name, table);
        }
    }
    tables
}

/// The line where the braces from the start of a line on close for the `closes`-th time, or the last one.
///
// port: src/extractors/plugins/go/table-rows.ts#blockEnd@1bc4a3ce7968
fn block_end(text: &Text, row: usize, last: usize, mut closes: u32) -> usize {
    let mut depth = 0;
    for at in row..last {
        for byte in text.code(at).bytes() {
            match byte {
                b'{' => depth += 1,
                b'}' => {
                    depth -= 1;
                    if depth == 0 {
                        closes -= 1;
                        if closes == 0 {
                            return at;
                        }
                    }
                }
                _ => {}
            }
        }
    }
    last - 1
}

/// The table of a loop: one with a name, or one that is written in its head.
enum Over<'t> {
    Named(&'t str),
    Written(Table),
}

struct Loop<'t> {
    row: usize,
    /// The name of the element.
    name: &'t str,
    over: Over<'t>,
}

fn loops<'t>(text: &Text<'t>, rows: std::ops::Range<usize>, heads: &LookupSet<String>) -> Vec<Loop<'t>> {
    let mut found = Vec::new();
    for row in rows.clone().filter(|row| text.raw(*row).contains("range")) {
        let code = text.code(row);
        if let Some((name, over)) = ranged(code) {
            if heads.contains(name) {
                found.push(Loop { row, name, over: Over::Named(over) });
            }
        } else if let Some(written) =
            js_regex!(r"^\s*for\s+[A-Za-z_]\w*\s*,\s*([A-Za-z_]\w*)\s*:=\s*range\s+(?:\[\s*\]|map\s*\[[^\]]*\])\s*\*?\s*struct\s*\{").exec(code, 0)
        {
            if let Some(name) = written.get(1).filter(|name| heads.contains(*name)) {
                let table = read_table(text, row, written.end() - 1, rows.end).unwrap_or(Table { row, ..Table::default() });
                found.push(Loop { row, name, over: Over::Written(table) });
            }
        }
    }
    found
}

/// What a function binds its names to, as far as tables are concerned.
#[derive(Default)]
struct Bindings<'t> {
    /// How many times each name is bound.
    counts: LookupMap<&'t str, usize>,
    /// The lines that bind a name which holds a table by then.
    rows: LookupMap<&'t str, Vec<usize>>,
    tables: Tables<'t>,
    /// How many times a name is a copy of itself: `tt := tt`.
    copies: LookupMap<&'t str, usize>,
}

impl<'t> Bindings<'t> {
    fn read(text: &Text<'t>, rows: std::ops::Range<usize>) -> Self {
        let mut all = Bindings::default();
        for row in rows.clone() {
            let code = text.code(row);
            if let Some((name, open)) = code.contains("struct").then(|| table_head(code)).flatten() {
                all.tables.push(name, read_table(text, row, open, rows.end).unwrap_or(Table { row, ..Table::default() }));
            }
            if let Some(copy) = js_regex!(r"^\s*([A-Za-z_]\w*)\s*:=\s*([A-Za-z_]\w*)\s*;?\s*$").exec(code, 0) {
                if let Some(name) = copy.get(1).filter(|name| copy.get(2) == Some(*name)) {
                    *all.copies.entry(name).or_default() += 1;
                }
            }
            short_declared(code).into_iter().for_each(|name| all.bind(name, row));
            if let Some(names) = js_regex!(r"^\s*var\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)").first_group(code) {
                names_of(names).into_iter().for_each(|name| all.bind(name, row));
            }
            if code.contains("func") {
                for params in js_regex!(r"(?<![\w.])func\s*\(([^)]*)\)", "g").match_all(code).filter_map(|found| found.get(1)) {
                    params.split(',').filter_map(|param| js_regex!(r"^\s*([A-Za-z_]\w*)").first_group(param)).for_each(|name| all.bind(name, row));
                }
            }
        }
        all
    }

    fn bind(&mut self, name: &'t str, row: usize) {
        *self.counts.entry(name).or_default() += 1;
        if self.tables.contains(name) {
            self.rows.entry(name).or_default().push(row);
        }
    }

    fn count(&self, name: &str) -> usize {
        self.counts.get(name).copied().unwrap_or_default()
    }

    /// The table that a name stands for at a line: the last one before it, where the name is bound to tables alone.
    fn table_at<'s>(&'s self, name: &'s str, row: usize, shared: &'s Tables<'t>) -> Option<&'s Table> {
        if let Some(own) = self.tables.get(name) {
            let rows = self.rows.get(name).map_or(&[][..], Vec::as_slice);
            let is_table = |row: &usize| own.iter().any(|table| table.row == *row);
            return own.iter().rfind(|table| table.row < row).filter(|_| rows.iter().all(is_table) && self.count(name) == rows.len());
        }
        match shared.get(name).filter(|_| self.count(name) == 0).map(Vec::as_slice) {
            Some([only]) => Some(only),
            _ => None,
        }
    }
}

/// A call that may be one through a field of an element: it has three names and no type yet.
fn parts<'c>(call: &'c Call) -> Option<(&'c str, &'c str)> {
    let mut parts = call.name.split('.');
    let (head, field) = (parts.next()?, parts.next()?);
    (parts.next().is_some() && parts.next().is_none() && !call.facts().is_passed && call.receiver_type().is_none()).then_some((head, field))
}

/// Gives the calls of a function through a field of a table's element the type of the field.
///
// port: src/extractors/plugins/go/table-rows.ts#typeTableRowCalls@a52eb5908bf0
#[inline(never)]
pub fn type_row_calls<'t>(function: &mut Function<'t>, text: &Text<'t>, package: &Tables<'t>, receiver: Option<&str>) {
    let heads: LookupSet<String> = function.calls.iter().chain(function.calls.held()).filter_map(parts).map(|(head, _)| head.to_string()).collect();
    let rows = function.line as usize - 1..(function.end_line as usize).min(text.count());
    if heads.is_empty() {
        return;
    }
    let loops = loops(text, rows.clone(), &heads);
    if loops.is_empty() {
        return;
    }
    let bindings = Bindings::read(text, rows.clone());
    let params: LookupSet<String> = function.params.iter().map(|param| &*param.name).chain(receiver).map(str::to_string).collect();
    // The loops of each name with their last lines. A name with one that goes over anything else has none.
    let mut spans: LookupMap<&str, Option<Vec<Span>>> = LookupMap::new();
    for one in &loops {
        let (table, closes) = match &one.over {
            Over::Named(name) => (if params.contains(*name) { None } else { bindings.table_at(name, one.row, package) }, 1),
            Over::Written(table) => (Some(table), 3),
        };
        let spans = spans.entry(one.name).or_insert_with(|| Some(Vec::new()));
        match table {
            Some(table) => spans.iter_mut().for_each(|spans| spans.push((one.row, block_end(text, one.row, rows.end, closes), table))),
            None => *spans = None,
        }
    }
    let type_parameters = &function.type_parameters;
    let give = |call: &mut Call<'t>| -> bool {
        let Some((head, field)) = parts(call) else { return false };
        let Some(Some(spans)) = spans.get(head).filter(|_| !params.contains(head)) else { return false };
        let copies = bindings.copies.get(head).copied().unwrap_or_default();
        let row = (call.line as usize).wrapping_sub(1);
        if bindings.count(head) != spans.len() + copies || !spans.iter().any(|(from, to, _)| (*from..=*to).contains(&row)) {
            return false;
        }
        let Some(of) = spans[0].2.fields.get(field) else { return false };
        if of.is_empty() || !spans.iter().all(|span| span.2.fields.get(field) == Some(of)) || type_parameters.iter().any(|name| name == of) {
            return false;
        }
        let facts = call.facts_mut();
        facts.receiver_type = Some(of.clone().into());
        facts.receiver_is_element = true;
        facts.fallback_name = None;
        true
    };
    for call in function.calls.list.iter_mut() {
        give(call);
    }
    function.calls.restore_changed(give);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    fn told(source: &str, calls: &[(&'static str, u32)], held: &[(&'static str, u32)]) -> Vec<String> {
        with_text(source, |text| {
            let mut function = Function::new("TestKickoff", 2, text.count() as u32);
            held.iter().for_each(|(name, line)| function.calls.hold(Call::new(*name, *line, 0)));
            calls.iter().for_each(|(name, line)| function.calls.push(Call::new(*name, *line, 0)));
            type_row_calls(&mut function, text, &package_tables(text), Some("s"));
            function.calls.iter().map(|call| format!("{} {}", call.name, call.receiver_type().unwrap_or("-"))).collect()
        })
    }

    #[test]
    fn a_call_through_a_field_has_its_type() {
        let source = "var shared = []struct{ kit *model.Kit; run func(a int) }{}\nfunc TestKickoff(t *testing.T) {\n tests := []struct {\n  a, b Club `x:\"y\"`\n  opt *Formation\n  err error\n  in struct{ x Car }\n }{}\n for _, tt := range tests {\n  tt := tt\n  tt.opt.String(); tt.a.Go(); tt.err.Error(); tt.x.Go()\n }\n tt.b.Go()\n for _, s1 := range shared { s1.kit.Wear() }\n for _, w := range []struct{ bay Bay }{\n  {b},\n } {\n  w.bay.Open()\n }\n}";
        let calls = [("tt.opt.String", 11), ("tt.a.Go", 11), ("tt.err.Error", 11), ("tt.x.Go", 11), ("tt.b.Go", 13), ("s1.kit.Wear", 14), ("w.bay.Open", 18)];
        let all = [
            "tt.b.Close Club",
            "tt.opt.String Formation",
            "tt.a.Go Club",
            "tt.err.Error -",
            "tt.x.Go -",
            "tt.b.Go -",
            "s1.kit.Wear model.Kit",
            "w.bay.Open Bay",
        ];
        assert_eq!(told(source, &calls, &[("tt.b.Close", 11), ("tt.err.Close", 11)]), all);
    }

    #[test]
    fn a_name_that_is_something_else_too_says_nothing() {
        let table = "\nfunc TestKickoff() {\n tests := []struct{ a Club }{}\n";
        for rest in [
            " for _, tt := range tests { tt.a.Go() }; tt := 1",
            " for _, tt := range tests { tt.a.Go() }\n for _, tt := range others { }",
            " tests := 1\n for _, tt := range tests { tt.a.Go() }",
            " for _, s := range tests { s.a.Go() }",
        ] {
            let call = if rest.contains("s.a.Go") && !rest.contains("tt") { "s.a.Go" } else { "tt.a.Go" };
            let line = if rest.starts_with(" tests") { 5 } else { 4 };
            assert_eq!(told(&[table, rest, "\n}"].concat(), &[(call, line)], &[]), [[call, " -"].concat()], "{rest}");
        }
        assert_eq!(told(&[table, " for _, tt := range tests { tt.a.Go() }\n}"].concat(), &[("tt.a.Go", 4)], &[]), ["tt.a.Go Club"]);
    }
}
