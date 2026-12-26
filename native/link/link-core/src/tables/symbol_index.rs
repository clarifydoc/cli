//! The definitions of each file by the names that a call may use (`src/core/symbol-linker.ts`).

use super::class_index::declares_schema_types;
use super::class_nesting::class_encloses;
use super::keys::{bare_class_name, CLASS_LEVEL};
use super::owner_index::owner_index;
use super::twin_classes::class_key;
use super::Twins;
use crate::TwinKeyed;
use js_regex::js_regex;
use link_api::{NotAnswered, NumberMap, Run, Text};
use lookup::LookupSet;
use model::{
    CallFactsHas, ClassInfo, ClassInfoKind, ExportInfoKind, FileAnalysis, FileId, FunctionInfo, FunctionInfoGeneric, FunctionInfoTestCaseKind,
    FunctionInfoVisibility, Id, Language, ManifestFactsHas, Str,
};
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;

/// What a question reads of a definition (`SymbolDef`). The rest of its fields, which later rules and the comparison
/// read, are in [`SymbolIndex::details`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SymbolDef {
    pub name: Text,
    pub line: u32,
    pub(crate) flags: u16,
}

/// One bit for each field that is `true` or absent.
impl SymbolDef {
    pub(crate) const REEXPORT: u16 = 1;
    pub(crate) const TRAIT_AMBIGUOUS: u16 = 1 << 1;
    pub(crate) const UNCALLABLE: u16 = 1 << 2;
    /// An explicit implementation of an interface (C#'s `int IRanked.Rank()`), and no member of the class's own.
    pub const EXPLICIT_ONLY: u16 = 1 << 3;
    pub const TRAIT_IMPL: u16 = 1 << 4;
    pub const PRIVATE_MEMBER: u16 = 1 << 5;
    pub const OVERRIDES_BASE: u16 = 1 << 6;
    pub const RETURNS_OWN_CLASS: u16 = 1 << 7;
    pub const CLASS_LEVEL: u16 = 1 << 8;
    pub const COMPANION_ONLY: u16 = 1 << 9;
    pub const RETURNS_INSTANCE: u16 = 1 << 10;

    pub fn has(&self, flag: u16) -> bool {
        self.flags & flag != 0
    }

    /// Only a re-export names it here.
    pub fn reexport(&self) -> bool {
        self.has(Self::REEXPORT)
    }

    pub fn trait_ambiguous(&self) -> bool {
        self.has(Self::TRAIT_AMBIGUOUS)
    }

    /// A property whose value is no function.
    pub fn uncallable(&self) -> bool {
        self.has(Self::UNCALLABLE)
    }
}

#[derive(Default)]
pub struct SymbolIndex {
    pub(crate) definitions: TwinKeyed<SymbolDef>,
    /// Those of the rows of `definitions` first, under the number of the row, then those of the other tables.
    pub details: Vec<SymbolDetail>,
    /// The bare names that several declare, so that none is the definition.
    pub(crate) several: NumberMap<(FileId, Text), ()>,
    /// By path, answered by no `get`.
    pub(crate) nested_classes: NumberMap<(FileId, Text), SymbolDef>,
}

/// An entry of the index: the key it stands under and what no question of so far reads.
#[derive(Clone, Debug)]
pub struct SymbolDetail {
    pub held: Held,
    pub file: FileId,
    pub key: Text,
    pub rest: Rest,
}

/// The table that holds an entry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Held {
    Name,
    /// [`TwinKeyed::twin`].
    Twin,
    /// [`TwinKeyed::qualified`].
    Path,
    /// [`SymbolIndex::nested_classes`].
    NestedClass,
    /// [`SymbolIndex::several`]. Nothing is told of it.
    Several,
    /// Said of a file that can have twins and paths, whether or not it has one. The key is empty.
    Keyed,
}

/// The fields of a definition that are not in [`SymbolDef`]. A text is absent where it is empty, which the TypeScript takes
/// for `false`.
#[derive(Clone, Debug, Default)]
pub struct Rest {
    pub end_line: u32,
    /// `None` where nothing is said, `Some(None)` where the declaration writes no type.
    pub return_type: Option<Option<Text>>,
    pub declared_return: Option<Text>,
    pub returns_module: Option<Text>,
    pub generic: Option<Id<FunctionInfoGeneric>>,
    pub restricted_to: Option<Text>,
    pub type_parameter_names: Box<[Text]>,
    /// The parameter that has the type the function returns.
    pub passes_through: Option<u32>,
    /// The parameter whose elements have it.
    pub passes_element: Option<u32>,
    pub first: Option<Overload>,
    /// One list for all the definitions that the overloads of a name left behind.
    pub overloads: Option<Rc<RefCell<Vec<Overload>>>>,
}

/// One method of an overloaded name (`OverloadEntry`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Overload {
    /// -1 where it is not known: the first declaration is no method.
    pub arity: i32,
    pub generic: Option<Id<FunctionInfoGeneric>>,
    pub returned: Option<Text>,
}

impl Overload {
    // port: src/core/symbol-linker.ts#overloadEntry@1d90e4e3e500
    fn of(run: &Run, method: &FunctionInfo) -> Self {
        let returned = method.declared_return_type(run.model()).or(method.return_type);
        Overload { arity: method.params.len() as i32, generic: method.generic(run.model()), returned: said(returned) }
    }
}

/// The answers of `collectionElementOf` and `isFunctionType`, which are not ported, as the TypeScript gave them: by the
/// language and the type as written. A question that is not in it is [`NotAnswered`]. It goes when the two are hooks.
#[derive(Default)]
pub struct CutAnswers {
    pub element_of: NumberMap<(u32, Text), Option<Text>>,
    pub function_type: NumberMap<(u32, Text), bool>,
}

impl SymbolIndex {
    pub fn get(&self, file: FileId, name: Text) -> Option<&SymbolDef> {
        self.definitions.get(file, name)
    }

    // port: src/core/symbol-linker.ts#severalDeclared@dda70000b14d
    pub fn several_declared(&self, file: FileId, name: Text) -> bool {
        self.several.get(&(file, name)).is_some()
    }
}

/// The text, unless it is empty.
fn said(text: Option<Str>) -> Option<Text> {
    text.map(Text::from).filter(|text| *text != Text::EMPTY)
}

/// `Class.method` for each method of each class of a file. Both indexes spell it.
pub(super) struct MemberNames {
    names: Vec<Text>,
    /// Where those of each class begin, and the end.
    from: Vec<usize>,
}

impl MemberNames {
    pub fn of(run: &Run, file: &FileAnalysis) -> Self {
        let mut members = MemberNames { names: Vec::new(), from: vec![0] };
        let mut spelled = String::new();
        for class in file.classes.of(run.model()) {
            spelled.clear();
            spelled.push_str(run.text(class.name));
            spelled.push('.');
            let owner = spelled.len();
            for method in class.methods.of(run.model()) {
                spelled.truncate(owner);
                spelled.push_str(run.text(method.name));
                members.names.push(run.texts.keep(&spelled));
            }
            members.from.push(members.names.len());
        }
        members
    }

    /// Those of the class at this place.
    pub fn of_class(&self, class: usize) -> &[Text] {
        &self.names[self.from[class]..self.from[class + 1]]
    }
}

// port: src/core/symbol-linker.ts#buildSymbolIndex@ec8ba3faf1f5
pub fn build_symbol_index(run: &Run, cut: &CutAnswers) -> Result<SymbolIndex, NotAnswered> {
    let mut builder = Builder { run, cut, made: Vec::new(), tables: std::array::from_fn(|_| Table::default()), beside: Vec::new(), callable: BTreeMap::new() };
    for file in run.files() {
        builder.add_file(file)?;
    }
    Ok(builder.finish())
}

struct Builder<'r, 'm> {
    run: &'r Run<'m>,
    cut: &'r CutAnswers,
    /// Two keys may hold one definition: what changes it changes it for both.
    made: Vec<(SymbolDef, Rest)>,
    /// Those of [`Held::Name`], [`Held::Twin`], [`Held::Path`] and [`Held::NestedClass`].
    tables: [Table; 4],
    /// The entries of the other two.
    beside: Vec<SymbolDetail>,
    /// By the number of the language: the types whose value a call may run.
    callable: BTreeMap<u32, LookupSet<&'m str>>,
}

/// The number of a definition by file and key, in the order the keys came.
#[derive(Default)]
struct Table {
    rows: Vec<(FileId, Text, u32)>,
    at: NumberMap<(FileId, Text), u32>,
}

