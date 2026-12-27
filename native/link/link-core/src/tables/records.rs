//! The rows of the tables. A file, a record of the facts, a point and an entry are numbers; a name is a [`Text`].

use crate::Stop;
use link_api::{NumberTable, Text};
use model::{ClassInfo, DeclarationSpan, DiBinding, FileId, FunctionInfo, Id, LibraryNameReason};
use std::rc::Rc;

/// Files by a text (`Map<string, string[]>`).
pub type FilesByText = NumberTable<Text, Vec<FileId>>;

/// A set that is walked in the order its files came. `get(file).is_some()` is `Set.has`.
pub type FileSet = NumberTable<FileId, ()>;

/// A class of a file by its name or, where the file declares the name more than once, by the key of one of them.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct TypeRef {
    pub name: Text,
    pub file: FileId,
}

/// A place that a type is written at and what it resolved to (`InjectionPoint`): a member, a parameter or a dependency.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Point {
    /// Empty for what is injected by its key alone.
    pub type_name: Text,
    pub type_file: Option<FileId>,
    pub qualifier: Option<Text>,
    /// The type as it is written, where it says more than the name, and the file it is written in.
    pub written: Option<Text>,
    pub written_in: Option<FileId>,
    pub member: Text,
    pub consumer: Text,
    /// Whether a container fills it. `false` is said of the parameter of an ordinary method, `None` is no word on it.
    pub container: Option<bool>,
    pub class_side: bool,
    pub library: bool,
    pub by_owner: bool,
    pub choice: bool,
}

impl Point {
    /// A member of `consumer` with this type, of which nothing else is said.
    pub fn of_type(type_name: Text, type_file: Option<FileId>, member: Text, consumer: Text) -> Self {
        Point {
            type_name,
            type_file,
            qualifier: None,
            written: None,
            written_in: None,
            member,
            consumer,
            container: None,
            class_side: false,
            library: false,
            by_owner: false,
            choice: false,
        }
    }
}

/// The place of a point in [`Points`]. Two tables that hold one number hold one point, as they hold one object in the
/// TypeScript: what is changed through one of them the other one sees.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct PointId(u32);

/// The points of a run. Nothing else holds one. Who changes them (`typeMembersInScope`, `typeOwnNestedMembers`) is given
/// the list for itself.
#[derive(Default)]
pub struct Points(Vec<Point>);

impl Points {
    pub fn add(&mut self, point: Point) -> PointId {
        let id = PointId(self.0.len() as u32);
        self.0.push(point);
        id
    }

    pub fn of(&self, id: PointId) -> &Point {
        &self.0[id.0 as usize]
    }

    pub fn of_mut(&mut self, id: PointId) -> &mut Point {
        &mut self.0[id.0 as usize]
    }

    pub fn ids(&self) -> impl Iterator<Item = PointId> {
        (0..self.0.len() as u32).map(PointId)
    }

    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

/// The place of the members of one class in [`MemberTypes`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MembersId(u32);

/// `memberTypes`: the typed members of a class, by its file and its name or key. A class with a key of its own answers to
/// both by one list.
#[derive(Default)]
pub struct MemberTypes {
    rows: NumberTable<(FileId, Text), MembersId>,
    members: Vec<NumberTable<Text, PointId>>,
}

impl MemberTypes {
    pub fn of(&self, file: FileId, class: Text) -> Option<&NumberTable<Text, PointId>> {
        self.id_of(file, class).map(|id| self.at(id))
    }

    pub fn id_of(&self, file: FileId, class: Text) -> Option<MembersId> {
        self.rows.get((file, class)).copied()
    }

    pub fn at(&self, id: MembersId) -> &NumberTable<Text, PointId> {
        &self.members[id.0 as usize]
    }

    pub fn at_mut(&mut self, id: MembersId) -> &mut NumberTable<Text, PointId> {
        &mut self.members[id.0 as usize]
    }

    /// Takes in the members of a class that no key answers by yet.
    pub fn add(&mut self, members: NumberTable<Text, PointId>) -> MembersId {
        let id = MembersId(self.members.len() as u32);
        self.members.push(members);
        id
    }

