//! The function that a bare call means where the import of its name binds one that does not take the call.

use crate::basics::fit::exact_args;
use crate::imports::Defined;
use crate::rules::modules::MembersOf;
use crate::{Cx, Link, Res, Site, TypeRef};
use link_api::Text;
use model::{CallInfoKind, Confidence, FileId, FunctionInfo, FunctionInfoVisibility, Id, ImportInfo, SymbolLinkStrategy};

/// A definition by the file that has it and its symbol.
type Spelled = (FileId, Text);

impl<'r, 'm> Cx<'r, 'm> {
    /// The link, unless the import of the name takes no such call: then a member of the caller's class, a function of the file
    /// or one of its package. An import binds before the file's own function only a call that it can take, in a language that
    /// says so. Of several files that declare the imported name, the one that takes the call is meant.
    // port: src/core/symbol-linker.ts#ownOverUnfitImport@c81302f8e0ca
    pub(super) fn own_over_unfit_import(self, site: Site<'m>, link: Option<Link>) -> Res<Option<Link>> {
        let (run, texts) = (self.run, &self.run.texts);
        let file = site.file;
        if site.kind != CallInfoKind::CrossFile || texts.get(site.name).contains('.') || link.is_some_and(|link| link.target_file == file) {
            return Ok(link);
        }
        if !run.call_facts(run.language_of(file)).is_some_and(|calls| calls.imports_bind_over_own_functions == Some(true)) {
            return Ok(link);
        }
        let Some(count) = exact_args(site.call) else { return Ok(link) };
        let binders: Vec<_> = run.imports_of(file).iter().filter(|import| !import.is_namespace && run.specifiers(import).has(site.name)).collect();
        let mut imported: Vec<Spelled> = Vec::new();
        for import in &binders {
            let (module, exported) = self.import_of_member(import, site.name);
            let found = self.members_of_module(MembersOf { file, from: file, module, name: exported })?;
            for hit in found.as_deref().unwrap_or_default() {
                let spelled = (hit.file, hit.def.name);
                if hit.file != file && !imported.contains(&spelled) {
                    imported.push(spelled);
                }
            }
        }
        let passed = self.passed_arguments(site, false)?;
        if let Some(link) = link.filter(|link| !imported.contains(&(link.target_file, link.target_symbol))) {
            // A member that the import does not name was found by another way: a receiver, a supertype.
            if texts.get(link.target_symbol).contains('.') {
                return Ok(Some(link));
            }
            imported.push((link.target_file, link.target_symbol));
        }
        if imported.is_empty() {
            return Ok(self.own_over_library_import(site, &binders, passed.as_ref()));
        }
        // The line of the first overload that takes the call. Another file's private one is none.
        let taker = |(file, symbol): Spelled| -> Res<Option<u32>> {
            for overload in self.overloads_spelled((file, symbol)) {
                let overload = overload.of(run.model());
                let is_seen = file == site.file || overload.visibility != Some(Some(FunctionInfoVisibility::Private));
                if is_seen && self.takes_call(overload, file, count, passed.as_ref())? {
                    return Ok(Some(overload.line));
                }
            }
            Ok(None)
        };
        if let Some(link) = link {
            if taker((link.target_file, link.target_symbol))?.is_some() {
                return Ok(Some(link));
            }
        }
        // A class or a value: the import names no function that has parameters.
        if imported.iter().any(|spelled| self.overloads_spelled(*spelled).is_empty()) {
            return Ok(link);
        }
        let made = |(file, symbol): Spelled, line, strategy| {
            let link = self.call_link(site, (file, symbol, line), Confidence::Extracted, strategy);
            Some(Link { source_column: site.column, ..link })
        };
        let mut takers = Vec::new();
        for spelled in imported {
            takers.extend(taker(spelled)?.map(|line| (spelled, line)));
        }
        match takers[..] {
            [] => {}
            [(spelled, line)] => return Ok(made(spelled, line, SymbolLinkStrategy::ImportFile)),
            _ => return Ok(link),
        }
        let class = self.caller_class(site)?.and_then(Text::said);
        let member = class.map_or(Ok(None), |class| self.instance_member(TypeRef { name: class, file }, site.name, Some(file)))?;
        if let Some(member) = member {
            if let Some(line) = taker((member.file, member.symbol))? {
                let strategy = if member.file == file { SymbolLinkStrategy::Direct } else { SymbolLinkStrategy::Inheritance };
                return Ok(made((member.file, member.symbol), line, strategy));
            }
        }
        if let Some(line) = taker((file, site.name))? {
            return Ok(made((file, site.name), line, SymbolLinkStrategy::Direct));
        }
        if let Some(Defined { file, def, .. }) = self.directory_function(file, site.name)? {
            if let Some(line) = taker((file, def.name))? {
                return Ok(made((file, def.name), line, SymbolLinkStrategy::Direct));
            }
        }
        Ok(link)
    }

