//! What a function stores in and reads of fields, and of the `static mut` items of the file
//! (`src/extractors/plugins/rust/member-effects.ts`).

use std::borrow::Cow;
use std::cell::OnceCell;

use file_core::{Blanked, Line};
use file_program::{Code, Forms, Function, Import, Uses, Variable};
use js_regex::{built, js_regex, JsRegex};
use lookup::LookupSet;

use crate::imports::imports;

/// Where a statement begins that stores something: on a line, behind another one, or in an arm of a `match`.
// port: src/extractors/plugins/rust/member-effects.ts#START@cddf7fc9083b
const START: &str = r"(?:^|[;{}]|=>)\s*";

/// The `*` of what a reference points to: the field is stored in all the same.
// port: src/extractors/plugins/rust/member-effects.ts#DEREF@035e6470050a
const DEREF: &str = r"\*?\s*";

/// What opens a cell that others hold too: `.borrow_mut()`, `.lock().unwrap()`.
// port: src/extractors/plugins/rust/member-effects.ts#CELL@364ddfe91ec6
const CELL: &str = r"(?:\.borrow_mut\(\)|\.(?:lock|write)\(\)\??(?:\.(?:unwrap|expect)\([^()]*\))?)";

/// The place in a list, and the `=`, which can have an operator before it.
// port: src/extractors/plugins/rust/member-effects.ts#END@d8de3a620d54
// port: src/extractors/plugins/rust/member-effects.ts#ELEMENT@ed3dbceb97b7
// port: src/extractors/plugins/rust/member-effects.ts#OP@ecb8aae6ca07
const END: &str = r"(?:\[[^\]\n]*\])?\s*(?:<<|>>|[-+*/%^&|])?=(?![=>])";

/// The `static mut` items of a file.
///
// port: src/extractors/plugins/rust/member-effects.ts#rustStaticMuts@053aa9ccc5ec
pub fn static_variables<'t>(forms: &Forms<'t>) -> Vec<Variable<'t>> {
    let lines = forms.raw.iter().zip(1..).filter(|(line, _)| line.text.contains("static"));
    let read = |(line, at): (&Line<'t>, u32)| {
        // port: src/extractors/plugins/rust/member-effects.ts#STATIC_MUT_RE@870ddae480cd
        let name = js_regex!(r"^\s*(?:pub(?:\([^)]*\))?\s+)?static\s+mut\s+([A-Z_][A-Z0-9_]*)\s*:").first_group(line.text)?;
        Some(Variable { name, line: at })
    };
    lines.filter_map(read).collect()
}

/// What the functions of a file are read with.
pub struct Effects<'t> {
    forms: &'t Forms<'t>,
    /// The lines without their strings and comments.
    code: Code<'t>,
    /// The names of its `static mut` items.
    statics: LookupSet<&'t str>,
    /// They are asked for by a name that is written like the one of such an item.
    imports: OnceCell<Vec<Import<'t>>>,
}

impl<'t> Effects<'t> {
    #[inline(never)]
    pub fn of(forms: &'t Forms<'t>) -> Self {
        let mut text = String::with_capacity(forms.text.len());
        let mut blanked = Blanked::default();
        for (row, line) in forms.raw.iter().enumerate() {
            text.push_str(if row > 0 { "\n" } else { "" });
            text.push_str(blanked.line(line));
        }
        Effects {
            forms,
            code: Code::of(forms.hold(0, text)),
            statics: static_variables(forms).into_iter().map(|variable| variable.name).collect(),
            imports: OnceCell::new(),
        }
    }

    /// Adds to a function what its body stores and reads.
    ///
    // port: src/extractors/plugins/rust/member-effects.ts#rustMemberEffects@f83332e6fc4e
    #[inline(never)]
    pub fn add(&self, function: &mut Function<'t>) {
        let typed: LookupSet<&str> = {
            let params = function.params.iter().filter(|param| param.of.as_deref().is_some_and(|of| !of.is_empty())).map(|param| &*param.name);
            let locals = function.locals.iter().filter(|local| !local.of.is_empty() && !local.soft).map(|local| &*local.name);
            params.chain(locals).filter(|name| *name != "self").collect()
        };
        let mut found = Uses::default();
        for line in function.line..=function.end_line.min(self.code.count() as u32) {
            let code = self.code.row(line as usize - 1);
            if code.contains('.') {
                found.read_line(code, line, |name| name == "self", |name| typed.contains(name));
            }
            if code.contains('=') {
                self.stores(code, line, &typed, &mut found);
            }
        }
        drop(typed);
        function.field_writes = found.writes;
        function.field_reads = found.reads;
    }

