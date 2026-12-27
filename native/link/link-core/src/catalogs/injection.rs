//! What a container fills a place with.

use super::append;
use crate::classes::declaration::declared_supertypes;
use crate::languages::same_type_space;
use crate::tables::{bare_supertype_name, IndexedBinding, InjectionMap};
use crate::{Cx, Res};
use link_api::{NumberTable, Run, Text};
use link_shared::{dir_of, in_fixture_folder};
use model::{ClassInfo, ClassInfoKind, FileAnalysis};

/// The points of the member types, under the file and the name of the member, alone and behind `this`. Of two classes of a
/// file that have a member of the name the later one holds.
// port: src/core/symbol-linker.ts#buildInjectionMap@54b033bfc642
pub(crate) fn injection_map(cx: Cx) -> Res<InjectionMap> {
    let run = cx.run;
    let mut found = InjectionMap::default();
    for file in run.files() {
        for class in file.classes.of(run.model()) {
            let Some(members) = cx.tables.member_types.of(file.file_path, run.class_name(class)) else { continue };
            for (name, point) in members.rows() {
                found.set((file.file_path, *name), *point);
                found.set((file.file_path, run.texts.keep(&format!("this.{}", run.texts.get(*name)))), *point);
            }
        }
    }
    Ok(found)
}

/// The bindings of the containers under the type each answers. One for all interfaces of a class stands under each of them.
// port: src/core/symbol-linker.ts#buildBindingIndex@2ab3c3e592fc
pub(crate) fn bindings(cx: Cx) -> Res<NumberTable<Text, Vec<IndexedBinding>>> {
    let (run, model) = (cx.run, cx.run.model());
    let mut found = NumberTable::default();
    let mut declarations = None;
    for file in run.files() {
        let bound = file.di_bindings(model).unwrap_or_default();
        if bound.is_empty() {
            continue;
        }
        let path = run.path(file.file_path);
        let is_test = cx.is_test_file(file.file_path)? || in_fixture_folder(path, Some(file.language), run);
        for id in bound.ids() {
            let (binding, indexed) = (id.of(model), IndexedBinding { binding: id, file: file.file_path, is_test });
            if binding.all_interfaces == Some(true) {
                let declarations: &Declarations = declarations.get_or_insert_with(|| class_declarations(run));
                let mut asked = Interfaces { run, from: file, declarations, abstract_bases: binding.abstract_bases == Some(true), seen: Vec::new() };
                for interface in asked.of(binding.implementation.into()) {
                    append(&mut found, interface, indexed);
                }
            } else {
                append(&mut found, binding.service.into(), indexed);
            }
        }
    }
    Ok(found)
}

type Declarations<'m> = NumberTable<Text, Vec<(&'m FileAnalysis, &'m ClassInfo)>>;

// port: src/core/symbol-linker.ts#indexClassDecls@d17ead4702c5
fn class_declarations<'m>(run: &Run<'m>) -> Declarations<'m> {
    let mut found = Declarations::default();
    for file in run.files() {
        for class in file.classes.of(run.model()) {
            append(&mut found, run.class_name(class), (file, class));
        }
    }
    found
}

/// The question which interfaces a class has, as the file that binds it sees them.
struct Interfaces<'a, 'r, 'm> {
    run: &'r Run<'m>,
    from: &'m FileAnalysis,
    declarations: &'a Declarations<'m>,
    /// An abstract base is an interface too.
    abstract_bases: bool,
    /// The names that were asked.
    seen: Vec<Text>,
}

/// So many names are asked before no further base is (`MAX_BASE_DEPTH * 4`).
const MOST_NAMES: usize = 32;

