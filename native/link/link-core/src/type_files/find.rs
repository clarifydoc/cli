//! `typeFileFor`: the file of the class that a name means where a file writes it. The rules are asked one after the other, and
//! the first one with a word on the name decides.

use crate::context::Told;
use crate::languages::{
    declared_in_headers, imports_share_scope, namespaced_owner_path, nested_needs_owner, package_scoped, parts_in_directory_of, same_type_space,
    types_span_files,
};
use crate::lookup::pick::Keep;
use crate::tables::TypeRef;
use crate::visible::project_of;
use crate::{Cx, Res};
use link_api::Text;
use model::{says, ClassInfo, FileId, ImportInfo, ManifestFactsHas};

/// How many files of a class the list of a sub-project names (`CLASS_CANDIDATE_CAP`).
const CLASS_CANDIDATE_CAP: usize = 8;

/// The question: the class `name` where `file` writes `written` for it, looked for in the sub-project.
#[derive(Clone, Copy)]
struct Asked {
    name: Text,
    file: FileId,
    project: Text,
    written: Text,
}

/// The imports that may bring the name: not those of the members of a type alone, where they give it up.
struct Imports<'m> {
    giving: Vec<&'m ImportInfo>,
    some_yield: bool,
}

/// The answer of a rule that has the last word.
fn settled(file: Option<FileId>) -> Told<FileId> {
    file.map_or(Told::Nothing, Told::Is)
}

/// The answer of a rule that leaves the name to the others where it finds nothing.
fn if_found(file: Option<FileId>) -> Told<FileId> {
    file.map_or(Told::Unsaid, Told::Is)
}

fn only(files: &[FileId]) -> Option<FileId> {
    if let [one] = files {
        Some(*one)
    } else {
        None
    }
}

/// The folder of a path with the `/` at its end; empty for a file at the root.
fn folder(path: &str) -> &str {
    path.rfind('/').map_or("", |at| &path[..=at])
}

