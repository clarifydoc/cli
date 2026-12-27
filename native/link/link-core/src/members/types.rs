//! `memberTypes`: for each class its members and the class each of them is typed with.

use super::add::{Member, Origin, Typed};
use super::computed::add_computed;
use super::lookup::{type_files, Making};
use crate::classes::declaration::is_constructor;
use crate::languages::types_span_files;
use crate::lookup::pick::Keep;
use crate::markers::has_marker;
use crate::tables::{class_key, MemberTypes, MembersId, OwnNested, PointId, Points, TypeRef};
use crate::{Cx, Res};
use link_api::{NumberMap, NumberTable, Run, Text};
use link_shared::dir_with_slash;
use model::{ClassInfo, FileId, Id, ImportInfo, List, PropertyInfo, Str};

/// What `buildMemberTypes` makes: the points of the run, who holds them, and the members whose type is a class of their own
/// object, which `typeOwnNestedMembers` finds once every base is known.
#[derive(Default)]
pub struct Members {
    pub points: Points,
    pub types: MemberTypes,
    pub own_nested: Vec<OwnNested>,
}

/// The declarations of a type whose parts one folder holds, by the folder and the name (`partners`).
type Parts = NumberTable<(Text, Text), Vec<(FileId, Id<ClassInfo>)>>;

/// `buildMemberTypes`. It looks classes up in an index of its own (`classToFiles`, `declAt`) and not in the tables, which are
/// made later: see [`ClassIndex`](crate::context::ClassIndex).
// port: src/core/symbol-linker.ts#buildMemberTypes@e9ed9b498802
pub(crate) fn member_types(cx: Cx) -> Res<Members> {
    let (run, model) = (cx.run, cx.run.model());
    let making = Making::new(cx)?;
    let parts = parts_of(run);
    let mut made = Members::default();
    // The members of the last declaration of a pair, by the class around it.
    let mut pairs: NumberMap<(FileId, Text, u32), MembersId> = NumberMap::default();
    for file in making.files() {
        let at = file.file_path;
        let folder = types_span_files(run, file.language).then(|| run.texts.keep(dir_with_slash(run.path(at))));
        let mut named = cx.twins(at).classes_by_name(run).iter().copied().peekable();
        for (place, id) in (0..).zip(file.classes.ids()) {
            let is_named = named.next_if_eq(&place).is_some();
            let class = id.of(model);
            let mut typed = Typed { making: &making, file, class, name: run.class_name(class), members: NumberTable::default() };
            typed.add_own(&mut made)?;
            if let Some(folder) = folder {
                typed.add_of_parts(&mut made, parts.get((folder, typed.name)).map_or(&[], Vec::as_slice))?;
                typed.add_of_declaration(&mut made)?;
            }
            typed.add_inherited(&mut made, id)?;
            typed.keep(&mut made.types, id, is_named, &mut pairs, &made.points)?;
        }
    }
    add_computed(&making, &mut made)?;
    Ok(made)
}

fn parts_of(run: &Run) -> Parts {
    let mut parts = Parts::default();
    for file in type_files(run).filter(|file| types_span_files(run, file.language)) {
        let folder = run.texts.keep(dir_with_slash(run.path(file.file_path)));
        for class in file.classes.ids() {
            let key = (folder, run.class_name(class.of(run.model())));
            match parts.get_mut(key) {
                Some(known) => known.push((file.file_path, class)),
                None => parts.set(key, vec![(file.file_path, class)]),
            }
        }
    }
    parts
}

impl<'m> Typed<'_, '_, 'm> {
    /// What the parameters of the constructors and the class's own properties say.
    fn add_own(&mut self, made: &mut Members) -> Res<()> {
        let (run, model) = (self.making.run(), self.making.run().model());
        let from = Origin { declared_in: self.file.file_path, importer: self.file, declaring: None };
        for method in self.class.methods.of(model).iter().filter(|method| is_constructor(run, method, self.class)) {
            for param in method.params.of(model) {
                let written = param.r#type.map(|written| run.text(written));
                let (qualifier, type_path) = (param.qualifier(model), param.type_path(model));
                self.add(made, Member { name: param.name, written, qualifier, type_path, overwrites: true, from })?;
            }
        }
        for property in self.class.properties.of(model) {
            if !self.is_made_by_project(property) {
                self.add(made, Member { overwrites: true, type_path: property.type_path(model), ..self.member(property, from) })?;
            }
        }
        Ok(())
    }

