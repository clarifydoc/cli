//! The types that a container gives out for an interface, as wire, fx and dig are told them:
//! `wire.Bind(new(Keeper), new(*Club))`, `fx.Annotate(NewClub, fx.As(new(Keeper)))`.

use std::borrow::Cow;
use std::cell::OnceCell;

use file_program::Binding;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::only;

use crate::syntax::{closing, entries, is_type_keyword, result_text, result_types, simple_type_name};
use crate::text::Text;

/// All of them, those that contradict each other as well: the linker does not choose.
///
// port: src/extractors/plugins/go/di-bindings.ts#extractGoDiBindings@afa1d4b7da3a
pub fn bindings<'t>(text: &Text<'t>) -> Vec<Binding<'t>> {
    let mut all = Vec::new();
    if !["wire.", "fx.", "dig."].iter().any(|package| text.forms.text.contains(package)) {
        return all;
    }
    let lines: Vec<&str> = (0..text.count()).map(|row| text.plain(row)).collect();
    let code = lines.join("\n");
    // The places are asked for in their order, but for those of the next pattern.
    let (mut read, mut row) = (0, 1);
    let mut line_of = |at: usize| {
        if at < read {
            (read, row) = (0, 1);
        }
        row += code[read..at].bytes().filter(|byte| *byte == b'\n').count() as u32;
        read = at;
        row
    };
    let mut add = |service: Option<&str>, implementation: Option<&str>, at: usize, via: &'static str, qualifier: Option<&str>| {
        if let (Some(service), Some(implementation)) = (service, implementation) {
            if service != implementation {
                let line = line_of(at);
                let owned = |name: &str| Cow::Owned(name.to_owned());
                let (service, implementation) = (owned(service), owned(implementation));
                all.push(Binding { service, implementation, line, via, qualifier: qualifier.map(owned), keyed_only: qualifier.is_some() });
            }
        }
    };
    let by_type = js_regex!(r"\bwire\.Bind\(\s*new\(\s*([^()]+?)\s*\)\s*,\s*new\(\s*([^()]+?)\s*\)\s*,?\s*\)", "g");
    let by_value = js_regex!(r"\bwire\.InterfaceValue\(\s*new\(\s*([^()]+?)\s*\)\s*,\s*&?\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*\{", "g");
    for (pattern, via) in [(by_type, "wire.Bind"), (by_value, "wire.InterfaceValue")] {
        for found in pattern.match_all(&*code) {
            add(found.get(1).and_then(simple_type_name), found.get(2).and_then(simple_type_name), found.start(), via, None);
        }
    }
    let providers = Providers { code: &code, functions: OnceCell::new(), structs: OnceCell::new() };
    let annotated = js_regex!(r"\bfx\.Annotate\(", "g");
    let provided = js_regex!(r"\.Provide\(", "g");
    for (pattern, names, via) in [(annotated, "fx.As(", "fx.As"), (provided, "dig.As(", "dig.As")] {
        for found in pattern.match_all(&*code) {
            let open = found.end() - 1;
            let Some(close) = closing(&code, open) else { continue };
            let given = entries(&code[open + 1..close]);
            if given.len() < 2 || !given.iter().any(|entry| entry.starts_with(names)) {
                continue;
            }
            // What the result is known by. `fx.ParamTags` says that of what the provider asks for.
            let result =
                given.iter().filter(|entry| js_regex!(r"^(?:fx\.ResultTags|dig\.Name|dig\.Group)\(").test(**entry)).copied().collect::<Vec<_>>().join(" ");
            // Those of a group are given out as a list.
            if js_regex!(r#"\bgroup:\\?"|\bdig\.Group\("#).test(&*result) {
                continue;
            }
            let name = js_regex!(r#"\bname:\\?"([^"\\]+)\\?""#).first_group(&*result);
            let name = name.or_else(|| js_regex!(r#"\bdig\.Name\(\s*"([^"]+)"\s*\)"#).first_group(&*result));
            let implementation = providers.type_of(given[0], open);
            for entry in given.iter().filter(|entry| entry.starts_with(names)) {
                let inner = match closing(entry, names.len() - 1) {
                    Some(end) => &entry[names.len()..end],
                    // The TypeScript leaves out the last character there.
                    None => entry[names.len()..].char_indices().next_back().map_or("", |(end, _)| &entry[names.len()..names.len() + end]),
                };
                for service in entries(inner) {
                    if let Some(service) = js_regex!(r"^new\(\s*([^()]+?)\s*\)$").first_group(service) {
                        add(simple_type_name(service), implementation, found.start(), via, name);
                    }
                }
            }
        }
    }
    all
}

/// What the functions of a file build.
///
// port: src/extractors/plugins/go/di-bindings.ts#ProviderTypes.constructor@17e4d067ec78
struct Providers<'c> {
    code: &'c str,
    /// The bracket that opens the parameters of each function without a receiver.
    functions: OnceCell<LookupMap<&'c str, usize>>,
    structs: OnceCell<LookupSet<&'c str>>,
}

impl<'c> Providers<'c> {
    /// The type that a provider builds: a function that is written in its place, behind `from`, or one that is named. One of
    /// another file or package stands for itself, and the linker reads its result.
    // port: src/extractors/plugins/go/di-bindings.ts#ProviderTypes.typeOf@1d79a20cf2ac
    fn type_of(&self, provider: &'c str, from: usize) -> Option<&'c str> {
        let code = self.code;
        if js_regex!(r"^func\s*\(").test(provider) {
            let at = from + code[from..].find(provider)?;
            return self.built(at + code[at..].find('(')?);
        }
        let name = js_regex!(r"^(?:[A-Za-z_]\w*\.)?([A-Za-z_]\w*)$").first_group(provider)?;
        let functions = self.functions.get_or_init(|| functions(code));
        match functions.get(name).copied().filter(|_| !provider.contains('.')) {
            Some(open) => self.built(open),
            None => Some(name),
        }
    }

    /// The type of the one value that a function returns, or its result where that is a pointer or a struct of the file.
    // port: src/extractors/plugins/go/di-bindings.ts#ProviderTypes.built@35d725bb1885
    fn built(&self, open: usize) -> Option<&'c str> {
        let (result, body) = result_text(self.code, open)?;
        let body = body.and_then(|open| Some(&self.code[open + 1..closing(self.code, open)?])).unwrap_or_default();
        if let Some(returned) = only(js_regex!(r"\breturn\b([^\n;]*)", "g").match_all(body)) {
            let first = entries(returned.get(1).unwrap_or_default()).first().copied().unwrap_or_default();
            let literal = js_regex!(r"^&?\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*\{").first_group(first);
            let literal = literal.or_else(|| js_regex!(r"^new\(\s*([A-Za-z_][\w.]*)\s*\)$").first_group(first));
            if let Some(of) = literal.filter(|of| !is_type_keyword(of)) {
                return simple_type_name(of);
            }
        }
        let declared = result_types(result).first().copied().filter(|of| !of.is_empty())?;
        let name = simple_type_name(declared)?;
        let structs = || {
            let all = js_regex!(r"^type\s+([A-Za-z_]\w*)(?:\[[^\]]*\])?\s+struct\b", "gm").match_all(self.code);
            all.filter_map(|of| of.get(1)).collect()
        };
        (declared.starts_with('*') || self.structs.get_or_init(structs).contains(name)).then_some(name)
    }
}

// port: src/extractors/plugins/go/di-bindings.ts#ProviderTypes.indexFuncs@6c5860f9a8f3
fn functions(code: &str) -> LookupMap<&str, usize> {
    let mut all = LookupMap::new();
    for found in js_regex!(r"^func\s+([A-Za-z_]\w*)\s*(?:\[[^\]\n]*\]\s*)?\(", "gm").match_all(code) {
        all.entry(found.get(1).unwrap_or_default()).or_insert(found.end() - 1);
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    #[test]
    fn a_container_gives_out_a_type_for_an_interface() {
        let source = [
            "var a = wire.NewSet(wire.Bind(new(league.Keeper), new(*Club)), wire.Bind(new(Club), new(Club)))",
            "var b = wire.InterfaceValue(new(Keeper), &cup.Cup{})",
            "var c = fx.Annotate(NewClub, fx.As(new(Keeper), fx.Self()), // why",
            "\tfx.ResultTags(`name:\"home\"`))",
            "var d = fx.Annotate(other.NewCar, fx.As(new(Mover)))",
            "var e = fx.Annotate(NewClub, fx.As(new(Mover)), fx.ResultTags(`group:\"all\"`))",
            "var f = fx.Annotate(func(a int) *Garage { return nil }, fx.As(new(Mover)))",
            "func setup() {",
            "\tc.Provide(NewCup, dig.As(new(Keeper)), dig.Name(\"away\"))",
            "\tc.Provide(NewBay, dig.As(new(Keeper)))",
            "\tc.Provide(NewBus, dig.As(new(Mover)))",
            "\tc.Provide(NewBus)",
            "}",
            "type Cup struct{}",
            "func NewClub() Keeper { return new(Club) }",
            "func NewCup() (Cup, error) { if a { return b, nil }; return c, nil }",
            "func NewBay() Keeper { return build() }",
            "func NewBus() Mover {",
        ];
        let expected = [
            "1 Keeper Club wire.Bind",
            "2 Keeper Cup wire.InterfaceValue",
            "3 Keeper Club fx.As home",
            "5 Mover NewCar fx.As",
            "7 Mover Garage fx.As",
            "9 Keeper Cup dig.As away",
        ];
        with_text(&source.join("\n"), |text| {
            let told = |of: &Binding| {
                let name = of.qualifier.as_deref().map(|name| [" ", name].concat()).unwrap_or_default();
                format!("{} {} {} {}{name}", of.line, of.service, of.implementation, of.via)
            };
            assert_eq!(bindings(text).iter().map(told).collect::<Vec<_>>(), expected);
        });
    }
}
