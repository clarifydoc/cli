//! A construction through a namespace (`league::Ground(3)`, which no `new` marks): the class of that namespace and the
//! constructor that takes the arguments.

use crate::basics::links::receiver_namespace;
use crate::basics::names::outward_names;
use crate::calls::NamespaceCall;
use crate::catalogs::class_catalog::own_constructor;
use crate::classes::{Hit, MemberSide};
use crate::members::owner_path::in_library_namespace;
use crate::rules::around::accepts_count;
use crate::type_files::namespaced::NamespaceScope;
use crate::{Cx, Res, Site, Told, TypeRef};
use link_api::{NumberMap, Text};
use model::{CallInfo, ClassInfo, FileId, FunctionInfo, Language, Num};

/// The using-declarations that bring a name into a namespace, by the language and the name with its namespace: what each
/// takes in, and the namespace that it stands in.
pub(super) type Reexports = NumberMap<(Language, Text), Vec<(Text, Text)>>;

impl<'r, 'm> Cx<'r, 'm> {
    /// The constructor or the class that a call builds through the namespace that it writes: a class is there and is no
    /// library's. One that a using-declaration brings in (`using pitch::Ground;` in `namespace league`) is the one it names.
    /// `None` too where the constructor cannot take the arguments: what the bare name says decides then.
    // port: src/core/symbol-linker.ts#constructionThroughNamespace@fb2b1560ddef
    pub(crate) fn construction_through_namespace(self, site: Site<'m>, leaf: Text) -> Res<Option<Hit>> {
        let (run, texts, Site { file, symbol, .. }) = (self.run, &self.run.texts, site);
        let (language, name) = (run.language_of(file), texts.get(leaf));
        let receiver = site.receiver_type.map(|receiver| texts.get(receiver));
        let Some(path) = receiver_namespace(texts.get(site.name), receiver, name) else { return Ok(None) };
        let around = self.caller_namespace(file, symbol)?;
        let (count, approximate) = (site.call.arg_count.map(Num::get), site.call.arg_count_approximate.is_some());
        let aliased = match self.aliased_qualifier(file, NamespaceCall { line: site.line, arg_count: count, approximate }, texts.keep(path), around)? {
            Told::Nothing => return Ok(None),
            Told::Is((aliased, _)) => Some(texts.get(aliased)),
            Told::Unsaid => None,
        };
        let namespace = aliased.unwrap_or(path);
        if in_library_namespace(run, language, namespace) {
            return Ok(None);
        }
        let written = [namespace, "::", name].concat();
        let class = match self.namespaced_type_ref(&written, file, Some(&|| self.namespace_scope(file, symbol)))? {
            Told::Is(class) => Some(class),
            _ if aliased.is_some() => self.reexported_class(file, &[written])?,
            _ => self.reexported_class(file, &outward_names(around.map(|around| texts.get(around)), &written))?,
        };
        let Some((class, info)) = class.and_then(|class| Some((class, self.class_info(class)?))) else { return Ok(None) };
        let defined = self.find_method_in_class(class.name, class.file, leaf, Some(file), MemberSide::Instance, false)?;
        let own = || {
            let own = own_constructor(run, info, run.language_of(class.file), true)?;
            Some(Hit { file: class.file, symbol: self.dotted(class.name, own.name.into()), line: own.line })
        };
        match defined.or_else(own) {
            Some(found) => self.fitting_constructor(class, leaf, found, site.call),
            None => Ok(Some(Hit { file: class.file, symbol: class.name, line: info.line })),
        }
    }

