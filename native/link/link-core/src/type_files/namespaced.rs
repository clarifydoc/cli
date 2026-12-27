//! The class that a name means where classes stand in namespaces (`league::Club`), or in packages that an import names.

use crate::classes::MemberSide;
use crate::context::{ProjectWide, Told};
use crate::languages::{of_type_space, same_type_space};
use crate::lookup::pick::Keep;
use crate::name_set::NameSet;
use crate::shape::before;
use crate::tables::TypeRef;
use crate::{Cx, Res};
use link_api::Text;
use link_shared::only;
use model::{said, FileId, Language};
use std::borrow::Cow;
use std::rc::Rc;

/// The namespaces around a line, the innermost first, and those that the code there takes the names of.
#[derive(Clone)]
pub(crate) struct NamespaceScope {
    pub(crate) chain: Rc<[Text]>,
    pub(crate) usings: Rc<[Text]>,
}

/// The scope of the naming code. It is asked for only where a declaration has a namespace to tell apart.
pub(crate) type ScopeOf<'a> = Option<&'a dyn Fn() -> Res<NamespaceScope>>;

/// A declaration of a class. Its namespace is empty for none.
#[derive(Clone, Copy)]
struct Decl {
    class: TypeRef,
    namespace: Text,
}

impl<'m> Cx<'_, 'm> {
    /// The class that the name means (`Club`, `Away::Club`) where the project declares classes of that name in namespaces: the
    /// declaration in the namespace that the name is written through, relative to the namespaces around the code first, else
    /// for a bare name the one that these or the `using` lines see, the innermost first. Of several left, or without a scope to
    /// look from, it is the one that the files reach which the code includes; still several are [`Told::Nothing`].
    /// [`Told::Unsaid`] where no declaration of the name has a namespace, or where the written path is a class's own (a nested
    /// `Outer::Inner`): namespaces say nothing then.
    // port: src/core/symbol-linker.ts#namespacedTypeRef@cbb2fa385f02
    pub(crate) fn namespaced_type_ref(self, written: &str, file: FileId, scope_of: ScopeOf) -> Res<Told<TypeRef>> {
        let path = written.strip_prefix("::").unwrap_or(written);
        let Some((qualifier, leaf)) = path.rsplit_once("::") else { return self.bare_in_namespaces(path, file, scope_of) };
        let whole = self.run.texts.find(path);
        if whole.is_some_and(|whole| !self.tables.class_files.of(whole).is_empty()) {
            return self.class_of_full_path([path, qualifier], file, scope_of);
        }
        if !self.declared_in_spaces(self.run.texts.keep(leaf), file).iter().any(|decl| decl.namespace != Text::EMPTY) {
            return Ok(Told::Unsaid);
        }
        let pool = self.behind_qualifier(path, file, scope_of)?;
        // A foreign namespace (`lib::Twin` with no `lib` and no alias) must not fall through to a bare namesake.
        if pool.is_empty() {
            Ok(Told::Nothing)
        } else {
            self.one_included(&pool, file)
        }
    }

    /// A class that is named by its namespace path, which a file that declares two `Player` in two namespaces gives each: the
    /// written path names it exactly, looked up from the code's own namespaces outward. A nested class is no namespace's.
    fn class_of_full_path(self, [path, qualifier]: [&str; 2], file: FileId, scope_of: ScopeOf) -> Res<Told<TypeRef>> {
        let run = self.run;
        let chain = scope_of.map(|scope_of| scope_of()).transpose()?.map(|scope| scope.chain).unwrap_or_default();
        for from in chain.iter().copied().chain([Text::EMPTY]) {
            let inside = |path: &str| if from == Text::EMPTY { path.to_string() } else { [run.texts.get(from), "::", path].concat() };
            let (Some(name), Some(namespace)) = (run.texts.find(&inside(path)), run.texts.find(&inside(qualifier))) else { continue };
            let stands = |other: &FileId| {
                let class = self.class_info(TypeRef { name, file: *other });
                same_type_space(run, file, *other) && class.is_some_and(|class| run.class_namespace(class) == Some(namespace))
            };
            let named: Vec<FileId> = self.tables.class_files.of(name).iter().copied().filter(stands).collect();
            let one = match named[..] {
                [] => continue,
                [one] => Some(one),
                _ => self.only_included(&named, file)?,
            };
            return Ok(Told::or_nothing(one.map(|file| TypeRef { name, file })));
        }
        Ok(Told::Unsaid)
    }

    fn bare_in_namespaces(self, name: &str, file: FileId, scope_of: ScopeOf) -> Res<Told<TypeRef>> {
        let name = self.run.texts.keep(name);
        let mut decls = self.declared_in_spaces(name, file);
        // The `Player` of two namespaces in one file are `club::Player` and `league::Player`: a bare name finds them by last name.
        let by_last_name = decls.is_empty();
        if by_last_name {
            let run = self.run;
            let own = |decl: &Decl| {
                let path = before(run.texts.get(decl.class.name), "::", run.texts.get(name));
                decl.namespace != Text::EMPTY && path == Some(run.texts.get(decl.namespace))
            };
            decls = self.namespaced_by_leaf(name).iter().flat_map(|name| self.declared_in_spaces(*name, file)).filter(own).collect();
        }
        if !decls.iter().any(|decl| decl.namespace != Text::EMPTY) {
            return Ok(Told::Unsaid);
        }
        let pool = match scope_of {
            Some(scope_of) => self.seen_from(&decls, &scope_of()?),
            None => Vec::new(),
        };
        // A class that is found only by its last name must be explained by the namespaces of the code or a `using`: no namesake
        // of another namespace answers. Else a namespace that a header opens, or a `using` that it carries, is out of sight
        // here, and every declaration stays in the running.
        match (pool.is_empty(), by_last_name) {
            (true, true) => Ok(Told::Unsaid),
            (true, false) => self.one_included(&decls, file),
            (false, _) => self.one_included(&pool, file),
        }
    }

    /// The declarations of the innermost namespace around the code that holds one; at the top level also those of the
    /// namespaces that the code takes the names of.
    fn seen_from(self, decls: &[Decl], scope: &NamespaceScope) -> Vec<Decl> {
        let text = |name: Text| self.run.texts.get(name);
        let used = |decl: &Decl| {
            let space = text(decl.namespace);
            scope.usings.iter().any(|using| {
                let using = text(*using);
                let names_class = using.strip_prefix(space).and_then(|rest| rest.strip_prefix("::")) == Some(text(decl.class.name));
                let relative = || scope.chain.iter().any(|around| space.strip_prefix(text(*around)).and_then(|rest| rest.strip_prefix("::")) == Some(using));
                using == space || names_class || relative()
            })
        };
        for level in scope.chain.iter().copied().chain([Text::EMPTY]) {
            let visible = |decl: &&Decl| decl.namespace == level || (level == Text::EMPTY && used(decl));
            let visible: Vec<Decl> = decls.iter().filter(visible).copied().collect();
            if !visible.is_empty() {
                return visible;
            }
        }
        Vec::new()
    }

    /// The declarations of a path in the namespace that its longest front names, also through an alias of the namespace
    /// (`namespace lib = home;`).
    fn behind_qualifier(self, path: &str, file: FileId, scope_of: ScopeOf) -> Res<Vec<Decl>> {
        let (run, language) = (self.run, self.run.language_of(file));
        let chain = scope_of.map(|scope_of| scope_of()).transpose()?.map(|scope| scope.chain).unwrap_or_default();
        for (at, _) in path.rmatch_indices("::") {
            let (qualifier, name) = (&path[..at], &path[at + 2..]);
            let aliased = match &self.tables.type_aliases {
                Some(aliases) => self.follow_type_alias(Some(aliases), run.texts.keep(qualifier), file, |_, _| Ok(false), None)?,
                None => run.texts.keep(qualifier),
            };
            let aliased = Some(run.texts.get(aliased)).filter(|aliased| *aliased != qualifier);
            let decls = self.declared_in_spaces(run.texts.keep(name), file);
            let both = || std::iter::once(qualifier).chain(aliased);
            let relative = chain.iter().flat_map(|around| both().map(|space| [run.texts.get(*around), "::", space].concat()));
            for space in relative.chain(both().map(str::to_string)) {
                // A class of an inline namespace (`league::v2::Club`) is the enclosing namespace's too (`league::Club`).
                let outer = self.without_inline_namespaces(language, &space);
                let hit = |decl: &Decl| {
                    let own = run.texts.get(decl.namespace);
                    own == space || (!own.is_empty() && self.without_inline_namespaces(language, own) == outer)
                };
                let hit: Vec<Decl> = decls.iter().copied().filter(hit).collect();
                if !hit.is_empty() {
                    return Ok(hit);
                }
            }
        }
        Ok(Vec::new())
    }

    /// The one file of the declarations, else the one declaration in a file that the code includes.
    fn one_included(self, pool: &[Decl], file: FileId) -> Res<Told<TypeRef>> {
        if pool.iter().all(|decl| decl.class.file == pool[0].class.file) {
            return Ok(Told::Is(pool[0].class));
        }
        let seen = self.include_closure(file)?;
        Ok(Told::or_nothing(only(pool.iter().map(|decl| decl.class).filter(|class| seen.contains(class.file)))))
    }

    /// The one of the files that the file includes.
    pub(super) fn only_included(self, files: &[FileId], file: FileId) -> Res<Option<FileId>> {
        let seen = self.include_closure(file)?;
        Ok(only(files.iter().copied().filter(|other| seen.contains(*other))))
    }

    /// The declarations of the name in the type space of the file.
    fn declared_in_spaces(self, name: Text, file: FileId) -> Vec<Decl> {
        let run = self.run;
        let decls = of_type_space(run, file, self.tables.class_files.of(name)).into_iter().filter_map(|file| {
            let class = TypeRef { name, file };
            let declared = self.class_info(class)?;
            declared.extension.is_none().then(|| Decl { class, namespace: run.class_namespace(declared).unwrap_or(Text::EMPTY) })
        });
        decls.collect()
    }

    /// The names of classes that end in `::` and the name.
    fn namespaced_by_leaf(self, leaf: Text) -> Vec<Text> {
        let texts = &self.run.texts;
        let by_leaf = self.caches.type_files.namespaced_by_leaf.get_or_init(|| {
            let split = |(name, _): &(Text, Vec<FileId>)| {
                let (space, leaf) = texts.get(*name).rsplit_once("::")?;
                (!space.is_empty()).then(|| (texts.keep(leaf), *name))
            };
            crate::groups::Groups::new(self.tables.class_files.0.rows().iter().filter_map(split).collect())
        });
        by_leaf.of(leaf).collect()
    }

    /// The path of a namespace as code outside its inline namespaces names it: `league::v2::detail` is `league::detail` where
    /// some file opens `league::v2` inline, since what an inline namespace declares is also a member of the one around it.
    // port: src/core/symbol-linker.ts#withoutInlineNamespaces@60d00f6f2dcc
    fn without_inline_namespaces<'t>(self, language: Language, space: &'t str) -> Cow<'t, str> {
        let run = self.run;
        let inline: Rc<NameSet> = self.caches.type_files.inline_namespaces.get_or(language, || {
            let files = run.files().iter().filter(|file| file.language == language);
            Rc::new(files.flat_map(|file| file.inline_namespaces(run.model()).unwrap_or_default().of(run.model())).map(|space| Text::from(*space)).collect())
        });
        if inline.is_empty() || space.is_empty() {
            return Cow::Borrowed(space);
        }
        let mut end = 0;
        let mut kept = Vec::new();
        for segment in space.split("::") {
            end += segment.len();
            if !run.texts.find(&space[..end]).is_some_and(|space| inline.contains(space)) {
                kept.push(segment);
            }
            end += 2;
        }
        Cow::Owned(kept.join("::"))
    }

    /// Where classes are looked up by namespace, a type that the file's own import names is the class declared in exactly that
    /// namespace, wherever its directory sits. [`Told::Unsaid`] where no import binds the name or the namespace names no one
    /// class: the other rules decide. [`Told::Nothing`] where an import binds it and no class of the project is declared
    /// there. `written` is the name that the file writes: an alias is read through its own import.
    // port: src/core/symbol-linker.ts#typeFileByImportedNamespace@93873df3c9de
    pub(super) fn type_file_by_imported_namespace(self, name: Text, file: FileId, written: Text) -> Res<Told<FileId>> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(file));
        let Some(rule) = run.facts_for(language).and_then(|stated| stated.class_names_by_evidence) else { return Ok(Told::Unsaid) };
        let separator = run.text(rule.of(model).separator);
        if separator.is_empty() || run.texts.get(name).contains(separator) {
            return Ok(Told::Unsaid);
        }
        let Some(import) = self.type_import_of(file, name, written) else { return Ok(Told::Unsaid) };
        let same_language: Vec<FileId> = self.nameable_class_files(name, file)?.into_iter().filter(|other| run.language_of(*other) == language).collect();
        let candidates = self.declaration_candidates(&self.tables.class_at, name, &same_language, Keep::Declared);
        if candidates.is_empty() {
            return Ok(Told::Unsaid);
        }
        let source = run.text(import.source);
        let full = match () {
            () if written == name => Cow::Borrowed(run.texts.get(name)),
            () if source.starts_with(separator) => Cow::Borrowed(source),
            () => Cow::Owned([separator, source].concat()),
        };
        let named = self.files_named_by_evidence((file, 0), separator, &full, &candidates);
        // No class there: a package's, where every candidate states another namespace.
        let states = |file: &FileId| {
            let other = run.analysis(*file);
            said(other.declared_namespace).is_some()
                || other.classes.of(model).iter().any(|class| run.class_namespace(class).is_some_and(|space| space != Text::EMPTY))
        };
        Ok(match named[..] {
            [one] => Told::Is(one),
            [] if candidates.iter().all(states) => Told::Nothing,
            _ => Told::Unsaid,
        })
    }

    /// The files of `files` that hold the class which the name means from the file, where classes are looked up by namespace, at
    /// the line or, with 0, at one that is not known. A class that the file declares itself is always its own.
    // port: src/core/symbol-linker.ts#filesNamedByEvidence@aadee3fea7e7
    pub(crate) fn files_named_by_evidence(self, (file, line): (FileId, u32), separator: &str, written: &str, files: &[FileId]) -> Vec<FileId> {
        let named = self.files_by_type_path(file, separator, written, files, line);
        let is_own = |other: FileId| other == file && !written.contains(separator);
        files.iter().copied().filter(|other| is_own(*other) || named.contains(other)).collect()
    }

    /// The file that declares the type, as a compiler finds it that looks a name up in the packages around the file: its own
    /// package first, then each around it, then the ones that the file and its project import. The first level that declares the
    /// name decides. Of several imported packages it is the one whose class has the member that is called.
    // port: src/core/symbol-linker.ts#nestedPackageFile@36e6f5301f1b
    pub(crate) fn nested_package_file(self, file: FileId, name: Text, files: &[FileId], member: Option<Text>) -> Res<Option<FileId>> {
        let (run, language) = (self.run, self.run.language_of(file));
        if files.len() < 2 || !run.states(language, |stated| stated.nested_package_lookup) {
            return Ok(None);
        }
        let package = |file: FileId| run.analysis(file).package_name(run.model()).map_or("", |name| run.text(name));
        let hits = self.nested_package_level(file, files, package, ProjectWide::Read, package(file));
        if hits.first().is_some_and(|first| hits.iter().all(|hit| package(*hit) == package(*first))) {
            return self.pick_included(name, &hits, file);
        }
        let Some(member) = member.and_then(Text::said) else { return Ok(None) };
        let mut declaring = Vec::new();
        for hit in hits {
            if self.find_method_in_class(name, hit, member, Some(file), MemberSide::Instance, false)?.is_some() {
                declaring.push(hit);
            }
        }
        Ok(only(declaring))
    }
}
