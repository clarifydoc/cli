//! Which file the type of a member is declared in, as `buildMemberTypes` finds it before the tables are made.

use super::index::OwnIndex;
use super::owner_path::{owner_qualifier, OwnerPathEnv};
use crate::imports::MAX_REEXPORT_DEPTH;
use crate::languages::{imports_share_scope, namespaced_owner_path, same_type_space, types_span_files};
use crate::lookup::evidence::package_at;
use crate::lookup::pick::Keep;
use crate::markers::has_marker;
use crate::tables::{bare_class_name, declares_types, FileSet, OwnerIndex, TypeRef};
use crate::{ClassIndex, Cx, ProjectWide, Res, Told};
use link_api::{Cached, PerFile, Run, Text};
use link_shared::FilePathMap;
use model::{ClassInfo, ExportInfoKind, FileAnalysis, FileId, Id, ImportInfo, ManifestFactsHas};

/// An include closure is not walked further from here. (The TypeScript asks before it takes the next file.)
const CLOSURE_LIMIT: usize = 4000;

/// The files that `buildMemberTypes` is given.
pub(super) fn type_files<'r, 'm>(run: &'r Run<'m>) -> impl Iterator<Item = &'m FileAnalysis> + use<'r, 'm> {
    run.files().iter().filter(|file| declares_types(run, file))
}

/// The place that writes a type, where that is not the file of who asks: the member of a base is read from the file of that.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) struct Writer {
    pub file: FileId,
    /// The line of the class whose body writes it.
    pub line: Option<u32>,
}

/// One question of [`Making::file_of`].
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct Asked {
    name: Text,
    consumer: FileId,
    outside: bool,
    writer: Writer,
    written_as: Option<Text>,
}

/// What the parts of `buildMemberTypes` share: the classes by their names and what was found out about the files so far.
pub(super) struct Making<'r, 'm> {
    pub cx: Cx<'r, 'm>,
    index: OwnIndex,
    /// The files that declare types by the names they answer to, where the run has others too: an import of one of those
    /// says nothing here.
    paths: Option<FilePathMap<'r, 'm>>,
    /// The files that a file reaches through its includes, itself among them.
    closures: PerFile<FileSet>,
    /// `libraryImportLookup` over these classes: for a file, a name and the name that is written.
    library: Cached<(FileId, Text, Text), bool>,
    /// What [`Making::file_of`] answered: members name few types, many times each.
    found: Cached<Asked, Option<FileId>>,
    owner_indexes: PerFile<OwnerIndex>,
    bases: Cached<(FileId, Id<ClassInfo>), Option<TypeRef>>,
}

impl<'r, 'm> Making<'r, 'm> {
    pub(super) fn new(cx: Cx<'r, 'm>) -> Res<Self> {
        let files = cx.run.files();
        let declares = |file: &FileAnalysis| declares_types(cx.run, file);
        let paths = if files.iter().all(declares) { None } else { Some(FilePathMap::over(cx.run, declares)?) };
        Ok(Making {
            cx,
            index: OwnIndex::of(cx),
            paths,
            closures: PerFile::new(files.len()),
            library: Cached::default(),
            found: Cached::default(),
            owner_indexes: PerFile::new(files.len()),
            bases: Cached::default(),
        })
    }