    /// What the statements of a line store in.
    fn stores(&self, code: &'t str, line: u32, typed: &LookupSet<&str>, found: &mut Uses<'t>) {
        if code.contains("self") {
            // port: src/extractors/plugins/rust/member-effects.ts#SELF_RE@956f546eefd1
            let field = built!(JsRegex::new(&[START, DEREF, r"self\.([A-Za-z_]\w*)", END].concat(), "g"));
            for field in field.match_all(code).filter_map(|found| found.get(1)) {
                found.write("this".into(), field, line, false);
            }
            // port: src/extractors/plugins/rust/member-effects.ts#SELF_FIELD_RE@8426ee8c5c17
            let inner = built!(JsRegex::new(&[START, DEREF, r"self\.([A-Za-z_]\w*)(?:", CELL, r")?\.([A-Za-z_]\w*)", END].concat(), "g"));
            for (of, field) in inner.match_all(code).filter_map(|found| found.get(1).zip(found.get(2))) {
                found.write(["this.", of].concat().into(), field, line, false);
            }
        }
        if code.contains('.') {
            // port: src/extractors/plugins/rust/member-effects.ts#TYPED_RE@8320d2ff9e90
            let field = built!(JsRegex::new(&[START, DEREF, r"([a-z_]\w*)(?:", CELL, r")?\.([A-Za-z_]\w*)", END].concat(), "g"));
            for (of, field) in field.match_all(code).filter_map(|found| found.get(1).zip(found.get(2))) {
                if typed.contains(of) {
                    found.write(of.into(), field, line, false);
                }
            }
        }
        // port: src/extractors/plugins/rust/member-effects.ts#BARE_RE@869b8eaa7c64
        let bare = built!(JsRegex::new(&[START, r"([A-Z_][A-Z0-9_]*)", END].concat(), "g"));
        let (own, others): (Vec<&str>, Vec<&str>) = bare.match_all(code).filter_map(|found| found.get(1)).partition(|name| self.statics.contains(name));
        for name in own {
            found.write("".into(), name, line, true);
        }
        if code.contains("::") {
            // port: src/extractors/plugins/rust/member-effects.ts#QUALIFIED_RE@740b0d6e4e4c
            let qualified = built!(JsRegex::new(&[START, r"((?:[a-z_]\w*::)+)([A-Z_][A-Z0-9_]*)", END].concat(), "g"));
            for (path, name) in qualified.match_all(code).filter_map(|found| found.get(1).zip(found.get(2))) {
                found.write(self.whole_path(path.strip_suffix("::").unwrap_or(path)), name, line, true);
            }
        }
        for name in others {
            if let Some(module) = self.module_of(name) {
                found.write(module, name, line, true);
            }
        }
    }

    // port: src/extractors/plugins/rust/member-effects.ts#importsOfLines@de6767eb990b
    fn imports(&self) -> &[Import<'t>] {
        self.imports.get_or_init(|| imports(self.forms))
    }

    /// The path of a module from where the `use` of its first name begins. A name that no `use` brings is a module of the
    /// file's own.
    ///
    // port: src/extractors/plugins/rust/member-effects.ts#expandModulePath@c045e5989033
    fn whole_path(&self, path: &'t str) -> Cow<'t, str> {
        let (head, rest) = path.find("::").map_or((path, ""), |at| path.split_at(at));
        if matches!(head, "crate" | "self" | "super") {
            return path.into();
        }
        match self.imports().iter().find(|import| import.specifiers.iter().any(|name| name == head)) {
            Some(import) => [&*import.source, "::", own_name(import, head), rest].concat().into(),
            None => path.into(),
        }
    }

    /// The module that a `use` brings a name from, under the name that it has there.
    ///
    // port: src/extractors/plugins/rust/member-effects.ts#importedFrom@d4060ff45004
    fn module_of(&self, name: &str) -> Option<Cow<'t, str>> {
        let brings = |import: &&Import| import.source != "self" && import.specifiers.iter().any(|known| known == name) && own_name(import, name) == name;
        // An empty path is no module.
        self.imports().iter().find(brings).map(|import| import.source.clone()).filter(|source| !source.is_empty())
    }
}

