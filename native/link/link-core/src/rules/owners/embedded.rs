//! What a type gets from the types that it embeds: Go promotes the fields and the methods of an embedded struct, and an
//! interface has the methods of those it embeds.

use crate::calls::Written;
use crate::classes::ancestors::{is_new, MemberWalk, Seen};
use crate::classes::{Hit, MemberSide};
use crate::languages::package_scoped;
use crate::markers::has_marker;
use crate::tables::{bare_supertype_name, AliasDef, AliasIndex, TypeRef};
use crate::visible::project_of;
use crate::{Cx, Res, Told};
use link_api::{NumberMap, Text};
use link_shared::{dir_of, dir_with_slash, extension_family, receiver_type_name};
use model::{ClassInfoKind, FileId, PropertyInfo};
use std::cell::RefCell;

/// How many aliases of a type are followed (`MAX_BINDING_HOPS`).
const MOST_ALIASES: usize = 4;

impl<'r, 'm> Cx<'r, 'm> {
    /// What a class gets for the name from the types that it embeds, as the language promotes it: level by level, each type
    /// once however they embed one another. `declared` answers for one type without what that embeds: [`Told::Nothing`] where it
    /// has the name and no one answer, [`Told::Unsaid`] where it has not. The first level that has the name decides. One answer
    /// is it; several with different `id`s, a [`Told::Nothing`] or a field of the name without an answer are [`Told::Nothing`],
    /// as a field of the class itself is. `seen` are the types that are not asked again, and takes those asked here.
    pub(crate) fn nearest_embedded<T: Clone, K: PartialEq>(
        self,
        class: TypeRef,
        name: Text,
        seen: &mut NumberMap<TypeRef, ()>,
        declared: &dyn Fn(TypeRef) -> Res<Told<T>>,
        id: &dyn Fn(&T) -> K,
    ) -> Res<Told<T>> {
        let seen = RefCell::new(seen);
        self.nearest_promoted(class, name, &|at| seen.borrow_mut().insert(at, ()).is_none(), declared, id)
    }

    /// The same, where `is_new` counts a type to those that are not asked again and says whether it was none of them.
    // port: src/core/symbol-linker.ts#nearestEmbedded@6194411229f7
    fn nearest_promoted<T, K: PartialEq>(
        self,
        class: TypeRef,
        name: Text,
        is_new: &dyn Fn(TypeRef) -> bool,
        declared: &dyn Fn(TypeRef) -> Res<Told<T>>,
        id: &dyn Fn(&T) -> K,
    ) -> Res<Told<T>> {
        if self.embeds_of(class).next().is_none() {
            return Ok(Told::Unsaid);
        }
        let (run, language) = (self.run, self.run.language_of(class.file));
        let holds_field = |at: TypeRef| {
            let fields = self.class_info(at).map_or(&[][..], |class| class.properties.of(run.model()));
            fields.iter().any(|field| self.same_name(language, field.name.into(), name))
        };
        if holds_field(class) {
            return Ok(Told::Nothing);
        }
        is_new(class);
        let mut level = vec![class];
        while !level.is_empty() {
            let mut next = Vec::new();
            let mut found: Option<(K, T)> = None;
            // Whether the level has the name in a way that leaves no one answer.
            let mut hidden = false;
            for at in level {
                for field in self.embeds_of(at) {
                    let Some(embedded) = self.embedded_type_ref(field.r#type.map(Text::from), at.file)? else { continue };
                    if !is_new(embedded) {
                        continue;
                    }
                    let named = self.names_member_of(class.file, embedded.file, name)?;
                    match if named { declared(embedded)? } else { Told::Unsaid } {
                        Told::Is(hit) => {
                            let key = id(&hit);
                            hidden |= found.as_ref().is_some_and(|(other, _)| *other != key);
                            found = Some((key, hit));
                        }
                        Told::Nothing => hidden = true,
                        Told::Unsaid if named && holds_field(embedded) => hidden = true,
                        Told::Unsaid => next.push(embedded),
                    }
                }
            }
            if hidden {
                return Ok(Told::Nothing);
            }
            if let Some((_, hit)) = found {
                return Ok(Told::Is(hit));
            }
            level = next;
        }
        Ok(Told::Unsaid)
    }

    /// The fields of a class whose members are the class's own too.
    fn embeds_of(self, class: TypeRef) -> impl Iterator<Item = &'m PropertyInfo> + use<'r, 'm> {
        let fields = self.class_info(class).map_or(&[][..], |class| class.properties.of(self.run.model()));
        fields.iter().filter(move |field| has_marker(self.run, *field, "embedded"))
    }

    /// The type of a field that the class gets from a struct it embeds. [`Told::Nothing`] where the nearest level declares it as
    /// different types, [`Told::Unsaid`] where no embedded type declares it.
    // port: src/core/symbol-linker.ts#promotedFieldType@b61c8f497e51
    pub(crate) fn promoted_field_type(self, class: TypeRef, name: Text) -> Res<Told<Written>> {
        let declared = |at: TypeRef| self.field_declared_type((at.name, Some(at.file)), name, false).map(Told::or_unsaid);
        self.nearest_embedded(class, name, &mut NumberMap::default(), &declared, &|hit| (hit.file, hit.text))
    }

