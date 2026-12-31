//! What a file says of its package: its name, and the variables that all files of it see.

use std::borrow::Cow;

use file_core::Record;
use file_program::Variable;
use js_regex::{built, js_regex, JsRegex};
use model::Ordered;
use model::{trim, trim_start, Writer};

use crate::element_types::collection_built;
use crate::initializer::{initializer_type, names_of, single_call, spaceless, Constructors};
use crate::syntax::bracket_delta;
use crate::text::Text;
use crate::whole::whole_statement;

/// The name of the package: what the first statement behind the comments says.
///
// port: src/extractors/plugins/go/member-effects.ts#goPackageClause@cc696fc0be2b
pub fn clause<'t>(text: &Text<'t>) -> Option<&'t str> {
    let mut in_block = false;
    for row in 0..text.count() {
        let line = trim(text.raw(row));
        if in_block || line.starts_with("/*") {
            in_block = !line.contains("*/");
        } else if !line.is_empty() && !line.starts_with("//") {
            return js_regex!(r"^package\s+([A-Za-z_]\w*)").first_group(line);
        }
    }
    None
}

/// The names that `var` declares in lines, alone and in a group: at their start, or behind blanks too.
///
// port: src/extractors/plugins/go/member-effects.ts#varNames@5a031111dff2
pub fn variables<'t>(lines: impl Iterator<Item = &'t str>, is_indented: bool) -> Vec<Variable<'t>> {
    let mut all: Vec<Variable> = Vec::new();
    let mut known = lookup::LookupSet::new();
    let mut add = |names: &'t str, line: usize| {
        for name in names.split(',').map(trim).filter(|name| !name.is_empty() && *name != "_") {
            if known.insert(name) {
                all.push(Variable { name, line: line as u32 + 1 });
            }
        }
    };
    let mut in_block = false;
    let mut depth = 0;
    for (row, code) in lines.enumerate() {
        if in_block {
            if depth == 0 {
                if trim_start(code).starts_with(')') {
                    in_block = false;
                    continue;
                }
                let found = js_regex!(r"^\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)(?=\s|$|=)").first_group(code);
                found.into_iter().for_each(|names| add(names, row));
            }
            depth += bracket_delta(code);
            continue;
        }
        let line = if is_indented { trim_start(code) } else { code };
        if !line.starts_with("var") {
            continue;
        }
        if built!(JsRegex::new(r"^var\s*\(\s*$", "")).test(line) {
            (in_block, depth) = (true, 0);
        } else {
            let found = built!(JsRegex::new(r"^var\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)(?=\s|$|=)", "")).first_group(line);
            found.into_iter().for_each(|names| add(names, row));
        }
    }
    all
}

/// The names that a file declares with `var` for its package.
///
// port: src/extractors/plugins/go/member-effects.ts#goPackageVariableNames@cd4a7630648c
pub fn names<'t>(text: &Text<'t>) -> Vec<Variable<'t>> {
    variables((0..text.count()).map(|row| text.blanked(row)), false)
}

/// A variable of the package whose type the file says, or the call that gives it its value.
#[derive(Debug, Clone, PartialEq)]
pub struct Typed<'t> {
    pub name: &'t str,
    /// Empty where only `from` says it.
    pub of: Cow<'t, str>,
    /// From 1.
    pub line: u32,
    pub from: Option<Cow<'t, str>>,
}

impl Record for Typed<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("name").text(self.name);
        out.key("type").text(&self.of);
        if let Some(from) = &self.from {
            out.key("from").text(from);
        }
        out.key("line").whole(self.line.into());
        out.key("exported").boolean(false);
    }
}