impl<'m> Interfaces<'_, '_, 'm> {
    /// The interfaces of the project that the class declares, and those that its bases of the project and its interfaces do:
    /// a container knows a class by all of them. The class is the one of the binding's sub-project, else the one of its type
    /// space, with every part that it has in one folder. A name that several folders declare has none, and a supertype from
    /// outside the project is none.
    // port: src/core/symbol-linker.ts#declaredInterfaces@11e16c7dc91f
    fn of(&mut self, class: Text) -> Vec<Text> {
        let run = self.run;
        self.seen.push(class);
        let declared: Vec<_> = self.in_space(class).collect();
        let own: Vec<_> = declared.iter().filter(|(file, _)| file.project_id == self.from.project_id).copied().collect();
        let parts = if own.is_empty() { declared } else { own };
        let folder = |(file, _): &(&FileAnalysis, &ClassInfo)| dir_of(run.path(file.file_path));
        let mut found: Vec<Text> = Vec::new();
        if parts.iter().any(|part| folder(part) != folder(&parts[0])) {
            return found;
        }
        for (file, part) in parts {
            for written in declared_supertypes(run, part, file) {
                let base = run.texts.keep(bare_supertype_name(run.texts.get(written)));
                if self.seen.contains(&base) {
                    continue;
                }
                let is_interface =
                    |class: &ClassInfo| class.kind == Some(ClassInfoKind::Interface) || self.abstract_bases && class.r#abstract(run.model()).is_some();
                let itself = self.in_space(base).any(|(_, class)| is_interface(class)).then_some(base);
                let inherited = if self.seen.len() < MOST_NAMES { self.of(base) } else { Vec::new() };
                for interface in itself.into_iter().chain(inherited) {
                    if !found.contains(&interface) {
                        found.push(interface);
                    }
                }
            }
        }
        found
    }