    /// The method of the nearest level of embedded types, as `s.Find()` on a struct that embeds a `PlayerRepo` runs that of the
    /// embedded value. A type whose files define it more than once (`save_linux.go`, `save_windows.go`) has it and no one answer.
    // port: src/core/symbol-linker.ts#promotedMethod@372a675b308a
    pub(crate) fn promoted_method(self, class: TypeRef, method: Text, seen: &mut Seen) -> Res<Told<Hit>> {
        if self.embeds_of(class).next().is_none() {
            return Ok(Told::Unsaid);
        }
        if self.defined_beside(class, method) {
            return Ok(Told::Nothing);
        }
        let seen = RefCell::new(seen);
        let declared = |at: TypeRef| {
            if let Some(def) = self.member_symbol(at, method)? {
                return Ok(Told::Is(Hit { file: at.file, symbol: def.name, line: def.line }));
            }
            let beside = self.method_beside_class(at, method, None)?;
            if beside.is_some() || self.defined_beside(at, method) {
                return Ok(Told::or_nothing(beside));
            }
            self.embedded_interface_method(at, method, &seen.borrow())
        };
        self.nearest_promoted(class, method, &|at| is_new(&mut seen.borrow_mut(), at), &declared, &|hit| (hit.file, hit.symbol))
    }

    /// Whether another file of the class's directory defines the method of the class.
    // port: src/core/symbol-linker.ts#definedBeside@a41d423f8c5d
    fn defined_beside(self, class: TypeRef, method: Text) -> bool {
        let dir = |file| dir_with_slash(self.run.path(file));
        self.files_with_member(self.run.language_of(class.file), class.name, method).iter().any(|file| *file != class.file && dir(*file) == dir(class.file))
    }

    /// The method that an interface has from one it embeds. Several different ones are [`Told::Nothing`].
    // port: src/core/symbol-linker.ts#embeddedInterfaceMethod@38a6966a58bb
    pub(crate) fn embedded_interface_method(self, class: TypeRef, method: Text, seen: &Seen) -> Res<Told<Hit>> {
        let (texts, model) = (&self.run.texts, self.run.model());
        let Some(declared) = self.class_info(class).filter(|class| class.kind == Some(ClassInfoKind::Interface)) else { return Ok(Told::Unsaid) };
        let mut found: Option<Hit> = None;
        let mut several = false;
        for written in declared.embeds(model).unwrap_or_default().of(model) {
            let bare = bare_supertype_name(self.run.text(*written));
            if bare.is_empty() {
                continue;
            }
            let name = texts.keep(bare);
            let Some(file) = self.written_type_file(Some((*written).into()), name, class.file)? else { continue };
            let embedded = TypeRef { name, file };
            if seen.contains(embedded) || !self.names_member_of(class.file, file, method)? {
                continue;
            }
            // Two interfaces that embed each other end here.
            let mut walked = seen.clone();
            walked.set(class, ());
            if let Some(hit) = self.method_along_ancestors(embedded, MemberWalk::of(method, None, MemberSide::Instance, false), &mut walked)? {
                several |= found.is_some_and(|other| (other.file, other.symbol) != (hit.file, hit.symbol));
                found.get_or_insert(hit);
            }
        }
        Ok(if several { Told::Nothing } else { Told::or_unsaid(found) })
    }

    /// Whether a name that is written for a type of the file can be a member that `declaring` declares: a name of Go in small
    /// letters is its directory's own.
    // port: src/core/symbol-linker.ts#namesMemberOf@9f11be9d04cf
    pub(crate) fn names_member_of(self, file: FileId, declaring: FileId, name: Text) -> Res<bool> {
        let run = self.run;
        if dir_with_slash(run.path(file)) == dir_with_slash(run.path(declaring)) {
            return Ok(true);
        }
        let own = run.ask(run.language_of(declaring)).directory_member_name()?;
        Ok(!own.is_some_and(|own| own(run.texts.get(name))))
    }

    /// The class that an embedded field of a struct of the file names (`*squad.Pro`). Where a package declares the name as an
    /// alias, it is the type that the alias is written as, read in the file of the alias. `None` for a library's.
    // port: src/core/symbol-linker.ts#embeddedTypeRef@23ea38e0df94
    fn embedded_type_ref(self, written: Option<Text>, file: FileId) -> Res<Option<TypeRef>> {
        self.caches.rules.owners.embedded_types.get_or_try((file, written.unwrap_or(Text::EMPTY)), || {
            let (run, language) = (self.run, self.run.language_of(file));
            let (mut written, mut near) = (written, file);
            if let Some(aliases) = self.tables.type_aliases.as_ref().filter(|_| package_scoped(run, language)) {
                for _ in 0..=MOST_ALIASES {
                    let Some(text) = written.and_then(Text::said) else { break };
                    let text = run.texts.get(text);
                    let name = text.strip_prefix('*').unwrap_or(text);
                    let name = name.split('[').next().unwrap_or(name);
                    let Some(alias) = self.declared_in_package(aliases, name, near)? else { break };
                    written = Some(alias.written.unwrap_or(alias.target));
                    near = alias.file;
                }
            }
            let name = written.and_then(|written| receiver_type_name(run.texts.get(written), language, false, run));
            let Some(name) = name.map(|name| run.texts.keep(&name)) else { return Ok(None) };
            let file = self.written_type_file(written, name, near)?;
            Ok(file.map(|file| TypeRef { name, file }))
        })
    }

