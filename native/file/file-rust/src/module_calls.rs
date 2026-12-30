//! Calls through the path of a module: `tools::wrench()`, `crate::garage::load()`, `super::load()`.
//!
//! Each is a call of the last name in the module that the rest of the path says. The project finds the file of that module.

use std::borrow::Cow;

use file_core::{is_noise, Facts, Record};
use file_program::{Call, Draft, Forms, Function, Import};
use js_regex::js_regex;
use lookup::LookupMap;
use model::Writer;

use crate::qualified_self::is_library_root;

/// A module that is written in the file.
struct Inline {
    name: String,
    /// Its name with those of the modules around it: `home::pitch`.
    path: String,
    /// Its lines, from 1.
    line: u32,
    end_line: u32,
}

impl Inline {
    fn holds(&self, line: u32) -> bool {
        self.line <= line && line <= self.end_line
    }

    fn is_deeper_than(&self, other: &Inline) -> bool {
        self.line > other.line && self.end_line <= other.end_line
    }
}

impl Record for Inline {
    fn write(&self, out: &mut Writer) {
        out.key("name").text(&self.name);
        out.key("path").text(&self.path);
        out.key("line").whole(self.line.into());
        out.key("endLine").whole(self.end_line.into());
    }
}

/// What a file says of modules.
struct Modules<'i, 't> {
    inline: Vec<Inline>,
    imports: &'i [Import<'t>],
    /// The path of each name that an import brings in.
    imported: LookupMap<Cow<'t, str>, String>,
    /// The file of each module that an attribute gives one.
    files: LookupMap<Cow<'t, str>, Cow<'t, str>>,
    is_root: bool,
}

// port: src/extractors/plugins/rust/module-calls.ts#inlineModules@ce021267c831
// port: src/extractors/plugins/rust/module-calls.ts#inlineModuleSpans@ec2745bad671
fn inline_modules(forms: &Forms) -> Vec<Inline> {
    let mut found: Vec<Inline> = Vec::new();
    for (row, line) in forms.raw.iter().enumerate().filter(|(_, line)| line.text.contains("mod")) {
        if let Some(name) = js_regex!(r"^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(?:r#)?(\w+)\s*\{").first_group(line.text) {
            found.push(Inline { name: name.to_owned(), path: String::new(), line: row as u32 + 1, end_line: forms.block_end(row) as u32 });
        }
    }
    for at in 0..found.len() {
        let around = found.iter().filter(|other| other.line <= found[at].line && other.end_line >= found[at].end_line);
        found[at].path = around.map(|module| &*module.name).collect::<Vec<_>>().join("::");
    }
    found
}

/// Whether a path leads out of the project.
fn is_foreign(source: &str) -> bool {
    !source.starts_with('.') && !matches!(source.split("::").next(), Some("crate" | "self" | "super"))
}

/// The parts of a path with `::` between them. Empty ones are none.
fn joined<'a>(parts: impl IntoIterator<Item = &'a str>) -> String {
    parts.into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join("::")
}

/// Names what the file calls through modules, and gives the modules that are written in it.
///
// port: src/extractors/plugins/rust/module-calls.ts#promoteModuleCalls@dbe82e045193
pub fn follow<'t>(forms: &Forms<'t>, is_root: bool, draft: &mut Draft<'t>, imports: &[Import<'t>], facts: &mut Facts) {
    let mut modules = Modules { inline: inline_modules(forms), imports, imported: LookupMap::new(), files: LookupMap::new(), is_root };
    for import in imports {
        for name in &import.specifiers {
            if import.source.starts_with('.') {
                modules.files.insert(name.clone(), import.source.clone());
            }
            modules.imported.entry(name.clone()).or_insert_with(|| {
                let own = import.aliases.iter().find(|(alias, _)| alias == name).map_or(name, |(_, own)| own);
                [&*import.source, "::", own].concat()
            });
        }
    }
    modules.name_namesakes(forms, draft);
    facts.list("inlineModules", &modules.inline);
    // A function can be called through a module of this file.
    let declared: Vec<(Cow<str>, u32)> =
        if modules.inline.is_empty() { Vec::new() } else { draft.functions.iter().map(|function| (function.name.clone(), function.line)).collect() };
    for function in draft.members_mut() {
        if function.calls.iter().any(|call| call.name.contains("::")) {
            function.calls.iter_mut().for_each(|call| modules.name_library_type(call));
            function.calls.retain(|call| !modules.is_outside(call));
            function.calls.iter_mut().for_each(|call| modules.promote(call, &declared));
        }
    }
}