impl<'m> Cx<'_, 'm> {
    /// The file of the project that defines the class as the file sees it: the one definition in the sub-project, or the
    /// closest of several, else a definition that is the only one in the whole language family. `None` where the type is no
    /// class of the project or is ambiguous. `written` is the name that the file has for it where an import renames the class
    /// (`Side` of `import { Club as Side }`), else the name.
    // port: src/core/symbol-linker.ts#typeFileFor@0b99824da370
    pub(crate) fn type_file_for(self, name: Text, file: FileId, project: Text, written: Text) -> Res<Option<FileId>> {
        self.caches.type_files.type_file.get_or_try((name, file, project, written), || {
            let found = self.type_file_uncached(Asked { name, file, project, written })?;
            self.prefer_body(found, name, file)
        })
    }

    /// Where includes share a scope, a forward declaration (`struct club_ops;`) is a class without members that must neither
    /// hide nor tie with the declaration that has them: where the file that was found has no body, or none was found, the one
    /// declaration with fields or methods that the file includes is the type, never a namesake elsewhere.
    // port: src/core/symbol-linker.ts#preferBody@857f43f4c431
    fn prefer_body(self, found: Option<FileId>, name: Text, file: FileId) -> Res<Option<FileId>> {
        if !declared_in_headers(self.run, self.run.language_of(file)) {
            return Ok(found);
        }
        let has_body = |file: FileId| self.declaration(file, name).is_some_and(|class| !class.properties.is_empty() || !class.methods.is_empty());
        let files = self.tables.class_files.of(name);
        if found.is_some_and(has_body) || files.len() < 1 + usize::from(found.is_some()) {
            return Ok(found);
        }
        let bodies: Vec<FileId> = files.iter().copied().filter(|file| has_body(*file)).collect();
        Ok(self.only_included(&bodies, file)?.or(found))
    }

    /// The class of the file where it declares it and does not only add to it.
    fn declaration(self, file: FileId, name: Text) -> Option<&'m ClassInfo> {
        self.class_of(TypeRef { name, file }).map(|class| class.of(self.run.model())).filter(|class| class.extension.is_none())
    }

    // port: src/core/symbol-linker.ts#typeFileForUncached@ff1b3ad85d7a
    fn type_file_uncached(self, asked: Asked) -> Res<Option<FileId>> {
        let (run, language) = (self.run, self.run.language_of(asked.file));
        let mut asked = asked;
        let name = run.texts.get(asked.name);
        if self.written_through_owner(language, name) {
            let owned = self.owner_path_type(name, asked.file, Some(asked.project), None)?;
            if owned.is_some() || !namespaced_owner_path(run, language) {
                return Ok(owned.map(|owned| owned.file));
            }
            let leaf = run.texts.keep(name.rsplit('.').next().unwrap_or(name));
            asked = Asked { name: leaf, written: leaf, ..asked };
        }
        match self.type_file_by_imported_namespace(asked.name, asked.file, asked.written)? {
            Told::Is(file) => return Ok(Some(file)),
            Told::Nothing => return Ok(None),
            Told::Unsaid => {}
        }
        let in_scope = self.lexical_name_files(asked.name, asked.file)?;
        let mut found = self.type_file_inner(asked)?;
        if let Some(in_scope) = in_scope.filter(|files| !found.is_some_and(|found| files.contains(&found))) {
            let own: Vec<FileId> = in_scope.into_iter().filter(|file| project_of(run, *file) == asked.project).collect();
            found = self.pick_definition(asked.name, &own, asked.file, &self.tables.class_at, None)?;
        }
        match found {
            Some(found) if self.confined_elsewhere(asked, found)? => Ok(None),
            _ => Ok(found),
        }
    }

    /// Whether the imports that name the type go through paths that are confined to the unit of the importing file, and the
    /// class that was found is outside it.
    fn confined_elsewhere(self, asked: Asked, found: FileId) -> Res<bool> {
        let Asked { name, file, .. } = asked;
        let (run, model) = (self.run, self.run.model());
        if !self.has(file, ManifestFactsHas::ImportConfinement) {
            return Ok(false);
        }
        let renames = |import: &ImportInfo| import.aliases(model).unwrap_or_default().rows(model).iter().any(|alias| alias.value == name);
        let mut binding = run.imports_of(file).iter().filter(|import| run.specifiers(import).has(name) || renames(import)).peekable();
        if binding.peek().is_none() {
            return Ok(false);
        }
        for import in binding {
            if self.within_import_confinement(import.source.into(), file, found, Some(name))? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn has(self, file: FileId, stated: ManifestFactsHas) -> bool {
        self.run.facts_for(self.run.language_of(file)).is_some_and(|facts| facts.has.get(self.run.model(), stated).is_some())
    }

    // port: src/core/symbol-linker.ts#typeFileForInner@3fd43ef55e25
    fn type_file_inner(self, asked: Asked) -> Res<Option<FileId>> {
        // `League::Club` where constants are looked up lexically: the class at that path, or none.
        match self.lexical_path(self.run.texts.get(asked.name), asked.file, asked.project, &self.tables.class_at)? {
            Told::Is(class) => return Ok(Some(class.file)),
            Told::Nothing => return Ok(None),
            Told::Unsaid => {}
        }
        // An import of a class that no file of the project declares binds the name to that class of a library, which beats the
        // namesake in the file's own package: the name links no class of the project.
        if self.imported_library_class(asked.file, asked.name, Some(asked.written))? {
            return Ok(None);
        }
        let mut imports = Imports { giving: Vec::new(), some_yield: false };
        for import in self.run.imports_of(asked.file) {
            if self.star_yields_in(asked.file, import, asked.name)? {
                imports.some_yield = true;
            } else {
                imports.giving.push(import);
            }
        }
        let rules = [
            Self::named_by_import,
            Self::reached_by_glob,
            Self::declared_in_the_file,
            Self::part_in_own_package,
            Self::declared_beside_parts,
            Self::declared_in_namespace,
            Self::declared_in_an_import,
            Self::reached_by_include,
            Self::declared_in_own_package,
            Self::declared_in_packages_around,
            Self::declared_in_project,
        ];
        for rule in rules {
            match rule(self, asked, &imports)? {
                Told::Is(file) => return Ok(Some(file)),
                Told::Nothing => return Ok(None),
                Told::Unsaid => {}
            }
        }
        self.declared_elsewhere(asked, &imports)
    }

    /// Whether the file declares the type and the asking one may name it.
    fn is_visible(self, asked: Asked, file: FileId) -> Res<bool> {
        Ok(self.class_of(TypeRef { name: asked.name, file }).is_some() && !self.hidden_type(file, asked.name, asked.file)?)
    }

    /// The file that the asking one imports the type from, where that one declares it. An import that renames it (`import {
    /// Engine as Motor }`) names the module's `Engine` too.
    fn named_by_import(self, asked: Asked, imports: &Imports<'m>) -> Res<Told<FileId>> {
        let (run, model) = (self.run, self.run.model());
        let mut named = Vec::new();
        for import in &imports.giving {
            if self.import_names_type(import, asked.name)? {
                named.push(*import);
            }
        }
        // Of two imports of namesakes the one that binds the name as it is written comes first. One whose path merely ends in
        // the name (`import { lap } from "./Club"`) binds nothing by it.
        let binds = |import: &&ImportInfo| {
            let renamed = || import.aliases(model).unwrap_or_default().rows(model).iter().any(|alias| alias.value == asked.written);
            self.own_value(import.aliases(model), asked.written).is_some() || (run.specifiers(import).has(asked.written) && !renamed())
        };
        if named.len() > 1 {
            named.sort_by_key(|import| !binds(import));
        }
        for import in named {
            let Some(file) = self.import_path(import.source.into(), asked.file)?.filter(|file| *file != asked.file) else { continue };
            if self.is_visible(asked, file)? && !self.import_spells_other_path(asked.file, import, file, asked.name)? {
                return Ok(Told::Is(file));
            }
        }
        Ok(Told::Unsaid)
    }

    /// A glob (`use crate::garage::*`) brings what its module hands on: the import rule of the language follows it to the file
    /// that declares the type. The file's own declaration comes first, and globs that reach two declarations settle nothing.
    fn reached_by_glob(self, asked: Asked, _: &Imports<'m>) -> Res<Told<FileId>> {
        if !self.has(asked.file, ManifestFactsHas::ResolveImport) || self.declaration(asked.file, asked.name).is_some() {
            return Ok(Told::Unsaid);
        }
        let mut reached: Option<FileId> = None;
        let globs = self.run.imports_of(asked.file).iter().filter(|import| import.glob(self.run.model()).is_some());
        for import in globs {
            let file = self.resolve_import(asked.file, import.source.into(), Some(asked.name))?;
            let Some(file) = file.filter(|file| *file != asked.file && reached != Some(*file)) else { continue };
            if self.is_visible(asked, file)? {
                if reached.is_some() {
                    return Ok(Told::Unsaid);
                }
                reached = Some(file);
            }
        }
        Ok(if_found(reached))
    }

    /// The file's own class is what the name means there: three test modules that each declare a helper of one name have three
    /// classes. Not where one type spans files, where the declaration with the most stands for the type, unless the file keeps
    /// its own class private, which no other file adds to. And a class that the file declares inside a function is no class of
    /// the project, and never a namesake that another file declares.
    fn declared_in_the_file(self, asked: Asked, _: &Imports<'m>) -> Res<Told<FileId>> {
        let Asked { name, file, .. } = asked;
        let (run, model) = (self.run, self.run.model());
        if self.class_of(TypeRef { name, file }).is_none() {
            let local = run.analysis(file).local_types(model).unwrap_or_default();
            return Ok(if local.of(model).iter().any(|local| *local == name) { Told::Nothing } else { Told::Unsaid });
        }
        if types_span_files(run, run.language_of(file)) && !self.private_class_in(file, name)? {
            return Ok(Told::Unsaid);
        }
        Ok(settled((!self.nested_beside_import(file, name)?).then_some(file)))
    }

    /// Where the package is a folder and a type spans its files, the file's own part is that type: the part with the most stands
    /// for it, never a namesake of another package. Where the parts of a type are those of its folder only, a file that merely
    /// uses the name means the declaration of its package too.
    fn part_in_own_package(self, asked: Asked, _: &Imports<'m>) -> Res<Told<FileId>> {
        let Asked { name, file, .. } = asked;
        let (run, language) = (self.run, self.run.language_of(file));
        let takes_part = self.class_of(TypeRef { name, file }).is_some() || parts_in_directory_of(run, language);
        if !takes_part || !types_span_files(run, language) || !package_scoped(run, language) {
            return Ok(Told::Unsaid);
        }
        let Some(folder) = run.texts.find(folder(run.path(file))) else { return Ok(Told::Unsaid) };
        let beside = self.files_by_directory()?.get(folder).map_or(&[][..], Vec::as_slice);
        // Parts that only extend a type that is declared elsewhere are not it.
        let is_part = |file: &FileId| self.declaration(*file, name).is_some() && run.language_of(*file) == language;
        let parts: Vec<FileId> = beside.iter().copied().filter(is_part).collect();
        Ok(if_found(if parts.is_empty() { None } else { self.pick_included(name, &parts, file)? }))
    }

    /// Where a type spans files by its declaration and the bodies that are defined apart, the file's own declaration is the
    /// class that its code means: two `.cc` files that each declare a `Pit` have two. So it is where the parts beside the one
    /// declaration are blocks of members.
    // port: src/core/symbol-linker.ts#ownDeclarationWins@47ee025c5f42
    fn declared_beside_parts(self, asked: Asked, _: &Imports<'m>) -> Res<Told<FileId>> {
        let Asked { name, file, .. } = asked;
        let (run, language) = (self.run, self.run.language_of(file));
        let included = || imports_share_scope(run, language) && self.declaration(file, name).is_some();
        let wins = || run.states(language, |stated| stated.member_blocks.map(|_| true)) && self.declares_at_file_level(file, name);
        Ok(if included() || wins() { Told::Is(file) } else { Told::Unsaid })
    }

    /// Of classes of one name in several namespaces the one that the file can see, else none. A name that is written through a
    /// namespace and reads as the path of a class (`LeagueCore::Valve`) is the class `Valve` of that namespace.
    fn declared_in_namespace(self, asked: Asked, _: &Imports<'m>) -> Res<Told<FileId>> {
        let name = self.run.texts.get(asked.name);
        Ok(match self.namespaced_type_ref(name, asked.file, None)? {
            Told::Is(class) => {
                let ends = || name.strip_suffix(self.run.texts.get(class.name)).is_some_and(|before| before.ends_with("::"));
                settled((class.name == asked.name || ends()).then_some(class.file))
            }
            Told::Nothing => Told::Nothing,
            Told::Unsaid => Told::Unsaid,
        })
    }

    /// The one file that the file imports which declares it, though the import names no type: `#include "league/iterator.h"`
    /// means the `Iterator` in it, not the one that another header nests in its own class. Where a package holds top-level
    /// classes only, an import puts the class in scope whose path it spells, and no namesake that another file of an imported
    /// path declares or nests.
    fn declared_in_an_import(self, asked: Asked, imports: &Imports<'m>) -> Res<Told<FileId>> {
        let packaged = nested_needs_owner(self.run, self.run.language_of(asked.file));
        let mut declaring = None;
        for file in self.imported_files(asked.file)? {
            if self.declaration(*file, asked.name).is_none() || !self.is_visible(asked, *file)? {
                continue;
            }
            // A file that is reached only through an import of the members of a type gives the name up with it.
            if imports.some_yield && !self.gives(asked, imports, *file)? {
                continue;
            }
            if packaged && !self.spells_class_of(asked, imports, *file)? {
                continue;
            }
            if declaring.replace(*file).is_some() {
                return Ok(Told::Unsaid);
            }
        }
        Ok(if_found(declaring))
    }

    /// Whether one of the imports that may bring the name leads to the file.
    fn gives(self, asked: Asked, imports: &Imports<'m>, file: FileId) -> Res<bool> {
        for import in &imports.giving {
            if self.import_path(import.source.into(), asked.file)? == Some(file) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether one of them spells the path of the class of the file; true for a file without a package.
    fn spells_class_of(self, asked: Asked, imports: &Imports<'m>, file: FileId) -> Res<bool> {
        let Some(path) = self.declared_path_of(file, asked.name)?.filter(|path| *path != Text::EMPTY) else { return Ok(true) };
        for import in &imports.giving {
            if self.spelled_path(import, asked.name)? == Some(path) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Where an include puts the declarations of a header in scope, the one that it reaches through further includes
    /// (`match.cpp`, `squad.h`, `home/club.h`), where other headers declare the name too.
    fn reached_by_include(self, asked: Asked, _: &Imports<'m>) -> Res<Told<FileId>> {
        let Asked { name, file, .. } = asked;
        if !imports_share_scope(self.run, self.run.language_of(file)) {
            return Ok(Told::Unsaid);
        }
        let mut declared = self.nameable_class_files(name, file)?;
        declared.retain(|file| self.declaration(*file, name).is_some());
        let seen = self.include_closure(file)?;
        let reached: Vec<FileId> = declared.iter().copied().filter(|other| *other != file && seen.get(*other).is_some()).collect();
        Ok(if_found(only(&reached).filter(|_| declared.len() > 1)))
    }

    /// The files that may declare the type and that the file can reach, in its type space. A module reaches the class of another
    /// one only through an import, where imports bind the names.
    fn in_type_space(self, asked: Asked, also: impl Fn(FileId) -> Res<bool>) -> Res<Vec<FileId>> {
        let mut files = Vec::new();
        for file in self.nameable_class_files(asked.name, asked.file)? {
            if same_type_space(self.run, asked.file, file) && !self.unbound_across_modules(asked.file, asked.name, file)? && also(file)? {
                files.push(file);
            }
        }
        // The name means the declaration, not a part that only extends it.
        self.declaration_candidates(&self.tables.class_at, asked.name, &files, Keep::All)
    }

    /// Where the package is the scope, and where an import names the package that a file declares, a bare name is the class that
    /// the file's own package declares, in any folder, and before a namesake of another package that sits nearer. A class that
    /// a file of the package nests is none of them where a package holds top-level classes only, unless the file imports or
    /// inherits it.
    fn declared_in_own_package(self, asked: Asked, _: &Imports<'m>) -> Res<Told<FileId>> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(asked.file));
        let package = |file: FileId| run.analysis(file).package_name(model);
        let own = package(asked.file);
        let is_scope = run.states(language, |stated| stated.package_scope);
        if !says(own) || !(is_scope || run.states(language, |stated| stated.imports_declared_packages)) {
            return Ok(Told::Unsaid);
        }
        let sees_tests = !is_scope || self.is_test_file(asked.file)?;
        let bare_named = |file: FileId| -> Res<bool> { Ok(!nested_needs_owner(run, language) || self.named_bare_from(asked.file, file, asked.name)?) };
        let here = self.in_type_space(asked, |file| {
            let of_package = (is_scope || file != asked.file) && package(file) == own && project_of(run, file) == asked.project;
            Ok(of_package && (sees_tests || !self.is_test_file(file)?) && bare_named(file)?)
        })?;
        Ok(if_found(only(&here)))
    }

    /// A language whose types live in nested packages finds the one that its compiler would.
    fn declared_in_packages_around(self, asked: Asked, _: &Imports<'m>) -> Res<Told<FileId>> {
        if !self.run.states(self.run.language_of(asked.file), |stated| stated.nested_package_lookup) {
            return Ok(Told::Unsaid);
        }
        let candidates = self.in_type_space(asked, |_| Ok(true))?;
        Ok(if_found(self.nested_package_file(asked.file, asked.name, &candidates)?))
    }

    /// The definition in the sub-project, the closest of several.
    fn declared_in_project(self, asked: Asked, imports: &Imports<'m>) -> Res<Told<FileId>> {
        let Asked { name, file, project, .. } = asked;
        let Some(own) = self.tables.class_by_project.get((project, name)) else { return Ok(Told::Unsaid) };
        // The list of the sub-project is cut short too: where hidden namesakes may fill it, all its declarations are read.
        let mut listed = own.files.clone();
        if listed.len() >= CLASS_CANDIDATE_CAP && self.has_hidden_namesake(name, file)? {
            listed = self.namesake_files(name, file)?.iter().copied().filter(|file| project_of(self.run, *file) == project).collect();
        }
        let mut reachable = Vec::new();
        for other in listed {
            if !self.unbound_across_modules(file, name, other)? && self.is_nameable_from(other, name, file)? {
                reachable.push(other);
            }
        }
        let declared = self.declaration_candidates(&self.tables.class_at, name, &reachable, Keep::All)?;
        let mut files = self.meant(asked, declared)?;
        if nested_needs_owner(self.run, self.run.language_of(file)) {
            files = self.bare_named_of(asked, imports, files)?;
        }
        if files.len() > 1 && self.has_hidden_namesake(name, file)? {
            if let Some(around) = self.handed_by_modules_around(asked, &files)? {
                return Ok(Told::Is(around));
            }
        }
        Ok(if_found(match files[..] {
            [] => None,
            [one] => Some(one),
            _ => self.pick_included(name, &files, file)?,
        }))
    }

    /// Those that the bare name can mean where others are hidden.
    fn meant(self, asked: Asked, files: Vec<FileId>) -> Res<Vec<FileId>> {
        let mut meant = Vec::new();
        for file in files {
            if self.survivor_in_scope(asked.file, TypeRef { name: asked.name, file })? {
                meant.push(file);
            }
        }
        Ok(meant)
    }

    /// Where a package holds only its top-level classes, a namesake that is nested in another file's declaration is named bare
    /// only from inside that declaration or a class that extends it, never from a file that merely sits nearer.
    fn bare_named_of(self, asked: Asked, imports: &Imports<'m>, files: Vec<FileId>) -> Res<Vec<FileId>> {
        let Asked { name, file, written, .. } = asked;
        let (mut distinct, mut imported, mut open) = (Vec::new(), Vec::new(), Vec::new());
        for other in files {
            if !distinct.contains(&other) {
                distinct.push(other);
            }
        }
        for other in &distinct {
            if self.import_names_nested(file, *other, name)? {
                imported.push(*other);
            }
        }
        for other in distinct {
            if !imported.is_empty() || !(self.top_level_class(other, name)? || self.extends_enclosing_of(file, other, name)) {
                continue;
            }
            open.push(other);
        }
        // A top-level class of a package that the file neither shares nor imports is no class that its bare name means.
        let mut visible = Vec::new();
        for other in if imported.is_empty() { open } else { imported } {
            if self.bare_name_visible(file, other, name, Some(written))? {
                visible.push(other);
            }
        }
        // Nor is the type whose members alone an import brings, where that import yields: it is asked without those imports.
        if !imports.some_yield || visible.len() < 2 {
            return Ok(visible);
        }
        let mut given = Vec::new();
        for other in visible {
            if self.package_visible_through(file, other, name, Some(written), &imports.giving)? {
                given.push(other);
            }
        }
        Ok(given)
    }

    /// Of several that are left where others are hidden, the one that a module around the file declares, else the one that such
    /// a module imports by name (`use super::*`).
    fn handed_by_modules_around(self, asked: Asked, files: &[FileId]) -> Res<Option<FileId>> {
        let (run, language) = (self.run, self.run.language_of(asked.file));
        let Some(sees) = run.ask(language).sees_restricted_member()? else { return Ok(None) };
        let encloses = |file: &FileId| sees(*file, "", asked.file, run.imports());
        let mut around: Vec<FileId> = Vec::new();
        for file in files.iter().filter(|file| encloses(file)) {
            if !around.contains(file) {
                around.push(*file);
            }
        }
        if !around.is_empty() {
            return Ok(only(&around));
        }
        let mut given = None;
        for (from, import) in self.importers_of_name(asked.name).filter(|(from, _)| *from != asked.file && encloses(from)) {
            for file in self.import_files(run.text(import.source), &[asked.name], from)? {
                if files.contains(&file) && given != Some(file) {
                    if given.is_some() {
                        return Ok(None);
                    }
                    given = Some(file);
                }
            }
        }
        Ok(given)
    }

    /// Elsewhere in the type space: a definition that is the only one, or one type that is split across the files of a folder.
    fn declared_elsewhere(self, asked: Asked, _: &Imports<'m>) -> Res<Option<FileId>> {
        let Asked { name, file, project, written } = asked;
        let declared = self.in_type_space(asked, |_| Ok(true))?;
        let meant = self.meant(asked, declared)?;
        let files = self.declared_reference_files(project, &meant)?;
        // The rules below choose among those that the bare name can mean; none of them where some exist is no class.
        let mut visible = Vec::new();
        for other in files.iter() {
            if self.bare_name_visible(file, *other, name, Some(written))? {
                visible.push(*other);
            }
        }
        self.pick_among_files(&visible, name, file)
    }

    // port: src/core/symbol-linker.ts#pickAmongFiles@4c8cf9f453e6
    fn pick_among_files(self, files: &[FileId], name: Text, file: FileId) -> Res<Option<FileId>> {
        if files.len() < 2 {
            return Ok(files.first().copied());
        }
        let folder_of = |file: FileId| folder(self.run.path(file));
        if files.iter().all(|file| folder_of(*file) == folder_of(files[0])) {
            return self.pick_definition(name, files, file, &self.tables.class_at, None);
        }
        // A namespace import (`using League.Clubs.Interfaces;`) names the folder that a definition sits in, where folders mirror
        // namespaces.
        let named: Vec<FileId> = files.iter().copied().filter(|other| self.imports_directory_of(file, *other)).collect();
        Ok(only(&named))
    }

    /// The closest of the files, where what the file includes comes first.
    pub(super) fn pick_included(self, name: Text, files: &[FileId], file: FileId) -> Res<Option<FileId>> {
        let includes = |other: FileId| Ok(self.include_closure(file)?.get(other).is_some());
        self.pick_definition(name, files, file, &self.tables.class_at, Some(&includes))
    }
}
