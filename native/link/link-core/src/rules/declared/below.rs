//! The classes below a class, and the methods that they give instead of its own.

use crate::basics::limits::MAX_BASE_DEPTH;
use crate::classes::Hit;
use crate::tables::{bare_class_name, Implementation, InterfaceEntry};
use crate::{Cx, Res, TypeRef};
use link_api::{once_or_try, NumberMap, NumberSet, Text};
use link_shared::only;
use model::{ClassInfo, ClassInfoKind, FileId, Id};

impl<'r, 'm> Cx<'r, 'm> {
    /// The name of the member with its class. `None`: no table has it, in no case.
    pub(super) fn member_text(self, class: TypeRef, method: Text) -> Option<Text> {
        let run = self.run;
        self.member_name(class.name, method).or_else(|| {
            let folds = self.callables_fold_case(run.language_of(class.file));
            folds.then(|| run.texts.member(class.name, method))
        })
    }

    pub(crate) fn member_hit(self, class: TypeRef, method: Text) -> Option<Hit> {
        self.member_symbol(class, method).map(|def| Hit::of(class.file, def))
    }

    /// The name of the class by which it is told from its namesakes with other numbers of type parameters, where there are any
    /// in the run; else its name.
    // port: src/core/symbol-linker.ts#countNameOf@d3631d784ea4
    pub(crate) fn count_name_of(self, file: FileId, class: Id<ClassInfo>) -> Text {
        let (run, name) = (self.run, self.run.class_name(class.of(self.run.model())));
        if !self.tables.arity_twins.has(name) {
            return name;
        }
        run.analysis(file).classes.place_of(class).map_or(name, |place| self.twins(file).count_twin_name(run, place))
    }

    /// The class of the name whose lines hold the line, the innermost of several: by its own key where its number of type
    /// parameters tells it from a namesake of the file, else by its name.
    // port: src/core/symbol-linker.ts#countTwinAt@b14ab34e2b5b
    pub(crate) fn count_twin_at(self, file: FileId, name: Text, line: u32) -> Text {
        if !self.tables.arity_twins.has(name) {
            return name;
        }
        let model = self.run.model();
        let mut inner: Option<Id<ClassInfo>> = None;
        for id in self.class_parts_named(file).of(name) {
            let class = id.of(model);
            let holds = class.line <= line && line <= class.end_line;
            if holds && inner.is_none_or(|known| class.line > known.of(model).line) {
                inner = Some(id);
            }
        }
        inner.map_or(name, |class| self.count_name_of(file, class))
    }

    /// The classes that the names of the files mean, those with a twin each by its own key.
    // port: src/core/symbol-linker.ts#declaredClasses@3e7b57490723
    pub(crate) fn declared_classes(self) -> impl Iterator<Item = (TypeRef, Id<ClassInfo>)> + use<'r, 'm> {
        let model = self.run.model();
        let by_key = [(&self.tables.class_at.own, false), (self.tables.class_at.twin(), true)];
        by_key.into_iter().flat_map(move |(classes, own_keys)| {
            classes.rows().iter().filter_map(move |((file, _), id)| {
                let (class, name) = (id.of(model), self.count_name_of(*file, *id));
                ((name != self.run.class_name(class)) == own_keys).then_some((TypeRef { name, file: *file }, *id))
            })
        })
    }

