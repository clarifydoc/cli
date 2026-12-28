//! What a link leads to, and what a call and an import say by themselves.

use crate::catalogs::class_catalog::own_constructor;
use crate::classes::Hit;
use crate::imports::Imports;
use crate::tables::TypeRef;
use crate::{Cx, Link, Res, Site, SymbolDef, Told};
use js_regex::js_regex;
use link_api::Text;
use model::{trim, Confidence, ExportInfoKind, FileId, SymbolLinkStrategy};

impl<'r, 'm> Cx<'r, 'm> {
    /// The definition that the link leads to: the function on its line, where another one of the name is the one in the index.
    // port: src/core/symbol-linker.ts#linkedDef@917261a6e46e
    pub(crate) fn linked_def(self, link: &Link) -> Res<Option<SymbolDef>> {
        let (run, file, symbol, line) = (self.run, link.target_file, link.target_symbol, link.target_line);
        let Some(named) = self.definition_of(Hit { file, symbol, line })? else { return Ok(None) };
        if named.line == line || self.shape(symbol).owner.is_some_and(|owner| self.tables.class_at.has(file, owner)) {
            return Ok(Some(*named));
        }
        let written = run.texts.get(symbol);
        let leaf = written.rsplit_once('.').map_or(written, |(_, leaf)| leaf);
        let is_target = |name: Text| name == symbol || run.texts.get(name) == leaf;
        let functions = run.analysis(file).functions;
        let mut on_line = functions.ids().filter(|own| own.of(run.model()).line == line && is_target(own.of(run.model()).name.into()));
        let Some(own) = on_line.next().filter(|own| Text::from(own.of(run.model()).name) == named.name) else { return Ok(Some(*named)) };
        Ok(Some(*self.definition_of_function(file, own)?))
    }

    /// The link to a class nested in another that a call builds: to its constructor, where the call says how many arguments it
    /// has.
    // port: src/core/symbol-linker.ts#nestedConstruction@7980d011dfca
    pub(crate) fn nested_construction(
        self,
        site: Site<'m>,
        inner: TypeRef,
        count: Option<u32>,
        confidence: Confidence,
        strategy: SymbolLinkStrategy,
    ) -> Res<Link> {
        let run = self.run;
        let class = self.class_info(inner).expect("a nested class is found by its key");
        let language = run.language_of(inner.file);
        if let Some(own) = count.and_then(|_| own_constructor(run, class, language, false)) {
            let symbol = run.texts.member(inner.name, own.name);
            return self.make_link(site, (inner.file, symbol, own.line), confidence, SymbolLinkStrategy::Constructor);
        }
        self.make_link(site, (inner.file, inner.name, class.line), confidence, strategy)
    }

    /// The type of what a call of the definition gives. A type that the declaration writes beside the one it returns leaves it
    /// open.
    // port: src/core/symbol-linker.ts#instanceReturn@0cfbc9fad983
    pub(crate) fn instance_return(self, def: Option<SymbolDef>) -> Told<Text> {
        let Some(rest) = def.map(|def| self.rest_of(def)) else { return Told::Unsaid };
        if rest.declared_return.is_some() {
            return Told::Nothing;
        }
        rest.return_type.map_or(Told::Unsaid, Told::or_nothing)
    }

    /// Whether an import of `head` gives the whole module and not one of its exports. `target` is the module.
    // port: src/core/symbol-linker.ts#bindsWholeModule@b75a678bc5c8
    pub(crate) fn binds_whole_module(self, imports: &Imports, head: Text, target: FileId) -> bool {
        let (run, model) = (self.run, self.run.model());
        let has_default = || run.analysis(target).exports.of(model).iter().any(|export| export.kind == ExportInfoKind::Default);
        imports.iter().any(|import| {
            let is_first = || imports.names(run, import).next() == Some(head);
            let required = || import.common_js(model).is_some() && import.is_default && is_first() && !has_default();
            imports.lists(run, import, head) && (import.is_namespace || required())
        })
    }

