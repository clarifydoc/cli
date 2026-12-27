//! The files that declare the class at the head of a call, by what the name is written as and by what the caller can name.

use crate::classes::declaration::is_type_part;
use crate::languages::{nested_needs_owner, types_span_files};
use crate::members::Classes;
use crate::tables::{NamedIn, TwinSide, TypeRef};
use crate::visible::project_of;
use crate::{Cx, Res, Site, Told};
use link_api::{LexicalPath, Text};
use link_shared::{common_prefix_length, extension_family};
use model::{said, says, ClassInfo, FileId, ManifestFactsHas};
use std::cmp::Reverse;

/// How far up the classes that a class extends are followed by their names.
const MOST_BASES: usize = 8;

/// The question of [`Cx::class_name_member`](Cx::class_name_member).
#[derive(Clone, Copy)]
pub(super) struct Asked<'a, 'm> {
    pub site: Site<'m>,
    pub parts: &'a [Text],
    /// The first part without the `::` of the outermost scope.
    pub written: Text,
    pub path_call: bool,
    pub pinned: Option<&'a [FileId]>,
    pub head_cut: bool,
}

/// What the first part of a call names, as far as it is known.
pub(super) struct Named {
    pub files: Vec<FileId>,
    /// The name those files declare the class under.
    pub class: Text,
    /// Whether the index of the names knows it as it is written.
    plain: bool,
    /// Whether the name is a path that the scopes of the caller settle.
    pub by_path: bool,
    /// Whether they found a class at it.
    at_path: bool,
    /// Whether an import renames the class.
    imported: bool,
    /// The same, where the import turned out to bind a namespace too.
    renamed: bool,
    /// Of a call through an owner (`Right.Builder.build`), the lines of the nested class.
    pub nested: Vec<(FileId, Lines)>,
    pub method: Text,
}

/// Where a nested class stands.
#[derive(Clone, Copy)]
pub(super) struct Lines {
    pub line: u32,
    pub end_line: u32,
    pub has_bases: bool,
}

impl Lines {
    fn of(cx: Cx, class: &ClassInfo) -> Self {
        let mixes = class.mixins(cx.run.model()).is_some_and(|mixins| !mixins.is_empty());
        Lines { line: class.line, end_line: class.end_line, has_bases: says(class.extends) || !class.implements.is_empty() || mixes }
    }

    pub(super) fn hold(self, line: u32) -> bool {
        self.line <= line && line <= self.end_line
    }
}

impl Named {
    /// Whether nothing but the name says which class it is.
    fn is_bare(&self, asked: Asked) -> bool {
        !self.at_path && !self.imported && asked.pinned.is_none()
    }

    /// The same, where the scope of a call through a type says nothing either.
    pub(super) fn by_name_alone(&self, asked: Asked) -> bool {
        !self.imported && asked.pinned.is_none() && !asked.path_call
    }

    pub(super) fn lines_in(&self, file: FileId) -> Option<Lines> {
        self.nested.iter().find(|(nesting, _)| *nesting == file).map(|(_, lines)| *lines)
    }
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The files that declare the class that the call names. None where there are none, or where the name cannot mean them.
    pub(super) fn files_of_named_class(self, asked: Asked<'_, 'm>) -> Res<Option<Named>> {
        let Some(mut named) = self.as_written(asked)? else { return Ok(None) };
        if named.files.is_empty() && asked.pinned.is_none() {
            self.by_other_names(asked, &mut named)?;
        }
        for narrow in [Cx::by_scopes, Cx::without_registered, Cx::without_private, Cx::of_family, Cx::of_packages, Cx::meant_bare] {
            narrow(self, asked, &mut named)?;
            if named.files.is_empty() {
                return Ok(None);
            }
        }
        self.through_the_owner(asked, &mut named)?;
        if named.by_name_alone(asked) {
            named.files = self.without_stray_tests(asked.site.file, asked.site.line, asked.written, named.class, named.files)?;
        }
        Ok((!named.files.is_empty()).then_some(named))
    }

