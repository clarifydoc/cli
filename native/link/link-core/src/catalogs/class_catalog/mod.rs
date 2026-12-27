//! The class that a name means where only the whole project says it.

pub(crate) mod parts;
#[cfg(test)]
mod tests;

use crate::basics::limits::CTOR_NAMES;
use crate::classes::declaration::is_type_part;
use crate::classes::Hit;
use crate::languages::{family_of, types_span_files};
use crate::tables::{shared_catalog_inputs, ByFamily, ClassEntry};
use crate::visible::packages::project_of;
use crate::{Cx, Res, TypeRef};
use link_api::{NumberMap, NumberTable, Run, Text};
use link_shared::dir_with_slash;
use model::{says, ClassInfo, FileAnalysis, FileId, FunctionInfo, Id, Language, Str};

/// The constructor that the class itself declares: by one of the shared names, by the name of the class or its last part, or
/// by one that the language adds. Never that of a base: a class without one is made as itself. `spelled_new` is false for a
/// call that names the class alone, which never runs a function called `new`.
// port: src/core/symbol-linker.ts#ownConstructor@1e4098e0eb58
pub(crate) fn own_constructor<'m>(run: &Run<'m>, class: &ClassInfo, language: Language, spelled_new: bool) -> Option<&'m FunctionInfo> {
    let model = run.model();
    let extra: &[Str] = run.facts_for(language).and_then(|facts| facts.constructor_names).unwrap_or_default().of(model);
    let name = run.class_name(class);
    let leaf = run.texts.get(name).rsplit("::").next();
    class.methods.of(model).iter().find(|method| {
        let own = run.text(method.name);
        let shared = CTOR_NAMES.contains(&own) && (spelled_new || !matches!(own, "new" | "New"));
        shared || Text::from(method.name) == name || Some(own) == leaf || extra.contains(&method.name)
    })
}

impl Cx<'_, '_> {
    /// What the construction of a class reaches: the constructor `own`, else the class itself. The caller says which of its
    /// methods that is, mostly by `own_constructor`. Not for a rule that answers otherwise where the class has none.
    pub(crate) fn constructor_or_class(self, class: TypeRef, line: u32, own: Option<&FunctionInfo>) -> Hit {
        let (symbol, line) = own.map_or((class.name, line), |own| (self.run.texts.member(class.name, own.name), own.line));
        Hit { file: class.file, symbol, line }
    }
}

/// The files that declare each type of which some file holds a part, by the family and the name of the type.
type Declaring = NumberTable<(Text, Text), Vec<FileId>>;

/// A file has a row for each of its classes: what is asked is whether a file is among them.
// port: src/core/symbol-linker.ts#declaringFiles@f2d85d00562d
fn declaring_files(run: &Run, files: &[&FileAnalysis]) -> Declaring {
    let spanning = || files.iter().filter(|file| types_span_files(run, file.language));
    let classes = |file: &FileAnalysis| file.classes.of(run.model()).iter();
    let mut declaring = Declaring::default();
    for file in spanning() {
        for part in classes(file).filter(|class| is_type_part(run, class)) {
            declaring.set((family_of(run, file.language), run.class_name(part)), Vec::new());
        }
    }
    if declaring.is_empty() {
        return declaring;
    }
    for file in spanning() {
        for class in classes(file).filter(|class| !is_type_part(run, class)) {
            if let Some(files) = declaring.get_mut((family_of(run, file.language), run.class_name(class))) {
                files.push(file.file_path);
            }
        }
    }
    declaring
}

impl Cx<'_, '_> {
    /// Whether the type that a part in `file` adds to is one of the project's own declarations of its name (`declaring`). Where
    /// a part may add to a type of a library, it is one that the file of the part sees, not private to another file, and one
    /// that states no package only from its own sub-project; elsewhere it is the one that the file names. What is not known is
    /// no: a type that the facts do not have, or a library's, stays a namesake of the declared one.
    // port: src/core/symbol-linker.ts#addsToDeclared@8dd3ab9e9ddd
    fn adds_to_declared(self, part: Id<ClassInfo>, file: FileId, declaring: &[FileId]) -> Res<bool> {
        let run = self.run;
        let name = run.class_name(part.of(run.model()));
        if run.states(run.language_of(file), |stated| stated.parts_extend_library_types) {
            for &declared in declaring {
                if self.private_class_elsewhere(declared, file, name) || !self.part_visible(file, declared)? {
                    continue;
                }
                if says(run.analysis(declared).package_name(run.model())) || project_of(run, declared) == project_of(run, file) {
                    return Ok(true);
                }
            }
            return Ok(false);
        }
        Ok(self.declaration_part_names(part, file)?.is_some_and(|declared| declaring.contains(&declared.file)))
    }
}

