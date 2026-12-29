//! The members, the parts and the supertypes of a type.

use super::names::{last_step, type_arguments_of, type_head_name};
use crate::classes::declaration::is_type_part;
use crate::classes::{plain_symbol, Hit};
use crate::languages::companion_pairs;
use crate::members::owner_of;
use crate::name_set::NameSet;
use crate::tables::{bare_class_name, bare_supertype_name, class_key, InterfaceEntry, TypeRef};
use crate::type_files::Classes;
use crate::visible::packages::project_of;
use crate::{ClassIndex, Cx, Point, Res, SymbolDef, Told};
use link_api::Text;
use link_shared::written::is_one_word;
use link_shared::{only, split_top_level, Split, Tail};
use model::{trim, ClassInfo, ClassInfoKind, FileId, Id, LoadedFactsHasLoaded, Str};

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether a class of the name can be of the type: it implements the interface, or some class of the name states it as a
    /// supertype.
    // port: src/core/symbol-linker.ts#namesakeIsOfType@c9a2ce0106b3
    pub(crate) fn namesake_is_of_type(self, name: Text, leaf: Text) -> bool {
        let (run, model) = (self.run, self.run.model());
        let implementers = self.caches.basics.implementer_names.get_or_init(|| {
            let entries = self.tables.interfaces.rows().iter().map(|(_, id)| self.tables.interfaces.at(*id));
            entries.flat_map(|entry| entry.impls.iter().map(|class| (entry.name, class.class))).collect()
        });
        if implementers.contains(&(leaf, name)) {
            return true;
        }
        let states = |class: &ClassInfo| {
            let bases = class.extends.into_iter().chain(class.implements.of(model).iter().copied());
            let mut stated = bases.chain(class.embeds(model).unwrap_or_default().of(model).iter().copied());
            stated.any(|written| bare_supertype_name(run.text(written)) == run.texts.get(leaf))
        };
        self.tables.class_files.of(name).iter().any(|file| self.class_info(TypeRef { name, file: *file }).is_some_and(states))
    }

    /// Whether some file of the project declares a class of the name.
    pub(crate) fn declares_class(self, name: &str) -> bool {
        self.run.texts.find(name).is_some_and(|name| !self.tables.class_files.of(name).is_empty())
    }

    /// The type that a definition is a member of, by its class or by a part that the file adds to it.
    // port: src/core/symbol-linker.ts#memberPartOf@ad7cd3eaf514
    pub(crate) fn member_part_of(self, file: FileId, def: SymbolDef) -> Option<Text> {
        if let Some(owner) = self.member_class_of(file, &def) {
            return Some(owner);
        }
        let (run, model) = (self.run, self.run.model());
        let name = self.shape(def.name).owner?;
        let parts = || self.class_parts_named(file).of(name).map(|part| part.of(model));
        let on_line = |part: &ClassInfo| part.methods.of(model).iter().any(|method| method.line == def.line);
        (parts().any(|part| is_type_part(run, part)) && parts().any(on_line)).then_some(name)
    }

    /// Whether the name is a class of the project for the file, and neither an interface nor another name of a type.
    // port: src/core/symbol-linker.ts#declaresOwnType@2a61dfaeecd4
    pub(crate) fn declares_own_type(self, file: FileId, name: Text) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let declared = |file: FileId| {
            let classes = self.class_parts_named(file).of(name).map(|class| class.of(model));
            classes.filter(|class| !is_type_part(run, class)).map(|class| class.kind != Some(ClassInfoKind::Interface))
        };
        if declared(file).next().is_some() {
            return Ok(declared(file).all(|is_class| is_class));
        }
        let renamed = || run.imports_of(file).iter().any(|import| self.own_value(import.aliases(model), name).is_some());
        if self.is_alias_name(name) || renamed() {
            return Ok(false);
        }
        let found = self.type_file_for(name, file, project_of(run, file), name)?;
        Ok(found.is_some_and(|file| declared(file).any(|is_class| is_class)))
    }

    /// Whether some file gives a type this name as another one.
    // port: src/core/symbol-linker.ts#aliasNameSet@2e886c42f07f
    pub(crate) fn is_alias_name(self, name: Text) -> bool {
        self.alias_names().contains(name)
    }

    /// The same for a part of a text, which may be no text of its own.
    pub(crate) fn is_name_of_alias(self, name: &str) -> bool {
        self.alias_names().has_text(&self.run.texts, name)
    }

    fn alias_names(self) -> &'r NameSet {
        let (run, model) = (self.run, self.run.model());
        let aliases = || run.files().iter().flat_map(|file| file.type_aliases(model).unwrap_or_default().of(model));
        self.caches.basics.alias_names.get_or_init(|| aliases().map(|alias| run.texts.keep(last_step(run.text(alias.name)))).collect())
    }

    /// The type of a member of the caller's class: of the one of several classes of its name that the row stands in, and of
    /// the side that has `method` where an object stands beside the class. A caller in no class has the type of any member of
    /// that name in the file.
    // port: src/core/symbol-linker.ts#ownMember@7c32f660858a
    pub(crate) fn own_member(self, file: FileId, consumer: Text, name: Text, method: Option<Text>) -> Option<Point> {
        let (run, model, tables) = (self.run, self.run.model(), self.tables);
        let row = self.caches.calls.call_at.get().filter(|at| at.file == file && consumer != Text::EMPTY);
        let held = row.and_then(|at| self.twins(file).held_twin_at(run, consumer, at.line));
        let class = held.map_or(consumer, |held| class_key(run, &run.analysis(file).classes.of(model)[held as usize]));
        let member = self.name_key(run.language_of(file), name);
        let of_class = |class: Text| self.member_type_at(TypeRef { name: class, file }, member);
        let own = of_class(class);
        if let (Some(method), None, true) = (method, own, companion_pairs(run, run.language_of(file))) {
            let sides = self.companion_classes(file, consumer);
            let has_method = |side: &&Id<ClassInfo>| side.of(model).methods.of(model).iter().any(|own| own.name == method);
            let mut inside = sides.iter().filter(has_method);
            if let (Some(side), None) = (inside.next(), inside.next()) {
                let of_side = of_class(class_key(run, side.of(model)));
                if of_side.is_some() {
                    return of_side;
                }
            }
        }
        if consumer != Text::EMPTY && tables.class_at.has(file, class) {
            return own;
        }
        tables.injection_map.get((file, member)).map(|point| *tables.points.of(*point))
    }

    /// The path of the class around the scope, in which a name is looked up next. Empty at the top, and where every class of
    /// the scope's name stands in none although the path has more steps.
    // port: src/core/symbol-linker.ts#scopeAround@6716be818bf4
    pub(crate) fn scope_around(self, scope: Text, file: FileId, type_name: Text) -> Text {
        let run = self.run;
        let outer = || run.texts.keep(owner_of(run.texts.get(scope)));
        if !self.tables.class_files.of(type_name).iter().any(|holder| *holder == file || !self.private_class_in(*holder, type_name)) {
            return outer();
        }
        let nesting = self.class_nesting(file);
        let classes = run.analysis(file).classes.of(run.model());
        let line = self.caches.calls.line_in(file).unwrap_or(0);
        let is_open = |class: &u32| (classes[*class as usize].line..=classes[*class as usize].end_line).contains(&line);
        let parts: Vec<u32> = nesting.named.of(scope).collect();
        let open: Vec<u32> = parts.iter().copied().filter(is_open).collect();
        let here = if open.is_empty() { parts } else { open };
        if !here.is_empty() && here.iter().all(|class| nesting.around[*class as usize].is_none()) {
            return Text::EMPTY;
        }
        outer()
    }

    /// The class that the scope names for the file, and its bases.
    // port: src/core/symbol-linker.ts#scopeChain@e3435e4c648a
    pub(crate) fn scope_chain(self, scope: Text, file: FileId) -> Res<Vec<TypeRef>> {
        let holder = if self.tables.class_at.has(file, scope) { Some(file) } else { self.type_file_for(scope, file, project_of(self.run, file), scope)? };
        holder.map_or(Ok(Vec::new()), |file| self.base_chain(TypeRef { name: scope, file }))
    }

    /// The parts of the class.
    // port: src/core/symbol-linker.ts#partsAt@1e456d5540d0
    pub(crate) fn parts_at(self, class: TypeRef) -> Res<Classes> {
        self.class_of(class).map_or(Ok(Classes::default()), |id| self.type_parts_of(id, class.file))
    }

    /// The class that a file exports on under a name which this one imports; none where two imports lead to two.
    // port: src/core/symbol-linker.ts#reexportedType@72d61f12e244
    pub(crate) fn reexported_type(self, type_name: Text, file: FileId) -> Res<Option<TypeRef>> {
        let run = self.run;
        let mut found = None;
        for import in run.imports_of(file).iter().filter(|import| run.specifiers(import).has(type_name)) {
            let Some(barrel) = self.import_path(import.source.into(), file)? else { continue };
            let Some(hit) = self.forwarded_class(barrel, type_name)? else { continue };
            if found.is_some_and(|found| found != hit) {
                return Ok(None);
            }
            found = Some(hit);
        }
        Ok(found)
    }

    /// What is known of the interface, of one that is told by its number of type parameters under the key of its class.
    // port: src/core/symbol-linker.ts#interfaceAt@e6f41ab0702d
    pub(crate) fn interface_at(self, file: FileId, name: Text) -> Option<&'r InterfaceEntry> {
        self.interface_id_at(file, name).map(|interface| self.tables.interfaces.at(interface))
    }

    /// The number of that interface.
    pub(crate) fn interface_id_at(self, file: FileId, name: Text) -> Option<crate::InterfaceId> {
        let interfaces = &self.tables.interfaces;
        interfaces.id_of(file, name).or_else(|| {
            let class = self.class_info(TypeRef { name, file }).filter(|_| self.tables.arity_twins.has(name))?;
            interfaces.id_of(file, class_key(self.run, class))
        })
    }

    /// The only type argument of a generic type whose class the project declares (`Box[Update]`: `Update`): what a generator
    /// over that class binds. Of several arguments the class alone knows which one that is.
    // port: src/core/symbol-linker.ts#soleTypeArgument@012bc3945aba
    pub(crate) fn sole_type_argument(self, written: &str) -> Option<&str> {
        let class = self.run.texts.find(type_head_name(written))?;
        if self.tables.class_files.of(class).is_empty() {
            return None;
        }
        only(type_arguments_of(written)).filter(|argument| !argument.is_empty())
    }

    /// The methods that the class writes for this interface by its name. The link to one is a chosen one.
    // port: src/core/symbol-linker.ts#explicitImplementations@cba67c69ed7a
    pub(crate) fn explicit_implementations(self, class: TypeRef, interface: &str, method: Text) -> Vec<Hit> {
        let (run, model) = (self.run, self.run.model());
        let bare = plain_symbol(bare_supertype_name(interface));
        let methods = self.class_info(class).map_or(&[][..], |class| class.methods.of(model));
        let of_interface = |written: Option<Str>, name: fn(&str) -> &str| written.is_some_and(|written| name(run.text(written)) == bare);
        let named = methods.iter().filter(|own| own.name == method);
        let own = named.filter(|own| of_interface(own.explicit_interface(model), |name| name) || of_interface(own.trait_impl(model), bare_supertype_name));
        let symbol = || run.texts.member(class.name, method);
        own.map(|own| Hit { file: class.file, symbol: symbol(), line: own.line }).collect()
    }

    /// Whether the class only adds to a type that no file of the project declares.
    // port: src/core/symbol-linker.ts#libraryTypeOnlyExtended@ddf9831b92b0
    pub(crate) fn library_type_only_extended(self, class: TypeRef) -> bool {
        let is_part = |class: &ClassInfo| class.extension.is_some();
        if !self.class_info(class).is_some_and(is_part) {
            return false;
        }
        let declares = |file: &FileId| self.class_parts_named(*file).of(class.name).any(|own| !is_part(own.of(self.run.model())));
        !self.tables.class_files.of(class.name).iter().any(declares)
    }

    /// The file of a supertype that a class of the file writes; `name` is its bare name where nothing else is said.
    // port: src/core/symbol-linker.ts#supertypeFile@904e00637eba
    pub(crate) fn file_of_supertype(self, written: &str, file: FileId, class: Option<Id<ClassInfo>>, name: Option<Text>) -> Res<Option<FileId>> {
        match self.written_supertype(written, file, class)? {
            Told::Is(found) => Ok(Some(found.file)),
            Told::Nothing => Ok(None),
            Told::Unsaid => self.locate_class(name.unwrap_or_else(|| self.run.texts.keep(bare_class_name(written))), file, project_of(self.run, file)),
        }
    }

    /// The class that a bare name means on the line, where a language looks names up in the scopes around it.
    // port: src/core/symbol-linker.ts#constantRefAt@1a7e152da63b
    pub(crate) fn constant_ref_at(self, name: Text, file: FileId, line: Option<u32>) -> Res<Option<TypeRef>> {
        let line = line.filter(|line| *line > 0);
        line.map_or(Ok(None), |line| self.constant_ref_in(ClassIndex::of(self), name, self.run.analysis(file), line))
    }

    /// Whether the language of the file knows the types that properties of library classes have, and its parser read the file.
    // port: src/core/symbol-linker.ts#hasLibraryProperties@39b692d737fb
    pub(crate) fn has_library_properties(self, file: FileId) -> bool {
        let (run, model) = (self.run, self.run.model());
        let states = || {
            run.loaded_facts_for(run.language_of(file)).is_some_and(|loaded| loaded.has_loaded.get(model, LoadedFactsHasLoaded::LibraryPropertyType).is_some())
        };
        run.analysis(file).front_end.is_some_and(|read| read.of(model).fallback.is_none()) && states()
    }

    /// The type of a property of a class of a library that the project does not declare: where it only
    /// adds to the class, the property is the library's.
    // port: src/core/symbol-linker.ts#libraryPropertyOf@73f2153817ce
    pub(crate) fn library_property_of(self, file: FileId, library: Text, name: Text) -> Res<Option<Text>> {
        if !self.has_library_properties(file) {
            return Ok(None);
        }
        let texts = &self.run.texts;
        let stated = self.run.ask(self.run.language_of(file)).library_property_type()?.and_then(|rule| rule(texts.get(library), texts.get(name)));
        let Some(stated) = stated else { return Ok(None) };
        let adds = |file: &FileId| self.library_type_only_extended(TypeRef { file: *file, name: library });
        Ok(self.tables.class_files.of(library).iter().all(adds).then(|| texts.keep(stated)))
    }

    /// The name of `IRepo<Club, List<int>>` without its namespace, and its arguments. `None` for what is neither a name nor a name
    /// with arguments.
    // port: src/core/symbol-linker.ts#parseGenericType@3480e6ee9e3e
    pub(crate) fn parse_generic_type(self, written: &str) -> Option<(Text, Vec<Text>)> {
        let texts = &self.run.texts;
        generic_parts(written).map(|(name, args)| (texts.keep(name), args.into_iter().map(|arg| texts.keep(arg)).collect()))
    }
}