/// The name that a module has for what a file calls `name`.
fn own_name<'i>(import: &'i Import, name: &'i str) -> &'i str {
    import.aliases.iter().find(|(alias, _)| alias == name).map_or(name, |(_, own)| own)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;
    use file_program::{FieldUse, Local, Param};

    fn told(all: &[FieldUse]) -> Vec<String> {
        all.iter().map(|one| format!("{} {}.{}{}", one.line, one.receiver, one.member, if one.in_package { " package" } else { "" })).collect()
    }

    /// What a function stores and reads that has all lines of a text, a parameter `club: Club`, one without a type and two locals.
    fn read(text: &str) -> [Vec<String>; 2] {
        with_forms(text, |forms| {
            let mut function = Function::new("f", 1, forms.count() as u32 + 1);
            let param = |name: &'static str, of: Option<&'static str>| Param { name: name.into(), of: of.map(Into::into) };
            function.params = vec![param("self", Some("Self")), param("club", Some("Club")), param("any", None)];
            let local = |name: &'static str, soft| Local { name: name.into(), of: "Kit".into(), soft, ..Local::default() };
            function.locals = vec![local("kit", false), local("soft", true)];
            Effects::of(forms).add(&mut function);
            [told(&function.field_writes), told(&function.field_reads)]
        })
    }

    #[test]
    fn a_static_that_changes_is_a_variable() {
        let text = "static mut GOALS: u32 = 0;\n  pub(crate) static mut KITS : u8 = 1;\nstatic CARS: u8 = 1;\nstatic mut bays: u8 = 1;";
        with_forms(text, |forms| {
            let read: Vec<_> = static_variables(forms).iter().map(|variable| (variable.name, variable.line)).collect();
            assert_eq!(read, [("GOALS", 1), ("KITS", 2)]);
        });
    }

    #[test]
    fn a_field_is_stored_in() {
        let [writes, _] = read("self.name = n; *self.goals += 1\nself.list[i] = x; if a { self.stats.goals <<= 1 }\nmatch a { 1 => club.name = n, }");
        assert_eq!(writes, ["1 this.name", "1 this.goals", "2 this.list", "2 this.stats.goals", "3 club.name"]);
        let [writes, _] = read(
            "kit.size = 1;soft.size = 1;any.size = 1;other.size = 1\nself.a == b; self.a => c; let self.a = 1; self.0 = 1; \"; self.a = 1\" // ; self.a = 1",
        );
        assert_eq!(writes, ["1 kit.size"]);
    }

    #[test]
    fn a_field_in_a_cell_is_stored_in() {
        let text = "self.stats.borrow_mut().goals += 1\nclub.lock().unwrap().name = n\nclub.write()?.city = n; kit.write().expect(\"no\").size = 1; club.read().name = n";
        assert_eq!(read(text)[0], ["1 this.stats.goals", "2 club.name", "3 club.city", "3 kit.size"]);
    }

    #[test]
    fn a_static_is_stored_in_by_its_module() {
        let text =
            "static mut GOALS: u8 = 0;\nuse league::{stats, cup as round, TOTAL, KITS as SHIRTS};\nuse kit::Bay as _; mod tools;\nGOALS += 1; CARS = 1\n\
            stats::TOTAL = 0; round::a::TOTAL = 1; crate::cup::TOTAL = 1; near::TOTAL = 1; TOTAL = 1; SHIRTS = 1; _ = 1";
        let writes = [
            "4 .GOALS package",
            "5 league::stats.TOTAL package",
            "5 league::cup::a.TOTAL package",
            "5 crate::cup.TOTAL package",
            "5 near.TOTAL package",
            "5 league.TOTAL package",
            "5 kit._ package",
        ];
        assert_eq!(read(text)[0], writes);
    }

    #[test]
    fn a_field_is_read() {
        let [_, reads] = read("let a = self.stats.goals + club.name.len() + this.x + soft.y;\nself.kick(club.city, any.z); self.b = \"self.c\"; // self.d");
        assert_eq!(reads, ["1 this.stats", "1 this.stats.goals", "1 club.name", "2 club.city"]);
    }
}