    /// `Map.set` of one more key, or of a known one, for these members.
    pub fn set(&mut self, file: FileId, class: Text, members: MembersId) {
        self.rows.set((file, class), members);
    }

    /// `Map.delete`. The members stay where another key answers by them.
    pub fn delete(&mut self, file: FileId, class: Text) {
        self.rows.delete_from(0, |key| key == (file, class));
    }

    /// In the order the keys came.
    pub fn rows(&self) -> impl Iterator<Item = ((FileId, Text), &NumberTable<Text, PointId>)> {
        self.rows.rows().iter().map(|(key, id)| (*key, self.at(*id)))
    }
}

/// A member whose type is a class nested in the one that declares it (`OwnNestedMember`). The point stays here where the
/// class has another one for the member by now.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OwnNested {
    pub point: PointId,
    pub file: FileId,
    /// The class by its name or key.
    pub owner: Text,
    pub name: Text,
}

/// The place of what a type is injected with, by the file and the name of the member (`Shop::counter`) or of the field
/// behind `this` (`Shop::this.counter`).
pub type InjectionMap = NumberTable<(FileId, Text), PointId>;

/// A binding of a container under the type it answers (`IndexedBinding`). A binding for all interfaces of a class stands
/// under each of them, so the type is the key of the row and not the `service` of the record. The sub-project is the
/// file's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct IndexedBinding {
    pub binding: Id<DiBinding>,
    pub file: FileId,
    pub is_test: bool,
}

/// Another name of a type (`AliasDef`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AliasDef {
    pub file: FileId,
    pub file_scoped: bool,
    pub target: Text,
    pub written: Option<Text>,
    pub whole: Option<Text>,
}

/// `TypeAliasIndex`. The field of [`Tables`](crate::Tables) is `None` where the TypeScript has `null`, which is not an index
/// without rows.
#[derive(Default)]
pub struct AliasIndex {
    pub by_name: NumberTable<Text, Vec<AliasDef>>,
    pub unions: NumberTable<Text, Vec<AliasDef>>,
}

/// What following a name through its aliases leaves behind (`via`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AliasTrail {
    /// The file of the last alias, whose imports say what its target means, and that target as it is written.
    pub file: Option<FileId>,
    pub written: Option<Text>,
    /// The written type of each alias on the way.
    pub steps: Vec<Text>,
}

/// The place of an entry in [`Interfaces`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct InterfaceId(u32);

/// The place of a set of methods in [`Interfaces`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MethodSetId(u32);

/// The methods of a class by name, each where it stands.
pub type MethodSet = NumberTable<Text, MethodPlace>;

/// `interfaceImplMap`: the interfaces and what implements them, by the file and the name or key of the interface.
#[derive(Default)]
pub struct Interfaces {
    rows: NumberTable<(FileId, Text), InterfaceId>,
    entries: Vec<InterfaceEntry>,
    method_sets: Vec<MethodSet>,
}

impl Interfaces {
    pub fn of(&self, file: FileId, interface: Text) -> Option<&InterfaceEntry> {
        self.id_of(file, interface).map(|id| self.at(id))
    }

    pub fn id_of(&self, file: FileId, interface: Text) -> Option<InterfaceId> {
        self.rows.get((file, interface)).copied()
    }

    pub fn at(&self, id: InterfaceId) -> &InterfaceEntry {
        &self.entries[id.0 as usize]
    }

    pub fn at_mut(&mut self, id: InterfaceId) -> &mut InterfaceEntry {
        &mut self.entries[id.0 as usize]
    }

    /// `Map.set` with an entry that is new. The one that stood under the key stays where others name it by its number.
    pub fn set(&mut self, file: FileId, interface: Text, entry: InterfaceEntry) -> InterfaceId {
        let id = InterfaceId(self.entries.len() as u32);
        self.entries.push(entry);
        self.rows.set((file, interface), id);
        id
    }

    pub fn methods(&self, id: MethodSetId) -> &MethodSet {
        &self.method_sets[id.0 as usize]
    }