impl Table {
    fn get(&self, file: FileId, key: Text) -> Option<u32> {
        self.at.get(&(file, key)).map(|row| self.rows[*row as usize].2)
    }

    fn set(&mut self, file: FileId, key: Text, made: u32) {
        match self.at.get(&(file, key)) {
            Some(row) => self.rows[*row as usize].2 = made,
            None => {
                self.at.insert((file, key), u32::try_from(self.rows.len()).expect("fewer rows than 2^32"));
                self.rows.push((file, key, made));
            }
        }
    }

    /// Takes the rows from `first` on away whose keys are no longer in `at`.
    fn sweep(&mut self, first: usize) {
        for (file, key, made) in self.rows.split_off(first) {
            if self.at.remove(&(file, key)).is_some() {
                self.set(file, key, made);
            }
        }
    }
}

/// A class whose members are registered.
#[derive(Clone, Copy)]
struct Registered<'m, 'n> {
    file: FileId,
    language: Language,
    /// Whether the language says which types are a function's.
    tells_functions: bool,
    class: &'m ClassInfo,
    /// Of each method, `Class.method`: the name of its definition, whatever the key.
    names: &'n [Text],
}

/// The names of methods that stand without their class.
#[derive(Default)]
struct BareNames {
    /// Each with its definition, in the order they came.
    entries: Vec<(Text, u32)>,
    /// The method and the class, for each class that declares it.
    declarers: Vec<(Text, Text)>,
}

/// A definition of which nothing more is told.
fn plain(name: Text, line: u32, end_line: u32) -> (SymbolDef, Rest) {
    (SymbolDef { name, line, flags: 0 }, Rest { end_line, ..Rest::default() })
}