/// Whether nothing says yet which file a call goes to, and its name is a path.
fn is_path_call(call: &Call) -> bool {
    call.name.contains("::") && !call.name.contains('.') && call.facts().target.is_none()
}

impl Modules<'_, '_> {
    /// The innermost module around a line.
    fn around(&self, line: u32) -> Option<&Inline> {
        self.inline.iter().filter(|module| module.holds(line)).reduce(|best, module| if module.path.len() > best.path.len() { module } else { best })
    }

    /// Whether the file itself binds `std`, `core` or `alloc`.
    fn binds(&self, root: &str) -> bool {
        self.imported.contains_key(root)
            || self.inline.iter().any(|module| module.path.split("::").next() == Some(root))
            || self.imports.iter().any(|import| import.source.rsplit("::").next() == Some(root) && import.source.split("::").next() != Some(root))
    }

    /// `core::kit::Ball::new` is a call of a type of the project where `core` is a module of it.
    fn name_library_type(&self, call: &mut Call) {
        if !is_path_call(call) || call.receiver_type().is_some_and(|of| !of.is_empty()) {
            return;
        }
        let parts: Vec<&str> = call.name.split("::").collect();
        let [root, second, .., owner, leaf] = parts[..] else { return };
        if !is_library_root(root) || !self.binds(root) || !owner.starts_with(|c: char| c.is_ascii_uppercase()) {
            return;
        }
        if !second.starts_with(|c: char| c.is_ascii_lowercase() || c == '_') {
            return;
        }
        let name = [owner, ".", leaf].concat();
        let of = parts[..parts.len() - 1].join("::");
        call.name = name.into();
        call.facts_mut().receiver_type = Some(of.into());
    }

    /// Whether a call is one of the language or of another crate, by a name that says nothing.
    fn is_outside(&self, call: &Call) -> bool {
        if !is_path_call(call) || call.receiver_type().is_some_and(|of| !of.is_empty()) || !call.name.rsplit("::").next().is_some_and(is_noise) {
            return false;
        }
        let head = call.name.split("::").next().unwrap_or_default();
        is_library_root(head)
            || match self.imported.get(head) {
                Some(source) => is_foreign(source),
                None => self.imports.iter().any(|import| import.source.rsplit("::").next() == Some(head) && is_foreign(&import.source)),
            }
    }

    fn promote(&self, call: &mut Call, declared: &[(Cow<str>, u32)]) {
        if !is_path_call(call) {
            return;
        }
        let Some((path, member)) = call.name.rsplit_once("::") else { return };
        if let Some(name) = self.member(call.line, path, member, declared) {
            call.name = name.into();
            return;
        }
        let mut parts: Vec<&str> = path.split("::").collect();
        // Inside of a module of this file `super` leaves that one first.
        let depth = self.inline.iter().filter(|module| module.line < call.line && call.line <= module.end_line).count();
        if depth > 0 && parts[0] == "super" {
            let ups = parts.iter().take_while(|part| **part == "super").count();
            if ups <= depth {
                parts.splice(..ups, ["self"]);
            } else {
                parts.drain(..depth);
            }
        }
        let head = parts.first().copied().unwrap_or_default();
        let file = self.files.get(head).filter(|_| parts.len() == 1).map(|file| file.to_string());
        let target = file.unwrap_or_else(|| {
            if let Some(source) = self.imported.get(head).filter(|_| !matches!(head, "crate" | "super" | "self")) {
                parts[0] = source;
            }
            parts.join("::")
        });
        let member = member.to_owned();
        let facts = call.facts_mut();
        facts.target = Some(target.into());
        facts.member = Some(member.into());
    }