    /// Takes in the methods of a class. The classes that implement an interface by their shape share theirs.
    pub fn add_methods(&mut self, methods: MethodSet) -> MethodSetId {
        let id = MethodSetId(self.method_sets.len() as u32);
        self.method_sets.push(methods);
        id
    }

    /// In the order the keys came.
    pub fn rows(&self) -> &[((FileId, Text), InterfaceId)] {
        self.rows.rows()
    }
}

/// An interface, or a type that stands in for one (`InterfaceImplInfo`).
#[derive(Clone, Debug)]
pub struct InterfaceEntry {
    pub name: Text,
    pub file: FileId,
    /// `None` for the types that only `over` tells apart.
    pub declaration: Option<Id<ClassInfo>>,
    /// Classes implement it by having its methods.
    pub structural: bool,
    pub methods: Vec<InterfaceMethod>,
    pub impls: Vec<Implementation>,
    /// The interfaces that extend it. None is no `extendedBy` at all.
    pub extended_by: Vec<InterfaceId>,
    pub over: Option<TypeRef>,
}

#[derive(Clone, Debug)]
pub struct InterfaceMethod {
    pub name: Text,
    pub line: u32,
    pub arity: Option<u32>,
    pub signature: Option<Rc<MethodSignature>>,
    pub function: Id<FunctionInfo>,
    /// It comes from an interface that this one extends.
    pub inherited: bool,
}

/// The types of a method as they are written (`src/core/structural-signatures.ts`), with where that is.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MethodSignature {
    /// `None` for a type that is not stated.
    pub params: Vec<Option<Text>>,
    pub result: Option<Text>,
    /// Its package is that of a bare name, and its imports are what a qualifier names.
    pub file: FileId,
    /// Those that can be named there: such a name is no type of the package.
    pub type_parameters: Rc<[Text]>,
}

/// A class that implements an interface.
#[derive(Clone, Copy, Debug)]
pub struct Implementation {
    pub class: Text,
    pub twin_key: Option<Text>,
    pub file: FileId,
    pub methods: MethodSetId,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MethodPlace {
    pub name: Text,
    pub line: u32,
}

/// The entry of a name for the whole project, and one for each language family where the name has several. Those are
/// entries of their own: changing one leaves the others.
#[derive(Clone, Debug)]
pub struct ByFamily<E> {
    pub all: E,
    /// In the order they came. None is no `byFamily` at all.
    pub families: Vec<(Text, E)>,
}

impl<E> ByFamily<E> {
    pub fn family(&self, family: Text) -> Option<&E> {
        self.families.iter().find(|(known, _)| *known == family).map(|(_, entry)| entry)
    }
}

/// The class that a name means in the whole project (`ClassCatalogEntry`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ClassEntry {
    pub file: FileId,
    /// The one of the file that came first. A later part that brings the constructor changes the file and not this.
    pub project: Text,
    pub line: u32,
    /// The symbol of the constructor and its line.
    pub constructor: Option<(Text, u32)>,
    pub count: u32,
    pub parts_apart: bool,
}

/// The definition that the last part of a name means in the whole project (`LeafCatalogEntry`). The sub-project is the
/// file's.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LeafEntry {
    pub file: FileId,
    /// Its place in [`SymbolIndex`](crate::SymbolIndex).
    pub def: u32,
    pub count: u32,
}

/// The files of one sub-project that declare a class of a name (`classByProject`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProjectClass {
    pub file: FileId,
    pub count: u32,
    pub files: Vec<FileId>,
}

/// A definition behind the ending of its name.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NamedIn {
    pub file: FileId,
    pub name: Text,
}

/// A sub-project by the key of its package.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PackageProject {
    pub key: Text,
    pub project: Text,
}

/// The types that a file takes from libraries.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LibraryTypes {
    pub file: FileId,
    /// Each name as it is written, and how the file says that it is a library's.
    pub names: Vec<(Text, LibraryNameReason)>,
}

/// A call that invokes a value. The symbol is an id of [`LineTwins`](crate::LineTwins).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct CallSite {
    pub file: FileId,
    pub symbol: Text,
    pub line: u32,
    pub call: Text,
}