    /// The member that the property of a part or of a base is, which gives way to one that is known.
    fn member(&self, property: &PropertyInfo, from: Origin<'m>) -> Member<'m> {
        let run = self.making.run();
        let written = property.r#type.map(|written| run.text(written));
        Member { name: property.name, written, qualifier: property.qualifier(run.model()), type_path: None, overwrites: false, from }
    }

    /// Whether a plugin gave the property its type by the convention of a library's factory (`Type.of(…)` makes a `Type`)
    /// although a class of the project has the name: its own `of` may make anything.
    fn is_made_by_project(&self, property: &PropertyInfo) -> bool {
        let run = self.making.run();
        let of_project = |written: Str| {
            let name = run.text(written).split(['<', '[']).next().and_then(|name| run.texts.find(name));
            written != Str::EMPTY && name.is_some_and(|name| !self.making.classes().files.of(name).is_empty())
        };
        has_marker(run, property, "factory") && property.r#type.is_some_and(of_project)
    }

    /// The properties of the other parts of the type in its folder: a struct of Go whose methods stand in files beside it, a
    /// partial class.
    fn add_of_parts(&mut self, made: &mut Members, parts: &[(FileId, Id<ClassInfo>)]) -> Res<()> {
        let (run, model) = (self.making.run(), self.making.run().model());
        for (at, part) in parts.iter().map(|(file, part)| (run.analysis(*file), part.of(model))) {
            let apart = part.file_local(model).is_some() || self.class.file_local(model).is_some();
            if std::ptr::eq(part, self.class) || at.language != self.file.language || apart {
                continue;
            }
            let from = Origin { declared_in: self.file.file_path, importer: at, declaring: Some(part) };
            for property in part.properties.of(model) {
                if !self.is_made_by_project(property) {
                    self.add(made, self.member(property, from))?;
                }
            }
        }
        Ok(())
    }

    /// The fields that the declaration of the class states, where this is a part that only extends it (bodies of C++ in a
    /// `.cc`, the class in its header): of the one declaration in the sub-project, or of the one closest to the part.
    fn add_of_declaration(&mut self, made: &mut Members) -> Res<()> {
        let (making, run, file) = (self.making, self.making.run(), self.file.file_path);
        if self.class.extension.is_none() {
            return Ok(());
        }
        let mut files = making.cx.declaration_candidates(making.classes().at, self.name, &making.files_named(self.name, file), Keep::Declared)?;
        files.retain(|other| *other != file && run.analysis(*other).project_id == self.file.project_id);
        let found = if files.len() > 1 { making.closest(self.name, &files, file)? } else { files.first().copied() };
        let Some(at) = found else { return Ok(()) };
        let Some(declaration) = making.declared(at, self.name).map(|class| class.of(run.model())) else { return Ok(()) };
        let from = Origin { declared_in: at, importer: run.analysis(at), declaring: Some(declaration) };
        for property in declaration.properties.of(run.model()) {
            self.add(made, self.member(property, from))?;
        }
        Ok(())
    }

    /// The properties of the bases, each located from the class that names it.
    fn add_inherited(&mut self, made: &mut Members, id: Id<ClassInfo>) -> Res<()> {
        let (making, run, model) = (self.making, self.making.run(), self.making.run().model());
        let file = self.file.file_path;
        let mut seen = vec![TypeRef { name: self.name, file }];
        let mut next = making.base_of(id, file)?;
        while let Some(at) = next.filter(|at| !seen.contains(at)) {
            let extended = making.extended_below(at.file, at.name);
            let id = extended.or_else(|| making.declared(at.file, at.name)).expect("the file of a base declares it");
            let base = id.of(model);
            let importer = run.analysis(at.file);
            // Of a type that its own file extends, what the parts there declare too.
            let is_part = |class: &ClassInfo| std::ptr::eq(class, base) || (class.extension.is_some() && run.class_name(class) == at.name);
            let parts = importer.classes.of(model).iter().filter(|class| extended.is_some() && is_part(class));
            let own = std::iter::once(base).filter(|_| extended.is_none());
            for property in parts.chain(own).flat_map(|class| class.properties.of(model)) {
                // What the class hands its base is written in its own file, what the base says of itself in the file of that.
                let handed = if seen.len() == 1 { making.cx.handed_type(self.class, base, property.name.into()) } else { None };
                let declared_in = file;
                let member = match handed {
                    Some(handed) => {
                        let from = Origin { declared_in, importer: self.file, declaring: Some(self.class) };
                        Member { written: Some(handed), ..self.member(property, from) }
                    }
                    None => {
                        let from = Origin { declared_in, importer, declaring: Some(base) };
                        Member { type_path: property.type_path(model), ..self.member(property, from) }
                    }
                };
                self.add(made, member)?;
            }
            seen.push(at);
            next = making.base_of(id, at.file)?;
        }
        Ok(())
    }

    /// Puts the members in under the keys that the class answers by. A part that extends a class of its file states no base
    /// and never takes the place of the declaration, whose list has what the parts declare.
    fn keep(
        self,
        types: &mut MemberTypes,
        id: Id<ClassInfo>,
        is_named: bool,
        pairs: &mut NumberMap<(FileId, Text, u32), MembersId>,
        points: &Points,
    ) -> Res<()> {
        let Typed { making, file, class, name, mut members } = self;
        let (cx, run, at) = (making.cx, making.run(), file.file_path);
        let twins = cx.twins(at);
        let mut pair = None;
        // A class and its companion object are one type: what the earlier declaration in the same class has stays, and a name
        // that the two declare otherwise says nothing. Under its own key each has its own members, for a bare name in its body.
        if run.states(file.language, |stated| stated.companion_pairs) && twins.has(name) {
            let around = (at, name, enclosing_class_line(cx, file.classes, id)?);
            let own = types.add(copy(&members));
            types.set(at, class_key(run, class), own);
            let prior = pairs.get(&around).copied();
            for (member, point) in prior.map_or(&[][..], |prior| types.at(prior).rows()) {
                let said = |point: PointId| (points.of(point).type_name, points.of(point).type_file);
                match members.get(*member) {
                    None => members.set(*member, *point),
                    Some(own) if said(*own) != said(*point) => members.delete_from(0, |own| own == *member),
                    Some(_) => {}
                }
            }
            if prior.is_some() && members.is_empty() {
                types.delete(at, name);
            }
            pair = Some(around);
        }
        let is_empty = members.is_empty();
        let held = cx.is_held_twin(at, id, class.line)?;
        let answers = is_named && !is_empty && !(class.extension.is_some() && making.extended_below(at, name).is_some());
        if pair.is_none() && !held && !answers {
            return Ok(());
        }
        let members = types.add(members);
        if let Some(around) = pair {
            pairs.insert(around, members);
        }
        if held {
            types.set(at, class_key(run, class), members);
        }
        if answers {
            types.set(at, name, members);
        }
        Ok(())
    }
}

fn copy(members: &NumberTable<Text, PointId>) -> NumberTable<Text, PointId> {
    let mut copy = NumberTable::default();
    for (name, point) in members.rows() {
        copy.set(*name, *point);
    }
    copy
}

/// The line of the innermost of the classes whose lines hold this one, 0 for none. One on the very same lines holds none.
// port: src/core/symbol-linker.ts#enclosingClassLine@ef32e60d7677
pub(crate) fn enclosing_class_line(cx: Cx, classes: List<ClassInfo>, class: Id<ClassInfo>) -> Res<u32> {
    let model = cx.run.model();
    let class = class.of(model);
    let holds = |outer: &&ClassInfo| {
        let around = outer.line <= class.line && class.end_line <= outer.end_line;
        around && (outer.line < class.line || class.end_line < outer.end_line) && outer.synthetic(model).is_none()
    };
    // Of two as long it is the first one.
    let innermost = classes.of(model).iter().filter(holds).min_by_key(|outer| i64::from(outer.end_line) - i64::from(outer.line));
    Ok(innermost.map_or(0, |outer| outer.line))
}

impl Cx<'_, '_> {
    /// Whether the import binds `local` in an attempt that may fail, so that another import of the name is only its fallback.
    // port: src/core/symbol-linker.ts#guardsName@925b2b70d7f0
    pub(crate) fn guards_name(self, import: &ImportInfo, local: Text) -> bool {
        let model = self.run.model();
        let guarded = import.load_safe(model).is_some() && import.scope(model).is_none() && !import.is_type;
        guarded && self.run.specifiers(import).has(local) && self.own_value(import.aliases(model), local).is_none()
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::{enclosing_class_line, member_types};
    use crate::tests::{class, fields, function, list, with_run, Given};
    use crate::Cx;

    /// Each key of the table with its members: the name, the type and the key it is injected by.
    pub(in crate::members) fn rows(cx: Cx) -> Vec<String> {
        let made = member_types(cx).unwrap();
        let text = |name| cx.run.texts.get(name);
        let member = |name, point: &crate::tables::Point| {
            let key = point.qualifier.map_or(String::new(), |key| format!("#{}", text(key)));
            let at = point.type_file.map_or(String::new(), |file| format!("@{}", cx.run.path(file)));
            format!("{}:{}{at}{key}", text(name), text(point.type_name))
        };
        let of = |((file, class), members): ((_, _), &link_api::NumberTable<_, _>)| {
            let members: Vec<String> = members.rows().iter().map(|(name, point)| member(*name, made.points.of(*point))).collect();
            format!("{} {}: {}", cx.run.path(file), text(class), members.join(" "))
        };
        made.types.rows().map(of).collect()
    }

    /// A property that is injected by the key alone, or that is computed.
    fn property(name: &str, more: &str) -> String {
        format!(r#"{{"name":"{name}","type":null,"visibility":null,"isStatic":false,"isReadonly":false,{more}}}"#)
    }

    fn keyed(rows: &[(&str, &str)]) -> String {
        list("properties", &rows.iter().map(|(name, key)| property(name, &format!(r#""qualifier":"{key}""#))).collect::<Vec<_>>())
    }

    #[test]
    fn a_property_takes_the_place_of_a_parameter_and_gives_way_to_nothing() {
        let params = r#""isConstructor":true,"params":[{"name":"kit","type":null,"defaultValue":null,"qualifier":"param"},{"name":"boot","type":null,"defaultValue":null,"qualifier":"param"}]"#;
        let club = class("Club", [1, 9], &[function("Club", [2, 3], params), function("play", [4, 5], params)], &keyed(&[("Kit", "own"), ("none", "")]));
        let files = [("club.go", &*list("classes", &[club, class("Bare", [11, 12], &[], "")]))];
        with_run(Given { files: &files, ..Given::default() }, |cx| assert_eq!(rows(cx), ["club.go Club: kit:#param boot:#param Kit:#own"]));
        with_run(Given { stated: r#""caseInsensitiveNames":true"#, files: &files, ..Given::default() }, |cx| {
            assert_eq!(rows(cx), ["club.go Club: kit:#own boot:#param"]);
        });
    }

    #[test]
    fn the_parts_of_a_type_in_one_folder_share_their_members() {
        let kit = |more: &str, own: &str| list("classes", &[class("Kit", [1, 9], &[], &fields(&[more, &keyed(&[(own, own), ("both", own)])]))]);
        let local = r#""fileLocal":true"#;
        let files = [("club/a.go", &*kit("", "a")), ("club/b.go", &*kit("", "b")), ("club/c.go", &*kit(local, "c")), ("away/d.go", &*kit("", "d"))];
        with_run(Given { stated: r#""typesSpanFiles":true"#, files: &files, ..Given::default() }, |cx| {
            assert_eq!(
                rows(cx),
                ["club/a.go Kit: a:#a both:#a b:#b", "club/b.go Kit: b:#b both:#b a:#a", "club/c.go Kit: c:#c both:#c", "away/d.go Kit: d:#d both:#d"]
            );
        });
        with_run(Given { files: &files[..2], ..Given::default() }, |cx| {
            assert_eq!(rows(cx), ["club/a.go Kit: a:#a both:#a", "club/b.go Kit: b:#b both:#b"]);
        });
        // A file that keeps its names to itself has no part in it.
        let own = files.map(|(path, holds)| (path, if path == "club/b.go" { fields(&[r#""localDefinitions":true"#, holds]) } else { holds.to_string() }));
        let own = own.each_ref().map(|(path, holds)| (*path, &**holds));
        with_run(Given { stated: r#""typesSpanFiles":true"#, files: &own[..2], ..Given::default() }, |cx| {
            assert_eq!(rows(cx), ["club/a.go Kit: a:#a both:#a"]);
        });
    }

    #[test]
    fn a_class_and_its_companion_are_one_type_and_each_has_its_own() {
        let kit = |lines, own: &str| class("Kit", lines, &[], &keyed(&[(own, own), ("both", own)]));
        let classes = [kit([1, 3], "a"), kit([4, 6], "b"), class("Club", [7, 12], &[], ""), kit([8, 9], "c")];
        let files = [("club.go", &*list("classes", &classes))];
        with_run(Given { stated: r#""companionPairs":true"#, files: &files, ..Given::default() }, |cx| {
            // No type is said for either `both`, so the two do not differ and the later one stays.
            assert_eq!(rows(cx), ["club.go Kit@L1: a:#a both:#a", "club.go Kit: c:#c both:#c", "club.go Kit@L4: b:#b both:#b", "club.go Kit@L8: c:#c both:#c"]);
        });
        with_run(Given { stated: r#""companionPairs":true"#, files: &[("club.go", &list("classes", &classes[..2]))], ..Given::default() }, |cx| {
            assert_eq!(rows(cx)[1], "club.go Kit: b:#b both:#b a:#a");
        });
    }

    #[test]
    fn a_part_that_extends_a_class_of_its_file_does_not_take_its_place() {
        let part = |line, own| class("Kit", [line, line], &[], &fields(&[r#""extension":true"#, &keyed(&[(own, own)])]));
        let kit = class("Kit", [1, 3], &[], &keyed(&[("a", "a")]));
        with_run(Given { files: &[("club.go", &list("classes", &[kit.clone(), part(4, "b")]))], ..Given::default() }, |cx| {
            assert_eq!(rows(cx), ["club.go Kit: a:#a"]);
        });
        with_run(Given { files: &[("club.go", &list("classes", &[part(4, "b"), kit]))], ..Given::default() }, |cx| {
            assert_eq!(rows(cx), ["club.go Kit: a:#a"]);
        });
    }

    #[test]
    fn a_computed_member_has_the_type_its_chain_ends_in() {
        let from =
            |rows: &[(&str, &str)]| list("properties", &rows.iter().map(|(name, from)| property(name, &format!(r#""from":"{from}""#))).collect::<Vec<_>>());
        // Each round finds the ones that only another one leads to, and three rounds are made.
        let chains = [
            ("four", "self.three"),
            ("three", "self.two"),
            ("two", "self.one"),
            ("one", "self.own"),
            ("own", "self"),
            ("none", "self.car"),
            ("param", "kit.own"),
            ("made", "make().own"),
            ("bare", "kit"),
        ];
        with_run(Given { files: &[("club.go", &list("classes", &[class("Club", [1, 9], &[], &from(&chains))]))], ..Given::default() }, |cx| {
            assert_eq!(rows(cx), ["club.go Club: own:Club@club.go one:Club@club.go two:Club@club.go"]);
        });
    }

    #[test]
    fn the_innermost_class_around_another_gives_its_line() {
        let made_up = class("Hall", [3, 7], &[], r#""synthetic":true"#);
        let classes = [
            class("Club", [1, 20], &[], ""),
            class("Team", [2, 9], &[], ""),
            made_up,
            class("Kit", [4, 5], &[], ""),
            class("Shirt", [4, 5], &[], ""),
            class("Cup", [30, 31], &[], ""),
        ];
        with_run(Given { files: &[("club.go", &list("classes", &classes))], ..Given::default() }, |cx| {
            let classes = cx.run.files()[0].classes;
            let lines: Vec<u32> = classes.ids().map(|class| enclosing_class_line(cx, classes, class).unwrap()).collect();
            assert_eq!(lines, [0, 1, 2, 2, 2, 0]);
        });
    }

    #[test]
    fn an_import_in_an_attempt_guards_the_name_it_lists() {
        let imports = r#""imports":[{"source":"kit","specifiers":["Boot"],"loadSafe":true},{"source":"spare","specifiers":["Boot"]},
            {"source":"kit","specifiers":["Boot"],"loadSafe":true,"isType":true},{"source":"spare","specifiers":["Boot"],"loadSafe":true,"aliases":{"Boot":"Kit"}}]"#;
        with_run(Given { files: &[("club.go", imports)], ..Given::default() }, |cx| {
            let guards = |name: &str| -> Vec<bool> {
                let imports = cx.run.files()[0].imports.of(cx.run.model());
                imports.iter().map(|import| cx.guards_name(import, cx.name(name))).collect()
            };
            assert_eq!(guards("Boot"), [true, false, false, false]);
            assert_eq!(guards("Kit"), [false; 4]);
        });
    }
}