    /// The name of the one function that a path reaches in a module of this file.
    ///
    // port: src/extractors/plugins/rust/module-calls.ts#inlineModuleMember@2584e5a0c70a
    fn member(&self, line: u32, path: &str, member: &str, declared: &[(Cow<str>, u32)]) -> Option<String> {
        if self.inline.is_empty() {
            return None;
        }
        let here = self.around(line).map_or("", |module| &module.path);
        let parts: Vec<&str> = path.split("::").collect();
        let below = || joined([here].into_iter().chain(parts[1..].iter().copied()));
        let through = self.imported.get(parts[0]).filter(|source| !source.is_empty());
        let mut paths = Vec::new();
        match parts[0] {
            "crate" if self.is_root => paths.push(parts[1..].join("::")),
            "crate" => {}
            "self" => paths.push(below()),
            "super" => {
                let ups = parts.iter().take_while(|part| **part == "super").count();
                let above: Vec<&str> = here.split("::").filter(|part| !part.is_empty()).collect();
                paths.push(joined(above[..above.len().saturating_sub(ups)].iter().chain(&parts[ups..]).copied()));
            }
            _ => match through {
                Some(source) => {
                    let all: Vec<&str> = source.split("::").chain(parts[1..].iter().copied()).collect();
                    match all[0] {
                        "crate" if self.is_root => paths.push(all[1..].join("::")),
                        "self" => paths.push(joined([here].into_iter().chain(all[1..].iter().copied()))),
                        _ => {}
                    }
                }
                None => {
                    paths.push(joined([here].into_iter().chain(parts.iter().copied())));
                    if !here.is_empty() {
                        paths.push(path.to_owned());
                    }
                }
            },
        }
        let mut reached = self.inline.iter().filter(|module| paths.contains(&module.path));
        let (Some(module), None) = (reached.next(), reached.next()) else { return None };
        let is_own = |line: u32| module.holds(line) && !self.inline.iter().any(|deeper| deeper.is_deeper_than(module) && deeper.holds(line));
        let is_named = |name: &str| name == member || name.strip_suffix(member).and_then(|rest| rest.strip_suffix("::")) == Some(&module.path);
        let mut found = declared.iter().filter(|(name, line)| is_named(name) && is_own(*line));
        let (Some((name, _)), None) = (found.next(), found.next()) else { return None };
        Some(name.to_string())
    }

    /// Functions of one name in several modules of the file get the path of their module before it. A bare call in a module
    /// is one of its own.
    ///
    // port: src/extractors/plugins/rust/module-calls.ts#nameDuplicatesByModule@8bd5ede300f8
    fn name_namesakes(&self, forms: &Forms, draft: &mut Draft) {
        if self.inline.is_empty() {
            return;
        }
        let mut count: LookupMap<String, usize> = LookupMap::new();
        for function in &draft.functions {
            *count.entry(function.name.to_string()).or_default() += 1;
        }
        let mut renamed: LookupMap<(&str, String), String> = LookupMap::new();
        for function in draft.functions.iter_mut().filter(|function| count.get(&*function.name).is_some_and(|count| *count > 1)) {
            let Some(module) = self.around(function.line) else { continue };
            let name = [&*module.path, "::", &*function.name].concat();
            for route in draft.routes.iter_mut().filter(|route| route.handler.as_ref() == Some(&function.name) && module.holds(route.line)) {
                route.handler = Some(name.clone().into());
            }
            let before = std::mem::replace(&mut function.name, name.clone().into());
            renamed.insert((&module.path, before.into_owned()), name);
        }
        if renamed.is_empty() {
            return;
        }
        let globs = self.globs(forms);
        let rename = |function: &mut Function| {
            for call in function.calls.iter_mut().filter(|call| call.facts().target.is_none() && !call.name.contains([':', '.'])) {
                let Some(module) = self.around(call.line) else { continue };
                let of =
                    |path: &str| self.inline.iter().find(|module| module.path == path).and_then(|module| renamed.get(&(&*module.path, call.name.to_string())));
                // Its own one, or the one that all modules have whose names it takes in.
                let name = of(&module.path).or_else(|| {
                    let mut brought = globs.iter().filter(|(to, _)| *to == module.path).filter_map(|(_, from)| of(from));
                    let first = brought.next()?;
                    brought.all(|name| name == first).then_some(first)
                });
                if let Some(name) = name {
                    call.name = name.clone().into();
                }
            }
        };
        draft.members_mut().for_each(rename);
    }