impl<'m> Builder<'_, 'm> {
    fn def(&self, made: u32) -> SymbolDef {
        self.made[made as usize].0
    }

    /// `TwinKeyedMap.get`.
    fn find(&self, file: FileId, key: Text) -> Option<u32> {
        self.tables[..3].iter().find_map(|table| table.get(file, key))
    }

    fn set(&mut self, held: Held, file: FileId, key: Text, made: (SymbolDef, Rest)) -> u32 {
        let number = u32::try_from(self.made.len()).expect("fewer definitions than 2^32");
        self.made.push(made);
        self.tables[held as usize].set(file, key, number);
        number
    }

    fn add_file(&mut self, file: &'m FileAnalysis) -> Result<(), NotAnswered> {
        let (run, model, path) = (self.run, self.run.model(), file.file_path);
        let stated = run.facts_for(file.language);
        let classes = file.classes.of(model);
        let members = MemberNames::of(run, file);
        let first_row = self.tables[Held::Name as usize].rows.len();
        // A file that declares a class name twice also holds that name's declarations.
        let twins = Twins::of(run, path);
        // A nested class's qualified path, where the file's lines or its plugin state one.
        let nested = nested_class_paths(run, file, &members);
        if twins.names.is_some() || !nested.is_empty() {
            self.beside.push(SymbolDetail { held: Held::Keyed, file: path, key: Text::EMPTY, rest: Rest::default() });
        }

        // A test case a harness runs is no target of a call, for a language that says so.
        let cases_are_no_target = stated.is_some_and(|stated| stated.test_cases_are_no_link_target == Some(true));
        let tells_elements = stated.is_some_and(|stated| stated.has.get(model, ManifestFactsHas::CollectionElementOf).is_some());
        let mut case_names: LookupSet<Text> = LookupSet::default();
        for function in file.functions.of(model) {
            let name = Text::from(function.name);
            if cases_are_no_target && function.test_case.is_some_and(|case| case.of(model).kind == FunctionInfoTestCaseKind::Case) {
                case_names.insert(name);
                continue;
            }
            let prev = self.find(path, name);
            let made = self.function_def(file.language, tells_elements, function, prev)?;
            self.set(Held::Name, path, name, made);
        }

        // A schema's classes (an API contract's messages, a SQL table, a Prisma model) are data shapes no call runs or
        // constructs: no strategy may land on one.
        let schema = declares_schema_types(run, file.language);
        let schema_classes: LookupSet<Text> = classes.iter().filter(|_| schema).map(|c| c.name.into()).collect();
        let calls = run.loaded_facts_for(file.language).and_then(|loaded| loaded.calls);
        let tells_functions = calls.is_some_and(|calls| calls.of(model).has.get(model, CallFactsHas::IsFunctionType).is_some());
        let registered =
            |class: usize| Registered { file: path, language: file.language, tells_functions, class: &classes[class], names: members.of_class(class) };
        let mut bare_names = BareNames::default();
        // A function's own class leaves the plain keys to a namesake no function holds: it is reached by its declaration's key.
        let named = if schema { Vec::new() } else { twins.classes_by_name(run) };
        for class in &named {
            let class = registered(*class as usize);
            self.register_class(Held::Name, class.class.name.into(), class, Some(&mut bare_names))?;
        }

        // A class the file declares twice (`Garage::Table`, `League::Table`; two nested `Builder`s) is also keyed by its own
        // declaration: a type reference that names one twin lands on that twin's members. The plain `Class.member` keys above
        // keep the last twin's, which is what a reference by name alone reaches. The last twin answers a bare name already.
        for (at, class) in classes.iter().enumerate().filter(|(_, c)| !schema && twins.has(c.name.into())) {
            self.register_class(Held::Twin, class_key(run, class), registered(at), None)?;
        }

        // A nested class (`Garage.Car.Builder`) is also keyed by its qualified path: its members, and the class apart.
        for (at, key) in nested.iter().filter(|_| !schema) {
            self.register_class(Held::Path, *key, registered(*at), None)?;
        }

        // The exports fill in what no function or method has.
        let first_export = self.made.len() as u32;
        for export in file.exports.of(model) {
            let name = Text::from(export.name);
            if self.find(path, name).is_none() && !schema_classes.contains(&name) && !case_names.contains(&name) {
                let (mut def, rest) = plain(name, export.line, export.line);
                if export.kind == ExportInfoKind::ReExport {
                    def.flags = SymbolDef::REEXPORT;
                }
                self.set(Held::Name, path, name, (def, rest));
            }
        }
        let exported = first_export..self.made.len() as u32;

        if self.settle_bare_names(path, bare_names, classes, &named) {
            self.tables[Held::Name as usize].sweep(first_row);
        }

        // An exported module-level alias (`export const s = attrs`) forwards to another definition, as a re-export does; one
        // that is not exported is no symbol of its own.
        for alias in file.name_aliases(model).map_or(&[][..], |list| list.of(model)) {
            let name = Text::from(alias.name);
            // An alias of the name before this one has made it a re-export already.
            if let Some(own) = self.find(path, name).filter(|own| exported.contains(own)) {
                let (mut def, rest) = self.made[own as usize].clone();
                def.flags |= SymbolDef::REEXPORT;
                self.set(Held::Name, path, name, (def, rest));
            }
        }
        Ok(())
    }

    /// The class under `key` and its members under `key.member`. A path has only the members: the class stands apart.
    fn register_class(&mut self, held: Held, key: Text, of: Registered<'m, '_>, mut bare_names: Option<&mut BareNames>) -> Result<(), NotAnswered> {
        let (run, class) = (self.run, of.class);
        let own = if held == Held::Path { Held::NestedClass } else { held };
        self.set(own, of.file, key, plain(class.name.into(), class.line, class.end_line));
        let prefix = run.texts.get(key);
        for (method, name) in class.methods.of(run.model()).iter().zip(of.names) {
            let key = if held == Held::Name { *name } else { run.texts.keep(&[prefix, ".", run.text(method.name)].concat()) };
            let made = self.register_method(held, prefix, key, of, method, *name)?;
            if let (Some(made), Some(bare_names)) = (made, bare_names.as_deref_mut()) {
                self.add_bare_name(bare_names, of, method, made);
            }
        }
        self.register_read_accessors(held, prefix, of);
        Ok(())
    }

    /// The method by its bare name, where no function has it yet. A constructor its name does not mark (Dart's
    /// `Event.openPage`) is reached through its type only: by its bare name it would be a candidate for every `x.openPage()`
    /// on a value.
    fn add_bare_name(&mut self, bare_names: &mut BareNames, of: Registered, method: &FunctionInfo, made: u32) {
        let model = self.run.model();
        if method.is_constructor(model).is_some() {
            return;
        }
        let name = Text::from(method.name);
        bare_names.declarers.push((name, of.class.name.into()));
        let def = self.def(made);
        let explicit = said(method.explicit_interface(model)).is_some();
        let bare = self.find(of.file, name).map(|bare| self.def(bare));
        let displaced =
            |bare: SymbolDef| bare.name == def.name && ((bare.has(SymbolDef::EXPLICIT_ONLY) && !explicit) || (bare.uncallable() && !def.uncallable()));
        if bare.is_none_or(displaced) {
            let (mut entry, rest) = plain(def.name, method.line, method.end_line);
            entry.flags = (def.flags & SymbolDef::UNCALLABLE) | if explicit { SymbolDef::EXPLICIT_ONLY } else { 0 };
            let made = self.set(Held::Name, of.file, name, (entry, rest));
            // One that is displaced keeps its place among the entries.
            match bare.and_then(|_| bare_names.entries.iter_mut().find(|(own, _)| *own == name)) {
                Some(own) => own.1 = made,
                None => bare_names.entries.push((name, made)),
            }
        }
    }

    /// A name that two differently named classes declare has no bare entry: which one a call means is not known. A class
    /// that descends from another declarer overrides its member, and the base's is the one the name means: only unrelated
    /// declarers make it ambiguous. Whether one was taken away.
    fn settle_bare_names(&mut self, file: FileId, bare_names: BareNames, classes: &[ClassInfo], named: &[u32]) -> bool {
        let BareNames { entries, mut declarers } = bare_names;
        declarers.sort_unstable_by_key(|(method, class)| (method.index(), class.index()));
        declarers.dedup();
        let mut taken = false;
        let mut family: Option<Family> = None;
        for (name, made) in entries {
            let first = declarers.partition_point(|(method, _)| method.index() < name.index());
            let owners = declarers[first..].chunk_by(|a, b| a.0 == b.0).next().unwrap_or(&[]);
            if owners.len() < 2 || self.find(file, name) != Some(made) {
                continue;
            }
            let family = family.get_or_insert_with(|| Family::of(self.run, classes, named));
            let owns = |class: Text| owners.iter().any(|(_, owner)| *owner == class);
            let unrelated: Vec<Text> = owners.iter().map(|(_, owner)| *owner).filter(|owner| !family.ancestors(*owner).iter().any(|up| owns(*up))).collect();
            match unrelated[..] {
                // One family: the entry is the root's member, even where a subclass was declared first.
                [root] => {
                    let key = self.run.texts.find(&[self.run.texts.get(root), ".", self.run.texts.get(name)].concat());
                    let root = key.and_then(|key| self.find(file, key)).filter(|root| self.def(*root).name != self.def(made).name);
                    if let Some(root) = root {
                        let (def, rest) = &self.made[root as usize];
                        let entry = plain(def.name, def.line, rest.end_line);
                        self.set(Held::Name, file, name, entry);
                    }
                }
                [] => {}
                _ => {
                    self.tables[Held::Name as usize].at.remove(&(file, name));
                    self.beside.push(SymbolDetail { held: Held::Several, file, key: name, rest: Rest::default() });
                    taken = true;
                }
            }
        }
        taken
    }

    /// Registers one method of a class under `key`, which is `prefix.method`: the class-level member beside an instance one of
    /// its name goes to `prefix.self.method`, an explicit interface implementation never displaces the class's own member, a
    /// function is what the name means before a property no call takes, and overloads fold their return types. The number of the
    /// definition that it stored under `key`.
    // port: src/core/symbol-linker.ts#registerMethod@d0cbd3d9c8ac
    fn register_method(&mut self, held: Held, prefix: &str, key: Text, of: Registered, method: &FunctionInfo, name: Text) -> Result<Option<u32>, NotAnswered> {
        let (run, model, table) = (self.run, self.run.model(), held as usize);
        let explicit = said(method.explicit_interface(model)).is_some();
        let class_level = method.class_level(model).is_some();
        // What an explicit interface implementation stored first is not an overload of the class's own member.
        let mut prev = self.tables[table].get(of.file, key).filter(|prev| explicit || !self.def(*prev).has(SymbolDef::EXPLICIT_ONLY));
        // A class-level member beside an instance one of its name (a Kotlin companion's `foo` and the class's own): the instance
        // one answers `x.foo()`, the class-level one `X.foo()` (`X.self.foo`), whichever is declared first; the class-level
        // overloads fold under `X.self.foo` among themselves.
        let beside = prev.filter(|prev| self.def(*prev).line != method.line && self.def(*prev).has(SymbolDef::CLASS_LEVEL) != class_level);
        if let Some(beside) = beside {
            let prefix = [prefix, CLASS_LEVEL].concat();
            let key = run.texts.keep(&[&prefix, ".", run.text(method.name)].concat());
            if class_level {
                self.register_method(held, &prefix, key, of, method, name)?;
                return Ok(None);
            }
            if self.tables[table].get(of.file, key).is_none() {
                self.tables[table].set(of.file, key, beside);
                prev = None;
            }
        }
        // `let crest: Crest = { … }()` beside `func crest(size:)`: no overload of it, whichever comes first.
        let no_call = self.uncallable(of, method)?;
        let callable = |prev: &u32| !self.def(*prev).uncallable();
        if no_call && prev.as_ref().is_some_and(callable) {
            return Ok(None);
        }
        if !no_call {
            prev = prev.filter(callable);
        }
        let trait_impl = said(method.trait_impl(model)).is_some();
        if let Some(own) = prev.filter(|prev| !self.def(*prev).has(SymbolDef::EXPLICIT_ONLY)) {
            // An explicit interface implementation shares its name with the class's own member: the member a class-typed
            // receiver reaches is the latter, whichever line comes first.
            if explicit {
                return Ok(None);
            }
            // A Rust trait-impl method beside an inherent one of the same name: a concrete receiver reaches the inherent. Of two
            // trait twins the first is kept, and marked: argument types are not told apart.
            if trait_impl {
                let (def, rest) = &mut self.made[own as usize];
                if def.has(SymbolDef::TRAIT_IMPL) {
                    def.flags |= SymbolDef::TRAIT_AMBIGUOUS;
                }
                // A caller outside the module the inherent one is kept to reaches the trait's.
                rest.restricted_to = None;
                return Ok(None);
            }
        }

        let before = prev.map(|prev| &self.made[prev as usize]);
        // What holds of the definition only when it held of the overloads before it.
        let still = |flag: u16| before.is_none_or(|(def, _)| def.has(flag));
        let private = method.visibility == Some(Some(FunctionInfoVisibility::Private));
        let flags = [
            (SymbolDef::EXPLICIT_ONLY, explicit),
            (SymbolDef::UNCALLABLE, no_call),
            (SymbolDef::TRAIT_IMPL, trait_impl),
            (SymbolDef::PRIVATE_MEMBER, private && still(SymbolDef::PRIVATE_MEMBER)),
            (SymbolDef::OVERRIDES_BASE, method.overrides(model).is_some() && still(SymbolDef::OVERRIDES_BASE)),
            (SymbolDef::RETURNS_OWN_CLASS, method.returns_own_class(model).is_some() && before.is_none()),
            (SymbolDef::CLASS_LEVEL, class_level && still(SymbolDef::CLASS_LEVEL)),
            (SymbolDef::COMPANION_ONLY, on_companion_object(run, of.class, method) && still(SymbolDef::COMPANION_ONLY)),
            (SymbolDef::RETURNS_INSTANCE, method.returns_instance(model).is_some() && still(SymbolDef::RETURNS_INSTANCE)),
        ];
        let flags = flags.iter().filter(|(_, holds)| *holds).fold(0, |all, (flag, _)| all | flag);
        let before = before.map(|(_, rest)| rest);
        let mut rest = Rest { end_line: method.end_line, ..rest_of(run, before, method) };
        match prev {
            None => rest.first = Some(Overload::of(run, method)),
            Some(prev) => rest.overloads = Some(self.add_overload(prev, method)),
        }
        Ok(Some(self.set(held, of.file, key, (SymbolDef { name, line: method.line, flags }, rest))))
    }

    /// The overloads of the name of `prev` with the method added, in declaration order: the first starts the list.
    // port: src/core/symbol-linker.ts#addOverload@b260e45c7651
    fn add_overload(&mut self, prev: u32, method: &FunctionInfo) -> Rc<RefCell<Vec<Overload>>> {
        let added = Overload::of(self.run, method);
        let Rest { first, generic, overloads, .. } = &mut self.made[prev as usize].1;
        let first = first.unwrap_or(Overload { arity: -1, generic: *generic, returned: None });
        let overloads = overloads.get_or_insert_with(|| Rc::new(RefCell::new(vec![first])));
        overloads.borrow_mut().push(added);
        overloads.clone()
    }

    /// Whether a member is a property (`FunctionInfo.property`) whose stated type is surely no function, so that no call of
    /// the name means it; never for a language that does not say which types are. A property of no stated type, or of a type
    /// some file of the language names a function type or gives a member that makes it callable, may hold one.
    // port: src/core/symbol-linker.ts#uncallableProperties@80d2d187d918
    fn uncallable(&mut self, of: Registered, member: &FunctionInfo) -> Result<bool, NotAnswered> {
        let (run, model) = (self.run, self.run.model());
        let Some(written) = said(member.return_type).filter(|_| of.tells_functions) else { return Ok(false) };
        if member.property(model).is_none() || member.held_closure(model).is_some() {
            return Ok(false);
        }
        let language = of.language as u32;
        let is_function = self.cut.function_type.get(&(language, written)).ok_or(NotAnswered { hook: "calls.is_function_type", language: of.language })?;
        if *is_function {
            return Ok(false);
        }
        let callable = self.callable.entry(language).or_insert_with(|| callable_type_names(run, of.language));
        let named = js_regex!(r"[\p{L}\p{N}_$]+", "gu").match_all(run.texts.get(written)).any(|name| callable.contains(name.as_str()));
        Ok(!named)
    }

    /// A property read through its accessor method (`property Points read GetPoints`): the property's name answers with that
    /// method, so a read or call of it lands there.
    // port: src/core/symbol-linker.ts#registerReadAccessors@4fa413361bed
    fn register_read_accessors(&mut self, held: Held, prefix: &str, of: Registered) {
        let (run, table) = (self.run, held as usize);
        for property in of.class.properties.of(run.model()) {
            let Some(accessor) = said(property.read_accessor(run.model())) else { continue };
            let key_of = |name: &str| [prefix, ".", name].concat();
            let accessor = run.texts.find(&key_of(run.texts.get(accessor))).and_then(|key| self.tables[table].get(of.file, key));
            let key = run.texts.keep(&key_of(run.text(property.name)));
            if let (Some(accessor), None) = (accessor, self.tables[table].get(of.file, key)) {
                self.tables[table].set(of.file, key, accessor);
            }
        }
    }

    /// A free function's definition; `prev` is the one an earlier declaration of the name left (overloads).
    // port: src/core/symbol-linker.ts#functionDef@0ba978a36eeb
    fn function_def(&self, language: Language, tells_elements: bool, function: &FunctionInfo, prev: Option<u32>) -> Result<(SymbolDef, Rest), NotAnswered> {
        let (run, model) = (self.run, self.run.model());
        let before = prev.map(|prev| &self.made[prev as usize].1);
        let mut rest = Rest { end_line: function.end_line, ..rest_of(run, before, function) };
        let mut flags = 0;
        if before.is_none() {
            rest.returns_module = said(function.returns_module(model));
            rest.passes_through = pass_through_index(run, function);
            if rest.passes_through.is_none() && tells_elements {
                rest.passes_element = self.pass_element_index(language, function)?;
            }
            if function.returns_own_class(model).is_some() {
                flags = SymbolDef::RETURNS_OWN_CLASS;
            }
        }
        Ok((SymbolDef { name: function.name.into(), line: function.line, flags }, rest))
    }

    /// The first parameter whose elements have the type that the function returns (`all: List<T>` of `first<T>(…): T`).
    // port: src/core/symbol-linker.ts#passElementIndex@9606e855c5b1
    fn pass_element_index(&self, language: Language, function: &FunctionInfo) -> Result<Option<u32>, NotAnswered> {
        let run = self.run;
        let Some(returned) = named_return(run, function) else { return Ok(None) };
        for (at, param) in function.params.of(run.model()).iter().enumerate() {
            let Some(written) = said(param.r#type) else { continue };
            let element = self.cut.element_of.get(&(language as u32, written)).ok_or(NotAnswered { hook: "collection_element_of", language })?;
            if element.is_some_and(|element| run.texts.get(element) == returned) {
                return Ok(Some(at as u32));
            }
        }
        Ok(None)
    }

    fn finish(self) -> SymbolIndex {
        let Builder { run, made, tables, beside, .. } = self;
        let mut index = SymbolIndex::default();
        index.details.reserve_exact(tables.iter().map(|table| table.rows.len()).sum::<usize>() + beside.len());
        let mut entries = |held: Held, table: &Table| -> Vec<(FileId, Text, SymbolDef)> {
            let entry = |&(file, key, number): &(FileId, Text, u32)| {
                let (def, rest) = &made[number as usize];
                index.details.push(SymbolDetail { held, file, key, rest: rest.clone() });
                (file, key, *def)
            };
            table.rows.iter().map(entry).collect()
        };
        let [names, twins, paths, nested] = tables;
        index.definitions.rows = entries(Held::Name, &names);
        index.definitions.at = names.at;
        for (held, table) in [(Held::Twin, twins), (Held::Path, paths), (Held::NestedClass, nested)] {
            let rows = entries(held, &table);
            for (file, key, def) in rows {
                match held {
                    Held::Path => index.definitions.set_path(&run.texts, file, key, def),
                    Held::Twin => drop(index.definitions.twin.insert((file, key), def)),
                    _ => drop(index.nested_classes.insert((file, key), def)),
                }
            }
        }
        for detail in &beside {
            if detail.held == Held::Several {
                index.several.insert((detail.file, detail.key), ());
            }
        }
        index.details.extend(beside);
        index
    }
}