    /// The class that the first of the paths stands for by a using-declaration in its namespace. The path that the declaration
    /// writes is read from that namespace outwards, a rooted one as it is. `None` where the declarations of a name disagree.
    // port: src/core/symbol-linker.ts#reexportedClass@4b67710f9ed3
    fn reexported_class(self, file: FileId, paths: &[String]) -> Res<Option<TypeRef>> {
        let (run, language) = (self.run, self.run.language_of(file));
        let index = self.reexports();
        let named = paths.iter().find_map(|path| index.get(&(language, self.namespace_key(language, path))));
        let mut found: Option<TypeRef> = None;
        for (source, namespace) in named.into_iter().flatten() {
            let source = run.texts.get(*source);
            let from_root = source.strip_prefix("::");
            let around = from_root.is_none().then(|| run.texts.get(*namespace));
            let chain = std::iter::successors(around, |around| around.rsplit_once("::").map(|(outer, _)| outer));
            let scope = NamespaceScope { chain: chain.map(|around| run.texts.keep(around)).collect(), usings: [].into() };
            let Told::Is(class) = self.namespaced_type_ref(from_root.unwrap_or(source), file, Some(&|| Ok(scope.clone())))? else { continue };
            if found.is_some_and(|found| found != class) {
                return Ok(None);
            }
            found = Some(class);
        }
        Ok(found)
    }

    // port: src/core/symbol-linker.ts#reexportIndex@ff988e3b0eea
    fn reexports(self) -> &'r Reexports {
        self.caches.rules.classes.reexports.get_or_init(|| {
            let (run, model) = (self.run, self.run.model());
            let mut index = Reexports::default();
            for file in run.files() {
                for import in file.imports.of(model) {
                    let Some(namespace) = import.declared_in(model).map(Text::from).and_then(Text::said) else { continue };
                    let mut names = run.specifiers(import).iter();
                    let (Some(leaf), None) = (names.next(), names.next()) else { continue };
                    let path = [run.texts.get(namespace), "::", run.texts.get(leaf)].concat();
                    index.entry((file.language, self.namespace_key(file.language, &path))).or_default().push((import.source.into(), namespace));
                }
            }
            index
        })
    }

    /// The constructor that takes as many arguments as the call passes: the one that is found, or else the first that does, in
    /// the file of the class or in a part that defines its members and includes that file. Where the number is not known, or is
    /// near enough and none takes it, it is the class if that has several, for nothing tells which.
    // port: src/core/symbol-linker.ts#fittingConstructor@c8653cbd1997
    fn fitting_constructor(self, class: TypeRef, leaf: Text, found: Hit, call: &CallInfo) -> Res<Option<Hit>> {
        let (run, model) = (self.run, self.run.model());
        let info = self.class_info(class);
        let namespace = info.and_then(|info| run.class_namespace(info));
        let mut overloads: Vec<(Hit, &FunctionInfo)> = Vec::new();
        for file in self.tables.class_files.of(class.name).iter().copied() {
            if file != class.file && file != found.file && !self.include_closure(file)?.contains(class.file) {
                continue;
            }
            let member = self.dotted(class.name, leaf);
            let symbol = self.symbol_in(file, member)?.map_or(member, |def| def.name);
            let is_part = |part: &&ClassInfo| {
                run.class_name(part) == class.name && (file == class.file || part.extension.is_some() && run.class_namespace(part) == namespace)
            };
            for part in run.analysis(file).classes.of(model).iter().filter(is_part) {
                let named = part.methods.of(model).iter().filter(|method| Text::from(method.name) == leaf);
                overloads.extend(named.map(|method| (Hit { file, symbol, line: method.line }, method)));
            }
        }
        let unsaid = info.filter(|_| overloads.len() > 1).map_or(found, |info| Hit { file: class.file, symbol: class.name, line: info.line });
        let copies = || {
            run.loaded_facts_for(run.language_of(class.file)).and_then(|facts| facts.calls).is_some_and(|calls| calls.of(model).implicit_copies == Some(true))
        };
        let Some(count) = call.arg_count.map(Num::get).filter(|_| !(self.may_pass_own_class(call) && copies())) else { return Ok(Some(unsaid)) };
        let is_found = |hit: Hit| hit.file == found.file && hit.line == found.line;
        if !overloads.iter().any(|(hit, _)| is_found(*hit)) {
            return Ok(Some(found));
        }
        let mut fits = overloads.iter().filter(|(_, method)| accepts_count(model, method, count)).map(|(hit, _)| *hit).peekable();
        let first = fits.peek().copied();
        if fits.any(is_found) {
            return Ok(Some(found));
        }
        Ok(first.or_else(|| call.arg_count_approximate.map(|_| unsaid)))
    }

    /// Whether the one value that the call passes may be of the class that it builds: its text does not tell the type.
    // port: src/core/symbol-linker.ts#mayPassOwnClass@361837f60a96
    fn may_pass_own_class(self, call: &CallInfo) -> bool {
        let model = self.run.model();
        let first = || call.arg_kinds(model).and_then(|kinds| kinds.of(model).first());
        call.arg_count_approximate.is_some() && call.arg_count.map(Num::get) == Some(1) && first().is_some_and(|kind| self.run.text(*kind) == "?")
    }
}