/// Each class of the project under its name, with the constructor that a call of the name runs: where a namespace is shared
/// no import says which class is meant. While it is made `tables.class_catalog` is empty, as `ctx.classCatalog` is for
/// `addsToDeclared`.
///
/// A type that is split over the files of one directory is one definition. The part that declares a constructor stands for it
/// where the first one has none.
// port: src/core/symbol-linker.ts#buildClassCatalog@fdce41e8f449
pub(crate) fn class_catalog(cx: Cx) -> Res<NumberTable<Text, ByFamily<ClassEntry>>> {
    let Cx { run, tables, .. } = cx;
    let model = run.model();
    let mut files: Vec<FileId> = shared_catalog_inputs(run, &tables.symbols).0.map(|(file, _)| file).collect();
    files.dedup();
    let files: Vec<&FileAnalysis> = files.into_iter().map(|file| run.analysis(file)).collect();
    let declaring = declaring_files(run, &files);

    let mut catalog: NumberTable<Text, ByFamily<ClassEntry>> = NumberTable::default();
    let mut parts_seen: NumberMap<(Text, Text, Text), ()> = NumberMap::default();
    let mut apart: Vec<(Text, Text)> = Vec::new();
    for file in files {
        let (dir, family) = (dir_with_slash(run.path(file.file_path)), family_of(run, file.language));
        let spanned = types_span_files(run, file.language).then(|| run.texts.keep(dir));
        for place in tables.twins[file.file_path.index()].classes_by_name(run) {
            let id = file.classes.id(*place).expect("a class of the file");
            let class = id.of(model);
            let name = run.class_name(class);
            let constructor = own_constructor(run, class, file.language, true).map(|method| (run.texts.member(name, method.name), method.line));
            let part = spanned.map(|dir| (dir, family, name));
            if part.is_some_and(|part| parts_seen.contains_key(&part)) {
                let known = catalog.get_mut(name).filter(|_| constructor.is_some());
                let entries = known
                    .into_iter()
                    .flat_map(|known| std::iter::once(&mut known.all).chain(known.families.iter_mut().filter(|of| of.0 == family).map(|of| &mut of.1)));
                // The entry has to stand for the definition of this directory.
                for entry in entries.filter(|entry| entry.constructor.is_none() && dir_with_slash(run.path(entry.file)) == dir) {
                    *entry = ClassEntry { file: file.file_path, line: class.line, constructor, ..*entry };
                }
                continue;
            }
            // A part of a type that another folder declares is no second declaration of its name.
            let declared = declaring.get((family, name)).filter(|_| part.is_some() && is_type_part(run, class));
            if let Some(declared) = declared {
                if !declared.iter().any(|other| dir_with_slash(run.path(*other)) == dir) && cx.adds_to_declared(id, file.file_path, declared)? {
                    apart.push((family, name));
                    continue;
                }
            }
            if let Some(part) = part {
                parts_seen.insert(part, ());
            }
            let fresh = ClassEntry { file: file.file_path, project: file.project_id.into(), line: class.line, constructor, count: 1, parts_apart: false };
            // The sum counts every definition. Whether a name is told apart is judged by the count of a family, since no class of
            // another one is ever meant.
            match catalog.get_mut(name) {
                None => catalog.set(name, ByFamily { all: fresh, families: vec![(family, fresh)] }),
                Some(known) => {
                    known.all.count += 1;
                    match known.families.iter_mut().find(|(of, _)| *of == family) {
                        Some((_, entry)) => entry.count += 1,
                        None => known.families.push((family, fresh)),
                    }
                }
            }
        }
    }
    for (family, name) in apart {
        if let Some(known) = catalog.get_mut(name) {
            known.all.parts_apart = true;
            known.families.iter_mut().filter(|(of, _)| *of == family).for_each(|(_, entry)| entry.parts_apart = true);
        }
    }
    Ok(catalog)
}