/// What a function and a method have alike of the fields that are not read: `before` is what an earlier declaration of the
/// name left. Such an overload only keeps what both say.
fn rest_of(run: &Run, before: Option<&Rest>, function: &FunctionInfo) -> Rest {
    let model = run.model();
    let restricted_to = said(function.restricted_to);
    let first = before.is_none();
    Rest {
        return_type: overload_return(run, before, function.return_type.map(Text::from)),
        declared_return: said(function.declared_return_type(model)).filter(|_| first),
        generic: function.generic(model).filter(|_| first),
        restricted_to: restricted_to.filter(|_| before.is_none_or(|before| before.restricted_to == restricted_to)),
        type_parameter_names: own_type_parameters(run, before, function),
        ..Rest::default()
    }
}

/// The simple names of the types whose value a call may run: aliases of a function type, and the classes that declare a member
/// that makes them callable (`calls.resultApplication`) or have it from a supertype.
// port: src/core/symbol-linker.ts#callableTypeNames@272172cf19b2
fn callable_type_names<'m>(run: &Run<'m>, language: Language) -> LookupSet<&'m str> {
    let model = run.model();
    let application = run.loaded_facts_for(language).and_then(|loaded| loaded.calls).and_then(|calls| calls.of(model).result_application);
    let members = application.map_or(&[][..], |application| application.of(model).members.of(model));
    let files = || run.files().iter().filter(|file| file.language == language);
    let aliases = files().filter_map(|file| file.function_type_aliases(model)).flat_map(|aliases| aliases.of(model));
    let mut names: LookupSet<&str> = aliases.map(|alias| run.text(*alias)).collect();
    let classes = || files().flat_map(|file| file.classes.of(model));
    let own_name = |class: &ClassInfo| last_name_of(run.text(class.name));
    let mut found: LookupSet<&str> = classes().filter(|c| c.methods.of(model).iter().any(|m| members.contains(&m.name))).map(own_name).collect();
    while !found.is_empty() {
        for name in classes().map(own_name).filter(|name| found.contains(name)) {
            names.insert(name);
        }
        let bases =
            |c: &'m ClassInfo| std::iter::once(c.extends.map_or("", |base| run.text(base))).chain(c.implements.of(model).iter().map(|base| run.text(*base)));
        let below = classes().filter(|c| !names.contains(own_name(c)) && bases(c).any(|base| found.contains(last_name_of(base))));
        found = below.map(own_name).collect();
    }
    names
}

/// `League::Club` and `league.Club` → `Club`.
fn last_name_of(name: &str) -> &str {
    let last = name.split("::").last().unwrap_or(name);
    last.rsplit(['.', '\\']).next().unwrap_or(last)
}

