//! Who names a symbol without calling it.

use super::Tail;
use crate::classes::Hit;
use crate::imports::Defined;
use crate::tables::SymbolDef;
use crate::{Cx, Link, Res, Told};
use link_api::Text;
use model::{ExportInfoKind, FileId, ImportInfo, SymbolLinkStrategy};

/// Adds a link from every import to what each of its names means: the definition, as a call through the import reaches it,
/// also where the imported module only hands the name on.
// port: src/core/symbol-linker.ts#buildReverseReferenceLinks@c4189b1f6d0e
pub(super) fn reverse_reference_links(tail: &mut Tail) -> Res<()> {
    let cx = tail.cx;
    for analysis in cx.run.files() {
        for import in cx.run.imports_of(analysis.file_path).iter().filter(|import| !import.is_type) {
            for link in cx.references_of(analysis.file_path, import)? {
                tail.links.add(link);
            }
        }
    }
    Ok(())
}

impl<'r> Cx<'r, '_> {
    /// The links of one import.
    fn references_of(self, file: FileId, import: &ImportInfo) -> Res<Vec<Link>> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let link = |name: Text, target: FileId, def: SymbolDef| {
            let target = Hit { file: target, symbol: def.name, line: def.line };
            Link::between((file, texts.keep("(reference)"), import.line), name, target).by(SymbolLinkStrategy::Reference)
        };
        let specifiers = run.specifiers(import);
        // An import of one member ends in the member (`import a.b.Helpers.shout`): the module it names is the file.
        let member_of = import.in_scope.map(|in_scope| in_scope.of(model)).filter(|in_scope| in_scope.names.is_some());
        let found = self.paths.resolve_target(run.text(import.source), file)?;
        let (source, found) = match member_of.filter(|_| found.is_none()) {
            Some(in_scope) => (in_scope.module, self.paths.resolve_target(run.text(in_scope.module), file)?),
            None => (import.source, found),
        };
        // The function that the namespace declares, and never one of the name in another file.
        if let Some(name) = specifiers.first().filter(|_| specifiers.len() == 1 && import.constant(model).is_none()) {
            match self.imported_namespaced_function(file, source.into(), found)? {
                Told::Unsaid => {}
                Told::Nothing => return Ok(Vec::new()),
                Told::Is(of) => return Ok(if of.file == file { Vec::new() } else { vec![link(name, of.file, of.def)] }),
            }
        }
        let Some(target) = found.filter(|target| *target != file) else { return Ok(Vec::new()) };
        if !self.within_import_confinement(source.into(), file, target, None)? {
            return Ok(Vec::new());
        }
        // A class of the project that was found by the name of its file is not the one of another package.
        let language = run.language_of(file);
        let declares = run.states(language, |facts| facts.imports_declared_packages) || run.states(language, |facts| facts.single_type_imports_shadow_package);
        let around = if run.states(language, |facts| facts.imports_relative_to_package) { self.package_of(file) } else { "" };
        if declares && self.imports_other_package(run.text(source), target, around) {
            return Ok(Vec::new());
        }
        // An include names the stem of its header, which reads as the declaration of that name in the header.
        let mut links = Vec::new();
        for name in specifiers.iter().chain(import.include_stem.map(Text::from)) {
            if let Some(Defined { file: of, def, .. }) = self.reference_of(file, import, run.text(source), target, name)? {
                links.push(link(name, of, def));
            }
        }
        Ok(links)
    }

    /// What one name of an import means.
    fn reference_of(self, file: FileId, import: &ImportInfo, source: &str, target: FileId, spelled: Text) -> Res<Option<Defined>> {
        let (run, model) = (self.run, self.run.model());
        // As the name is written, also where the calls of the language ignore its case.
        let declared = |file: FileId, name: Text| self.tables.symbols.get(file, name);
        // The default export, by whatever name the module gives it.
        let is_default = self.default_binding(import, spelled);
        let own = if is_default {
            let default = run.analysis(target).exports.of(model).iter().find(|export| export.kind == ExportInfoKind::Default);
            default.and_then(|export| export.source_name).map(Text::from)
        } else {
            None
        };
        // A function that the module exports without a name is that one, and never one of the name that it keeps to itself.
        let default = run.texts.keep("default");
        let is_anonymous = || is_default && declared(target, default).is_some_and(|def| self.function_at(target, *def).is_some());
        let name = match own {
            Some(own) => own,
            None if is_anonymous() => default,
            None => self.own_value(import.aliases(model), spelled).unwrap_or(spelled),
        };
        let mut def: Option<&'r SymbolDef> = declared(target, name);
        if own.is_none() {
            def = self.exported_symbol(target, name, def)?.def;
        }
        let forwarded = match def {
            Some(def) if !def.reexport() => None,
            None if is_default => self.default_definition(target)?,
            _ => self.forwarded_definition(target, name)?,
        };
        // Not back into the file that imports: a module that takes its own name through a barrel depends on the barrel.
        let forwarded = forwarded.filter(|forwarded| !forwarded.namespace && forwarded.file != file);
        let Some(meant) = forwarded.or(def.map(|def| Defined::of(target, *def))) else { return Ok(None) };
        // The class with as many type parameters as the import writes (`using Outcome = League.Outcome;` beside `Outcome<T>`).
        let twin = self.arity_twin(file, Some(import.line), Some(source), meant.file, meant.def.name);
        let twin = twin.and_then(|twin| Some(Defined::of(twin.file, *declared(twin.file, twin.name)?)));
        Ok(Some(twin.unwrap_or(meant)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tail::Links;
    use crate::tests::{class, classes, fields, function, functions, import, imports, link_shown, list, method, package, with_run, Given, BY_PATH, PATH_HOOKS};
    use link_api::Hooks;

    /// A path in `kits/` is confined to that directory.
    const HOOKS: Hooks = Hooks { import_confinement: Some(|_, source, _| source.starts_with("kits/").then(|| "kits".to_string())), ..PATH_HOOKS };

    /// What the names of one import of `match.ts` lead to: `name > file symbol:line`.
    fn links_with(stated: &str, own: &str, import: &str, files: &[(&str, &str)]) -> Vec<String> {
        let file = fields(&[&imports(&[import]), own]);
        let files = [&[("match.ts", &*file)], files].concat();
        with_run(Given::of(&HOOKS, &fields(&[BY_PATH, stated]), &files), |cx| {
            let mut tail = Tail::new(cx, Links::default());
            reverse_reference_links(&mut tail).unwrap();
            let text = |text| cx.run.texts.get(text);
            let of_match = tail.links.iter().filter(|(_, link)| link.source_file == cx.file_of("match.ts"));
            let shown = |link: &Link| {
                assert!(link.strategy == SymbolLinkStrategy::Reference && text(link.source_symbol) == "(reference)" && link.source_line == 7);
                format!("{} > {}", text(link.call_name), link_shown(cx.run, link))
            };
            of_match.map(|(_, link)| shown(link)).collect()
        })
    }

    fn links(import: &str, files: &[(&str, &str)]) -> Vec<String> {
        links_with("", "", import, files)
    }

    fn of(source: &str, names: &str, more: &str) -> String {
        import(source, &fields(&[r#""line":7"#, &format!(r#""specifiers":[{names}]"#), more]))
    }

    fn exported(name: &str, line: u32) -> String {
        function(name, [line, line], r#""isExported":true"#)
    }

    fn club() -> String {
        fields(&[&functions(&[exported("sign", 3), exported("sell", 4)]), &classes(&[class("Club", [11, 19], &[], r#""isExported":true"#)])])
    }

    #[test]
    fn every_name_of_an_import_is_linked_to_its_definition() {
        let club = club();
        let files = [("club.ts", &*club)];
        assert_eq!(links(&of("club.ts", r#""sign","Club","gone""#, ""), &files), ["sign > club.ts sign:3", "Club > club.ts Club:11"]);
        assert_eq!(links(&of("club.ts", r#""hire""#, r#""aliases":{"hire":"sign"}"#), &files), ["hire > club.ts sign:3"]);
        assert_eq!(links(&of("club.ts", r#""sign""#, r#""isType":true"#), &files), [""; 0]);
        assert_eq!(links(&of("gone.ts", r#""sign""#, ""), &files), [""; 0]);
        assert_eq!(links_with("", &functions(&[exported("sign", 3)]), &of("match.ts", r#""sign""#, ""), &files), [""; 0], "of its own file");
    }

    #[test]
    fn a_default_import_means_what_the_module_exports_by_default() {
        let default = |more: &str| list("exports", &[crate::tests::object(&[r#""name":"default","kind":"default","line":9"#, more])]);
        let asked = |names: &str, more: &str, club: &str| links(&of("club.ts", names, more), &[("club.ts", club)]);
        let named = fields(&[&functions(&[exported("sign", 3), method("hire", 4)]), &default(r#""sourceName":"sign""#)]);
        assert_eq!(asked(r#""hire""#, r#""isDefault":true"#, &named), ["hire > club.ts sign:3"], "never the one of the name that it is given");
        assert_eq!(asked(r#""hire""#, r#""aliases":{"hire":"default"}"#, &named), ["hire > club.ts sign:3"]);
        let nameless = fields(&[&functions(&[exported("default", 3), method("hire", 4)]), &default("")]);
        assert_eq!(asked(r#""hire""#, r#""isDefault":true"#, &nameless), ["hire > club.ts default:3"]);
    }

    #[test]
    fn a_name_that_a_module_hands_on_leads_to_where_it_is_declared() {
        let club = club();
        let hands_on = |name: &str, from: &str| list("exports", &[format!(r#"{{"name":"{name}","kind":"re-export","line":1,"source":"{from}"}}"#)]);
        let of_barrel =
            |barrel: &str, more: &[(&str, &str)]| links(&of("index.ts", r#""sign""#, ""), &[&[("index.ts", barrel), ("club.ts", &*club)], more].concat());
        assert_eq!(of_barrel(&hands_on("sign", "club.ts"), &[]), ["sign > club.ts sign:3"]);
        // The importer declares the name that the barrel hands on: it depends on the barrel.
        let own = functions(&[exported("sign", 3)]);
        let back = links_with("", &own, &of("index.ts", r#""sign""#, ""), &[("index.ts", &hands_on("sign", "match.ts"))]);
        assert!(back.iter().all(|link| link.contains("> index.ts ")), "{back:?}");
    }

    #[test]
    fn an_import_that_ends_in_a_member_leads_to_the_file_of_its_module() {
        let club = club();
        let files = [("club.ts", &*club)];
        let scoped = |names: &str| of("club.ts.sign", r#""sign""#, &format!(r#""inScope":{{"module":"club.ts"{names}}}"#));
        assert_eq!(links(&scoped(r#","names":["sign"]"#), &files), ["sign > club.ts sign:3"]);
        assert_eq!(links(&scoped(""), &files), [""; 0], "it imports the whole module");
    }

    #[test]
    fn a_name_is_the_one_that_is_written_also_where_calls_ignore_its_case() {
        let named = functions(&[exported("sign", 3), exported("sell", 4), exported("Default", 5)]);
        let asked = |names: &str, more: &str| links_with(r#""caseInsensitiveCallables":true"#, "", &of("club.ts", names, more), &[("club.ts", &named)]);
        assert_eq!(asked(r#""sign","SIGN""#, ""), ["sign > club.ts sign:3"]);
        assert_eq!(asked(r#""sell""#, r#""isDefault":true"#), ["sell > club.ts sell:4"], "`Default` is no default export");
    }

    #[test]
    fn an_import_means_the_class_with_as_many_type_parameters_as_it_writes() {
        let outcome = |line: u32, more: &str| class("Outcome", [line, line + 5], &[], more);
        let of_type = |line| outcome(line, r#""typeParameters":["T"]"#);
        let asked = |stated: &str, files: &[(&str, &[String])]| {
            let files: Vec<(&str, String)> = files.iter().map(|(path, rows)| (*path, fields(&[&package("League"), &classes(rows)]))).collect();
            let files: Vec<(&str, &str)> = files.iter().map(|(path, holds)| (*path, holds.as_str())).collect();
            links_with(stated, "", &of("League.Outcome", r#""Outcome""#, ""), &files)
        };
        let counted = r#""typeParameterCountNamesClass":true"#;
        let beside: [(&str, &[String]); 1] = [("League.Outcome", &[outcome(1, ""), of_type(11)])];
        assert_eq!(asked(counted, &beside), ["Outcome > League.Outcome Outcome:1"]);
        assert_eq!(asked("", &beside), ["Outcome > League.Outcome Outcome:11"], "the last one of the name");
        // The file that is found by the name declares the other one.
        let apart: [(&str, &[String]); 2] = [("League.Outcome", &[of_type(1)]), ("League.Plain", &[outcome(3, "")])];
        assert_eq!(asked(counted, &apart), ["Outcome > League.Plain Outcome:3"]);
        assert_eq!(asked("", &apart), ["Outcome > League.Outcome Outcome:1"]);
    }

    #[test]
    fn an_include_names_the_stem_of_its_header() {
        let club = club();
        assert_eq!(links(&of("club.ts", "", r#""includeStem":"Club""#), &[("club.ts", &club)]), ["Club > club.ts Club:11"]);
    }

    #[test]
    fn a_function_that_is_imported_by_its_namespace_is_the_one_of_that_namespace() {
        let of_space = |space: &str| functions(&[function("sign", [3, 3], &format!(r#""namespace":"{space}","isExported":true"#))]);
        let (league, cup) = (of_space("League"), of_space("Cup"));
        let files = [("league.ts", &*league), ("cup.ts", &*cup)];
        assert_eq!(links(&of(r"League\\sign", r#""sign""#, ""), &files), ["sign > league.ts sign:3"]);
        assert_eq!(links(&of(r"Garage\\sign", r#""sign""#, ""), &files), [""; 0]);
        let constant = of(r"League\\sign", r#""sign""#, r#""constant":true"#);
        assert_eq!(links(&constant, &files), [""; 0], "a constant is no function");
    }

    #[test]
    fn a_path_that_is_confined_to_a_directory_leads_to_no_file_outside() {
        let club = club();
        let import = of("kits/club.ts", r#""sign""#, "");
        let confined = |stated: &str, path: &str| {
            with_run(Given::of(&HOOKS, stated, &[("match.ts", &imports(&[&import])), (path, &club)]), |cx| {
                let mut tail = Tail::new(cx, Links::default());
                reverse_reference_links(&mut tail).unwrap();
                tail.links.len()
            })
        };
        let has = r#""has":{"importedFile":true,"importConfinement":true}"#;
        assert_eq!([confined(has, "kits/club.ts"), confined(has, "cup/kits/club.ts"), confined(BY_PATH, "cup/kits/club.ts")], [1, 0, 1]);
    }

    #[test]
    fn a_file_that_declares_another_package_is_not_the_imported_one() {
        let of = |stated: &str, own: &str, declared: &str| {
            let club = fields(&[&package(declared), &club()]);
            links_with(stated, own, &of("club.ts", r#""sign""#, ""), &[("club.ts", &club)]).len()
        };
        let (packages, shadows) = (r#""importsDeclaredPackages":true"#, r#""singleTypeImportsShadowPackage":true"#);
        assert_eq!([of("", "", "league"), of(packages, "", "league"), of(shadows, "", "league"), of(packages, "", "club")], [1, 0, 0, 1]);
        let relative = fields(&[packages, r#""importsRelativeToPackage":true"#]);
        assert_eq!([of(&relative, &package("league"), "league.club.ts"), of(packages, &package("league"), "league.club.ts")], [1, 0]);
    }
}