fn generic_parts(written: &str) -> Option<(&str, Vec<&str>)> {
    let written = trim(written);
    let written = written.strip_suffix('?').unwrap_or(written);
    let (head, inner) = written.split_once('<').map_or((written, None), |(head, inner)| (head, Some(inner)));
    let name = bare_supertype_name(head);
    if !is_one_word(name) {
        return None;
    }
    let Some(inner) = inner else { return Some((name, Vec::new())) };
    let by = Split { brackets: "<>[]()", quotes: "", trim: true, tail: Tail::Keep, ..Split::default() };
    let args = split_top_level(inner.strip_suffix('>')?, by);
    args.iter().all(|arg| !arg.is_empty()).then_some((name, args))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{borrowed, class, classes, fields, function, functions, import, imports, with_run, with_tables, Given, BY_PATH, PATH_HOOKS};
    use crate::CallAt;
    use link_api::Hooks;

    fn asked<T>(files: &[(&str, &str)], ask: impl FnOnce(Cx) -> T) -> T {
        with_run(Given { files, ..Given::default() }, ask)
    }

    #[test]
    fn a_namesake_is_of_the_type_that_it_implements_or_states() {
        let cars = classes(&[
            class("Racer", [1, 9], &[], r#""kind":"interface""#),
            class("Coupe", [11, 19], &[], r#""implements":["Racer"]"#),
            class("Van", [21, 29], &[], r#""extends":"Carrier<Kit>""#),
            class("Truck", [31, 39], &[], r#""embeds":["Carrier"]"#),
        ]);
        asked(&[("cars.go", &cars)], |cx| {
            let of = |name: &str, leaf: &str| cx.namesake_is_of_type(cx.name(name), cx.name(leaf));
            assert_eq!([of("Coupe", "Racer"), of("Van", "Carrier"), of("Truck", "Carrier")], [true; 3]);
            assert_eq!([of("Van", "Racer"), of("Racer", "Racer"), of("Bus", "Racer")], [false; 3]);
        });
    }

    #[test]
    fn a_function_on_the_line_of_a_part_is_a_member_of_its_type() {
        let part = class("Club", [1, 9], &[function("play", [3, 5], "")], r#""extension":true"#);
        let holds = fields(&[&classes(&[part]), &functions(&[function("Cup.play", [3, 5], "")])]);
        asked(&[("club.go", &holds)], |cx| {
            let of = |name: &str, line| cx.member_part_of(cx.file_of("club.go"), SymbolDef::new(cx.name(name), line, 0));
            assert_eq!([of("Club.play", 3), of("Cup.play", 3), of("play", 3)], [Some(cx.name("Club")), None, None]);
        });
    }

    #[test]
    fn a_part_of_a_nested_type_is_found_by_its_whole_path() {
        let part = |line: u32, method: &str| class("Club.Squad", [line, line + 8], &[function(method, [line + 2, line + 4], "")], r#""extension":true"#);
        asked(&[("club.go", &classes(&[part(1, "play"), part(11, "warm")]))], |cx| {
            let of = |name: &str, line| cx.member_part_of(cx.file_of("club.go"), SymbolDef::new(cx.name(name), line, 0));
            assert_eq!([of("Club.Squad.play", 3), of("Club.Squad.warm", 13)], [Some(cx.name("Club.Squad")); 2]);
        });
    }

    #[test]
    fn a_type_is_the_projects_own_unless_it_is_an_interface_or_another_name() {
        let here = classes(&[class("Club", [1, 9], &[], ""), class("Racer", [11, 19], &[], r#""kind":"interface""#)]);
        let away =
            fields(&[&classes(&[class("Kit", [1, 9], &[], ""), class("Cup", [11, 19], &[], "")]), r#""typeAliases":[{"name":"League::Cup","type":"Trophy"}]"#]);
        asked(&[("a.go", &here), ("b.go", &away)], |cx| {
            let own = |name: &str| cx.declares_own_type(cx.file_of("a.go"), cx.name(name)).unwrap();
            assert_eq!(["Club", "Racer", "Cup", "None"].map(own), [true, false, false, false]);
            assert!(cx.is_alias_name(cx.name("Cup")));
            assert!(!cx.is_alias_name(cx.name("League::Cup")));
        });
    }

    #[test]
    fn a_scope_goes_to_the_class_around_it() {
        let nested = classes(&[class("Kit", [2, 5], &[], ""), class("Club", [1, 9], &[], ""), class("League::Cup", [11, 19], &[], "")]);
        asked(&[("a.go", &nested)], |cx| {
            let file = cx.file_of("a.go");
            let around = |scope: &str, of: &str| cx.run.texts.get(cx.scope_around(cx.name(scope), file, cx.name(of)));
            assert_eq!(around("League::Cup", "Club"), "", "the class stands in none");
            assert_eq!(around("League::Cup", "None"), "League", "no class has the name that is looked up");
            assert_eq!(around("League::Match", "Club"), "League");
        });
    }

    #[test]
    fn a_class_that_another_file_exports_on_is_found_through_the_import() {
        let named = |source: &str| imports(&[import(source, r#""specifiers":["Kit"]"#)]);
        let barrel = r#""exports":[{"name":"Kit","kind":"re-export","line":1,"source":"kit.ts"}]"#;
        let both = imports(&[import("all.ts", r#""specifiers":["Kit"]"#), import("other.ts", r#""specifiers":["Kit"]"#)]);
        let kit = classes(&[class("Kit", [1, 9], &[], "")]);
        let files = [
            ("a.ts", &*named("all.ts")),
            ("b.ts", &*both),
            ("all.ts", barrel),
            ("other.ts", r#""exports":[{"name":"Kit","kind":"re-export","line":1,"source":"away.ts"}]"#),
            ("away.ts", &*kit),
            ("kit.ts", &*kit),
        ];
        with_run(Given::of(&PATH_HOOKS, BY_PATH, &files), |cx| {
            let found = |path: &str| cx.reexported_type(cx.name("Kit"), cx.file_of(path)).map(|class| class.map(|class| cx.run.path(class.file)));
            assert_eq!(found("a.ts"), Ok(Some("kit.ts")));
            assert_eq!(found("b.ts"), Ok(None));
        });
    }

    #[test]
    fn a_method_written_for_an_interface_is_found_by_the_name_of_it() {
        let method = |line: u32, more: &str| function("rank", [line, line + 1], more);
        let methods =
            [method(2, r#""explicitInterface":"Ranked""#), method(4, r#""traitImpl":"Ranked<Kit>""#), method(6, r#""traitImpl":"Named""#), method(8, "")];
        asked(&[("a.go", &classes(&[class("Club", [1, 9], &methods, "")]))], |cx| {
            let class = TypeRef { name: cx.name("Club"), file: cx.file_of("a.go") };
            let found = cx.explicit_implementations(class, "Ranked<T>", cx.name("rank"));
            assert_eq!(found.iter().map(|own| (cx.run.texts.get(own.symbol), own.line)).collect::<Vec<_>>(), [("Club.rank", 2), ("Club.rank", 4)]);
            assert!(cx.explicit_implementations(class, "Ranked", cx.name("play")).is_empty());
        });
    }

    #[test]
    fn a_library_type_is_one_that_the_project_only_adds_to() {
        let part = |name: &str| class(name, [1, 9], &[], r#""extension":true"#);
        let (added, own) = (classes(&[part("Text"), part("Club")]), classes(&[class("Club", [1, 9], &[], "")]));
        asked(&[("a.go", &added), ("b.go", &own)], |cx| {
            let only = |name: &str, path: &str| cx.library_type_only_extended(TypeRef { name: cx.name(name), file: cx.file_of(path) });
            assert_eq!([only("Text", "a.go"), only("Club", "a.go"), only("Club", "b.go")], [true, false, false]);
        });
    }

    #[test]
    fn a_member_has_the_type_of_the_class_and_outside_of_one_that_of_the_file() {
        let holds = classes(&[class("Club", [1, 9], &[], "")]);
        let add = |run: &link_api::Run, tables: &mut crate::Tables| {
            let point = Point::of_type(run.texts.keep("Kit"), None, Text::EMPTY, Text::EMPTY);
            let id = tables.points.add(point);
            tables.injection_map.set((run.file("a.go").unwrap(), run.texts.keep("kit")), id);
        };
        with_tables(Given { files: &[("a.go", &holds)], ..Given::default() }, add, |cx| {
            let (file, kit) = (cx.file_of("a.go"), cx.name("kit"));
            let at = |consumer: Text| cx.own_member(file, consumer, kit, None).map(|point| cx.run.texts.get(point.type_name));
            cx.caches.calls.call_at.set(Some(CallAt { file, symbol: kit, line: 5, column: None }));
            assert_eq!((at(cx.name("Club")), at(cx.name("play")), at(Text::EMPTY)), (None, Some("Kit"), Some("Kit")));
            cx.caches.calls.call_at.set(None);
        });
    }

    #[test]
    fn what_a_class_descends_from_is_found_from_a_file() {
        let away = classes(&[class("Base", [1, 9], &[], ""), class("Club", [11, 19], &[], r#""extends":"Base""#)]);
        asked(&[("a.go", ""), ("b.go", &away)], |cx| {
            let (here, away) = (cx.file_of("a.go"), cx.file_of("b.go"));
            let chain: Vec<&str> = cx.scope_chain(cx.name("Club"), here).unwrap().iter().map(|class| cx.run.texts.get(class.name)).collect();
            assert_eq!(chain, ["Club", "Base"]);
            assert_eq!(cx.scope_chain(cx.name("None"), here), Ok(vec![]));
            let club = TypeRef { name: cx.name("Club"), file: away };
            assert_eq!(cx.parts_at(club).unwrap().len(), 1);
            assert!(cx.parts_at(TypeRef { file: here, ..club }).unwrap().is_empty());
            assert_eq!(cx.file_of_supertype("Base", away, cx.class_of(club), None), Ok(Some(away)));
            assert_eq!(cx.file_of_supertype("None", away, cx.class_of(club), None), Ok(None));
            assert_eq!(cx.constant_ref_at(cx.name("Base"), away, None), Ok(None));
            assert_eq!(cx.library_property_of(away, cx.name("Text"), cx.name("size")), Ok(None));
            assert!(cx.interface_at(away, cx.name("Club")).is_none());
        });
    }

    #[test]
    fn a_property_of_a_library_class_has_its_type_where_the_project_only_adds_to_the_class() {
        const RULE: Hooks = Hooks { library_property_type: Some(|class, property| (class == "Text" && property == "size").then_some("Size")), ..Hooks::NONE };
        let part = |line: u32| class("Text", [line, line + 8], &[], r#""extension":true"#);
        let read = |holds: &str| fields(&[r#""frontEnd":{"parser":"tree-sitter"}"#, holds]);
        let asked = |own: &str, name: &str| {
            let files = [("a.go", read(&classes(&[part(1)]))), ("b.go", read(own))];
            let given = Given { hooks: &RULE, loaded: r#""hasLoaded":{"libraryPropertyType":true}"#, files: &borrowed(&files), ..Given::default() };
            with_run(given, |cx| {
                let stated = cx.library_property_of(cx.file_of("a.go"), cx.name("Text"), cx.name(name)).unwrap();
                stated.map(|stated| cx.run.texts.get(stated).to_owned())
            })
        };
        assert_eq!(asked("", "size").as_deref(), Some("Size"));
        assert_eq!(asked(&classes(&[part(11)]), "size").as_deref(), Some("Size"), "both only add to it");
        assert_eq!(asked("", "color"), None);
        assert_eq!(asked(&classes(&[class("Text", [1, 9], &[], "")]), "size"), None, "the project has a class of its own");
    }

    #[test]
    fn a_generic_type_is_its_name_and_its_arguments() {
        let parsed = |written: &str| {
            with_run(Given::default(), |cx| {
                let of = |text: Text| cx.run.texts.get(text).to_owned();
                cx.parse_generic_type(written).map(|(name, args)| (of(name), args.into_iter().map(of).collect::<Vec<_>>()))
            })
        };
        let is = |name: &str, args: &[&str]| Some((name.to_owned(), args.iter().map(|arg| arg.to_string()).collect::<Vec<_>>()));
        assert_eq!(parsed(" league.Squad<Player, Map<Car, Kit>>? "), is("Squad", &["Player", "Map<Car, Kit>"]));
        assert_eq!(parsed("Club"), is("Club", &[]));
        assert_eq!([parsed("Squad<Player"), parsed("Squad<Player, >"), parsed("[Player]"), parsed("")], [None, None, None, None]);
    }
}