    /// The files whose classes are types: a design file names the class that its code unit declares, and the classes of a
    /// schema are data. The others have no members and lead to none.
    pub(super) fn files(&self) -> impl Iterator<Item = &'m FileAnalysis> + use<'r, 'm> {
        type_files(self.run())
    }

    pub(super) fn run(&self) -> &'r Run<'m> {
        self.cx.run
    }

    /// The index in the form in which the shared rules ask for one.
    pub(super) fn classes(&self) -> ClassIndex<'_> {
        self.index.classes()
    }

    pub(super) fn extended_below(&self, file: FileId, name: Text) -> Option<Id<ClassInfo>> {
        self.index.extended_below(file, name)
    }

    /// The class that the file has under the name, the last of several (`declAt`).
    pub(super) fn declared(&self, file: FileId, name: Text) -> Option<Id<ClassInfo>> {
        self.classes().at.own.get((file, name)).copied()
    }

    fn class(&self, file: FileId, name: Text) -> Option<&'m ClassInfo> {
        self.declared(file, name).map(|class| class.of(self.run().model()))
    }

    pub(super) fn is_file_local(&self, file: FileId, name: Text) -> bool {
        self.class(file, name).is_some_and(|class| class.file_local(self.run().model()).is_some())
    }

    /// The files with a class of the name that code of `consumer` can name at all: a Java field typed `Club` never means the
    /// `Club` of a TypeScript file (`inSpace`).
    pub(super) fn files_named(&self, name: Text, consumer: FileId) -> Vec<FileId> {
        self.in_space(self.classes().files.of(name), consumer)
    }

    pub(super) fn in_space(&self, files: &[FileId], consumer: FileId) -> Vec<FileId> {
        files.iter().copied().filter(|file| same_type_space(self.run(), consumer, *file)).collect()
    }

    /// Those that declare the type, not the ones that only add to it, where there are any.
    pub(super) fn declared_first(&self, name: Text, files: &[FileId]) -> Res<Vec<FileId>> {
        self.cx.declaration_candidates(self.classes().at, name, files, Keep::All)
    }

    pub(super) fn owner_index(&self, file: FileId) -> &OwnerIndex {
        self.owner_indexes.of(file, || OwnerIndex::of(self.run(), self.run().analysis(file)))
    }

    /// The closest of the files that declare the name to `near`.
    pub(super) fn closest(&self, name: Text, files: &[FileId], near: FileId) -> Res<Option<FileId>> {
        self.cx.pick_definition(name, files, near, self.classes().at, Some(&|file| self.includes(near, file)))
    }

    pub(super) fn includes(&self, file: FileId, other: FileId) -> Res<bool> {
        Ok(self.closure_of(file)?.get(other).is_some())
    }

    /// The files that a file reaches through its includes and theirs, from the nearest on (`closureOf`).
    fn closure_of(&self, file: FileId) -> Res<&FileSet> {
        self.closures.of_or_try(file, || {
            let mut seen = FileSet::default();
            seen.set(file, ());
            let mut next = 0;
            while next < seen.len() && seen.len() < CLOSURE_LIMIT {
                let (at, ()) = seen.rows()[next];
                next += 1;
                for import in self.run().imports_of(at) {
                    if let Some(target) = self.target(import, at)?.filter(|target| seen.get(*target).is_none()) {
                        seen.set(target, ());
                    }
                }
            }
            Ok(seen)
        })
    }

    fn target(&self, import: &ImportInfo, from: FileId) -> Res<Option<FileId>> {
        Ok(self.paths.as_ref().unwrap_or(self.cx.paths).resolve_target(self.run().text(import.source), from)?)
    }

    fn confines_imports(&self, file: FileId) -> bool {
        let stated = self.run().facts_for(self.run().language_of(file));
        stated.is_some_and(|stated| stated.has.get(self.run().model(), ManifestFactsHas::ImportConfinement).is_some())
    }

    /// Whether the path of an import of `consumer` may lead to the file: where the language confines it to the unit of the
    /// importer (`importConfinement`), a declaration outside of that is no answer. A module of the unit may hand the name on
    /// from elsewhere (`pub use other::{Garage, …};`), which the import rule of the language says.
    fn in_confinement(&self, source: &str, consumer: FileId, file: FileId, name: Text) -> Res<bool> {
        if !self.confines_imports(consumer) {
            return Ok(true);
        }
        let run = self.run();
        let (hooks, imports) = (run.ask(run.language_of(consumer)), run.imports_without_packages());
        let Some(confinement) = hooks.import_confinement()? else { return Ok(true) };
        let folder = confinement(consumer, source, imports).unwrap_or_default();
        if folder.is_empty() || run.path(file).strip_prefix(folder.as_str()).is_some_and(|rest| rest.starts_with('/')) {
            return Ok(true);
        }
        let Some(resolve) = hooks.resolve_import()? else { return Ok(false) };
        Ok(resolve(consumer, source, Some(run.texts.get(name)), imports) == Some(file))
    }

    /// Whether an import of `consumer` names the type through a confined path that does not lead to the file.
    fn confined_away(&self, name: Text, consumer: FileId, file: FileId) -> Res<bool> {
        if !self.confines_imports(consumer) {
            return Ok(false);
        }
        let run = self.run();
        for import in run.imports_of(consumer) {
            let renames = || import.aliases(run.model()).is_some_and(|aliases| aliases.rows(run.model()).iter().any(|alias| alias.value == name));
            let names = run.specifiers(import).has(name) || renames();
            if names && !self.in_confinement(run.text(import.source), consumer, file, name)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The file that an import of `consumer` takes the type from (`importedDecl`). Of a name that one file declares nothing is
    /// said here.
    fn imported(&self, name: Text, consumer: FileId) -> Res<Option<FileId>> {
        if self.classes().files.of(name).len() < 2 {
            return Ok(None);
        }
        let (cx, run) = (self.cx, self.run());
        let imports = run.imports_of(consumer);
        for import in imports {
            // An import that renames the type (`import { Engine as Motor }`, `import Lathe from`) names its module too.
            let names = import.is_default || cx.import_names_type(import, name)?;
            if !names || cx.star_yields(consumer, import, name, self.classes(), ProjectWide::Read)? {
                continue;
            }
            let Some(file) = self.target(import, consumer)?.filter(|file| self.declared(*file, name).is_some()) else { continue };
            if !cx.hidden_type(file, name, consumer)? && self.in_confinement(run.text(import.source), consumer, file, name)? {
                return Ok(Some(file));
            }
        }
        if !imports_share_scope(run, run.language_of(consumer)) {
            return Ok(None);
        }
        // An import may put a whole unit in scope and not name what it uses (`uses Garage`): the one imported file that declares
        // the type is meant, else the one that further includes reach.
        let declares = |file: &FileId| *file != consumer && self.declared(*file, name).is_some();
        let mut direct = FileSet::default();
        for import in imports {
            if let Some(file) = self.target(import, consumer)?.filter(declares) {
                direct.set(file, ());
            }
        }
        match direct.rows() {
            [(file, ())] => Ok(Some(*file)),
            [] => {
                let mut reached = self.closure_of(consumer)?.rows().iter().map(|(file, ())| *file).filter(declares);
                Ok(reached.next().filter(|_| reached.next().is_none()))
            }
            _ => Ok(None),
        }
    }

    /// The module's own name for a type that an import renames, the name itself where none does (`renamedType`).
    pub(super) fn renamed_type(&self, file: FileId, name: Text) -> Res<Text> {
        let (cx, run) = (self.cx, self.run());
        let model = run.model();
        for import in run.imports_of(file) {
            if cx.guards_name(import, name) && self.target(import, file)?.is_some() {
                break;
            }
            let exported = if cx.default_binding(import, name) {
                let exports = self.target(import, file)?.map_or(&[][..], |target| run.analysis(target).exports.of(model));
                exports.iter().find(|export| export.kind == ExportInfoKind::Default).and_then(|export| export.source_name).map(Text::from)
            } else {
                cx.own_value(import.aliases(model), name)
            };
            if let Some(exported) = exported.filter(|exported| *exported != Text::EMPTY) {
                return Ok(exported);
            }
        }
        Ok(cx.aliased_type(file, name))
    }

    fn looks_in_nested_packages(&self, file: FileId) -> bool {
        self.run().states(self.run().language_of(file), |stated| stated.nested_package_lookup)
    }

    /// Of several packages that declare the name, the file of the one that the compiler finds from the file and the class that
    /// write it, where types are in nested packages (`nestedPackageDecl`). Where the build states references, only the
    /// sub-project of that file and those it references are searched. `None` where no level decides.
    fn in_nested_package(&self, name: Text, from: Writer) -> Res<Option<FileId>> {
        let (cx, run) = (self.cx, self.run());
        let source = run.analysis(from.file);
        if !self.looks_in_nested_packages(from.file) {
            return Ok(None);
        }
        let all = self.declared_first(name, &self.files_named(name, from.file))?;
        let package_of = |file: FileId| package_at(run, run.analysis(file), self.class(file, name).map(|class| class.line));
        let one_package = |files: &[FileId]| files.windows(2).all(|pair| package_of(pair[0]) == package_of(pair[1]));
        if one_package(&all) {
            return Ok(None);
        }
        // The namesakes in reach are searched even where one package of them is left: the level that holds it has to be in scope.
        let project = Text::from(source.project_id);
        let references = cx.tables.declared_references.get(project);
        let reached = |file: &FileId| {
            let other = Text::from(run.analysis(*file).project_id);
            references.is_none_or(|references| other == project || references.get(other).is_some())
        };
        let files: Vec<FileId> = all.into_iter().filter(reached).collect();
        let hits = cx.nested_package_level(from.file, &files, package_of, ProjectWide::Read, package_at(run, source, from.line))?;
        if hits.is_empty() || !one_package(&hits) {
            return Ok(None);
        }
        self.closest(name, &hits, from.file)
    }

    /// Whether the class that a file has under the name is what the name means there. Where a type spans files, only one that is
    /// marked `private`: no other file adds to it. Elsewhere, one that is no mere extension.
    fn owns_name(&self, class: &ClassInfo, file: FileId) -> bool {
        if types_span_files(self.run(), self.run().language_of(file)) {
            has_marker(self.run(), class, "private")
        } else {
            class.extension.is_none()
        }
    }

    fn is_library(&self, file: FileId, name: Text, written_as: Option<Text>) -> Res<bool> {
        let written = written_as.unwrap_or(name);
        self.library.get_or_try((file, name, written), || self.cx.is_library_class(file, name, written, self.classes()))
    }

    /// The file whose class the name means in `consumer` (`fileOf`). The imports of the file that writes the type say what it
    /// is, then the class that `consumer` has under the name (a class nested in its object, beside a namesake of another file),
    /// then the packages, then the distance. `written_as` is the name that an import renames to this one, where the file writes
    /// that. `outside`: the class that `consumer` keeps to itself is not asked for.
    pub(super) fn file_of(&self, name: Text, consumer: FileId, outside: bool, writer: Option<Writer>, written_as: Option<Text>) -> Res<Option<FileId>> {
        let mut writer = writer.unwrap_or(Writer { file: consumer, line: None });
        // Only the packages of a language with nested ones ask for the line.
        writer.line = writer.line.filter(|_| self.looks_in_nested_packages(writer.file));
        let asked = Asked { name, consumer, outside, writer, written_as };
        self.found.get_or_try(asked, || self.find_file(asked))
    }

    fn find_file(&self, asked: Asked) -> Res<Option<FileId>> {
        let Asked { name, consumer, outside, writer, written_as } = asked;
        let from = writer.file;
        if self.is_library(from, name, written_as)? {
            return Ok(None);
        }
        let own = self.class(consumer, name).filter(|_| !outside);
        if own.is_some_and(|own| own.file_local(self.run().model()).is_some()) {
            return Ok(Some(consumer));
        }
        if let Some(file) = self.imported(name, from)? {
            return Ok(Some(file));
        }
        if own.is_some_and(|own| self.owns_name(own, consumer)) {
            return Ok(Some(consumer));
        }
        if let Some(file) = self.in_nested_package(name, writer)? {
            return Ok(Some(file));
        }
        let mut seen = Vec::new();
        for file in self.classes().files.of(name).iter().copied() {
            if self.confined_away(name, consumer, file)? || self.cx.hidden_type(file, name, from)? {
                continue;
            }
            // A class of an anonymous namespace is its own file's, and that of who includes the file.
            let open = !self.is_file_local(file, name) || (file == consumer && !outside) || self.includes(consumer, file)?;
            if open {
                seen.push(file);
            }
        }
        self.closest(name, &self.declared_first(name, &self.in_space(&seen, consumer))?, consumer)
    }

    /// The file with the type of a member that `importer` declares (the file of a base or of another part) and a class of
    /// `heir` has (`memberTypeFile`). The file that declares the member says which class it means: by its package, by an import
    /// of the name or by a class of its own. One that does none of it (`class Kit;` in a header, `@class Kit;`) leaves it to
    /// what the file of the heir includes, then to the namesake that is closest to it, then to the one closest to the heir.
    pub(super) fn member_type_file(&self, name: Text, heir: FileId, importer: FileId, line: Option<u32>, written_as: Option<Text>) -> Res<Option<FileId>> {
        let run = self.run();
        let writer = Some(Writer { file: importer, line });
        let declared = || self.file_of(name, importer, false, writer, written_as);
        if heir == importer || self.says_its_types(name, importer, written_as.unwrap_or(name))? {
            return declared();
        }
        // A class of a namespace that is not one around the member's class is no answer to a bare name.
        let around = line.and_then(|line| run.analysis(importer).classes.of(run.model()).iter().find(|class| class.line == line));
        let space_of = |class: Option<&ClassInfo>| run.texts.get(class.and_then(|class| run.class_namespace(class)).unwrap_or(Text::EMPTY));
        let around = space_of(around);
        let reachable = |file: &FileId| {
            let space = space_of(self.class(*file, name));
            space.is_empty() || around.is_empty() || around.strip_prefix(space).is_some_and(|rest| rest.is_empty() || rest.starts_with("::"))
        };
        if let Some(included) = self.imported(name, heir)?.filter(reachable) {
            return Ok(Some(included));
        }
        if let Some(file) = declared()? {
            return Ok(Some(file));
        }
        self.file_of(name, heir, false, writer, written_as)
    }

    /// Whether the file states where its types are from: by a package of its own, or for this name (`local` in its text) by a
    /// class or an import.
    fn says_its_types(&self, name: Text, file: FileId, local: Text) -> Res<bool> {
        let (run, model) = (self.run(), self.run().model());
        let source = run.analysis(file);
        let states = |name: Option<model::Str>| name.is_some_and(|name| !run.text(name).is_empty());
        let packaged =
            states(source.package_name(model)) || states(source.declared_namespace) || source.package_blocks(model).is_some_and(|blocks| !blocks.is_empty());
        if packaged || self.declared(file, name).is_some() || self.imported(name, file)?.is_some() {
            return Ok(true);
        }
        let binds = |import: &ImportInfo| run.specifiers(import).has(local) || self.cx.own_value(import.aliases(model), local).is_some();
        Ok(run.imports_of(file).iter().any(binds))
    }

    /// The class that a bare name of several files means in the body at `line`, where constants are looked up by the scopes
    /// around them (`Removed` in `class Version` is `Version::Removed`). `None` where none is declared there, or where two
    /// files declare it: the look-up by name decides.
    // port: src/core/symbol-linker.ts#constantRefIn@48abde887dba
    pub(super) fn named_in_scope(&self, name: Text, importer: &FileAnalysis, line: u32) -> Res<Option<TypeRef>> {
        let (cx, run) = (self.cx, self.run());
        if self.classes().files.of(name).len() < 2 || run.texts.get(name).contains("::") {
            return Ok(None);
        }
        let Some(lexical) = run.ask(importer.language).lexical_constants() else { return Ok(None) };
        let Some(nesting) = lexical.nesting()? else { return Ok(None) };
        let nesting = nesting(importer.classes.of(run.model()), line, run);
        let scopes: Vec<&str> = nesting.iter().map(String::as_str).collect();
        let Some(found) = cx.constant_from(importer.language, run.texts.get(name), &scopes, &|_| true)? else { return Ok(None) };
        let found = ["::", run.texts.get(found)].concat();
        Ok(match cx.lexical_path(&found, importer.file_path, importer.project_id.into(), self.classes().at)? {
            Told::Is(class) => Some(class),
            Told::Nothing | Told::Unsaid => None,
        })
    }

    /// The class of a name that was read as a path of classes, where it is one of a namespace (`LeagueCore::Valve`): that of
    /// the one file that declares the last name in the namespace, or of the one that the includes of `file` reach.
    pub(super) fn in_namespace(&self, written: &str, file: FileId) -> Res<Option<TypeRef>> {
        let run = self.run();
        let Some((space, leaf)) = written.rsplit_once("::") else { return Ok(None) };
        let Some(name) = run.texts.find(leaf) else { return Ok(None) };
        let is_there = |file: &FileId| {
            let class = self.class(*file, name).filter(|class| class.file_local(run.model()).is_none());
            let around = class
                .and_then(|class| run.class_namespace(class))
                .map(|own| run.texts.get(own))
                .filter(|own| !own.is_empty())
                .and_then(|own| own.strip_suffix(space));
            around.is_some_and(|around| around.is_empty() || around.ends_with("::"))
        };
        let files: Vec<FileId> = self.classes().files.of(name).iter().copied().filter(is_there).collect();
        let mut found = self.declared_first(name, &self.in_space(&files, file))?;
        if found.len() != 1 {
            let seen = self.closure_of(file)?;
            found.retain(|other| seen.get(*other).is_some());
        }
        Ok(if let [file] = found[..] { Some(TypeRef { name, file }) } else { None })
    }

    /// The class that a member's type means which is written through its owner (`HomeTable.Entry`) (`ownedMemberType`).
    pub(super) fn owned_member_type(&self, path: &str, as_written: Option<&str>, importer: FileId, heir: FileId) -> Res<Option<TypeRef>> {
        OwnedFrom { making: self, importer, heir, depth: 0 }.class_at(path, as_written)
    }

    /// The class that the class of the file extends: the one in the package or the namespace it is written with, else the one
    /// that the bare name finds (`baseAt`). `None` where it extends none of the project.
    pub(super) fn base_of(&self, class: Id<ClassInfo>, file: FileId) -> Res<Option<TypeRef>> {
        self.bases.get_or_try((file, class), || self.find_base(class, file))
    }

    fn find_base(&self, class: Id<ClassInfo>, file: FileId) -> Res<Option<TypeRef>> {
        let run = self.run();
        let Some(extends) = class.of(run.model()).extends.map(|extends| run.text(extends)).filter(|extends| !extends.is_empty()) else { return Ok(None) };
        let pinned = self.cx.tables.supertypes.file_of(self.cx, file, Some(class), extends)?;
        let written = run.texts.keep(bare_class_name(extends));
        if written == Text::EMPTY {
            return Ok(None);
        }
        let (name, found) = match pinned {
            Told::Is(pinned) => (written, Some(pinned).filter(|pinned| self.declared(*pinned, written).is_some())),
            Told::Nothing => (written, None),
            Told::Unsaid => {
                let name = self.renamed_type(file, written)?;
                (name, self.file_of(name, file, false, None, Some(written))?)
            }
        };
        Ok(found.map(|file| TypeRef { name, file }))
    }
}

/// An owner path that a member of a class of `heir` is typed with in the file `importer`.
struct OwnedFrom<'a, 'r, 'm> {
    making: &'a Making<'r, 'm>,
    importer: FileId,
    heir: FileId,
    /// How many types were followed that an owner names for another one.
    depth: u32,
}

