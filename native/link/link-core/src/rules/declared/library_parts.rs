//! What the project adds to the types of libraries (`extension String { … }`, `impl Badge for String`).

use super::memo::OfFamily;
use crate::calls::{FitDef, TypePart};
use crate::classes::declaration::is_type_part;
use crate::classes::Hit;
use crate::languages::same_type_space;
use crate::tables::bare_supertype_name;
use crate::{Cx, Fit, Res, TypeRef};
use link_api::{NumberMap, Text};
use link_shared::family_name;
use model::{ClassInfo, FileId, FunctionInfo, FunctionInfoVisibility, Id, Str};

impl<'r, 'm> Cx<'r, 'm> {
    /// The parts that the project adds to a type which no file of the family declares. A part that implements a supertype of a
    /// library with type arguments (Rust `impl PartialEq<Car> for i32`) stands beside the implementations of the library: it
    /// keeps those of its members alone that a supertype of the project declares.
    // port: src/core/symbol-linker.ts#libraryTypeParts@54704e00990a
    pub(crate) fn library_type_parts(self, family: Option<Text>, name: Text) -> Res<&'r [TypePart]> {
        let index = self.caches.rules.declared.library_type_parts.get_or_init(|| self.index_library_parts());
        Ok(index.get(&(family, name)).map_or(&[], Vec::as_slice))
    }

    fn index_library_parts(self) -> NumberMap<OfFamily, Vec<TypePart>> {
        let (run, model) = (self.run, self.run.model());
        let mut declared: NumberMap<OfFamily, Vec<&'m ClassInfo>> = NumberMap::default();
        let mut parts = Vec::new();
        for file in run.files().iter().filter(|file| !file.classes.is_empty()) {
            let family = family_name(self.run, file.file_path);
            for (id, class) in file.classes.ids().zip(file.classes.of(model)) {
                let key = (family, run.class_name(class));
                if !is_type_part(run, class) {
                    declared.entry(key).or_default().push(class);
                } else if !class.methods.is_empty() {
                    parts.push((key, file.file_path, id, class));
                }
            }
        }
        let mut index: NumberMap<OfFamily, Vec<TypePart>> = NumberMap::default();
        for (key, file, class, part) in parts {
            if declared.contains_key(&key) {
                continue;
            }
            let own = |written: &Str| {
                let name = run.texts.find(bare_supertype_name(run.text(*written)))?;
                declared.get(&(key.0, name))
            };
            let supertypes = part.implements.of(model);
            let is_generic = supertypes.iter().any(|written| run.text(*written).contains('<') && own(written).is_none());
            let declares = |class: &&ClassInfo, method: &FunctionInfo| class.methods.of(model).iter().any(|own| own.name == method.name);
            let is_own = |method: &FunctionInfo| supertypes.iter().filter_map(own).flatten().any(|class| declares(class, method));
            let methods = part.methods.ids().filter(|method| !is_generic || is_own(method.of(model)));
            let methods: Box<[Id<FunctionInfo>]> = methods.collect();
            if !methods.is_empty() {
                index.entry(key).or_default().push(TypePart { file, class, methods });
            }
        }
        index
    }

    /// Whether the file adds to a type of the name that is a library's.
    // port: src/core/symbol-linker.ts#libraryTypePart@dca45fd7ef10
    pub(crate) fn library_type_part(self, class: TypeRef) -> Res<bool> {
        let parts = self.library_type_parts(family_name(self.run, class.file), class.name)?;
        Ok(parts.iter().any(|part| part.file == class.file))
    }

    /// Whether a method that the file adds to the type of a library takes what the call passes, where that is known. What the
    /// file does not have is not refused.
    // port: src/core/symbol-linker.ts#libraryPartFits@fab43828ee93
    pub(crate) fn library_part_fits(self, class: TypeRef, method: Text, fit: &Fit) -> Res<bool> {
        if fit.count.is_none() && fit.labels.is_none() {
            return Ok(true);
        }
        let model = self.run.model();
        let parts = self.library_type_parts(family_name(self.run, class.file), class.name)?.iter().filter(|part| part.file == class.file);
        let methods = parts.flat_map(|part| part.methods.iter()).map(|id| id.of(model)).filter(|own| own.name == method);
        let group: Vec<FitDef> = methods.map(|own| self.fit_def(own)).collect();
        Ok(group.is_empty() || !self.overloads_fitting(&group, fit, &[])?.is_empty())
    }

    /// The member that a part of the library's type declares, else one of a supertype of it, the nearest first. Where the call
    /// states what it passes, only an overload that takes it counts: a call that none takes is the library's own method. Two
    /// parts with the member on one level decide nothing, and so does one where the compiler takes an overload that the
    /// caller's file does not import.
    // port: src/core/symbol-linker.ts#libraryTypeMember@9e37f206e59e
    pub(super) fn library_type_member(self, from: FileId, type_name: Text, method: Text, fit: Option<&Fit>) -> Res<Option<Hit>> {
        if type_name == Text::EMPTY || method == Text::EMPTY {
            return Ok(None);
        }
        let family = family_name(self.run, from);
        let mut above = None;
        let mut level = type_name;
        loop {
            let mut hits = self.library_members_on(from, family, level, method, fit)?;
            if let Some(hit) = hits.pop() {
                if !hits.is_empty() {
                    return Ok(None);
                }
                let unseen = self.nearer_overload_unseen(from, TypeRef { name: level, file: hit.file }, method, fit)?;
                return Ok((!unseen).then_some(hit));
            }
            let supertypes = match &mut above {
                Some(above) => above,
                None => {
                    let rule = self.run.ask(self.run.language_of(from)).library_supertypes()?;
                    above.insert(rule.and_then(|rule| rule(self.run.texts.get(type_name))).unwrap_or_default().into_iter())
                }
            };
            let Some(next) = supertypes.next() else { return Ok(None) };
            level = self.run.texts.keep(next);
        }
    }

    /// The members of this one type, one of each file.
    fn library_members_on(self, from: FileId, family: Option<Text>, type_name: Text, method: Text, fit: Option<&Fit>) -> Res<Vec<Hit>> {
        let (run, model) = (self.run, self.run.model());
        let need_interface = run.states(run.language_of(from), |stated| stated.library_parts_need_interface_in_scope);
        let fit = fit.filter(|fit| fit.count.is_some() || fit.labels.is_some());
        let mut hits: Vec<Hit> = Vec::new();
        for part in self.library_type_parts(family, type_name)? {
            let group: Vec<&FunctionInfo> = part.methods.iter().map(|id| id.of(model)).filter(|own| own.name == method).collect();
            if group.is_empty() || (need_interface && !self.part_interface_in_scope(from, part.class.of(model))?) {
                continue;
            }
            let first = match fit {
                Some(fit) => {
                    let taken = self.overloads_fitting(&group.iter().map(|own| self.fit_def(own)).collect::<Vec<_>>(), fit, &[])?;
                    // Two overloads of one line are one.
                    taken.first().and_then(|at| group.iter().find(|own| own.line == group[*at].line))
                }
                None => group.first(),
            };
            let Some(own) = first else { continue };
            if (own.visibility == Some(Some(FunctionInfoVisibility::Private)) && part.file != from)
                || !same_type_space(run, from, part.file)
                || !self.part_visible(from, part.file)?
            {
                continue;
            }
            if hits.iter().all(|hit| hit.file != part.file) {
                let symbol = run.texts.member(type_name, method);
                hits.push(Hit { file: part.file, symbol, line: own.line });
            }
        }
        Ok(hits)
    }

    /// A method as the choice between overloads reads it: what a call passes, without the receiver.
    pub(crate) fn fit_def(self, method: &'m FunctionInfo) -> FitDef<'m> {
        let model = self.run.model();
        let params = method.params.of(model).iter().filter(|param| param.is_receiver(model) != Some(true)).collect();
        FitDef { line: method.line, params, variadic: method.variadic(model) == Some(true), min: None, max: None }
    }

    /// Whether the caller has an interface that the part implements in scope by its name (Rust `use crate::badge::Badge;`):
    /// its file declares it, an import names it, or one takes all of the file that declares it. A part that implements nothing
    /// is in scope everywhere.
    // port: src/core/symbol-linker.ts#partInterfaceInScope@7663eb97fff4
    fn part_interface_in_scope(self, from: FileId, part: &ClassInfo) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let declares = |file: FileId, name: Text| self.class_parts_named(file).of(name).any(|class| class.of(model).extension.is_none());
        for written in part.implements.of(model) {
            let bare = bare_supertype_name(run.text(*written));
            if bare.is_empty() {
                continue;
            }
            let name = run.texts.keep(bare);
            if declares(from, name) {
                return Ok(true);
            }
            for import in run.imports_of(from) {
                if self.names(import, name) {
                    return Ok(true);
                }
                if import.glob(model).is_some() && self.import_path(import.source.into(), from)?.is_some_and(|file| declares(file, name)) {
                    return Ok(true);
                }
            }
        }
        Ok(part.implements.is_empty())
    }
}