    /// The declarations of the name that code of the binding's file can mean.
    fn in_space(&self, name: Text) -> impl Iterator<Item = (&'m FileAnalysis, &'m ClassInfo)> + use<'_, 'm> {
        let (run, from) = (self.run, self.from.file_path);
        let all = self.declarations.get(name).into_iter().flatten().copied();
        all.filter(move |(file, _)| same_type_space(run, from, file.file_path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tables::Point;
    use crate::tests::{class, fields, list, with_run, with_tables, Given};

    fn declared(name: &str, more: &str) -> String {
        class(name, [1, 2], &[], more)
    }

    fn binds(more: &str) -> String {
        list("diBindings", &[format!(r#"{{"implementation":"Club","line":9,"via":"bind",{more}}}"#)])
    }

    /// The types that the binding for all interfaces of `Club` stands under, by the file `app/kit.java` of the sub-project `app`.
    fn interfaces(more: &str, files: &[(&str, &str, &[String])]) -> Vec<String> {
        let holds = fields(&[r#""projectId":"app""#, &binds(&fields(&[r#""service":"Club","allInterfaces":true"#, more]))]);
        let files: Vec<(&str, String)> =
            files.iter().map(|(path, project, all)| (*path, fields(&[&format!(r#""projectId":"{project}""#), &list("classes", all)]))).collect();
        let mut given = vec![("app/kit.java", holds.as_str())];
        given.extend(files.iter().map(|(path, holds)| (*path, holds.as_str())));
        with_run(Given { language: "java", files: &given, ..Given::default() }, |cx| {
            cx.tables.bindings.rows().iter().map(|(service, _)| cx.run.texts.get(*service).to_string()).collect()
        })
    }

    #[test]
    fn a_binding_is_known_by_its_service_and_by_what_its_file_is_for() {
        let bound = binds(r#""service":"Side""#);
        let files = [("a.java", ""), ("b.java", bound.as_str()), ("test/c.java", &bound), ("testdata/d.java", &bound)];
        with_run(Given { language: "java", files: &files, ..Given::default() }, |cx| {
            let [(service, bound)] = cx.tables.bindings.rows() else { panic!("one service") };
            let found: Vec<_> = bound.iter().map(|one| (cx.run.path(one.file), one.is_test)).collect();
            assert_eq!((cx.run.texts.get(*service), found), ("Side", vec![("b.java", false), ("test/c.java", true), ("testdata/d.java", true)]));
        });
    }

    #[test]
    fn a_class_is_bound_to_the_interfaces_that_it_and_its_bases_have() {
        let interface = |name, more| declared(name, &fields(&[r#""kind":"interface""#, more]));
        let club = declared("Club", r#""extends":"league.Base<Kit>","implements":["Side","Closeable","Side"]"#);
        let base = declared("Base", r#""implements":["Home"],"abstract":true"#);
        let rest = [interface("Side", r#""extends":"Home""#), interface("Home", r#""extends":"Club""#), declared("Closeable", "")];
        let all = [&[club, base][..], &rest].concat();
        assert_eq!(interfaces("", &[("a.java", "app", &all)]), ["Home", "Side"]);
        assert_eq!(interfaces(r#""abstractBases":true"#, &[("a.java", "app", &all)]), ["Base", "Home", "Side"]);
        assert_eq!(interfaces("", &[]), [""; 0]);
    }

    #[test]
    fn a_class_is_that_of_the_sub_project_and_of_one_folder() {
        let side = declared("Side", r#""kind":"interface""#);
        let home = declared("Home", r#""kind":"interface""#);
        let of_side = [declared("Club", r#""implements":["Side"]"#), side, home];
        let of_home = [declared("Club", r#""implements":["Home"]"#)];
        assert_eq!(interfaces("", &[("a/a.java", "app", &of_side), ("b/b.java", "cup", &of_home)]), ["Side"]);
        assert_eq!(interfaces("", &[("a/a.java", "app", &of_side), ("a/b.java", "app", &of_home)]), ["Side", "Home"]);
        assert_eq!(interfaces("", &[("a/a.java", "app", &of_side), ("b/b.java", "app", &of_home)]), [""; 0]);
        assert_eq!(interfaces("", &[("a/a.java", "cup", &of_side)]), ["Side"]);
    }

    #[test]
    fn no_base_is_asked_behind_so_many_names() {
        let name = |n: usize| if n == 0 { "Club".to_string() } else { format!("Side{n}") };
        let chain: Vec<String> = (0..40).map(|n| declared(&name(n), &format!(r#""kind":"interface","implements":["{}"]"#, name(n + 1)))).collect();
        let found = interfaces("", &[("a.java", "app", &chain)]);
        assert_eq!((found.len(), found.last().map(String::as_str)), (32, Some("Side32")));
    }

    #[test]
    fn a_member_of_the_later_class_is_what_its_name_means() {
        let classes = list("classes", &[declared("Club", ""), declared("Kit", ""), declared("Bus", "")]);
        let add = |run: &Run, tables: &mut crate::Tables| {
            let name = |name| run.texts.keep(name);
            for (class, member) in [("Club", "store"), ("Club", "coach"), ("Kit", "store")] {
                let point = Point { member: name(member), consumer: name(class), ..point(name("Store")) };
                let (file, class, id) = (run.files()[0].file_path, name(class), tables.points.add(point));
                match tables.member_types.id_of(file, class) {
                    Some(members) => tables.member_types.at_mut(members).set(name(member), id),
                    None => {
                        let mut members = NumberTable::default();
                        members.set(name(member), id);
                        let members = tables.member_types.add(members);
                        tables.member_types.set(file, class, members);
                    }
                }
            }
        };
        with_tables(Given { files: &[("club.go", &classes)], ..Given::default() }, add, |cx| {
            let found = injection_map(cx).unwrap();
            let rows: Vec<_> =
                found.rows().iter().map(|((_, name), point)| (cx.run.texts.get(*name), cx.run.texts.get(cx.tables.points.of(*point).consumer))).collect();
            assert_eq!(rows, [("store", "Kit"), ("this.store", "Kit"), ("coach", "Club"), ("this.coach", "Club")]);
            let points = [("store", 2), ("this.store", 2)]
                .map(|(name, at)| found.get((cx.file_of("club.go"), cx.name(name))).copied() == cx.tables.points.ids().nth(at));
            assert_eq!(points, [true; 2]);
        });
    }

    fn point(type_name: Text) -> Point {
        let (none, member) = (None, Text::EMPTY);
        Point {
            type_name,
            type_file: None,
            qualifier: none,
            written: none,
            written_in: None,
            member,
            consumer: member,
            container: None,
            class_side: false,
            library: false,
            by_owner: false,
            choice: false,
        }
    }
}