/// The variables of the package with a type. One that is declared twice is left out.
///
// port: src/extractors/plugins/go/locals.ts#goPackageVars@c53b99ab1dca
pub fn typed<'t>(text: &Text<'t>, constructors: Option<&Constructors<'t>>) -> Vec<Typed<'t>> {
    let mut all: Ordered<&'t str, Option<Typed<'t>>> = Ordered::default();
    let mut add = |name: &'t str, of: Option<Cow<'t, str>>, line: u32, from: Option<Cow<'t, str>>| {
        if name != "_" {
            let is_known = !all.contains(name) && (of.is_some() || from.is_some());
            all.set(name, is_known.then(|| Typed { name, of: of.map_or(Cow::Borrowed(""), |of| spaceless(&of)), line, from }));
        }
    };
    let mut read = |names: &'t str, tail: &'t str, line: u32| {
        let names = names_of(names);
        let tail = trim(tail);
        if let Some(value) = tail.strip_prefix('=') {
            for (index, name) in names.iter().enumerate() {
                let of = initializer_type(value, index, names.len(), constructors).or_else(|| {
                    if names.len() == 1 {
                        collection_built(value).map(Cow::Borrowed)
                    } else {
                        None
                    }
                });
                let from = if of.is_none() && index == 0 { single_call(value).map(Cow::Owned) } else { None };
                add(name, of, line, from);
            }
        } else {
            let of = Some(trim(tail.split('=').next().unwrap_or_default())).filter(|of| !of.is_empty() && !of.starts_with('('));
            names.iter().for_each(|name| add(name, of.map(Cow::Borrowed), line, None));
        }
    };
    let mut in_block = false;
    // How deep a line of the group stands in the brackets of a value: what it holds there declares nothing.
    let mut depth = 0;
    let whole = |row: usize, code: &'t str| whole_statement(text, code, row + 1..text.count());
    for row in 0..text.count() {
        if !in_block && !text.forms.kept(row).starts_with("var") {
            continue;
        }
        let code = text.kept_blanked(row);
        let found = if in_block {
            let is_inside = depth > 0;
            if !is_inside && trim_start(code).starts_with(')') {
                in_block = false;
                continue;
            }
            depth += bracket_delta(code);
            if is_inside {
                continue;
            }
            js_regex!(r"^\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(.*)$").exec(whole(row, code), 0)
        } else if js_regex!(r"^var\s*\(\s*$").test(code) {
            (in_block, depth) = (true, 0);
            continue;
        } else {
            js_regex!(r"^var\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(.*)$").exec(whole(row, code), 0)
        };
        if let Some(found) = found {
            read(found.get(1).unwrap_or_default(), found.get(2).unwrap_or_default(), row as u32 + 1);
        }
    }
    all.into_rows().into_iter().filter_map(|(_, typed)| typed).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    #[test]
    fn the_name_of_the_package() {
        for (source, name) in [
            ("// a\n\n/* b\npackage no */\npackage club_test // c", Some("club_test")),
            ("/* a */\n package club", Some("club")),
            ("import x\npackage club", None),
            ("", None),
        ] {
            assert_eq!(with_text(source, |text| clause(text).map(str::to_string)), name.map(str::to_string), "{source}");
        }
    }

    #[test]
    fn the_names_of_variables() {
        let source = "var a, b Club\nvar (\n\tc = func() {\n\t\td = 1\n\t}\n\te, _ int\n\ta Car\n)\n\tvar f int\nvar g=1\nvariant h";
        let read = |is_indented| {
            with_text(source, |text| {
                variables((0..text.count()).map(|row| text.blanked(row)), is_indented).iter().map(|of| format!("{}{}", of.name, of.line)).collect::<Vec<_>>()
            })
        };
        assert_eq!(read(false), ["a1", "b1", "c3", "e6", "g10"]);
        assert_eq!(read(true), ["a1", "b1", "c3", "e6", "f9", "g10"]);
    }

    #[test]
    fn a_variable_with_a_type_is_told() {
        let source = "var squad [] Club\nvar first = &Club{A: 1}\nvar twice Club\nvar (\n\tkits = map[string]*Kit{}\n\thome = NewClub(1)\n\ta, b = pair()\n\tshared = store.New(\"x\")\n\tnone = 5\n\ttwice Kit\n)\nvar c Car = x";
        let told = with_text(source, |text| {
            let mut constructors = Constructors::new();
            constructors.insert("NewClub".into(), vec![Some("*Club".into())]);
            typed(text, Some(&constructors)).iter().map(|of| format!("{} {} {} {:?}", of.line, of.name, of.of, of.from)).collect::<Vec<_>>()
        });
        assert_eq!(
            told,
            [
                "1 squad []Club None",
                "2 first *Club None",
                "5 kits map[string]*Kit None",
                "6 home *Club None",
                "7 a  Some(\"pair()\")",
                "8 shared  Some(\"store.New()\")",
                "12 c Car None"
            ]
        );
    }

    #[test]
    fn a_value_of_several_lines_holds_no_variable() {
        let source = "/*\nvar ghost Club\n*/\nvar (\n\thome = league.Open(Config{\n\t\tName: \"(\",\n\t\tSize int,\n\t})\n\tcars = []*Car{\n\t\tfirst,\n\t}\n\tkit Kit\n)\nvar last = NewClub(\n\t1)";
        let told = with_text(source, |text| typed(text, None).iter().map(|of| format!("{} {} {} {:?}", of.line, of.name, of.of, of.from)).collect::<Vec<_>>());
        assert_eq!(told, ["5 home  Some(\"league.Open()\")", "9 cars []*Car None", "12 kit Kit None", "14 last  Some(\"NewClub()\")"]);
    }
}