#[cfg(test)]
mod tests {

    use crate::tests::{call, class, classes, fields, function, import, importing, imports, list, with_run, Given, PATH_HOOKS};

    /// What the call on line 5 of `a.cpp` builds: the file, the symbol and the line, or `none`.
    fn built(name: &str, more: &str, loaded: &str, here: &str, others: &[(&str, String)]) -> String {
        let play = fields(&[&list("functions", &[function("play", [1, 9], &list("calls", &[call(name, 5, more)]))]), here]);
        let files: Vec<(&str, &str)> = [("a.cpp", play.as_str())].into_iter().chain(others.iter().map(|(path, holds)| (*path, holds.as_str()))).collect();
        let stated = r#""libraryNamespaces":["std"],"has":{"importedFile":true}"#;
        with_run(Given { language: "cpp", hooks: &PATH_HOOKS, stated, loaded, files: &files, ..Given::default() }, |cx| {
            let site = cx.site("a.cpp", "play", 5);
            let leaf = cx.name(name.rsplit('.').next().unwrap());
            let hit = cx.construction_through_namespace(site, leaf).unwrap();
            hit.map_or("none".to_string(), |hit| format!("{} {}:{}", cx.run.path(hit.file), cx.run.texts.get(hit.symbol), hit.line))
        })
    }