    /// The file of the type as the file writes it: that of the package before the name, else what the bare name means, and
    /// never the namesake of a library's type.
    // port: src/core/symbol-linker.ts#writtenTypeFile@27a27d777a3a
    pub(crate) fn written_type_file(self, written: Option<Text>, name: Text, file: FileId) -> Res<Option<FileId>> {
        if let Some(written) = written {
            let text = self.run.texts.get(written);
            // Only a name behind a dot has a package.
            if text.contains('.') {
                if let Some(found) = self.qualified_type_ref(written, name, file)? {
                    return Ok(Some(found.file));
                }
                if self.written_through_library_package(text, name, file)? {
                    return Ok(None);
                }
            }
        }
        self.type_file_for(name, file, project_of(self.run, file), name)
    }

    /// What the name that the file writes is declared as in the index, where a package is a directory: a bare name by the
    /// directory of the file, a qualified one (`squad.Players`) by the directory that the import of its qualifier names. `None`
    /// where the package declares none, or several that differ.
    // port: src/core/symbol-linker.ts#declaredInPackage@458fa496ca44
    pub(crate) fn declared_in_package<'i>(self, index: &'i AliasIndex, name: &str, file: FileId) -> Res<Option<&'i AliasDef>> {
        let run = self.run;
        let (qualifier, leaf) = name.split_once('.').map_or((None, name), |(qualifier, leaf)| (Some(qualifier), leaf));
        if !is_word(leaf) || !qualifier.is_none_or(is_word) {
            return Ok(None);
        }
        let named = run.texts.find(leaf).and_then(|leaf| index.by_name.get(leaf));
        let Some(qualifier) = qualifier else {
            let defs = named.map_or(&[][..], Vec::as_slice);
            // What the file states itself comes first, that for itself alone too.
            let own: Vec<&AliasDef> = defs.iter().filter(|def| def.file == file).collect();
            if !own.is_empty() {
                return Ok(one_target(own));
            }
            let (path, is_test) = (run.path(file), self.package_test(file));
            // A test sees the other tests of its package, but none of another package clause of the directory.
            let beside = |def: &&AliasDef| {
                let other = run.path(def.file);
                dir_of(other) == dir_of(path)
                    && extension_family(other, run) == extension_family(path, run)
                    && (is_test || !self.package_test(def.file))
                    && crate::basics::packages::same_directory_package(run, file, def.file)
            };
            return Ok(one_target(defs.iter().filter(|def| !def.file_scoped).filter(beside).collect()));
        };
        let binds = |qualifier| run.imports_of(file).iter().find(|import| !import.is_type && run.specifiers(import).has(qualifier));
        let Some(import) = run.texts.find(qualifier).and_then(binds) else { return Ok(None) };
        let Told::Is(dir) = self.tables.import_directory.exact(self, run.text(import.source), file)? else { return Ok(None) };
        let files = self.package_files_of(dir, file);
        let clause = |file: FileId| run.analysis(file).package_clause(run.model()).map(Text::from).and_then(Text::said);
        let mut clauses: Vec<(Text, usize)> = Vec::new();
        for named in files.iter().filter_map(|file| clause(*file)) {
            match clauses.iter_mut().find(|(clause, _)| *clause == named) {
                Some((_, count)) => *count += 1,
                None => clauses.push((named, 1)),
            }
        }
        // The package that is imported is the one of most files: a generator beside them is no part of it.
        let most = clauses.iter().map(|(_, count)| *count).max();
        let mut leading = clauses.iter().filter(|(_, count)| Some(*count) == most).map(|(clause, _)| *clause);
        let leading = match (leading.next(), leading.next()) {
            (Some(_), Some(_)) => return Ok(None),
            (one, _) => one.filter(|_| clauses.len() > 1),
        };
        let in_package = |def: &&AliasDef| files.contains(&def.file) && leading.is_none_or(|leading| clause(def.file) == Some(leading));
        Ok(one_target(named.into_iter().flatten().filter(|def| !def.file_scoped).filter(in_package).collect()))
    }
}

/// The first of the declarations, where all stand for one type.
fn one_target(defs: Vec<&AliasDef>) -> Option<&AliasDef> {
    let first = *defs.first()?;
    defs.iter().all(|def| def.target == first.target).then_some(first)
}

/// `/^[A-Za-z_]\w*$/`.
fn is_word(name: &str) -> bool {
    !name.starts_with(|first: char| first.is_ascii_digit()) && !name.is_empty() && name.bytes().all(|byte| byte == b'_' || byte.is_ascii_alphanumeric())
}