    /// By the name itself, by the path that the scopes around the caller settle, or by the import that renames the class.
    fn as_written(self, asked: Asked<'_, 'm>) -> Res<Option<Named>> {
        let Asked { site: Site { file, .. }, written, .. } = asked;
        let (run, project) = (self.run, project_of(self.run, file));
        let simple = self.simple_class_name(file, written)?;
        let known = self.tables.class_name_index.get(simple);
        let method = asked.parts[1..].iter().map(|part| run.texts.get(*part)).collect::<Vec<_>>().join(".");
        let mut named = Named {
            files: known.cloned().unwrap_or_default(),
            class: simple,
            plain: known.is_some(),
            by_path: false,
            at_path: false,
            imported: false,
            renamed: false,
            nested: Vec::new(),
            method: run.texts.keep(&method),
        };
        if run.texts.get(written).contains("::") {
            match self.lexical_path(run.texts.get(asked.parts[0]), file, project, &self.tables.class_at)? {
                Told::Is(class) => (named.files, named.class, named.by_path, named.at_path) = (vec![class.file], class.name, true, true),
                // A path from the outermost scope means no other class whose name ends in it.
                Told::Nothing if asked.parts[0] != written && !self.type_paths()?.contains(written) => return Ok(None),
                Told::Nothing => named.by_path = true,
                Told::Unsaid => {}
            }
        }
        // Where types live in nested namespaces, an import that ends in the name and leads to no file of a type names a
        // namespace, and binds no name.
        let renamed = self.imported_type_ref(written, file, project)?;
        named.renamed = renamed.is_some();
        let of_namespace = |file: &Option<FileId>| file.is_none() && run.states(run.language_of(asked.site.file), |stated| stated.nested_package_lookup);
        if let Some(pinned) = asked.pinned {
            named.files = pinned.to_vec();
        } else if let Some((name, declaring)) = renamed.filter(|(_, file)| !of_namespace(file)) {
            let Some(declaring) = declaring else { return Ok(None) };
            (named.files, named.class, named.imported) = (vec![declaring], name, true);
        }
        Ok(Some(named))
    }

    /// By what an alias stands for, by the end of a longer name, or by the class around it.
    fn by_other_names(self, asked: Asked<'_, 'm>, named: &mut Named) -> Res<()> {
        let (run, file, written) = (self.run, asked.site.file, asked.written);
        if self.tables.type_aliases.is_some() {
            let target = self.dealias(written, file, None)?;
            if let Some(files) = self.tables.class_name_index.get(target).filter(|_| target != written) {
                (named.files, named.class) = (files.clone(), target);
                return Ok(());
            }
        }
        // A namespace that is written from the one of the caller on names the one class whose name ends so.
        let of_one_name = |rows: Vec<TypeRef>| {
            let name = rows.first()?.name;
            rows.iter().all(|row| row.name == name).then(|| (rows.iter().map(|row| row.file).collect::<Vec<_>>(), name))
        };
        let rows_of = |table: &link_api::NumberTable<Text, Vec<NamedIn>>| {
            table.get(written).into_iter().flatten().map(|row| TypeRef { name: row.name, file: row.file }).collect::<Vec<_>>()
        };
        if let Some(found) = of_one_name(rows_of(&self.tables.namespace_suffix_index)) {
            (named.files, named.class) = found;
            return Ok(());
        }
        // The one dotted module that ends so, or the one below a module that the file imports.
        let mut dotted = rows_of(&self.tables.dotted_class_suffix_index);
        if dotted.iter().any(|row| row.name != dotted[0].name) {
            let imports = run.imports_of(file);
            let below = |name: &str, source: &str| name.strip_prefix(source).is_some_and(|rest| rest.starts_with('.'));
            dotted.retain(|row| imports.iter().any(|import| below(run.texts.get(row.name), run.text(import.source))));
        }
        if let Some(found) = of_one_name(dotted) {
            (named.files, named.class) = found;
            return Ok(());
        }
        // `LogHelper::Printer`, where the module declares the class in its body by its last name alone.
        let mut segments = run.texts.get(written).rsplit("::");
        if let (Some(inner), Some(outer)) = (segments.next().and_then(|inner| run.texts.find(inner)), segments.next()) {
            let outer = run.texts.find(outer);
            let nested = |file: &&FileId| {
                let class = |name| self.class_info(TypeRef { name, file: **file });
                outer.and_then(class).zip(class(inner)).is_some_and(|(outer, inner)| outer.line < inner.line && inner.end_line <= outer.end_line)
            };
            let files: Vec<FileId> = self.tables.class_name_index.get(inner).into_iter().flatten().filter(nested).copied().collect();
            if !files.is_empty() {
                (named.files, named.class) = (files, inner);
            }
        }
        Ok(())
    }

    /// Where a language looks names up by the scopes around the caller, or by what the file says of the namespaces, only the
    /// files that it finds there.
    fn by_scopes(self, asked: Asked<'_, 'm>, named: &mut Named) -> Res<()> {
        let (run, Site { file, line, .. }) = (self.run, asked.site);
        if named.files.is_empty() {
            return Ok(());
        }
        let lexical = run.gives(run.language_of(file), ManifestFactsHas::LexicalConstants);
        if lexical && named.class == asked.written && !run.texts.get(asked.written).contains("::") {
            named.files = self.lexically_named_files((file, line), asked.parts[0], std::mem::take(&mut named.files))?;
        }
        if let Some(separator) = self.evidence_separator(file).filter(|_| named.is_bare(asked)) {
            named.files = self.files_named_by_evidence((file, line), separator, run.texts.get(asked.written), &named.files);
        }
        Ok(())
    }