    /// The classes by the class that they extend, each base where the walk up to it finds it. A bare name that several classes of
    /// a file have is any of them.
    // port: src/core/symbol-linker.ts#buildSubclassIndex@536d317946dd
    pub(crate) fn subclasses(self) -> Res<&'r NumberMap<TypeRef, Vec<TypeRef>>> {
        once_or_try(&self.caches.rules.declared.subclasses, || {
            let mut below: NumberMap<TypeRef, Vec<TypeRef>> = NumberMap::default();
            for (class, id) in self.declared_classes() {
                let info = id.of(self.run.model());
                let Some(written) = info.extends.filter(|_| info.kind != Some(ClassInfoKind::Interface)) else { continue };
                let written = self.run.text(written);
                let base = bare_class_name(written);
                if base.is_empty() {
                    continue;
                }
                let base = self.run.texts.keep(base);
                let Some(file) = self.file_of_supertype(written, class.file, Some(id), None)? else { continue };
                let twin = self.arity_twin(class.file, Some(info.line), Some(written), file, base);
                if let Some(twin) = twin {
                    below.entry(twin).or_default().push(class);
                }
                if twin.is_none_or(|twin| twin.name != base) {
                    let file = twin.map_or(file, |twin| twin.file);
                    below.entry(TypeRef { name: base, file }).or_default().push(class);
                }
            }
            Ok(below)
        })
    }

    /// The classes right below this one.
    pub(crate) fn right_below(self, class: TypeRef) -> Res<&'r [TypeRef]> {
        Ok(self.subclasses()?.get(&class).map_or(&[], Vec::as_slice))
    }

    /// The name by which an implementation is looked up.
    // port: src/core/symbol-linker.ts#countTwinKey@503f5119c5e6
    pub(crate) fn count_twin_key(self, class: Text, twin_key: Option<Text>) -> Text {
        twin_key.filter(|_| self.tables.arity_twins.has(class)).unwrap_or(class)
    }

    /// Whether the class has the method only without a body.
    // port: src/core/symbol-linker.ts#isAbstractMethod@1415b7049bd3
    pub(crate) fn is_abstract_method(self, class: TypeRef, method: Text) -> bool {
        let model = self.run.model();
        let mut declared = self.class_info(class).map_or(&[][..], |class| class.methods.of(model)).iter().filter(|own| own.name == method).peekable();
        declared.peek().is_some() && declared.all(|own| own.r#abstract(model).is_some())
    }

    /// The bodies of the method in the namesakes of the class that extend it (`class Outcome<T, R> : Outcome<T>`): under the
    /// one name, a value of the interface may be either.
    // port: src/core/symbol-linker.ts#namesakeOverrides@726a8b93ce02
    pub(crate) fn namesake_overrides(self, class: TypeRef, twin_key: Option<Text>, method: Text) -> Res<Vec<Hit>> {
        if !self.tables.arity_twins.has(class.name) {
            return Ok(Vec::new());
        }
        let mut found = Vec::new();
        for below in self.right_below(TypeRef { name: self.count_twin_key(class.name, twin_key), file: class.file })? {
            if self.plain(below.name) == class.name && !self.is_abstract_method(*below, method) {
                found.extend(self.member_hit(*below, method));
            }
        }
        Ok(found)
    }

    /// Whether an interface that extends this one, at any depth, has an implementation beside `only` and the classes that
    /// extend it. A double of a test counts for a test. `seen` holds the interfaces that were asked.
    // port: src/core/symbol-linker.ts#implementedBelow@4e05e5d41945
    pub(super) fn implemented_below(
        self,
        interface: &'r InterfaceEntry,
        only: &Implementation,
        for_test: bool,
        seen: &mut Vec<&'r InterfaceEntry>,
    ) -> Res<bool> {
        seen.push(interface);
        let base = TypeRef { name: self.count_twin_key(only.class, only.twin_key), file: only.file };
        for id in &interface.extended_by {
            let below = self.tables.interfaces.at(*id);
            if seen.iter().any(|one| std::ptr::eq(*one, below)) {
                continue;
            }
            for one in below.impls.iter().filter(|one| for_test || !self.is_test_support(one.file)) {
                let class = TypeRef { name: self.count_twin_key(one.class, one.twin_key), file: one.file };
                if !self.base_chain(class)?.contains(&base) {
                    return Ok(true);
                }
            }
            if self.implemented_below(below, only, for_test, seen)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The method in the one class below this one that declares it, where the way down is asked no further than to the nearest
    /// that does. A class of a test counts for a test.
    // port: src/core/symbol-linker.ts#overrideBelow@9ba99afe98fd
    pub(super) fn override_below(self, class: TypeRef, method: Text, for_test: bool) -> Res<Option<Hit>> {
        let (mut seen, mut level, mut found) = (vec![class], vec![class], Vec::new());
        for _ in 0..MAX_BASE_DEPTH {
            if found.len() >= 2 {
                break;
            }
            let mut next = Vec::new();
            for above in level {
                for below in self.right_below(above)? {
                    if seen.contains(below) {
                        continue;
                    }
                    seen.push(*below);
                    if !for_test && self.is_test_support(below.file) {
                        continue;
                    }
                    match self.member_hit(*below, method) {
                        Some(hit) => found.push(hit),
                        None => next.push(*below),
                    }
                }
            }
            level = next;
        }
        Ok(only(found))
    }

    /// The classes at any depth below this one that a value can be of: no abstract class and no interface. A class of a test
    /// counts for a test, and so does what is below it.
    // port: src/core/symbol-linker.ts#concreteBelow@7c070c98fd37
    pub(super) fn concrete_below(self, class: TypeRef, for_test: bool) -> Res<Vec<TypeRef>> {
        let model = self.run.model();
        let (mut level, mut concrete) = (vec![class], Vec::new());
        let mut seen = NumberSet::default();
        seen.insert(class);
        for _ in 0..MAX_BASE_DEPTH {
            let mut next = Vec::new();
            for above in level {
                for below in self.right_below(above)? {
                    if !seen.insert(*below) || !for_test && self.is_test_support(below.file) {
                        continue;
                    }
                    next.push(*below);
                    let is_concrete = |class: &ClassInfo| class.r#abstract(model).is_none() && class.kind != Some(ClassInfoKind::Interface);
                    if self.class_info(*below).is_some_and(is_concrete) {
                        concrete.push(*below);
                    }
                }
            }
            level = next;
        }
        Ok(concrete)
    }

    /// The method that the class writes for this interface by its name.
    // port: src/core/symbol-linker.ts#explicitImplementation@842419730243
    pub(super) fn explicit_implementation(self, class: TypeRef, interface: Text, method: Text) -> Option<Hit> {
        self.explicit_implementations(class, self.run.texts.get(interface), method).first().copied()
    }
}