/// Whether a method belongs to the type's companion object (`ClassInfo.companionObject`), so no value of the type reaches it. A
/// member of an instance the companion builds (Scala's implicit `new Monad[Task] { def flatMap … }`) does serve such a value.
// port: src/core/symbol-linker.ts#onCompanionObject@bd0307182a1b
fn on_companion_object(run: &Run, class: &ClassInfo, method: &FunctionInfo) -> bool {
    class.companion_object(run.model()).is_some() && method.local_to(run.model()).is_none()
}

/// The classes of the file that are nested (inside another class, a function, or a namespace or module a plugin states), by
/// their place, each with its qualified path (`Garage.Car.Builder`). A top-level class has no path of its own: its name is its
/// key.
// port: src/core/symbol-linker.ts#nestedClassPaths@2e4fcf129c6f
fn nested_class_paths(run: &Run, file: &FileAnalysis, members: &MemberNames) -> Vec<(usize, Text)> {
    let model = run.model();
    let classes = file.classes.of(model);
    let states_path = |c: &ClassInfo| said(c.owner(model)).is_some() || said(c.id_path).is_some();
    if classes.is_empty() || (classes.len() == 1 && !states_path(&classes[0])) {
        return Vec::new();
    }
    let index = owner_index(run, file, members);
    if !index.nested {
        return Vec::new();
    }
    let paths = classes.iter().enumerate().filter(|(_, c)| c.synthetic(model).is_none()).map(|(at, c)| (at, index.class_symbol(c)));
    paths.filter(|(at, path)| *path != Text::from(classes[*at].name)).collect()
}

/// For the classes of one file, every class a class descends from (through `extends`, and `implements` of an interface the file
/// declares), whatever the order the classes are declared in.
struct Family<'c> {
    classes: &'c [ClassInfo],
    /// The places of those a name of the file means.
    named: &'c [u32],
    by_name: NumberMap<Text, u32>,
    parents: NumberMap<Text, Vec<Text>>,
    asked: NumberMap<Text, Vec<Text>>,
}

impl<'c> Family<'c> {
    // port: src/core/symbol-linker.ts#familyAncestors@1fab076b3af2
    fn of(run: &Run, classes: &'c [ClassInfo], named: &'c [u32]) -> Self {
        let model = run.model();
        let class = |at: &u32| &classes[*at as usize];
        let is_interface = |at: &u32| class(at).kind == Some(ClassInfoKind::Interface);
        let bare = |written: Str| run.texts.keep(&bare_class_name(run.text(written)));
        let interfaces: LookupSet<Text> = named.iter().filter(|at| is_interface(at)).map(|at| class(at).name.into()).collect();
        let mut family = Family { classes, named, by_name: NumberMap::default(), parents: NumberMap::default(), asked: NumberMap::default() };
        for at in named {
            let c = class(at);
            family.by_name.entry(c.name.into()).or_insert(*at);
            let parents = family.parents.entry(c.name.into()).or_default();
            parents.extend(c.extends.filter(|written| said(Some(*written)).is_some()).map(bare));
            parents.extend(c.implements.of(model).iter().map(|written| bare(*written)).filter(|name| interfaces.contains(name)));
        }
        // A type that has every method of an interface of the file answers to it where the language states no `implements`
        // (Go's implicit interfaces): the interface is one more ancestor.
        let mut methods: NumberMap<u32, LookupSet<Str>> = NumberMap::default();
        for interface in named.iter().filter(|at| is_interface(at) && !class(at).methods.is_empty()) {
            for at in named.iter().filter(|at| !is_interface(at) && class(at).name != class(interface).name) {
                let has = methods.entry(*at).or_insert_with(|| class(at).methods.of(model).iter().map(|m| m.name).collect());
                if class(interface).methods.of(model).iter().all(|m| has.contains(&m.name)) {
                    family.parents.entry(class(at).name.into()).or_default().push(class(interface).name.into());
                }
            }
        }
        family
    }

    fn ancestors(&mut self, class: Text) -> &[Text] {
        let Family { classes, named, by_name, parents, asked } = self;
        asked.entry(class).or_insert_with(|| {
            let mut up: Vec<Text> = Vec::new();
            let mut open: Vec<Text> = Vec::new();
            let mut next = class;
            loop {
                open.extend(parents.get(&next).into_iter().flatten());
                // A class nested in another stands under it: the owner's member is the one the name means from outside.
                if let Some(own) = by_name.get(&next) {
                    let around = named.iter().filter(|outer| class_encloses(classes, **outer, *own));
                    open.extend(around.map(|outer| Text::from(classes[*outer as usize].name)));
                }
                match std::iter::from_fn(|| open.pop()).find(|found| *found != class && !up.contains(found)) {
                    Some(found) => next = found,
                    None => return up,
                }
                up.push(next);
            }
        })
    }
}

/// The return type of a function where it is one name.
fn named_return<'m>(run: &Run<'m>, function: &FunctionInfo) -> Option<&'m str> {
    let returned = model::trim(run.text(function.return_type?));
    let named = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '$';
    (returned.starts_with(|c: char| named(c) && !c.is_ascii_digit()) && returned.chars().all(named)).then_some(returned)
}