    /// A name that the caller binds by an import is that module, and no class that the container registers under the name.
    fn without_registered(self, asked: Asked<'_, 'm>, named: &mut Named) -> Res<()> {
        let model = self.run.model();
        let registered = |file: FileId| self.class_info(TypeRef { name: named.class, file }).is_some_and(|class| class.registered(model).is_some());
        if named.imported || !named.files.iter().any(|file| registered(*file)) {
            return Ok(());
        }
        let imports = self.imports_here(asked.site.file);
        if imports
            .iter()
            .any(|import| self.run.specifiers(import).has(asked.written) || self.own_value(import.aliases(self.run.model()), asked.written).is_some())
        {
            named.files = named.files.iter().copied().filter(|file| !registered(*file)).collect();
        }
        Ok(())
    }

    /// A private class is named in its own file only.
    fn without_private(self, asked: Asked<'_, 'm>, named: &mut Named) -> Res<()> {
        if named.is_bare(asked) {
            named.files.retain(|file| !self.private_class_elsewhere(*file, asked.site.file, named.class));
        }
        Ok(())
    }

    /// A class that is called by its name is one of the caller's own language family. A file of no family stays.
    fn of_family(self, asked: Asked<'_, 'm>, named: &mut Named) -> Res<()> {
        let family = |file: FileId| extension_family(self.run.path(file), self.run);
        if let Some(own) = family(asked.site.file) {
            named.files.retain(|file| family(*file).is_none_or(|other| other == own));
        }
        Ok(())
    }

    /// Of a name that several namespaces declare, where types live in nested ones, the class that the compiler finds from the
    /// caller. Where no level decides, it is none: never the one that merely sits nearest.
    fn of_packages(self, asked: Asked<'_, 'm>, named: &mut Named) -> Res<()> {
        let (run, file) = (self.run, asked.site.file);
        if named.files.len() < 2 || !named.plain || !named.is_bare(asked) || !run.states(run.language_of(file), |stated| stated.nested_package_lookup) {
            return Ok(());
        }
        // The index lists files too that only hold a member of the name.
        let simple = self.simple_class_name(file, asked.written)?;
        let declares = |file: &FileId| self.tables.class_at.has(*file, simple);
        if named.files.iter().any(declares) {
            named.files.retain(declares);
        }
        let package = |file: FileId| run.analysis(file).package_name(run.model()).map_or("", |name| run.text(name));
        if named.files.iter().any(|file| package(*file) != package(named.files[0])) {
            named.files = self.nested_package_file(file, simple, &named.files, Some(named.method))?.into_iter().collect();
        }
        Ok(())
    }

    /// Where a package has its top-level classes only, the one of several that the file's own package or an import puts in the
    /// scope of the caller: never one that another file nests.
    fn meant_bare(self, asked: Asked<'_, 'm>, named: &mut Named) -> Res<()> {
        let (run, file) = (self.run, asked.site.file);
        if named.files.len() < 2 || !named.plain || !named.is_bare(asked) || asked.head_cut || !nested_needs_owner(run, run.language_of(file)) {
            return Ok(());
        }
        let simple = self.simple_class_name(file, asked.written)?;
        let meant = self.type_file_for(simple, file, project_of(run, file), simple)?.filter(|meant| named.files.contains(meant));
        if let Some(meant) = meant {
            if meant == file || self.named_bare_from(file, meant, simple)? {
                named.files.retain(|file| *file == meant || !self.tables.class_at.has(*file, simple));
            }
        }
        Ok(())
    }

