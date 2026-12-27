//! Whether a type that is written by its path is the class of a file, and what a value of it can have.

use super::memo::MayHold;
use crate::basics::limits::MAX_BASE_DEPTH;
use crate::basics::names::{before_generics, before_last};
use crate::groups::add_once;
use crate::tables::type_leaf;
use crate::{Cx, Res, TypeRef};
use link_api::Text;
use model::{says, trim, FileId, Language};

/// The steps of a path, whether `::` or a point separates them.
fn steps(path: &str) -> impl Iterator<Item = &str> {
    path.split("::").flat_map(|part| part.split('.'))
}

/// The classes around a member, as its definition is called: `Garage` of `Garage.park(int)`, empty for none.
fn owner_path(member: &str) -> &str {
    let bare = member.find(['(', '#']).map_or(member, |at| &member[..at]);
    before_last(bare, ".")
}

impl Cx<'_, '_> {
    /// Whether the declared type of a receiver, written bare or behind its namespace or package (`Car`, `garage::Car`), names
    /// the class of the file that declares the member (`Car.park`).
    // port: src/core/symbol-linker.ts#declaredNamesOwner@9c180713ff3f
    pub(crate) fn declared_names_owner(self, declared: Text, file: FileId, def_name: Text) -> Res<bool> {
        let texts = &self.run.texts;
        let owner = owner_path(texts.get(def_name));
        // A name without a point has no owner; one that begins with it has an empty one.
        let has_owner = texts.get(def_name).split(['(', '#']).next().is_some_and(|bare| bare.contains('.'));
        Ok(has_owner && self.written_path_names(texts.get(declared), file, owner))
    }

    /// Whether a written type names the class of the file whose path there is `path`, with what stands around it: the namespace
    /// that the class states, else the package of the file. The names agree from the last one up, and the path confirms each
    /// one that is written: `rival::Car` is no project class `Car`, while a bare `Car` is any.
    // port: src/core/symbol-linker.ts#writtenPathNames@182e69156291
    fn written_path_names(self, declared: &str, file: FileId, path: &str) -> bool {
        let (run, texts) = (self.run, &self.run.texts);
        let bare = before_generics(declared);
        let written: Vec<&str> = steps(bare).map(trim).filter(|step| !step.is_empty()).collect();
        let mut owner: Vec<&str> = path.split('.').collect();
        if written.len() > owner.len() {
            let class = texts.find(owner[0]).and_then(|class| self.tables.class_at.get(file, class));
            let stated = class.and_then(|class| run.class_namespace(class.of(run.model())));
            let scope = stated.or_else(|| run.analysis(file).package_name(run.model()).map(Text::from)).and_then(Text::said);
            let around = scope.into_iter().flat_map(|scope| steps(texts.get(scope)));
            owner = around.chain(owner).collect();
        }
        !written.is_empty() && owner.ends_with(&written)
    }

    /// Whether a value of the declared type can still have the member of another class: the type is the project's alias for that
    /// class, or one whose bases reach it by their names, or that hands the access to its members on, or a base of it is a
    /// type that no class stands for. The unlikeness of the two names then speaks against nothing.
    // port: src/core/symbol-linker.ts#declaredMayHold@1e737af7edf3
    pub(crate) fn declared_may_hold(self, declared: Text, def_name: Text, from: FileId, language: Language) -> Res<bool> {
        let texts = &self.run.texts;
        let owner = type_leaf(owner_path(texts.get(def_name)));
        if owner.is_empty() {
            return Ok(false);
        }
        let owner = texts.keep(owner);
        let memo = &self.caches.rules.modules.declared_may_hold;
        memo.get_or_try(MayHold { file: from, declared, owner }, || self.reaches_by_name(declared, owner, from, language))
    }

    fn reaches_by_name(self, declared: Text, owner: Text, from: FileId, language: Language) -> Res<bool> {
        let (model, texts) = (self.run.model(), &self.run.texts);
        let leaf = |written: Text| texts.keep(type_leaf(texts.get(written)));
        let written = leaf(declared);
        let named = leaf(self.dealias(written, from, None)?);
        // The declared class itself is judged by the path it is written by; an alias, by what it stands for.
        if named != written && named == owner {
            return Ok(true);
        }
        let mut queue = vec![named];
        let mut at = 0;
        while let Some(&name) = queue.get(at).filter(|_| at < MAX_BASE_DEPTH * 4) {
            let is_first = at == 0;
            at += 1;
            if !is_first && name == owner {
                return Ok(true);
            }
            if name == Text::EMPTY || queue[..at - 1].contains(&name) {
                continue;
            }
            for &file in self.tables.class_files.of(name) {
                let Some(class) = self.tables.class_at.get(file, name) else { continue };
                // The declared class is that of the project only where the path it is written by names it.
                if is_first && named == written && !self.written_path_names(texts.get(declared), file, texts.get(name)) {
                    continue;
                }
                let class = class.of(model);
                if class.opaque_base(model).is_some() {
                    return Ok(true);
                }
                queue.extend(self.forwarded_classes(language, file, name)?.iter().map(|class| class.name));
                let bases = class.extends.iter().chain(class.implements.of(model)).copied().filter(|base| says(Some(*base)));
                for base in bases {
                    queue.push(leaf(self.dealias(leaf(base.into()), file, None)?));
                }
            }
        }
        Ok(false)
    }

    /// The classes of the project that the class hands the access to its members on to (`Car* operator->()`), by the type that
    /// the method is written to return. A type of a library, or a parameter of the class itself, is none.
    // port: src/core/symbol-linker.ts#forwardedClasses@f03edadb875b
    pub(crate) fn forwarded_classes(self, language: Language, file: FileId, name: Text) -> Res<Vec<TypeRef>> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let mut found = Vec::new();
        let Some(forwarders) = run.facts_for(language).and_then(|stated| stated.member_forwarders) else { return Ok(found) };
        let Some(class) = self.tables.class_at.get(file, name) else { return Ok(found) };
        let class = class.of(model);
        for method in class.methods.of(model) {
            if !forwarders.of(model).contains(&method.name) {
                continue;
            }
            let written = method.declared_return_type(model).or(method.return_type).map(|written| run.text(written));
            let Some(bare) = self.receiver_type_name(written, language, false) else { continue };
            if class.type_parameters(model).is_some_and(|own| own.of(model).iter().any(|one| *one == bare)) {
                continue;
            }
            let path = self.written_type_path(written, texts.get(bare), language);
            let path = path.as_deref().unwrap_or(texts.get(bare));
            let leaf = texts.keep(type_leaf(path));
            let named = self.tables.class_files.of(leaf).iter().filter(|file| self.written_path_names(path, **file, texts.get(leaf)));
            named.for_each(|file| add_once(&mut found, TypeRef { name: leaf, file: *file }));
        }
        Ok(found)
    }
}
