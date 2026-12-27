//! The imports that put the members of a module in scope: a bare name then means one of them.

use super::Defined;
use crate::groups::{add_once, keep_last};
use crate::languages::nested_needs_owner;
use crate::rules::modules::MembersOf;
use crate::type_files::inherits::holds_class;
use crate::visible::project_of;
use crate::{Cx, Link, Res, Site};
use link_api::{once_or_try, NumberMap, NumberTable, Text};
use model::{is_space, Confidence, Dict, FileId, ImportInfo, ImportInfoInScope, List, Str, SymbolLinkStrategy};
use std::collections::VecDeque;
use std::rc::Rc;

#[cfg(test)]
mod tests;

/// The definition that a bare name means through such an import.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct InScope {
    pub found: Defined,
    /// The import lists the name (`import static a.Scores.tally`, `only: [offside: 1]`).
    pub named: bool,
}

/// A module whose members are in scope, and the file whose import says so.
#[derive(Clone, Copy)]
pub(super) struct Scope {
    module: Text,
    from: FileId,
    names: Option<List<Str>>,
    except: Option<List<Str>>,
    transitive: bool,
    aliases: Option<Dict<Str>>,
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The one definition that a bare name reaches through the imports that put the members of a module in scope: those of the
    /// file, and those of the files that take it in as a part of their own scope, with what these declare. `own_file` where the
    /// module may stand in the file itself.
    // port: src/core/symbol-linker.ts#inScopeMember@73ad3d8f5df3
    pub(crate) fn in_scope_member(self, file: FileId, name: Text, own_file: bool) -> Res<Option<InScope>> {
        let (run, model) = (self.run, self.run.model());
        let language = run.language_of(file);
        let mut hits: Vec<InScope> = Vec::new();
        // A later hit on the same definition says whether that one is named.
        let add = |hits: &mut Vec<InScope>, hit: InScope| keep_last(hits, hit, |known| (known.found.file, known.found.def.name));
        let libraries = self.scope_libraries(file)?;
        for library in libraries {
            if let Some(def) = self.symbol_in(*library, name)?.filter(|def| def.name == name) {
                add(&mut hits, InScope { found: Defined::of(*library, *def), named: false });
            }
        }
        let scopes = self.scopes_of_file(file, libraries);
        if scopes.is_empty() {
            return Ok(None);
        }
        // An import that binds the name itself decides before one that brings everything of a module (Scala 2 spec 2).
        let binders = self.name_binders(file, name)?;
        // The module's own imports of the kind are in scope too, each file once.
        let mut followed = vec![file];
        let (mut own, mut further) = (scopes.iter().copied(), VecDeque::new());
        while let Some(scope) = own.next().or_else(|| further.pop_front()) {
            if scope.transitive {
                if let Some(module) = self.import_path(scope.module, scope.from)?.filter(|module| !followed.contains(module)) {
                    followed.push(module);
                    further.extend(self.scopes_in(module).filter(|scope| scope.transitive).map(|scope| Scope { aliases: None, ..scope }));
                }
            }
            // The member that an import gives another name to (`import league.util.formatScore as fmt`) is called by its own.
            let exported = self.own_value(scope.aliases, name).unwrap_or(name);
            let lists = |names: Option<List<Str>>| names.is_some_and(|names| names.of(model).iter().any(|name| *name == exported));
            let unlisted = if scope.names.is_some() { !lists(scope.names) } else { !binders.is_empty() };
            if unlisted || lists(scope.except) {
                continue;
            }
            for hit in self.members_of_module(MembersOf { file, from: scope.from, module: scope.module, name: exported })?.as_deref().unwrap_or_default() {
                let is_module = || nested_needs_owner(run, language) && self.is_module_type(scope.module, hit);
                if scope.names.is_none() && is_module() {
                    continue;
                }
                if own_file || hit.file != file {
                    add(&mut hits, InScope { found: *hit, named: scope.names.is_some() });
                }
            }
        }
        if !binders.is_empty() && hits.is_empty() {
            return Ok(self.bound_import_class(file, name, &binders)?.map(|found| InScope { found, named: true }));
        }
        let &[only] = &hits[..] else { return Ok(None) };
        // Where the package is the scope, a function at the top of the own package goes before what a module brings as a whole.
        let hidden = !only.named && run.states(language, |facts| facts.package_scope) && self.own_directory_function(file, name)?;
        Ok(if hidden { None } else { Some(only) })
    }