    /// `Right.Builder.build`: the class `Builder` in the body of `Right`, never one of the name in another class. Not nested in
    /// those very lines, it is the class that a generated file states at that path, or one that the owner inherits. A path that
    /// no file holds leaves all as it is.
    fn through_the_owner(self, asked: Asked<'_, 'm>, named: &mut Named) -> Res<()> {
        let (run, file) = (self.run, asked.site.file);
        let Some((leaf, owners)) = asked.parts.split_last().filter(|(_, owners)| owners.len() >= 2) else { return Ok(()) };
        let owners: Vec<&str> = owners.iter().map(|part| run.texts.get(*part)).collect();
        if !owners.iter().all(|part| part.starts_with(|c: char| c.is_ascii_uppercase())) {
            return Ok(());
        }
        let mut name = asked.parts[asked.parts.len() - 2];
        let mut found = Vec::new();
        for file in &named.files {
            let classes = Classes::of(run, *file);
            // The path of a class beside its companion heads a call on the object.
            let at_path = classes.at_owner_path(run.texts.get(named.class), owners[1..].iter().copied());
            if let [one] = classes.on_side(at_path, TwinSide::Object)[..] {
                found.push((*file, Lines::of(self, classes.at(one))));
            }
        }
        if found.is_empty() {
            let class = self.owner_path_type(&owners.join("."), file, Some(project_of(run, file)), None)?;
            if let Some((class, nested)) = class.and_then(|class| Some((class, self.class_info(class)?))) {
                found.push((class.file, Lines::of(self, nested)));
                name = run.class_name(nested);
            }
        }
        if !found.is_empty() {
            (named.files, named.class, named.method) = (found.iter().map(|(file, _)| *file).collect(), name, *leaf);
            named.nested = found;
        }
        Ok(())
    }

    /// The files in the order that the call asks them in: those of its own sub-project, the nearest first, then those of others
    /// that the caller imports or that its build names. Whether the class is the caller's own type comes with them.
    pub(super) fn eligible_files(self, asked: Asked<'_, 'm>, named: &Named) -> Res<(Vec<FileId>, bool)> {
        let (run, Site { file, .. }) = (self.run, asked.site);
        let (files, project) = (&named.files, project_of(run, file));
        let (own, others): (Vec<FileId>, Vec<FileId>) = files.iter().partition(|file| project_of(run, **file) == project);
        let mut eligible = self.nearest_first(own, named.class, file)?;
        if eligible.len() < files.len() {
            let mut imported = Vec::new();
            for other in &others {
                if self.imports_file(file, *other)? {
                    imported.push(*other);
                }
            }
            if eligible.is_empty() && imported.is_empty() {
                let referenced = self.declared_reference_files(project, files);
                if referenced.len() < files.len() {
                    eligible.extend_from_slice(&referenced);
                }
            }
            // The parts of a type that another sub-project spreads over files stand beside the one that is imported.
            let spread: Vec<Text> = imported.iter().filter(|file| types_span_files(run, run.language_of(**file))).map(|file| project_of(run, *file)).collect();
            let beside = others.iter().copied().filter(|file| !imported.contains(file) && spread.contains(&project_of(run, *file)));
            eligible.extend(imported.iter().copied().chain(beside));
        }
        if !asked.path_call {
            return Ok((eligible, false));
        }
        let mut in_scope = Vec::new();
        for other in eligible {
            if self.path_call_in_scope(file, asked.site.receiver_type, TypeRef { name: named.class, file: other })? {
                in_scope.push(other);
            }
        }
        let receiver = asked.site.receiver_type.map(|receiver| model::trim(run.texts.get(receiver)));
        let own_type = !named.renamed && receiver == Some(run.texts.get(named.class)) && self.own_declaration_wins(file, named.class);
        if own_type {
            in_scope
                .retain(|other| *other == file || self.class_info(TypeRef { name: named.class, file: *other }).is_none_or(|class| is_type_part(run, class)));
        }
        Ok((in_scope, own_type))
    }

    /// The nearest first, and of two as near the one that the file imports. A copy goes behind the file that is named after
    /// the class.
    fn nearest_first(self, files: Vec<FileId>, class: Text, near: FileId) -> Res<Vec<FileId>> {
        if files.len() < 2 {
            return Ok(files);
        }
        let run = self.run;
        let shared = |file: FileId| common_prefix_length(run.path(file), run.path(near));
        let mut rows: Vec<(Reverse<usize>, bool, FileId)> = files.into_iter().map(|file| (Reverse(shared(file)), true, file)).collect();
        rows.sort_by_key(|(shared, ..)| *shared);
        // Of two as near, the one that the file imports.
        for at in 0..rows.len() {
            let as_near = |other: Option<&(Reverse<usize>, bool, FileId)>| other.is_some_and(|(shared, ..)| *shared == rows[at].0);
            if as_near(rows.get(at + 1)) || (at > 0 && as_near(rows.get(at - 1))) {
                rows[at].1 = !self.imports_file(near, rows[at].2)?;
            }
        }
        rows.sort_by_key(|(shared, foreign, _)| (*shared, *foreign));
        let mut files: Vec<FileId> = rows.iter().map(|(.., file)| *file).collect();
        if !types_span_files(run, run.language_of(near)) {
            let rank = |file: FileId| rows.iter().find(|(.., other)| *other == file).map(|(shared, foreign, _)| (*shared, *foreign));
            self.copies_last(&mut files, class, |a, b| Ok(rank(a) == rank(b)))?;
        }
        Ok(files)
    }