    /// The modules of the file whose names a module takes in: `use super::*`. By the path of the one that takes them.
    ///
    // port: src/extractors/plugins/rust/module-calls.ts#globSources@ff6e25b72c69
    fn globs(&self, forms: &Forms) -> Vec<(&str, String)> {
        let mut out = Vec::new();
        for module in &self.inline {
            for line in module.line + 1..module.end_line {
                if self.inline.iter().any(|deeper| deeper.is_deeper_than(module) && deeper.holds(line)) {
                    continue;
                }
                let text = forms.raw.get(line as usize - 1).map_or("", |line| line.text);
                let Some(path) = js_regex!(r"^\s*(?:pub(?:\([^)]*\))?\s+)?use\s+((?:super|self)(?:::\w+)*)::\*\s*;").first_group(text) else { continue };
                let parts: Vec<&str> = path.split("::").collect();
                let mut own: Vec<&str> = module.path.split("::").collect();
                let ups = parts.iter().take_while(|part| **part == "super").count();
                own.truncate(own.len().saturating_sub(ups));
                let rest = if parts[0] == "self" { 1 } else { ups };
                let from = own.into_iter().chain(parts[rest..].iter().copied()).collect::<Vec<_>>().join("::");
                if self.inline.iter().any(|module| module.path == from) {
                    out.push((&*module.path, from));
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    /// The name of a function, its line and its calls with theirs.
    type Told<'a> = (&'static str, u32, &'a [(&'static str, u32)]);

    /// The names of the functions, and the calls of them: `name`, or `name -> target`.
    fn read(text: &str, imports: &[Import<'static>], functions: &[Told]) -> (Vec<String>, Vec<String>) {
        with_forms(text, |forms| {
            let mut draft = Draft::default();
            for (name, line, calls) in functions {
                let mut function = Function::new(*name, *line, *line);
                calls.iter().for_each(|(name, line)| function.calls.push(Call::new(*name, *line, 0)));
                draft.functions.push(function);
            }
            let mut facts = Facts::new("src/main.rs", false, &[]);
            facts.after();
            follow(forms, true, &mut draft, imports, &mut facts);
            let calls = draft.functions.iter().flat_map(|function| function.calls.iter());
            let told = calls.map(|call| call.facts().target.as_ref().map_or(call.name.to_string(), |target| format!("{} -> {target}", call.name))).collect();
            (draft.functions.iter().map(|function| function.name.to_string()).collect(), told)
        })
    }

    #[test]
    fn a_path_is_told_in_full() {
        let imports = [
            Import { source: "crate::garage".into(), specifiers: vec!["tools".into()], ..Import::default() },
            Import { source: "self".into(), specifiers: vec!["kit".into()], ..Import::default() },
            Import { source: "league".into(), specifiers: vec!["core".into()], ..Import::default() },
            Import { source: "./b.rs".into(), specifiers: vec!["ball".into()], ..Import::default() },
            Import { source: "std::io".into(), ..Import::default() },
        ];
        let calls = [
            ("tools::wrench", 1),
            ("kit::fold", 1),
            ("ball::roll", 1),
            ("super::load", 1),
            ("io::open", 1),
            ("std::format", 1),
            ("util::open", 1),
            ("core::pitch::Grass::mow", 1),
            ("core::pitch::mow", 1),
        ];
        let (_, calls) = read("fn a() {}", &imports, &[("a", 1, &calls)]);
        assert_eq!(
            calls,
            [
                "tools::wrench -> crate::garage::tools",
                "kit::fold -> self::kit",
                "ball::roll -> ./b.rs",
                "super::load -> super",
                "util::open -> util",
                "Grass.mow",
                "core::pitch::mow -> league::core::pitch"
            ]
        );
    }

    #[test]
    fn a_module_of_the_file_is_looked_into() {
        let text = "mod home {\n  fn kick() {}\n  mod box_ {\n    use super::*;\n    fn save() { kick(); super::kick(); super::super::kick(); super::super::super::a(); }\n  }\n}\nfn kick() {}\nfn a() {}";
        let calls = [("kick", 5), ("super::kick", 5), ("super::super::rule", 5), ("super::super::super::a", 5), ("home::kick", 5)];
        let (names, calls) =
            read(text, &[], &[("kick", 2, &[]), ("save", 5, &calls), ("kick", 8, &[]), ("a", 9, &[("home::kick", 9), ("crate::home::box_::save", 9)])]);
        assert_eq!(names, ["home::kick", "save", "kick", "a"]);
        assert_eq!(calls, ["home::kick", "home::kick", "super::super::rule -> self", "super::super::super::a -> super", "home::kick", "home::kick", "save"]);
    }
}