/// How far the name tiers may resolve such a call (`InvokeVerdict`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InvokeVerdict {
    Suppress,
    SameFile,
    /// To this field of this class.
    Field {
        field: Text,
        of: TypeRef,
    },
    /// To what is written at one of these places of the file, in this order.
    Spans(Vec<Id<DeclarationSpan>>),
}

#[derive(Default)]
pub struct InvokeSites {
    pub sites: NumberTable<CallSite, InvokeVerdict>,
    /// The files that have one.
    pub files: FileSet,
}

/// The class or the module that a file declares at a full path of constants (`TypePathDecl`).
#[derive(Clone, Copy, Debug)]
pub struct TypePathDecl {
    pub file: FileId,
    pub name: Text,
    pub line: Option<u32>,
    pub class: Id<ClassInfo>,
}

/// The package that a file takes an owner from (`OwnerPackage`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OwnerPackage {
    pub path: String,
    /// The file that says so.
    pub source: FileId,
    pub inline: bool,
    pub maybe: bool,
}

/// What a builder did not make, and why.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Missed {
    pub step: &'static str,
    pub stop: Stop,
    /// The step that stopped, where it is another one: this one reads what that did not make.
    pub waits_for: Option<&'static str>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_facts, NO_FACTS};

    #[test]
    fn a_point_that_two_tables_hold_is_changed_in_both() {
        with_facts(r#"[{"filePath":"club.go","language":"go"}]"#, NO_FACTS, |run| {
            let [club, key, kit, badge] = ["Club", "Club@L3", "kit", "Badge"].map(|name| run.texts.keep(name));
            let file = run.files()[0].file_path;
            let mut points = Points::default();
            let point = Point {
                type_name: club,
                type_file: None,
                qualifier: None,
                written: None,
                written_in: None,
                member: kit,
                consumer: club,
                container: None,
                class_side: false,
                library: false,
                by_owner: false,
                choice: false,
            };
            let id = points.add(point);
            let mut types = MemberTypes::default();
            let members = types.add(NumberTable::default());
            types.set(file, club, members);
            types.set(file, key, members);
            types.at_mut(members).set(kit, id);
            points.of_mut(id).type_name = badge;
            let of = |class| types.of(file, class).and_then(|members| members.get(kit)).map(|id| points.of(*id).type_name);
            assert_eq!([of(club), of(key), of(kit)], [Some(badge), Some(badge), None]);
            assert_eq!((points.ids().count(), types.rows().count()), (1, 2));
        });
    }

    #[test]
    fn an_interface_that_is_set_again_stays_where_it_is_named() {
        with_facts(r#"[{"filePath":"club.go","language":"go"}]"#, NO_FACTS, |run| {
            let [side, home] = ["Side", "Home"].map(|name| run.texts.keep(name));
            let file = run.files()[0].file_path;
            let entry = |name| InterfaceEntry {
                name,
                file,
                declaration: None,
                structural: false,
                methods: Vec::new(),
                impls: Vec::new(),
                extended_by: Vec::new(),
                over: None,
            };
            let mut interfaces = Interfaces::default();
            let first = interfaces.set(file, side, entry(side));
            let home_side = interfaces.set(file, home, entry(home));
            interfaces.at_mut(home_side).extended_by.push(first);
            interfaces.set(file, side, entry(home));
            assert_eq!(interfaces.of(file, side).map(|entry| entry.name), Some(home));
            assert_eq!(interfaces.at(interfaces.at(home_side).extended_by[0]).name, side);
            assert_eq!(interfaces.rows().len(), 2);
        });
    }

    #[test]
    fn a_name_has_an_entry_for_each_family() {
        with_facts("[]", NO_FACTS, |run| {
            let [jvm, web] = ["jvm", "web"].map(|name| run.texts.keep(name));
            let entry = ByFamily { all: 3, families: vec![(jvm, 1)] };
            assert_eq!([entry.family(jvm), entry.family(web)], [Some(&1), None]);
        });
    }
}
