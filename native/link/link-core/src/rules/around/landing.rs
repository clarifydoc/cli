//! What a link that a rule found leads to, as the last tests of a call read it.

use super::memo::AccessorLines;
use crate::classes::declaration::is_type_part;
use crate::classes::plain_symbol;
use crate::link::relation_for_strategy;
use crate::scopes::span_holds;
use crate::{Cx, Link, Res, Site, TypeRef};
use js_regex::js_regex;
use link_api::{NumberMap, Text};
use model::{CallInfoWritten, DeclarationSpan, FileId, FunctionInfo, FunctionInfoAccessor, Id, Language, SymbolLinkStrategy};

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether the class of the target declares a field of the name: `.kit.wash()` on a value of that class calls `wash` on
    /// what the field holds, never on a binding `kit` of the class itself.
    // port: src/core/symbol-linker.ts#holdsFieldNamed@58d40e0dfdae
    pub(super) fn holds_field_named(self, link: &Link, field: Text) -> bool {
        let texts = &self.run.texts;
        let symbol = texts.get(link.target_symbol);
        let symbol = symbol.split_once('(').map_or(symbol, |(before, _)| before);
        let Some(dot) = symbol.rfind('.').filter(|dot| *dot > 0) else { return false };
        let class = self.class_info(TypeRef { file: link.target_file, name: texts.keep(&symbol[..dot]) });
        class.is_some_and(|class| class.properties.of(self.run.model()).iter().any(|property| property.name == field))
    }

    /// Whether the link leads to the field that a call is held to: a member of that name of the class itself, of a part that
    /// another file adds to it, or of a class that descends from it.
    // port: src/core/symbol-linker.ts#landsOnField@da56730026c7
    pub(super) fn lands_on_field(self, field: Text, of: TypeRef, link: &Link) -> bool {
        let (run, texts) = (self.run, &self.run.texts);
        let symbol = plain_symbol(texts.get(link.target_symbol));
        let Some(owner) = symbol.strip_suffix(texts.get(field)).and_then(|owner| owner.strip_suffix('.')) else { return false };
        let owner = texts.keep(owner);
        if owner != of.name {
            return self.namesake_is_of_type(owner, of.name);
        }
        let mut parts = self.class_parts_named(link.target_file).of(owner).peekable();
        link.target_file == of.file || parts.peek().is_some() && parts.all(|part| is_type_part(run, part.of(run.model())))
    }

    /// Whether the link leads to a function that is written inside one of the places that a call's name is bound to.
    // port: src/core/symbol-linker.ts#onDeclaration@e107702b64ec
    pub(super) fn on_declaration(self, spans: &[Id<DeclarationSpan>], link: &Link) -> bool {
        spans.iter().any(|span| span_holds(span.of(self.run.model()), link.target_line, link.target_column.map(model::Num::get)))
    }

    /// Whether the target is a function of no class and of no namespace. One in a namespace without a name is in the named one
    /// around it.
    // port: src/core/symbol-linker.ts#declaredGlobally@45d6fe250d3e
    pub(super) fn declared_globally(self, link: &Link) -> bool {
        let (run, model) = (self.run, self.run.model());
        let symbol = run.texts.get(link.target_symbol);
        if symbol.contains('.') || symbol.contains("::") {
            return false;
        }
        let analysis = run.analysis(link.target_file);
        let on_line = |function: &&FunctionInfo| function.line == link.target_line && !run.text(function.name).contains('.');
        let Some(function) = analysis.functions.of(model).iter().find(on_line) else { return false };
        let namespace = function.namespace(model).or(function.scope_namespace(model)).or(analysis.declared_namespace);
        namespace.is_none_or(|namespace| run.text(namespace).is_empty())
    }

    /// Whether the link ends at a method, and neither at a constructor (`Kit.Kit`) nor at a function.
    // port: src/core/symbol-linker.ts#namesMethod@b6531b771bf0
    pub(super) fn names_method(self, link: &Link) -> bool {
        let symbol = self.run.texts.get(link.target_symbol);
        let mut path = symbol.split('(').next().unwrap_or_default().rsplit('.');
        let (leaf, owner) = (path.next(), path.next());
        link.strategy != SymbolLinkStrategy::Constructor && owner.is_some_and(|owner| leaf != Some(owner))
    }

    /// Whether a call by the name of a class (`Kit(shirt)`) is a cast to it and builds nothing.
    // port: src/core/symbol-linker.ts#convertsByName@071cbc758495
    pub(super) fn converts_by_name(self, language: Language, name: Text) -> Res<bool> {
        Ok(self.run.states(language, |stated| stated.class_call_converts)
            && js_regex!(r"^\w+$").test(self.run.texts.get(name))
            && !self.is_constructor_call(Some(language), name)?)
    }

    /// The link to a constructor as one to the class that it builds. One that names the class stays.
    // port: src/core/symbol-linker.ts#onBuiltClass@b56acd042e33
    pub(crate) fn on_built_class(self, link: Link) -> Link {
        let (file, texts) = (link.target_file, &self.run.texts);
        if self.tables.class_at.has(file, link.target_symbol) {
            return link;
        }
        let owner = texts.get(link.target_symbol).rsplit_once('.').map_or(Text::EMPTY, |(owner, _)| texts.keep(owner));
        let class = self.class_info(TypeRef { file, name: owner });
        class.map_or(link, |class| Link { target_symbol: owner, target_line: class.line, ..link })
    }

    /// The link, made by this rule.
    pub(super) fn by_strategy(link: Link, strategy: SymbolLinkStrategy) -> Link {
        Link { strategy, relation: relation_for_strategy(strategy), ..link }
    }

    /// The line of the link's target, or that of its twin where the target is a property with one accessor that reads and one
    /// that writes: a call that something is assigned to runs the one that writes, and of two of those the one for what is
    /// assigned. A property without the accessor that is asked for keeps its line.
    // port: src/core/symbol-linker.ts#accessorTwinLine@065e940575b1
    pub(super) fn accessor_twin_line(self, link: &Link, site: Site<'m>) -> u32 {
        let (run, model) = (self.run, self.run.model());
        let (file, line) = (link.target_file, link.target_line);
        if !run.states(run.language_of(file), |stated| stated.accessor_twins_by_access) {
            return line;
        }
        let twins = self.caches.rules.around.accessor_twins.of(file, || self.accessor_twins(file));
        let Some(twins) = twins.get(&link.target_symbol).filter(|twins| twins.lines.contains(&line)) else { return line };
        let twin = match site.call.written(model) {
            None => twins.get,
            Some(CallInfoWritten::Object) => twins.set_object.or(twins.set),
            Some(CallInfoWritten::True) => twins.set.or(twins.set_object),
        };
        twin.unwrap_or(line)
    }

    fn accessor_twins(self, file: FileId) -> NumberMap<Text, AccessorLines> {
        let (run, model) = (self.run, self.run.model());
        let analysis = run.analysis(file);
        let mut twins: NumberMap<Text, AccessorLines> = NumberMap::default();
        let mut note = |name: &dyn Fn() -> Text, function: &FunctionInfo| {
            let Some(accessor) = function.accessor(model) else { return };
            let entry = twins.entry(name()).or_default();
            entry.lines.push(function.line);
            let slot = match accessor {
                FunctionInfoAccessor::Get => &mut entry.get,
                FunctionInfoAccessor::Set if function.accessor_object(model).is_some() => &mut entry.set_object,
                FunctionInfoAccessor::Set => &mut entry.set,
            };
            slot.get_or_insert(function.line);
        };
        for function in analysis.functions.of(model) {
            note(&|| function.name.into(), function);
        }
        for class in analysis.classes.of(model) {
            for method in class.methods.of(model) {
                let symbol = || run.texts.keep(&[run.texts.get(run.class_name(class)), ".", run.text(method.name)].concat());
                note(&symbol, method);
            }
        }
        twins
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{call, calls, class, classes, fields, function, list, with_run, Given};
    use link_api::Hooks;
    use model::{Confidence, SymbolLinkRelation};

    const FILE: &str = "club.go";
    const PLAY: &str = r#""functions":[{"name":"play","line":90,"endLine":99,"calls":[{"name":"wash","line":95,"kind":"internal"}]}]"#;

    /// Asks about links that the call of `play` has to places of the file.
    fn over(stated: &str, holds: &str, ask: impl FnOnce(Cx, &dyn Fn(&str, u32) -> Link)) {
        let held = fields(&[holds, if holds.contains("functions") { "" } else { PLAY }]);
        with_run(
            Given { stated, files: &[(FILE, &held), ("kit.go", &classes(&[class("Kit", [1, 9], &[], r#""extension":true"#)]))], ..Given::default() },
            |cx| {
                let site = cx.site(FILE, "play", 95);
                ask(cx, &|symbol, line| cx.call_link(site, (site.file, cx.name(symbol), line), Confidence::Extracted, SymbolLinkStrategy::Direct));
            },
        );
    }

    #[test]
    fn a_target_has_the_fields_of_its_class() {
        let kit = class("Kit", [1, 9], &[], r#""properties":[{"name":"shirt","type":null}]"#);
        over("", &classes(&[kit]), |cx, link| {
            let holds = |symbol: &str, field: &str| cx.holds_field_named(&link(symbol, 3), cx.name(field));
            assert_eq!([holds("Kit.wash", "shirt"), holds("Kit.wash(a.b)", "shirt")], [true; 2]);
            assert_eq!([holds("Kit.wash", "socks"), holds("Bus.wash", "shirt"), holds("wash", "shirt"), holds(".wash", "shirt")], [false; 4]);
        });
    }

    #[test]
    fn a_field_is_that_of_the_class_of_a_part_or_of_a_descendant() {
        let rows = [class("Kit", [1, 9], &[], ""), class("AwayKit", [11, 19], &[], r#""extends":"Kit""#), class("Bus", [21, 29], &[], "")];
        over("", &classes(&rows), |cx, link| {
            let of = |file: &str| TypeRef { file: cx.file_of(file), name: cx.name("Kit") };
            let lands = |symbol: &str, of| cx.lands_on_field(cx.name("wash"), of, &link(symbol, 3));
            let own = of(FILE);
            assert_eq!([lands("Kit.wash", own), lands("Kit@L1.wash", own)], [true; 2]);
            assert_eq!([lands("Kit.dry", own), lands("Kit.rewash", own), lands("Bus.wash", own), lands("wash", own)], [false; 4]);
            // The class is declared elsewhere: this file declares another one, `kit.go` only adds to it.
            assert!(!lands("Kit.wash", of("kit.go")));
            let part = Link { target_file: cx.file_of("kit.go"), ..link("Kit.wash", 3) };
            assert!(cx.lands_on_field(cx.name("wash"), own, &part));
        });
    }

    #[test]
    fn a_global_function_is_in_no_class_and_no_namespace() {
        let draw = |line, more: &str| function("draw", [line, line], more);
        let functions = [
            draw(1, ""),
            draw(2, r#""namespace":"league""#),
            draw(3, r#""scopeNamespace":"league""#),
            function("Kit.draw", [4, 4], ""),
            function("play", [90, 99], &calls("draw", 95, "")),
        ];
        over("", &list("functions", &functions), |cx, link| {
            let global = |symbol: &str, line| cx.declared_globally(&link(symbol, line));
            assert_eq!([1, 2, 3, 4, 5].map(|line| global("draw", line)), [true, false, false, false, false]);
            assert_eq!([global("Kit.draw", 1), global("league::draw", 1)], [false; 2]);
        });
        let declared = fields(&[r#""declaredNamespace":"league""#, &list("functions", &[draw(1, ""), function("play", [90, 99], &calls("draw", 95, ""))])]);
        over("", &declared, |cx, link| assert!(!cx.declared_globally(&link("draw", 1))));
    }

    #[test]
    fn a_method_is_neither_a_constructor_nor_a_function() {
        over("", "", |cx, link| {
            let named = ["Kit.wash", "Kit.wash(a.b)", "Kit.Kit", "wash", "wash(a.b)", "league.Kit.Kit"].map(|symbol| cx.names_method(&link(symbol, 1)));
            assert_eq!(named, [true, true, false, false, false, false]);
            assert!(!cx.names_method(&Cx::by_strategy(link("Kit.init", 1), SymbolLinkStrategy::Constructor)));
        });
    }

    #[test]
    fn a_cast_is_written_like_a_call_of_the_class() {
        let asked = |stated| {
            let play = list("functions", &[function("play", [1, 9], "")]);
            with_run(Given { stated, files: &[(FILE, &play)], ..Given::default() }, |cx| {
                ["Kit", "Garage.Kit", "new Kit", "make"].map(|name| cx.converts_by_name(Language::Go, cx.name(name)).unwrap())
            })
        };
        assert_eq!(asked(r#""classCallConverts":true,"constructorCalls":["make"]"#), [true, false, false, false]);
        assert_eq!(asked(""), [false; 4]);
    }

    #[test]
    fn a_link_to_a_constructor_leads_to_its_class() {
        over("", &classes(&[class("Kit", [1, 9], &[function("init", [2, 3], "")], "")]), |cx, link| {
            let on = |symbol, line| {
                let link = cx.on_built_class(link(symbol, line));
                (cx.run.texts.get(link.target_symbol).to_string(), link.target_line)
            };
            let same = |symbol: &str, line| (symbol.to_string(), line);
            assert_eq!(
                [on("Kit.init", 2), on("Kit", 1), on("Bus.init", 2), on("init", 2)],
                [same("Kit", 1), same("Kit", 1), same("Bus.init", 2), same("init", 2)]
            );
            let built = Cx::by_strategy(link("Kit", 1), SymbolLinkStrategy::Constructor);
            assert_eq!((built.strategy, built.relation), (SymbolLinkStrategy::Constructor, SymbolLinkRelation::Instantiates));
        });
    }

    #[test]
    fn a_property_is_read_by_one_accessor_and_written_by_the_other() {
        let accessor = |name: &str, line, more: &str| function(name, [line, line], &format!(r#""accessor":{more}"#));
        let object = r#""set","accessorObject":true"#;
        let kit = class("Kit", [1, 9], &[accessor("colour", 2, r#""set""#), accessor("colour", 3, r#""get""#), accessor("colour", 4, r#""get""#)], "");
        let functions = [
            accessor("squad", 11, r#""get""#),
            accessor("squad", 12, object),
            accessor("squad", 13, r#""set""#),
            accessor("bench", 14, object),
            accessor("coach", 15, r#""get""#),
            function("wash", [16, 16], ""),
            function("play", [20, 29], &list("calls", &[call("a", 21, ""), call("a", 22, r#""written":true"#), call("a", 23, r#""written":"object""#)])),
        ];
        let held = fields(&[&classes(&[kit]), &list("functions", &functions)]);
        let lines = |stated, symbol: &str, line| {
            with_run(Given { stated, hooks: &Hooks::NONE, files: &[(FILE, &held)], ..Given::default() }, |cx| {
                [21, 22, 23].map(|at| {
                    let site = cx.site(FILE, "play", at);
                    let link = cx.call_link(site, (site.file, cx.name(symbol), line), Confidence::Extracted, SymbolLinkStrategy::Direct);
                    cx.accessor_twin_line(&link, site)
                })
            })
        };
        let twins = |symbol, line| lines(r#""accessorTwinsByAccess":true"#, symbol, line);
        assert_eq!([twins("squad", 11), twins("Kit.colour", 2)], [[11, 13, 12], [3, 2, 2]]);
        // Without the accessor that is asked for the line stays, and with one of the two the other object takes it.
        assert_eq!([twins("coach", 15), twins("bench", 14)], [[15; 3], [14; 3]]);
        assert_eq!([twins("wash", 16), twins("squad", 99)], [[16; 3], [99; 3]]);
        assert_eq!(lines("", "squad", 11), [11; 3]);
    }

    #[test]
    fn a_link_lands_inside_a_declaration_by_line_and_column() {
        let flow = r#""declaredAt":{"line":4,"endLine":6,"column":10,"endColumn":20}"#;
        let play = list("functions", &[function("play", [90, 99], &calls("wash", 95, flow))]);
        over("", &play, |cx, link| {
            let span = cx.site(FILE, "play", 95).call.declared_at(cx.run.model()).unwrap();
            let on = |line, column| cx.on_declaration(&[span], &Link { target_column: model::Num::new(column), ..link("wash", line) });
            assert_eq!([on(5, 1), on(4, 9), on(4, 11), on(7, 1)], [true, false, true, false]);
            assert!(cx.on_declaration(&[span], &link("wash", 4)) && !cx.on_declaration(&[], &link("wash", 4)));
        });
    }
}