/// The first parameter typed as the function's return type (`c: T` of `identity<T>(c: T): T`).
// port: src/core/symbol-linker.ts#passThroughIndex@4a081ed7b255
fn pass_through_index(run: &Run, function: &FunctionInfo) -> Option<u32> {
    let returned = named_return(run, function)?;
    let has_it = |written: Str| model::trim(run.text(written)) == returned;
    function.params.of(run.model()).iter().position(|param| param.r#type.is_some_and(has_it)).map(|at| at as u32)
}

/// The function's own type parameters, joined to those an earlier overload left.
// port: src/core/symbol-linker.ts#ownTypeParameters@3e2027608e71
fn own_type_parameters(run: &Run, before: Option<&Rest>, function: &FunctionInfo) -> Box<[Text]> {
    let model = run.model();
    let own = function.type_parameter_names(model).or_else(|| Some(function.generic(model)?.of(model).type_params));
    let own = own.map_or(&[][..], |own| own.of(model)).iter().map(|name| Text::from(*name));
    let mut names = before.map_or_else(Vec::new, |before| before.type_parameter_names.to_vec());
    if names.is_empty() {
        return own.collect();
    }
    for name in own {
        if !names.contains(&name) {
            names.push(name);
        }
    }
    names.into()
}

/// The return type overloads share, kept for a call on their result: one type, or one type written once with a trailing
/// optional or unwrap mark and once without (`Club?` beside `Club`), which a receiver reads the same.
// port: src/core/symbol-linker.ts#overloadReturn@40bfd0558165
fn overload_return(run: &Run, before: Option<&Rest>, returned: Option<Text>) -> Option<Option<Text>> {
    let Some(before) = before else { return Some(returned) };
    if before.return_type == Some(returned) {
        return Some(returned);
    }
    let bare = |text: Text| {
        let text = model::trim(run.texts.get(text));
        text.strip_suffix(['?', '!']).unwrap_or(text)
    };
    let (one, other) = (before.return_type??, returned?);
    (one != Text::EMPTY && other != Text::EMPTY && bare(one) == bare(other)).then(|| Some(run.texts.keep(bare(other))))
}

/// A run to ask in a test.
#[cfg(test)]
pub(crate) mod testing {
    use link_api::{Hooks, Plugin, Run, RunFacts};
    use model::{FileAnalysis, Language, List, Model};

    /// No language states anything.
    pub(crate) const NO_FACTS: [&str; 2] = ["{}", "{}"];

    /// `files` is the list of analyses, `facts` what the manifests of the languages state and what the loaded plugins add,
    /// all as JSON that need not have every field.
    pub(crate) fn with_run(files: &str, facts: [&str; 2], ask: impl FnOnce(&Run)) {
        let mut model = Model::default();
        let mut table = link_api::no_plugin_facts(&mut model);
        table.manifests = model::read(&mut model, facts[0]).unwrap();
        table.loaded = model::read(&mut model, facts[1]).unwrap();
        let paths: Vec<&str> = files.split(r#""filePath":""#).skip(1).map(|rest| rest.split('"').next().unwrap()).collect();
        model.list_files(paths);
        let files: List<FileAnalysis> = model::read(&mut model, files).unwrap();
        let files = files.of(&model).to_vec();
        let list: Vec<Plugin> = Language::ALL.iter().map(|language| Plugin { language: *language, hooks: &Hooks::NONE }).collect();
        ask(&Run::new(RunFacts { model: &model, files: &files, sub_projects: &[], table: &table }, &list));
    }
}

#[cfg(test)]
mod tests {
    use super::testing::with_run;
    use super::*;

    const FACTS: [&str; 2] = [
        r#"{"typescript":{"has":{}},"java":{"has":{},"lexicalClassRanges":true},"kotlin":{"has":{"collectionElementOf":true}},"protobuf":{"has":{},"apiContract":true},"sql":{"has":{},"schemaFormat":true},"robot":{"has":{},"testCasesAreNoLinkTarget":true}}"#,
        r#"{"swift":{"calls":{"has":{"isFunctionType":true},"resultApplication":{"members":["callAsFunction"]}}},"typescript":{},"java":{},"kotlin":{},"protobuf":{},"sql":{},"robot":{},"rust":{},"pascal":{},"scala":{},"go":{}}"#,
    ];

    /// Asks about the one file of a language. The two cut questions have an answer for the types that the tests write.
    #[track_caller]
    fn with_index<T>(language: &str, file: &str, ask: impl FnOnce(&Run, &SymbolIndex) -> T) -> T {
        let files = format!(r#"[{{"filePath":"club","language":"{language}",{file}}}]"#);
        let mut answer = None;
        with_run(&files, FACTS, |run| {
            let mut cut = CutAnswers::default();
            let language = run.files()[0].language as u32;
            for (written, element) in [("List<T>", Some("T")), ("T", None), ("Kit", None)] {
                cut.element_of.insert((language, run.texts.keep(written)), element.map(|element| run.texts.keep(element)));
            }
            for (written, function) in [("Kit", false), ("League.Handler", false), ("() -> Kit", true)] {
                cut.function_type.insert((language, run.texts.keep(written)), function);
            }
            answer = Some(ask(run, &build_symbol_index(run, &cut).unwrap()));
        });
        answer.expect("asked")
    }

    /// The entries of a table: the key, and the definition as `name@line` with the fields that say something.
    fn entries(run: &Run, index: &SymbolIndex, held: Held) -> Vec<String> {
        const FLAGS: [(u16, &str); 11] = [
            (SymbolDef::REEXPORT, "reexport"),
            (SymbolDef::TRAIT_AMBIGUOUS, "ambiguous"),
            (SymbolDef::UNCALLABLE, "uncallable"),
            (SymbolDef::EXPLICIT_ONLY, "explicit"),
            (SymbolDef::TRAIT_IMPL, "trait"),
            (SymbolDef::PRIVATE_MEMBER, "private"),
            (SymbolDef::OVERRIDES_BASE, "overrides"),
            (SymbolDef::RETURNS_OWN_CLASS, "own-class"),
            (SymbolDef::CLASS_LEVEL, "class-level"),
            (SymbolDef::COMPANION_ONLY, "companion"),
            (SymbolDef::RETURNS_INSTANCE, "instance"),
        ];
        let table = index.details.iter().filter(|detail| detail.held == held);
        let row = |detail: &SymbolDetail| {
            let key = (detail.file, detail.key);
            let def = match held {
                Held::Name => index.definitions.rows[*index.definitions.at.get(&key).unwrap() as usize].2,
                Held::Twin => *index.definitions.twin.get(&key).unwrap(),
                Held::Path => *index.definitions.qualified.get(&key).unwrap(),
                Held::NestedClass => *index.nested_classes.get(&key).unwrap(),
                _ => return run.texts.get(detail.key).to_string(),
            };
            let flags = FLAGS.iter().filter(|(flag, _)| def.has(*flag)).map(|(_, name)| format!(" {name}"));
            format!("{} {}@{}{}", run.texts.get(detail.key), run.texts.get(def.name), def.line, flags.collect::<String>())
        };
        table.map(row).collect()
    }

    /// What a file's names answer to.
    #[track_caller]
    fn names(language: &str, file: &str, wanted: &[&str]) {
        with_index(language, file, |run, index| assert_eq!(entries(run, index, Held::Name), wanted));
    }

    /// What is told of the definition of a name beside what a question reads.
    #[track_caller]
    fn told<T>(language: &str, file: &str, name: &str, tell: impl FnOnce(&Run, &Rest) -> T) -> T {
        with_index(language, file, |run, index| {
            let detail = index.details.iter().find(|detail| detail.held == Held::Name && run.texts.get(detail.key) == name);
            tell(run, &detail.expect("the name is in the index").rest)
        })
    }

    fn method(name: &str, line: u32, more: &str) -> String {
        format!(r#"{{"name":"{name}","line":{line},"endLine":{line}{more}}}"#)
    }

    /// A class `Club` with these methods.
    fn club(methods: &[String]) -> String {
        format!(r#""classes":[{{"name":"Club","line":1,"endLine":20,"methods":[{}]}}]"#, methods.join(","))
    }

    #[test]
    fn functions_classes_methods_and_exports_have_their_names() {
        let file = r#""functions":[{"name":"score","line":30,"endLine":31}],
            "classes":[{"name":"Club","line":1,"endLine":9,"methods":[{"name":"run","line":2,"endLine":3},{"name":"score","line":4,"endLine":5}]}],
            "exports":[{"name":"Club","kind":"class","line":1},{"name":"Kit","kind":"re-export","line":40},{"name":"limit","kind":"variable","line":41}]"#;
        let wanted =
            ["score score@30", "Club Club@1", "Club.run Club.run@2", "run Club.run@2", "Club.score Club.score@4", "Kit Kit@40 reexport", "limit limit@41"];
        names("typescript", file, &wanted);
    }

    #[test]
    fn a_schema_s_classes_and_a_case_of_a_test_are_no_target() {
        let classes = r#""classes":[{"name":"Club","line":1,"endLine":9,"methods":[{"name":"run","line":2,"endLine":3}]}],"exports":[{"name":"Club","kind":"function","line":1},{"name":"Kit","kind":"function","line":2}]"#;
        names("protobuf", classes, &["Kit Kit@2"]);
        names("sql", classes, &["Kit Kit@2"]);
        let functions = r#""functions":[
            {"name":"wins","line":1,"testCase":{"kind":"case"}},{"name":"league","line":2,"testCase":{"kind":"suite"}},{"name":"kick","line":3}],
            "exports":[{"name":"wins","kind":"function","line":1}]"#;
        names("robot", functions, &["league league@2", "kick kick@3"]);
        names("typescript", functions, &["wins wins@1", "league league@2", "kick kick@3"]);
    }

    #[test]
    fn a_class_level_member_stands_beside_an_instance_one() {
        let (own, shared) = (method("open", 2, ""), method("open", 5, r#","classLevel":true"#));
        let later = method("open", 6, r#","classLevel":true"#);
        let beside = ["Club Club@1", "Club.open Club.open@2", "open Club.open@2", "Club.self.open Club.open@5 class-level"];
        names("typescript", &club(&[own.clone(), shared.clone()]), &beside);
        // Whichever is first; the bare name is the first one's.
        let turned = ["Club Club@1", "Club.open Club.open@2", "open Club.open@5", "Club.self.open Club.open@5 class-level"];
        names("typescript", &club(&[shared.clone(), own.clone()]), &turned);
        names("typescript", &club(&[shared.clone(), later.clone()]), &["Club Club@1", "Club.open Club.open@6 class-level", "open Club.open@5"]);
        let folded = ["Club Club@1", "Club.open Club.open@2", "open Club.open@2", "Club.self.open Club.open@6 class-level"];
        names("typescript", &club(&[own, shared, later]), &folded);
    }

    #[test]
    fn an_explicit_implementation_never_displaces_the_own_member() {
        let (own, explicit) = (method("rank", 2, ""), method("rank", 5, r#","explicitInterface":"IRanked""#));
        let wanted = ["Club Club@1", "Club.rank Club.rank@2", "rank Club.rank@2"];
        names("typescript", &club(&[own.clone(), explicit.clone()]), &wanted);
        names("typescript", &club(&[explicit.clone(), own.clone()]), &wanted);
        // What it stored first is no overload of the other.
        assert!(told("typescript", &club(&[explicit.clone(), own]), "Club.rank", |_, rest| rest.overloads.is_none()));
        names("typescript", &club(&[explicit]), &["Club Club@1", "Club.rank Club.rank@5 explicit", "rank Club.rank@5 explicit"]);
    }

    #[test]
    fn an_inherent_method_goes_before_a_trait_s() {
        let named = |line| method("name", line, r#","traitImpl":"Named""#);
        let own = method("name", 2, r#","restrictedTo":"crate""#);
        names("rust", &club(&[own.clone(), named(5)]), &["Club Club@1", "Club.name Club.name@2", "name Club.name@2"]);
        assert_eq!(told("rust", &club(&[own.clone(), named(5)]), "Club.name", |_, rest| rest.restricted_to), None, "the trait's is reached from outside");
        assert!(told("rust", &club(&[own]), "Club.name", |_, rest| rest.restricted_to).is_some());
        names("rust", &club(&[named(2), named(5)]), &["Club Club@1", "Club.name Club.name@2 ambiguous trait", "name Club.name@2"]);
    }

    #[test]
    fn overloads_keep_what_they_all_say() {
        let both = r#","visibility":"private","overrides":true,"returnsInstance":true,"returnsOwnClass":true"#;
        names(
            "typescript",
            &club(&[method("pick", 2, both)]),
            &["Club Club@1", "Club.pick Club.pick@2 private overrides own-class instance", "pick Club.pick@2"],
        );
        let two = [method("pick", 2, both), method("pick", 5, both)];
        names("typescript", &club(&two), &["Club Club@1", "Club.pick Club.pick@5 private overrides instance", "pick Club.pick@2"]);
        let one = [method("pick", 2, both), method("pick", 5, "")];
        names("typescript", &club(&one), &["Club Club@1", "Club.pick Club.pick@5", "pick Club.pick@2"]);
    }

    #[test]
    fn overloads_are_listed_in_their_order() {
        let of = |count: usize, returned: &str| format!(r#","params":[{}],"returnType":"{returned}""#, vec!["{}"; count].join(","));
        let three = club(&[method("pick", 2, &of(1, "Kit")), method("pick", 5, &of(2, "Kit")), method("pick", 7, &of(0, "Badge"))]);
        told("typescript", &three, "Club.pick", |run, rest| {
            let list = rest.overloads.as_ref().expect("overloads").borrow();
            let listed: Vec<_> = list.iter().map(|one| (one.arity, run.texts.get(one.returned.unwrap()))).collect();
            assert_eq!(listed, [(1, "Kit"), (2, "Kit"), (0, "Badge")]);
            assert_eq!((rest.first, rest.return_type), (None, None), "they return two types");
        });
        told("typescript", &club(&[method("pick", 2, &of(1, "Kit"))]), "Club.pick", |run, rest| {
            assert_eq!(rest.first.map(|first| first.arity), Some(1));
            assert_eq!(rest.return_type.flatten().map(|text| run.texts.get(text)), Some("Kit"));
        });
    }

    #[test]
    fn overloads_share_a_type_that_only_a_mark_tells_apart() {
        let returned = |one: &str, other: &str| {
            let of = |written: &str| if written.is_empty() { String::new() } else { format!(r#","returnType":"{written}""#) };
            let two = club(&[method("pick", 2, &of(one)), method("pick", 5, &of(other))]);
            told("typescript", &two, "Club.pick", |run, rest| rest.return_type.map(|said| said.map(|text| run.texts.get(text).to_string())))
        };
        assert_eq!(returned("Kit", "Kit"), Some(Some("Kit".into())));
        assert_eq!(returned("Kit?", " Kit "), Some(Some("Kit".into())));
        assert_eq!(returned("Kit!", "Kit?"), Some(Some("Kit".into())));
        assert_eq!(returned("Kit??", "Kit"), None, "one mark goes");
        assert_eq!(returned("Kit", ""), None);
        assert_eq!(returned("", ""), Some(None));
    }

    #[test]
    fn a_property_whose_type_is_no_function_s_is_not_called() {
        let property = |written: &str, more: &str| method("crest", 2, &format!(r#","property":true,"returnType":"{written}"{more}"#));
        let call = method("crest", 5, "");
        let kept = |methods: &[String], more: &str, wanted: &str| {
            names(
                "swift",
                &format!("{}{more}", club(methods)),
                &["Club Club@1", &format!("Club.crest Club.crest@{wanted}"), &format!("crest Club.crest@{wanted}")],
            )
        };
        kept(&[property("Kit", "")], "", "2 uncallable");
        kept(&[property("() -> Kit", "")], "", "2");
        kept(&[property("Kit", r#","heldClosure":true"#)], "", "2");
        // It is no overload of a function, whichever comes first.
        kept(&[property("Kit", ""), call.clone()], "", "5");
        kept(&[call, method("crest", 7, r#","property":true,"returnType":"Kit""#)], "", "5");
        // One name in the type is an alias of a function type.
        kept(&[property("League.Handler", "")], "", "2 uncallable");
        kept(&[property("League.Handler", "")], r#","functionTypeAliases":["Handler"]"#, "2");
        // A language that does not say which types are a function's.
        names("typescript", &club(&[property("Kit", "")]), &["Club Club@1", "Club.crest Club.crest@2", "crest Club.crest@2"]);
    }

    #[test]
    fn a_type_is_callable_by_its_member_or_its_supertype_s() {
        let files = r#"[
            {"filePath":"a","language":"swift","classes":[{"name":"League.Rule","methods":[{"name":"callAsFunction"}]},{"name":"Kit"}]},
            {"filePath":"b","language":"swift","functionTypeAliases":["Handler"],"classes":[{"name":"Offside","implements":["Ranked","League.Rule"]},{"name":"Late","extends":"Offside"}]},
            {"filePath":"c","language":"java","classes":[{"name":"Whistle","methods":[{"name":"callAsFunction"}]}]}]"#;
        with_run(files, FACTS, |run| {
            let names = callable_type_names(run, Language::Swift);
            let known = ["Rule", "Handler", "Offside", "Late", "Kit", "Whistle", "League.Rule"].map(|name| names.contains(name));
            assert_eq!(known, [true, true, true, true, false, false, false]);
        });
    }

    #[test]
    fn the_last_name_is_behind_every_separator() {
        for name in ["Club", "League::Club", "league.Club", "League\\Cup\\Club", "League::Cup.Club"] {
            assert_eq!(last_name_of(name), "Club");
        }
        assert_eq!(last_name_of("League:Club"), "League:Club");
    }

    #[test]
    fn a_question_without_an_answer_stops() {
        let files = r#"[{"filePath":"club","language":"swift","classes":[{"name":"Club","methods":[{"name":"crest","property":true,"returnType":"Kit"}]}]}]"#;
        with_run(files, FACTS, |run| {
            let asked = build_symbol_index(run, &CutAnswers::default()).err().expect("no answer");
            assert_eq!((asked.hook, asked.language), ("calls.is_function_type", Language::Swift));
        });
        let files = r#"[{"filePath":"club","language":"kotlin","functions":[{"name":"first","returnType":"T","params":[{"name":"all","type":"List<T>"}]}]}]"#;
        with_run(files, FACTS, |run| {
            let asked = build_symbol_index(run, &CutAnswers::default()).err().expect("no answer");
            assert_eq!((asked.hook, asked.language), ("collection_element_of", Language::Kotlin));
        });
    }

    #[test]
    fn a_function_tells_which_parameter_it_returns() {
        let passes = |language: &str, params: &[&str], returned: &str| {
            let params: Vec<String> = params.iter().map(|written| format!(r#"{{"name":"a","type":"{written}"}}"#)).collect();
            let file = format!(r#""functions":[{{"name":"first","line":1,"returnType":"{returned}","params":[{}]}}]"#, params.join(","));
            told(language, &file, "first", |_, rest| (rest.passes_through, rest.passes_element))
        };
        assert_eq!(passes("kotlin", &["Kit", " T "], "T"), (Some(1), None));
        assert_eq!(passes("kotlin", &["Kit", "List<T>"], "T"), (None, Some(1)));
        assert_eq!(passes("kotlin", &["List<T>", "T"], "T"), (Some(1), None), "the type itself goes before its elements");
        assert_eq!(passes("typescript", &["List<T>"], "T"), (None, None));
        assert_eq!(passes("kotlin", &["List<T>"], "List<T>"), (None, None), "it is not one name");
        let two = r#""functions":[{"name":"first","line":1,"returnsModule":"cup","returnsOwnClass":true},{"name":"first","line":5,"returnsModule":"cup","returnsOwnClass":true}]"#;
        names("typescript", two, &["first first@5"]);
        assert!(told("typescript", two, "first", |_, rest| rest.returns_module.is_none()));
    }

    #[test]
    fn a_type_is_one_name_by_its_letters() {
        let files = ["T", " $own ", "_a1", "9x", "", "Élan", "a b"].map(|written| format!(r#"{{"name":"f","returnType":"{written}"}}"#));
        with_run(&format!(r#"[{{"filePath":"club","language":"go","functions":[{},{{"name":"f"}}]}}]"#, files.join(",")), FACTS, |run| {
            let functions = run.files()[0].functions.of(run.model());
            let named: Vec<_> = functions.iter().map(|function| named_return(run, function)).collect();
            assert_eq!(named, [Some("T"), Some("$own"), Some("_a1"), None, None, None, None, None]);
        });
    }

    #[test]
    fn type_parameters_of_overloads_are_joined() {
        let two =
            r#""functions":[{"name":"map","line":1,"typeParameterNames":["T","U"]},{"name":"map","line":2,"generic":{"typeParams":["U","V"],"params":[]}}]"#;
        told("typescript", two, "map", |run, rest| {
            assert_eq!(rest.type_parameter_names.iter().map(|name| run.texts.get(*name)).collect::<Vec<_>>(), ["T", "U", "V"]);
            assert!(rest.generic.is_none(), "it is the first declaration's alone");
        });
    }

    #[test]
    fn a_property_answers_with_the_method_that_reads_it() {
        let file = |accessor: &str| {
            format!(
                r#""classes":[{{"name":"Club","line":1,"endLine":9,"methods":[{{"name":"GetPoints","line":2}}],"properties":[{{"name":"Points","readAccessor":"{accessor}"}},{{"name":"GetPoints","readAccessor":"GetPoints"}}]}}]"#
            )
        };
        let own = ["Club Club@1", "Club.GetPoints Club.GetPoints@2", "GetPoints Club.GetPoints@2"];
        names("pascal", &file("GetPoints"), &[&own[..], &["Club.Points Club.GetPoints@2"]].concat());
        names("pascal", &file("GetRank"), &own);
    }

    /// The classes with their methods, and what two of them declare without either being the definition.
    #[track_caller]
    fn bare(classes: &str, wanted: &[&str], several: &[&str]) {
        with_index("typescript", &format!(r#""classes":[{classes}]"#), |run, index| {
            let own = |entry: &String| !entry.split(' ').next().is_some_and(|key| key.contains('.') || key.starts_with(|c: char| c.is_uppercase()));
            assert_eq!(entries(run, index, Held::Name).into_iter().filter(own).collect::<Vec<_>>(), wanted);
            assert_eq!(entries(run, index, Held::Several), several);
            for name in several {
                assert!(index.several_declared(run.files()[0].file_path, run.texts.keep(name)));
            }
        });
    }

    #[test]
    fn a_name_that_two_unrelated_classes_declare_means_none() {
        let away = r#"{"name":"Away","line":11,"endLine":19,"methods":[{"name":"kick","line":12},{"name":"rest","line":13}]BASE}"#;
        let home = r#"{"name":"Home","line":1,"endLine":9,"methods":[{"name":"kick","line":2}]}"#;
        bare(&format!("{home},{}", away.replace("BASE", "")), &["rest Away.rest@13"], &["kick"]);
        // Of one family it is the root's, though the subclass was declared first.
        let below = away.replace("BASE", r#","extends":"league.Home<T>""#);
        bare(&format!("{home},{below}"), &["kick Home.kick@2", "rest Away.rest@13"], &[]);
        bare(&format!("{below},{home}"), &["kick Home.kick@2", "rest Away.rest@13"], &[]);
        // Each descends from the other.
        let around = home.replace("}]}", r#"}],"extends":"Away"}"#);
        bare(&format!("{around},{below}"), &["kick Home.kick@2", "rest Away.rest@13"], &[]);
    }

    #[test]
    fn a_family_holds_the_interface_a_class_answers_to_and_the_class_around_it() {
        let ranked = r#"{"name":"Ranked","kind":"interface","line":1,"endLine":4,"methods":[{"name":"rank","line":2}]}"#;
        let club = r#"{"name":"Club","line":11,"endLine":19,"methods":[{"name":"rank","line":12}]BASE}"#;
        bare(&format!("{ranked},{}", club.replace("BASE", "")), &["rank Ranked.rank@2"], &[]);
        bare(&format!("{ranked},{}", club.replace("BASE", r#","implements":["Ranked"]"#)), &["rank Ranked.rank@2"], &[]);
        let two = ranked.replace(r#"{"name":"rank","line":2}"#, r#"{"name":"rank","line":2},{"name":"score","line":3}"#);
        bare(&format!("{two},{}", club.replace("BASE", "")), &["score Ranked.score@3"], &["rank"]);
        let nested = r#"{"name":"Club","line":1,"endLine":19,"methods":[{"name":"rank","line":9}]},{"name":"Kit","line":2,"endLine":5,"methods":[{"name":"rank","line":3}]}"#;
        bare(nested, &["rank Club.rank@9"], &[]);
    }

    #[test]
    fn a_constructor_with_a_name_is_reached_through_its_type() {
        bare(
            r#"{"name":"Match","line":1,"endLine":9,"methods":[{"name":"friendly","line":2,"isConstructor":true},{"name":"play","line":3}]}"#,
            &["play Match.play@3"],
            &[],
        );
    }

    #[test]
    fn twins_and_nested_classes_have_keys_of_their_own() {
        let file = r#""classes":[
            {"name":"Garage","line":1,"endLine":9},{"name":"Table","line":2,"endLine":5,"methods":[{"name":"rank","line":3}]},
            {"name":"Table","line":11,"endLine":15,"methods":[{"name":"rank","line":12},{"name":"sum","line":13}]}]"#;
        with_index("java", file, |run, index| {
            assert_eq!(entries(run, index, Held::Name)[1..4], ["Table Table@11", "Table.rank Table.rank@12", "rank Table.rank@3"]);
            let twins = ["Table@L2 Table@2", "Table@L2.rank Table.rank@3", "Table@L11 Table@11", "Table@L11.rank Table.rank@12", "Table@L11.sum Table.sum@13"];
            assert_eq!(entries(run, index, Held::Twin), twins);
            assert_eq!(entries(run, index, Held::Path), ["Garage.Table.rank Table.rank@3"]);
            assert_eq!(entries(run, index, Held::NestedClass), ["Garage.Table Table@2"]);
            let get = |key: &str| index.get(run.files()[0].file_path, run.texts.keep(key)).map(|def| def.line);
            assert_eq!([get("Table@L2"), get("Garage.Table.rank"), get("Garage.Table"), get("Badge")], [Some(2), Some(3), None, None]);
            assert_eq!(entries(run, index, Held::Keyed), [""]);
        });
        // The path of `@Lock` looks like the key of a twin, and no twin has it.
        with_index("java", &file.replace("Table", "@Lock"), |run, index| {
            assert_eq!(entries(run, index, Held::Path), ["Garage.@Lock.rank @Lock.rank@3"]);
            assert!(index.get(run.files()[0].file_path, run.texts.keep("Garage.@Lock.rank")).is_none());
        });
        with_index("java", r#""classes":[{"name":"Garage","line":1,"endLine":9}]"#, |run, index| assert!(entries(run, index, Held::Keyed).is_empty()));
    }

    #[test]
    fn an_exported_alias_forwards() {
        let file = r#""functions":[{"name":"kick","line":1}],"exports":[{"name":"pass","kind":"function","line":2},{"name":"kick","kind":"function","line":1}],"nameAliases":[{"name":"pass","target":"kick","line":2},{"name":"kick","target":"shoot","line":3},{"name":"shot","target":"kick","line":4}]"#;
        names("typescript", file, &["kick kick@1", "pass pass@2 reexport"]);
    }

    #[test]
    fn a_companion_s_member_is_not_reached_from_a_value() {
        let file = r#""classes":[{"name":"Club","line":1,"endLine":9,"companionObject":true,"methods":[{"name":"of","line":2},{"name":"flatMap","line":3,"localTo":{"line":3,"endLine":4,"column":1,"endColumn":2}}]}]"#;
        names("scala", file, &["Club Club@1", "Club.of Club.of@2 companion", "of Club.of@2", "Club.flatMap Club.flatMap@3", "flatMap Club.flatMap@3"]);
    }
}