    /// Whether a class that the file declares is what its name means anywhere in the file, where methods stand in blocks of
    /// their own.
    // port: src/core/symbol-linker.ts#ownDeclarationWins@47ee025c5f42
    pub(crate) fn own_declaration_wins(self, file: FileId, name: Text) -> bool {
        self.run.states(self.run.language_of(file), |stated| stated.member_blocks.map(|_| true)) && self.declares_at_file_level(file, name)
    }

    /// Of the files that declare the class, those that do so at the first path that a look-up from the line tries: each
    /// namespace open there, the innermost first, what the innermost one inherits, then the top. Where none does, the class may
    /// come through an ancestor that nobody reads: then all but those that declare it in a namespace that the caller names
    /// without opening it.
    // port: src/core/symbol-linker.ts#lexicallyNamedFiles@6f7020f329da
    fn lexically_named_files(self, (file, line): (FileId, u32), written: Text, files: Vec<FileId>) -> Res<Vec<FileId>> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(file));
        let text = run.texts.get(written);
        let absolute = text.starts_with("::");
        let name = text.strip_prefix("::").unwrap_or(text);
        let class = run.texts.keep(name);
        let around = run.analysis(file).classes.of(model);
        let open = crate::tables::classes_open_at(model, around, line, false);
        // A class that the caller descends from is named by its header, whatever is open here.
        if !absolute && self.descends_by_name(open.iter().map(|class| &around[*class as usize]), class) {
            return Ok(files);
        }
        let Some(path_of) = crate::lookup::constants::lexical_path_of(run, language)? else { return Ok(files) };
        let paths: Vec<Vec<String>> = files.iter().map(|file| self.paths_of_class(*file, class, path_of)).collect();
        let at = |path: &str| paths.iter().any(|paths| paths.iter().any(|own| own == path)).then(|| run.texts.keep(path));
        let nesting = if absolute { Vec::new() } else { self.nesting_at(file, line)? };
        let scopes: Vec<&str> = nesting.iter().map(String::as_str).collect();
        let kept = |keep: &dyn Fn(&[String]) -> bool| files.iter().zip(&paths).filter(|(_, paths)| keep(paths)).map(|(file, _)| *file).collect();
        if let Some(named) = self.constant_where(language, name, &scopes, &at)? {
            return Ok(kept(&|paths| paths.iter().any(|path| path == run.texts.get(named))));
        }
        if absolute {
            return Ok(kept(&|paths| paths.is_empty()));
        }
        let owner = |path: &str| path.rsplit_once("::").map_or("", |(owner, _)| owner).to_string();
        let unopened = |space: &str| {
            let names_it = |scope: &&str| scope.strip_prefix(space).is_some_and(|rest| rest.starts_with("::"));
            !space.is_empty() && scopes.iter().any(names_it) && !scopes.contains(&space)
        };
        Ok(kept(&|paths| paths.is_empty() || paths.iter().any(|path| !unopened(&owner(path)))))
    }

    /// The paths of the classes called `class` in the file.
    fn paths_of_class(self, file: FileId, class: Text, path_of: LexicalPath) -> Vec<String> {
        let classes = self.run.analysis(file).classes.of(self.run.model());
        classes.iter().filter(|one| self.run.class_name(one) == class).map(|one| path_of(one, classes, self.run)).collect()
    }

    /// Whether the classes, or those that they extend in turn, extend one whose last name is `name`.
    // port: src/core/symbol-linker.ts#inheritanceChainNames@f942ec67ec79
    fn descends_by_name<'c>(self, classes: impl Iterator<Item = &'c ClassInfo>, name: Text) -> bool {
        let run = self.run;
        let mut seen: Vec<Text> = Vec::new();
        let mut level: Vec<&str> = classes.filter_map(|class| said(class.extends)).map(|base| run.text(base)).collect();
        for _ in 0..MOST_BASES {
            let mut next = Vec::new();
            for written in level {
                // A name that nobody has kept is that of no class.
                let Some(base) = written.rsplit("::").next().and_then(|last| run.texts.find(last)) else { continue };
                if base == name {
                    return true;
                }
                if seen.contains(&base) {
                    continue;
                }
                seen.push(base);
                let declaring = self.tables.class_name_index.get(base).into_iter().flatten();
                next.extend(declaring.filter_map(|file| said(self.class_info(TypeRef { name: base, file: *file })?.extends)).map(|base| run.text(base)));
            }
            level = next;
        }
        false
    }
}