impl OwnedFrom<'_, '_, '_> {
    fn class_at(&self, path: &str, as_written: Option<&str>) -> Res<Option<TypeRef>> {
        let cx = self.making.cx;
        let head = cx.owner_head(self.importer, path, &owner_qualifier(as_written, path)?)?;
        cx.owner_path(&head.written, self, namespaced_owner_path(cx.run, cx.run.language_of(self.importer)), head.path.as_ref())
    }
}

impl OwnerPathEnv for OwnedFrom<'_, '_, '_> {
    fn file_of(&self, name: Text) -> Res<Option<FileId>> {
        self.making.member_type_file(name, self.heir, self.importer, None, None)
    }

    fn files_named(&self, name: Text) -> Res<Vec<FileId>> {
        Ok(self.making.files_named(name, self.heir))
    }

    fn type_of(&self, written: &str, file: FileId) -> Res<Option<TypeRef>> {
        let (making, run) = (self.making, self.making.run());
        let Some(name) = making.cx.scoped_type_name(Some(written), run.language_of(file))? else { return Ok(None) };
        if self.depth >= MAX_REEXPORT_DEPTH {
            return Ok(None);
        }
        let path = run.texts.get(name);
        if path.contains('.') {
            return OwnedFrom { making, importer: file, heir: file, depth: self.depth + 1 }.class_at(path, Some(written));
        }
        let declared = match making.cx.package_qualified_file(written, name, &|name| making.files_named(name, file), file)? {
            Told::Is(declared) => Some(declared),
            Told::Nothing | Told::Unsaid => making.member_type_file(name, file, file, None, None)?,
        };
        Ok(declared.map(|file| TypeRef { name, file }))
    }
}

#[cfg(test)]
mod tests;