    /// The link to what [`in_scope_member`](Self::in_scope_member) found: sure where the import lists the name.
    pub(crate) fn in_scope_link(self, site: Site<'m>, hit: InScope) -> Res<Link> {
        let confidence = if hit.named { Confidence::Extracted } else { Confidence::Inferred };
        self.make_link(site, hit.found, confidence, SymbolLinkStrategy::ImportFile)
    }

    /// The modules that the imports of the file put in scope.
    fn scopes_in(self, from: FileId) -> impl Iterator<Item = Scope> + use<'m> {
        let model = self.run.model();
        let scope_of = move |import: &ImportInfo, in_scope: &ImportInfoInScope| Scope {
            module: in_scope.module.into(),
            from,
            names: in_scope.names,
            except: in_scope.except,
            transitive: in_scope.transitive.is_some(),
            aliases: import.aliases(model),
        };
        self.run.imports_of(from).iter().filter_map(move |import| Some(scope_of(import, import.in_scope?.of(model))))
    }

    /// The modules that the file has in scope: by its own imports, by those of `libraries`, which take it in, and by the build.
    /// The other names that an import gives are only those of its own file.
    fn scopes_of_file(self, file: FileId, libraries: &[FileId]) -> &'r [Scope] {
        self.caches.imports.scopes.of(self.run, file, || {
            let of_libraries = libraries.iter().flat_map(|library| self.scopes_in(*library)).map(|scope| Scope { aliases: None, ..scope });
            let of_project = self.project_static_scopes(file);
            let of_project = of_project.iter().map(|module| Scope { module: *module, from: file, names: None, except: None, transitive: false, aliases: None });
            self.scopes_in(file).chain(of_libraries).chain(of_project).collect()
        })
    }

    /// The imports that bind the name itself at the call, and not as a member of a module or as the module.
    pub(crate) fn name_binders(self, file: FileId, name: Text) -> Res<Vec<&'m ImportInfo>> {
        let run = self.run;
        let by_itself = |import: &&ImportInfo| import.in_scope.is_none() && import.glob(run.model()).is_none() && !import.is_namespace;
        Ok(self.imports_here(file).iter().filter(by_itself).filter(|import| run.specifiers(import).has(name)).collect())
    }

    /// The class of the project that one of these imports of the file binds the name to (`import a.b.Match`, `import a.b.{Match,
    /// Club}`, `import a.b.{Match => Game}`); a library's is none. `binders` are [`name_binders`](Self::name_binders).
    // port: src/core/symbol-linker.ts#boundImportClass@973db10bb62a
    pub(crate) fn bound_import_class(self, file: FileId, name: Text, binders: &[&ImportInfo]) -> Res<Option<Defined>> {
        let (run, model) = (self.run, self.run.model());
        if binders.is_empty() {
            return Ok(None);
        }
        let project = project_of(run, file);
        let aliased = binders.iter().any(|import| self.own_value(import.aliases(model), name).is_some());
        // An import in braces lists the class of a package.
        let mut in_package = None;
        for import in binders.iter().filter(|_| !aliased) {
            if self.import_path(import.source.into(), file)?.is_none() {
                in_package = self.package_class_file(import, name, file)?;
                break;
            }
        }
        let declared = match in_package {
            Some(holder) => Some((name, Some(holder))),
            None if !aliased => Some((name, self.type_file_for(name, file, project, name)?)),
            None if self.imported_library_class(file, name, None)? => None,
            None => self.imported_type_ref(name, file, project)?,
        };
        let Some((class, Some(holder))) = declared else { return Ok(None) };
        if !self.tables.class_at.has(holder, class) {
            return Ok(None);
        }
        Ok(self.symbol_in(holder, class)?.filter(|def| def.name == class).map(|def| Defined::of(holder, *def)))
    }

    /// Whether what was found in the type `module` is that type itself: that is none of its members.
    // port: src/core/symbol-linker.ts#isModuleType@250d89868d9c
    fn is_module_type(self, module: Text, hit: &Defined) -> bool {
        let (model, texts) = (self.run.model(), &self.run.texts);
        let is_named = |name: &str| texts.get(module).strip_suffix(name).is_some_and(|before| before.ends_with('.'));
        if !is_named(texts.get(hit.def.name)) {
            return false;
        }
        // A class in the type that is called like the type is one of its members.
        let named = || self.class_parts_named(hit.file).of(hit.def.name).map(|class| class.of(model));
        named().any(|class| class.line == hit.def.line && !named().any(|outer| holds_class(outer, class)))
    }

    /// The types whose static members every file of the sub-project has in scope without an import of its own: those of a
    /// `global using static` in any of them, and those that the build imports. What a test says so holds for tests only.
    // port: src/core/symbol-linker.ts#projectStaticScopes@333c92edcbc3
    // port: src/core/symbol-linker.ts#normalizeQualifiedName@5cbc40e814f5
    fn project_static_scopes(self, file: FileId) -> Rc<[Text]> {
        let (run, model) = (self.run, self.run.model());
        let language = run.language_of(file);
        if !run.states(language, |facts| facts.nested_package_lookup) {
            return Rc::default();
        }
        let (project, for_tests) = (project_of(run, file), self.package_test(file));
        self.caches.imports.project_static.get_or((project, language, for_tests), || {
            let together = || run.files().iter().filter(|of| of.language == language && project_of(run, of.file_path) == project);
            let mut scopes: Vec<Text> = Vec::new();
            let seen_here = together().filter(|of| for_tests || !self.package_test(of.file_path));
            for import in seen_here.flat_map(|of| run.imports_of(of.file_path)).filter(|import| import.project_wide(model).is_some()) {
                scopes.extend(import.in_scope.map(|in_scope| Text::from(in_scope.of(model).module)));
            }
            let bare = |name: &str| {
                let name: String = name.chars().filter(|c| !is_space(*c)).collect();
                name.strip_prefix("global::").map(str::to_owned).unwrap_or(name)
            };
            let stated: &NumberTable<Text, Box<[Text]>> = &self.tables.implicit_imports;
            for module in stated.get(project).into_iter().flat_map(|modules| modules.iter()) {
                let wanted = bare(run.texts.get(*module));
                let is_class = together().any(|of| {
                    let package = self.package_of(of.file_path);
                    let mut names = of.classes.of(model).iter().map(|class| run.texts.get(run.class_name(class)));
                    names.any(|name| if package.is_empty() { bare(name) == wanted } else { bare(&[package, ".", name].concat()) == wanted })
                });
                scopes.extend(is_class.then_some(*module));
            }
            let mut once: Vec<Text> = Vec::with_capacity(scopes.len());
            for module in scopes {
                add_once(&mut once, module);
            }
            once.into()
        })
    }

    /// The files that take the file in as a part of their own scope (a library and its `part`s), in the order of the files.
    // port: src/core/symbol-linker.ts#scopeLibraries@bdaa0893f7cd
    pub(crate) fn scope_libraries(self, file: FileId) -> Res<&'r [FileId]> {
        let libraries = once_or_try(&self.caches.imports.scope_libraries, || {
            let mut libraries: NumberMap<FileId, Vec<FileId>> = NumberMap::default();
            for library in self.run.files() {
                let from = library.file_path;
                for in_scope in self.run.imports_of(from).iter().filter_map(|import| import.in_scope) {
                    let in_scope = in_scope.of(self.run.model());
                    if in_scope.shared.is_none() {
                        continue;
                    }
                    if let Some(part) = self.import_path(in_scope.module.into(), from)?.filter(|part| *part != from) {
                        libraries.entry(part).or_default().push(from);
                    }
                }
            }
            Res::Ok(libraries)
        })?;
        Ok(libraries.get(&file).map_or(&[], Vec::as_slice))
    }
}