    /// The imports that hold for the call that is being linked, where it stands in this file.
    // port: src/core/symbol-linker.ts#importsHere@21c03fbea491
    pub(crate) fn imports_here(self, file: FileId) -> Imports<'m> {
        self.imports_at_line(file, self.caches.calls.line_in(file))
    }

    /// Whether the name of the call is only what is left of a longer one, in a language that writes a path from its head on.
    // port: src/core/symbol-linker.ts#receiverCutName@2134f06d96f3
    pub(crate) fn receiver_cut_name(self, site: Site) -> bool {
        site.receiver_cut(self.run.model()).is_some() && self.run.states(self.run.language_of(site.file), |stated| stated.call_paths_from_head)
    }
}

/// The path of the namespace that a call is written through (`League::Cup` in `Cup.play`), which its row has as the type of the
/// receiver. `leaf` is the member that is called.
// port: src/core/symbol-linker.ts#receiverNamespace@cf75320201ed
pub(crate) fn receiver_namespace<'t>(name: &str, receiver_type: Option<&'t str>, leaf: &str) -> Option<&'t str> {
    let written = trim(receiver_type?);
    let path = written.strip_prefix("::").unwrap_or(written);
    let owner = js_regex!(r"^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)*$").test(path).then(|| path.rsplit("::").next())??;
    (name.strip_prefix(owner)?.strip_prefix('.')? == leaf).then_some(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{calls, class, function, import, import_within, imports, list, renaming, with_run, Given};

    fn link_to(cx: Cx, path: &str, symbol: &str, line: u32) -> Link {
        let site = cx.site("a.go", "play", 5);
        Link::direct(site, (cx.file_of(path), cx.name(symbol), line).into())
    }

    #[test]
    fn a_link_leads_to_the_function_on_its_line() {
        let play = function("play", [1, 9], &calls("warm", 5, ""));
        let warm = |line: u32, more: &str| function("warm", [line, line + 2], more);
        let a = list("functions", &[play, warm(20, r#""returnType":"Club""#), warm(30, r#""returnType":"Cup""#)]);
        with_run(Given { files: &[("a.go", &a)], ..Given::default() }, |cx| {
            let def = |symbol: &str, line| cx.linked_def(&link_to(cx, "a.go", symbol, line)).unwrap();
            let read = |def: Option<SymbolDef>| def.map(|def| (def.line, cx.instance_return(Some(def))));
            assert_eq!(read(def("warm", 20)), Some((20, Told::Is(cx.name("Club")))));
            assert_eq!(def("warm", 20), def("warm", 20), "one is made for the function");
            assert_eq!(read(def("warm", 30)), Some((30, Told::Unsaid)), "the index has it, and two that give different types");
            assert_eq!(def("warm", 25).map(|def| def.line), def("warm", 26).map(|def| def.line));
            assert_eq!(def("rest", 30), None);
            assert_eq!(cx.instance_return(None), Told::Unsaid);
        });
    }

    #[test]
    fn a_link_to_a_name_of_more_parts_is_cut_at_the_last_dot() {
        let squad = |line: u32, more: &str| function("Club.Squad.warm", [line, line + 2], more);
        let elsewhere = function("Squad.warm", [12, 14], "");
        let play = function("play", [1, 9], &calls("warm", 5, ""));
        let functions = list("functions", &[play, elsewhere, squad(20, r#""returnType":"Kit""#), squad(30, "")]);
        let holds = format!("{functions},{}", list("classes", &[class("Club", [40, 49], &[], "")]));
        with_run(Given { files: &[("a.go", &holds)], ..Given::default() }, |cx| {
            let line = |line| cx.linked_def(&link_to(cx, "a.go", "Club.Squad.warm", line)).unwrap().map(|def| def.line);
            assert_eq!([line(20), line(30)], [Some(20), Some(30)], "`Club` is a class here and `Club.Squad` is none");
        });
    }

    #[test]
    fn a_nested_class_is_built_by_its_constructor_where_the_arguments_are_counted() {
        let play = list("functions", &[function("play", [1, 9], &calls("Kit", 5, ""))]);
        let kit = list("classes", &[class("Kit", [20, 29], &[function("constructor", [22, 24], "")], "")]);
        with_run(Given { files: &[("a.go", &format!("{play},{kit}"))], ..Given::default() }, |cx| {
            let site = cx.site("a.go", "play", 5);
            let inner = TypeRef { name: cx.name("Kit"), file: site.file };
            let build = |count| {
                let link = cx.nested_construction(site, inner, count, Confidence::Inferred, SymbolLinkStrategy::ClassName);
                link.map(|link| (cx.run.texts.get(link.target_symbol), link.target_line, link.strategy))
            };
            assert_eq!(build(Some(0)), Ok(("Kit.constructor", 22, SymbolLinkStrategy::Constructor)));
            assert_eq!(build(None).map(|(_, line, strategy)| (line, strategy)), Ok((20, SymbolLinkStrategy::ClassName)));
        });
    }

    #[test]
    fn a_namespace_import_and_a_required_module_without_a_default_are_the_whole_module() {
        let read = imports(&[
            import("./cup", r#""specifiers":["cup"],"isNamespace":true"#),
            import("./kit", r#""specifiers":["kit"],"commonJs":true,"isDefault":true"#),
            import("./club", r#""specifiers":["club"]"#),
        ]);
        let with_default = r#""exports":[{"name":"kit","kind":"default","line":1}]"#;
        with_run(Given { files: &[("a.ts", &read), ("kit.ts", ""), ("old.ts", with_default)], ..Given::default() }, |cx| {
            let file = cx.file_of("a.ts");
            let whole = |head: &str, target: &str| cx.binds_whole_module(&cx.run.imports_of(file).into(), cx.name(head), cx.file_of(target));
            assert_eq!(["cup", "kit", "club"].map(|head| whole(head, "kit.ts")), [true, true, false]);
            assert!(!whole("kit", "old.ts"));
            assert_eq!(cx.imports_here(file).len(), 3);
        });
    }

    #[test]
    fn the_receiver_can_be_the_namespace_of_the_name() {
        let path = |name, receiver| receiver_namespace(name, receiver, "play");
        assert_eq!(path("Cup.play", Some(" ::League::Cup ")), Some("League::Cup"));
        assert_eq!(path("Cup.play", Some("Cup")), Some("Cup"));
        assert_eq!(path("Cup.play", Some("League::Match")), None);
        assert_eq!(path("Cup.play", Some("League::Cup<Match>")), None);
        assert_eq!(path("play", Some("League::Cup")), None);
        assert_eq!(path("Cup.play", None), None);
    }

    #[test]
    fn a_name_is_cut_only_in_a_language_that_writes_the_path_from_its_head() {
        for (stated, more, wanted) in
            [(r#""callPathsFromHead":true"#, r#""receiverCut":true"#, true), ("", r#""receiverCut":true"#, false), (r#""callPathsFromHead":true"#, "", false)]
        {
            let play = list("functions", &[function("play", [1, 9], &calls("warm", 5, more))]);
            with_run(Given { stated, files: &[("a.go", &play)], ..Given::default() }, |cx| {
                assert_eq!(cx.receiver_cut_name(cx.site("a.go", "play", 5)), wanted);
            });
        }
    }
    #[test]
    fn a_name_that_the_function_renames_is_no_whole_module_where_another_import_binds_it() {
        let of = |more: &str, rows: &[String]| {
            let own = renaming("./kit", "kit").replacen('{', &format!("{{{more},"), 1);
            let read = imports(&[&[own], rows].concat());
            with_run(Given { files: &[("a.ts", &read), ("kit.ts", "")], ..Given::default() }, |cx| {
                let imports = cx.imports_at_line(cx.file_of("a.ts"), Some(5));
                ["kit", "Renamed"].map(|head| cx.binds_whole_module(&imports, cx.name(head), cx.file_of("kit.ts")))
            })
        };
        let elsewhere = [import_within([30, 40], "./cup", r#""specifiers":["kit"]"#)];
        assert_eq!([of(r#""isNamespace":true"#, &elsewhere), of(r#""isNamespace":true"#, &[])], [[false, true], [true, true]]);
    }
}