    fn ground(namespace: &str, line: u32, takes: &[usize]) -> String {
        let constructor = |(at, count): (usize, &usize)| {
            let params: Vec<String> = (0..*count).map(|param| format!(r#"{{"name":"p{param}","type":null,"defaultValue":null}}"#)).collect();
            function("Ground", [line + 1 + at as u32; 2], &list("params", &params))
        };
        let methods: Vec<String> = takes.iter().enumerate().map(constructor).collect();
        class("Ground", [line, line + 9], &methods, &format!(r#""namespace":"{namespace}""#))
    }

    fn counted(count: u32, more: &str) -> String {
        format!(r#""receiverType":"league","argCount":{count}{more}"#)
    }

    #[test]
    fn the_class_of_the_namespace_that_is_written_is_built() {
        let grounds = [("a.h", classes(&[ground("league", 10, &[0])])), ("b.h", classes(&[ground("cup", 30, &[])]))];
        let of = |name: &str, namespace: &str| built(name, &format!(r#""receiverType":"{namespace}""#), "", "", &grounds);
        assert_eq!(of("league.Ground", "league"), "a.h Ground.Ground:11");
        assert_eq!(of("cup.Ground", "::cup"), "b.h Ground:30", "it has no constructor");
        assert_eq!([of("away.Ground", "away"), of("league.Kit", "league"), of("std.Ground", "std")], ["none"; 3]);
        assert_eq!(of("pitch.Ground", "league"), "none", "the receiver is another value");
    }

    #[test]
    fn a_using_declaration_brings_a_class_into_its_namespace() {
        let using = |source: &str| import(source, r#""specifiers":["Ground"],"declaredIn":"league::home""#);
        let ground = |namespace: &str| (["pitch.h", "turf.h"][usize::from(namespace == "turf")], classes(&[ground(namespace, 10, &[])]));
        let of = |sources: &[&str]| {
            let holds = imports(&sources.iter().map(|source| using(source)).collect::<Vec<_>>());
            built("home.Ground", r#""receiverType":"league::home""#, "", "", &[ground("pitch"), ground("turf"), ("using.h", holds)])
        };
        assert_eq!(of(&["pitch::Ground"]), "pitch.h Ground:10");
        assert_eq!(of(&["::turf::Ground", "turf::Ground"]), "turf.h Ground:10", "both name one class");
        assert_eq!(of(&["pitch::Ground", "turf::Ground"]), "none", "they disagree");
        assert_eq!(of(&["sand::Ground"]), "none", "no class is there");
        let holds = imports(&[
            import("pitch::Ground", r#""specifiers":["Ground","Kit"],"declaredIn":"league::home""#),
            import("pitch::Ground", r#""specifiers":["Ground"]"#),
        ]);
        let of_others = built("home.Ground", r#""receiverType":"league::home""#, "", "", &[ground("pitch"), ground("turf"), ("using.h", holds)]);
        assert_eq!(of_others, "none", "neither brings the one name into the namespace");
    }

    #[test]
    fn the_constructor_takes_what_the_call_passes() {
        let of = |takes: &[usize], more: &str, loaded: &str| built("league.Ground", more, loaded, "", &[("a.h", classes(&[ground("league", 10, takes)]))]);
        assert_eq!(of(&[0, 2], &counted(0, ""), ""), "a.h Ground.Ground:11");
        assert_eq!(of(&[0, 2], &counted(2, ""), ""), "a.h Ground.Ground:12");
        assert_eq!(of(&[0, 2], &counted(3, ""), ""), "none");
        assert_eq!(of(&[0, 2], &counted(3, r#","argCountApproximate":true"#), ""), "a.h Ground:10", "nothing tells which");
        assert_eq!(of(&[0], &counted(3, r#","argCountApproximate":true"#), ""), "a.h Ground.Ground:11");
        assert_eq!(of(&[0, 2], r#""receiverType":"league""#, ""), "a.h Ground:10", "the number is not known");
        assert_eq!(of(&[0], r#""receiverType":"league""#, ""), "a.h Ground.Ground:11");
    }

    #[test]
    fn a_value_of_an_unknown_type_may_be_a_copy() {
        let one = |more: &str| counted(1, more);
        let copies = r#""calls":{"has":{},"implicitCopies":true}"#;
        let of = |more: &str, loaded: &str| built("league.Ground", more, loaded, "", &[("a.h", classes(&[ground("league", 10, &[1, 2])]))]);
        let unread = one(r#","argCountApproximate":true,"argKinds":["?"]"#);
        assert_eq!(of(&unread, copies), "a.h Ground:10");
        assert_eq!(of(&unread, ""), "a.h Ground.Ground:11", "the language copies nothing by itself");
        assert_eq!(of(&one(r#","argCountApproximate":true,"argKinds":["string"]"#), copies), "a.h Ground.Ground:11");
        assert_eq!(of(&one(r#","argKinds":["?"]"#), copies), "a.h Ground.Ground:11", "it is counted");
    }

    #[test]
    fn a_part_that_includes_the_class_can_define_the_constructor() {
        let part = |more: &str| fields(&[&classes(&[ground("league", 20, &[2]).replacen('{', r#"{"extension":true,"#, 1)]), more]);
        let of = |more: &str| built("league.Ground", &counted(2, ""), "", "", &[("a.h", classes(&[ground("league", 10, &[0])])), ("part.cpp", part(more))]);
        assert_eq!(of(""), "none", "it does not include the class");
        assert_eq!(of(&importing(&["a.h"])), "part.cpp Ground.Ground:21");
    }
}