    /// The module that an import of the function takes it from, and the name that it has there.
    // port: src/core/symbol-linker.ts#importedFrom@ea558ee099f6
    pub(super) fn import_of_member(self, import: &ImportInfo, name: Text) -> (Text, Text) {
        let (model, texts) = (self.run.model(), &self.run.texts);
        let exported = self.own_value(import.aliases(model), name).unwrap_or(name);
        let source = self.run.text(import.source);
        let within = || source.strip_suffix(texts.get(exported)).and_then(|module| module.strip_suffix('.')).map(|module| texts.keep(module));
        let module = import.in_scope.map(|scope| scope.of(model).module.into()).or_else(within);
        (module.unwrap_or_else(|| import.source.into()), exported)
    }

    /// The overloads that the file declares: functions of the name, or the methods of a class (`Kit.wash`).
    // port: src/core/symbol-linker.ts#overloadsSpelled@463325b2a396
    fn overloads_spelled(self, (file, symbol): Spelled) -> Vec<Id<FunctionInfo>> {
        let (model, texts) = (self.run.model(), &self.run.texts);
        let named = self.functions_named(file, symbol);
        let of_class = texts.get(symbol).rsplit_once('.').filter(|(owner, _)| named.len() == 0 && !owner.is_empty());
        let Some((owner, leaf)) = of_class else { return named.collect() };
        let class = self.class_info(TypeRef { file, name: texts.keep(owner) });
        class.map_or_else(Vec::new, |class| class.methods.ids().filter(|method| self.run.text(method.of(model).name) == leaf).collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{
        calls, class, classes, definition, fields, function, import, imports, list, param, typed, with_run, with_tables, Given, BY_PATH, PATH_HOOKS,
    };
    use link_api::{CallHooks, Hooks};

    static HOOKS: Hooks = Hooks { calls: &CallHooks { overload_type_key: Some(|written| written.into()), ..CallHooks::NONE }, ..PATH_HOOKS };
    const BINDS_FIRST: &str = r#""calls":{"has":{"overloadTypeKey":true},"importsBindOverOwnFunctions":true}"#;

    fn draw(line: u32, params: &[String], more: &str) -> String {
        function("draw", [line, line], &fields(&[&list("params", params), more]))
    }

    /// What a call `draw(…)` of `play` in `club.go` means, that has a link to the `draw` of `cup.go`: by the line and the rule.
    fn meant(call: &str, own: &[String], cup: &str) -> Res<Option<(String, u32, SymbolLinkStrategy)>> {
        let play = function("play", [20, 29], &calls("draw", 25, &format!(r#""kind":"cross-file","target":"cup.go",{call}"#)));
        let functions: Vec<String> = own.iter().cloned().chain([play]).collect();
        let club = fields(&[&imports(&[import("cup.go", r#""specifiers":["draw"]"#)]), &list("functions", &functions)]);
        let given = Given { hooks: &HOOKS, stated: BY_PATH, loaded: BINDS_FIRST, files: &[("club.go", &club), ("cup.go", cup)], ..Given::default() };
        with_run(given, |cx| {
            let site = cx.site("club.go", "play", 25);
            let link = cx.call_link(site, (cx.file_of("cup.go"), cx.name("draw"), 1), Confidence::Inferred, SymbolLinkStrategy::ImportFile);
            let meant = cx.own_over_unfit_import(site, Some(link))?;
            Ok(meant.map(|link| (cx.run.path(link.target_file).to_string(), link.target_line, link.strategy)))
        })
    }

    fn at(file: &str, line: u32, strategy: SymbolLinkStrategy) -> Res<Option<(String, u32, SymbolLinkStrategy)>> {
        Ok(Some((file.to_string(), line, strategy)))
    }

    #[test]
    fn an_import_that_does_not_take_the_call_leaves_it_to_the_own_function() {
        let one = |line| draw(line, &[param("a", "")], "");
        let two = |line| draw(line, &[param("a", ""), param("a", "")], "");
        let cup = list("functions", &[one(1), two(2)]);
        let kept = at("cup.go", 1, SymbolLinkStrategy::ImportFile);
        assert_eq!(meant(r#""argCount":1"#, &[one(11)], &cup), kept);
        assert_eq!(meant(r#""argCount":2"#, &[two(11)], &cup), kept);
        let single = list("functions", &[one(1)]);
        assert_eq!(meant(r#""argCount":2"#, &[two(11)], &single), at("club.go", 11, SymbolLinkStrategy::Direct));
        // A count that is not exact, and a name that is no function in the other file, say nothing.
        assert_eq!(meant(r#""argCount":2,"argCountApproximate":true"#, &[two(11)], &single), kept);
        assert_eq!(meant(r#""argCount":2"#, &[two(11)], &classes(&[class("draw", [1, 9], &[], "")])), kept);
        // Another file's private function takes no call.
        let private = list("functions", &[draw(1, &[param("a", "")], r#""visibility":"private""#)]);
        assert_eq!(meant(r#""argCount":1"#, &[one(11)], &private), at("club.go", 11, SymbolLinkStrategy::Direct));
    }

    #[test]
    fn the_kind_of_an_argument_decides_beside_the_type_of_a_parameter() {
        let of = |written: &str| list("functions", &[draw(1, &[typed("a", written)], "")]);
        let own = [draw(11, &[typed("a", "string")], "")];
        let kinds = |kinds: &str| format!(r#""argCount":1,"argKinds":[{kinds}]"#);
        let kept = at("cup.go", 1, SymbolLinkStrategy::ImportFile);
        assert_eq!(meant(&kinds(r#""string""#), &own, &of("string")), kept);
        assert_eq!(meant(&kinds(r#""string""#), &own, &of("int")), at("club.go", 11, SymbolLinkStrategy::Direct));
        assert_eq!(meant(&kinds(r#""string""#), &[], &of("int")), kept, "nothing else takes it");
        assert_eq!(meant(&kinds(r#""string""#), &own, &of("Ball")), kept, "nobody declares the type");
        assert_eq!(meant(&kinds(r#""string","string""#), &own, &of("int")), kept, "more kinds than arguments");
    }

    #[test]
    fn an_import_says_its_module_and_the_name_there() {
        let rows = [
            import("league.cup.draw", r#""specifiers":["draw"]"#),
            import("league.cup", r#""specifiers":["pick"],"aliases":{"pick":"draw"}"#),
            import("league.cup.draw", r#""specifiers":["pick"],"aliases":{"pick":"draw"},"inScope":{"module":"league"}"#),
        ];
        with_run(Given { files: &[("club.go", &imports(&rows))], ..Given::default() }, |cx| {
            let rows = cx.run.imports_of(cx.file_of("club.go"));
            let said = |row: usize, name: &str| {
                let (module, exported) = cx.import_of_member(&rows[row], cx.name(name));
                (cx.run.texts.get(module), cx.run.texts.get(exported))
            };
            assert_eq!([said(0, "draw"), said(1, "pick"), said(2, "pick")], [("league.cup", "draw"), ("league.cup", "draw"), ("league", "draw")]);
        });
    }

    #[test]
    fn the_overloads_of_a_symbol_are_functions_or_methods() {
        let kit = class("Kit", [1, 9], &[draw(2, &[], ""), draw(3, &[], "")], "");
        let held = fields(&[&classes(&[kit]), &list("functions", &[draw(11, &[], ""), function("Bus.draw", [12, 12], "")])]);
        let add = |run: &link_api::Run, tables: &mut crate::Tables| {
            let file = run.file("club.go").unwrap();
            tables.symbols.declare(file, run.texts.keep("draw"), definition(run.texts.keep("draw"), 11));
        };
        with_tables(Given { files: &[("club.go", &held)], ..Given::default() }, add, |cx| {
            let of = |symbol: &str| {
                let overloads = cx.overloads_spelled((cx.file_of("club.go"), cx.name(symbol)));
                overloads.iter().map(|overload| overload.of(cx.run.model()).line).collect::<Vec<_>>()
            };
            assert_eq!([of("draw"), of("Kit.draw"), of("Bus.draw"), of("Kit.wash"), of("Van.draw")], [vec![11], vec![2, 3], vec![12], vec![], vec![]]);
        });
    }
}
