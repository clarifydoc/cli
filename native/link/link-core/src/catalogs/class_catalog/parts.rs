//! The declaration that a part of a type adds to: the one that the file of the part names, never a namesake.

use crate::classes::declaration::{is_type_part, namespace_holds};
use crate::languages::imports_share_scope;
use crate::{Cx, Res};
use link_api::{NumberMap, Text};
use model::{ClassInfo, FileId, Id, ImportInfo};

/// The declaration of a type (`PartDeclaration`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Declaration {
    pub file: FileId,
    pub class: Id<ClassInfo>,
    /// Whether every step to it is an import that binds the name or a paired prototype, no guess.
    pub stated: bool,
}

/// What each file and name of one question led to. None while the answer is looked for, so a circle ends, and where there is none.
pub(crate) type Reached = NumberMap<(FileId, Text), Option<Declaration>>;

impl Cx<'_, '_> {
    /// The declaration of the type that the file writes. A part is none.
    // port: src/core/symbol-linker.ts#declarationIn@4344ef7dd198
    pub(crate) fn declaration_in(self, file: FileId, name: Text) -> Res<Option<Declaration>> {
        let class = self.class_parts_named(file).of(name).find(|class| !is_type_part(self.run, class.of(self.run.model())));
        Ok(class.map(|class| Declaration { file, class, stated: false }))
    }

    /// The declaration that the file of a part names, whoever calls: its own, the one in the header that its definitions pair
    /// with, or what it includes or imports.
    // port: src/core/symbol-linker.ts#declarationPartNames@65fbb8c45a53
    pub(crate) fn declaration_part_names(self, part: Id<ClassInfo>, file: FileId) -> Res<Option<Declaration>> {
        let name = self.run.class_name(part.of(self.run.model()));
        if let Some(near) = self.declaration_in(file, name)? {
            return Ok(Some(Declaration { stated: true, ..near }));
        }
        if let Some(header) = self.paired_declaration(part, name)? {
            return Ok(Some(Declaration { stated: true, ..header }));
        }
        match imports_share_scope(self.run, self.run.language_of(file)) {
            true => self.included_declaration(part, file),
            false => self.imported_declaration(file, name, &mut Reached::default()),
        }
    }

    /// The declaration in the header that a definition of the part pairs with.
    // port: src/core/symbol-linker.ts#pairedDeclaration@7e9296ddbeaa
    pub(crate) fn paired_declaration(self, part: Id<ClassInfo>, name: Text) -> Res<Option<Declaration>> {
        let model = self.run.model();
        let paired = part.of(model).methods.of(model).iter().find_map(|method| method.paired_with(model));
        match paired.and_then(|paired| self.run.file(self.run.text(paired.of(model).file))) {
            Some(header) => self.declaration_in(header, name),
            None => Ok(None),
        }
    }

    /// The one declaration that a part in `file` adds to among the files that one includes, directly or not. Of several it is
    /// the one that holds something.
    // port: src/core/symbol-linker.ts#includedDeclaration@eca966641873
    pub(crate) fn included_declaration(self, part: Id<ClassInfo>, file: FileId) -> Res<Option<Declaration>> {
        let model = self.run.model();
        let part = part.of(model);
        let name = self.run.class_name(part);
        let mut included = Vec::new();
        for other in self.tables.class_files.of(name).iter().filter(|other| **other != file) {
            if self.include_closure(file)?.contains(*other) {
                included.extend(self.declaration_in(*other, name)?.filter(|found| namespace_holds(self.run, part, found.class.of(model))));
            }
        }
        let holds = |found: &&Declaration| !found.class.of(model).methods.is_empty() || !found.class.of(model).properties.is_empty();
        let mut bodies = included.iter().filter(holds);
        Ok(match (&included[..], bodies.next(), bodies.next()) {
            ([one], ..) => Some(*one),
            (_, Some(one), None) => Some(*one),
            _ => None,
        })
    }

    /// The declaration that the imports of the file bind the name to, by the rule of the language and through files that only
    /// hand the type on or hold a part of it. The imports that bind the name decide alone, else those of everything. Several
    /// declarations decide nothing, and where none is read there is none, never a namesake.
    // port: src/core/symbol-linker.ts#importedDeclaration@ce22bee3b0e5
    pub(crate) fn imported_declaration(self, file: FileId, name: Text, reached: &mut Reached) -> Res<Option<Declaration>> {
        let run = self.run;
        let model = run.model();
        let language = run.language_of(file);
        if run.ask(language).resolve_import()?.is_none() {
            return Ok(None);
        }
        if let Some(known) = reached.get(&(file, name)) {
            return Ok(*known);
        }
        reached.insert((file, name), None);
        let relative = run.facts_for(language).and_then(|facts| facts.relative_type_qualifiers);
        // `use super::*` states no wildcard of its own: it is the module around, named by a relative word alone.
        let around = |import: &ImportInfo| {
            let only = |words: model::List<model::Str>| {
                run.text(import.source).split("::").flat_map(|part| part.split('.')).all(|part| words.of(model).iter().any(|word| run.text(*word) == part))
            };
            run.specifiers(import).is_empty() && relative.is_some_and(only)
        };
        let star = run.texts.keep("*");
        let wildcard = |import: &ImportInfo| import.glob(model).is_some() || run.specifiers(import).has(star) || around(import);
        let imports = run.imports_of(file);
        let binds = imports.iter().any(|import| run.specifiers(import).has(name));
        let mut read = Vec::new();
        let mut is_stated = binds;
        for import in imports.iter().filter(|import| if binds { run.specifiers(import).has(name) } else { wildcard(import) }) {
            let exported = if binds { self.own_value(import.aliases(model), name).unwrap_or(name) } else { name };
            let target = self.resolve_import(file, import.source.into(), Some(exported))?;
            let Some(target) = target.filter(|target| *target != file && self.paths.get(run.path(*target)) == Some(*target)) else {
                is_stated = false;
                continue;
            };
            let found = match self.declaration_in(target, exported)? {
                Some(there) => Some(Declaration { stated: true, ..there }),
                None => self.imported_declaration(target, exported, reached)?,
            };
            is_stated &= found.is_some_and(|found| found.stated);
            read.extend(found);
        }
        let one = read.first().copied().filter(|first| read.iter().all(|found| found.class == first.class));
        let one = one.map(|one| Declaration { stated: is_stated, ..one });
        reached.insert((file, name), one);
        Ok(one)
    }
}
