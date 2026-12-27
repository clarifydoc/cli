//! Modules that a build file or a class declares by a name, and what a file sees of them.

use crate::basics::names::receiver_segment;
use crate::classes::MemberSide;
use crate::languages::same_type_space;
use crate::tables::{bare_class_name, TypeRef};
use crate::visible::project_of;
use crate::{Cx, Link, Res, Site};
use link_api::{NumberMap, Text};
use model::{trim, Confidence, FileId, SymbolLinkStrategy};

/// What a module hands on: other modules as a whole, or one type of another module, which is named then.
pub(super) type Reexports = NumberMap<(Text, Option<Text>), Vec<Text>>;

impl<'r, 'm> Cx<'r, 'm> {
    /// The member of the module or class that one file of the caller's kind of types declares as `module`, a name with points
    /// (`League.Rules`). One of the caller's sub-project goes first.
    // port: src/core/symbol-linker.ts#declaredModuleMember@3a4fb27d9aca
    pub(crate) fn declared_module_member(self, site: Site<'m>, module: Text, parts: &[Text]) -> Res<Option<Link>> {
        let run = self.run;
        let [_, member] = parts else { return Ok(None) };
        if !run.texts.get(module).contains('.') {
            return Ok(None);
        }
        let files: Vec<FileId> = self.tables.class_files.of(module).iter().copied().filter(|file| same_type_space(run, site.file, *file)).collect();
        let project = project_of(run, site.file);
        let own: Vec<FileId> = files.iter().copied().filter(|file| project_of(run, *file) == project).collect();
        self.member_of_one(site, module, if own.is_empty() { &files } else { &own }, *member)
    }

    /// `Fx.Calendar.build()` where `using Fx = League.Fixtures;`: the member of the one class `Calendar` of that namespace.
    // port: src/core/symbol-linker.ts#aliasedNamespaceMember@b966a6b7cd6d
    pub(crate) fn aliased_namespace_member(self, site: Site<'m>, target: Text, parts: &[Text]) -> Res<Option<Link>> {
        let run = self.run;
        let &[alias, class, member] = parts else { return Ok(None) };
        let names_it = run.imports_of(site.file).iter().filter(|import| import.source == target && !import.is_namespace);
        if !names_it.map(|import| run.specifiers(import)).any(|names| names.len() == 1 && names.has(alias)) {
            return Ok(None);
        }
        let qualified = [run.texts.get(target), ".", run.texts.get(class)].concat();
        let Some(found) = self.packaged_type_files(site.file, &qualified) else { return Ok(None) };
        self.member_of_one(site, found.type_name, &found.files, member)
    }

    /// The link to the member of the class, where only one file declares that.
    fn member_of_one(self, site: Site<'m>, class: Text, files: &[FileId], member: Text) -> Res<Option<Link>> {
        let &[file] = files else { return Ok(None) };
        let texts = &self.run.texts;
        let member = texts.keep(&receiver_segment(texts.get(member)));
        let Some(hit) = self.find_method_in_class(class, file, member, None, MemberSide::Instance, false)? else { return Ok(None) };
        self.make_link(site, (hit.file, hit.symbol, hit.line), Confidence::Extracted, SymbolLinkStrategy::ImportFile).map(Some)
    }

    /// The module that a build file declares for the folder of the file or for the nearest one around it.
    // port: src/core/symbol-linker.ts#declaredModuleOf@90072405bc94
    fn declared_module_of(self, file: FileId) -> Option<Text> {
        let (run, model) = (self.run, self.run.model());
        let modules = self.caches.rules.modules.module_dirs.get_or_init(|| {
            let mut modules = NumberMap::default();
            for row in run.files().iter().flat_map(|file| file.declared_modules(model).unwrap_or_default().of(model)) {
                let name = Text::from(row.name);
                // Two build files that name one folder differently decide nothing.
                let known = modules.entry(Text::from(row.dir)).or_insert(name);
                *known = if *known == name { name } else { Text::EMPTY };
            }
            modules
        });
        let path = run.path(file);
        let folders = path.rmatch_indices('/').map(|(slash, _)| slash).filter(|slash| *slash > 0);
        folders.filter_map(|slash| modules.get(&run.texts.find(&path[..slash])?)).next().copied().and_then(Text::said)
    }

    /// What the files of each module hand on, by the module and the type. What a file without a module hands on is under the
    /// empty name, since nobody says who sees it.
    // port: src/core/symbol-linker.ts#moduleReexports@87daf0e5bdb7
    fn module_reexports(self) -> &'r Reexports {
        let (run, model) = (self.run, self.run.model());
        self.caches.rules.modules.reexported_modules.get_or_init(|| {
            let mut reexports = Reexports::default();
            for file in run.files() {
                let module = self.declared_module_of(file.file_path).unwrap_or(Text::EMPTY);
                let whole = file.imports.of(model).iter().filter(|import| import.reexported(model).is_some()).map(|import| (None, import.source));
                let types = file.handed_on_types(model).unwrap_or_default().of(model).iter().map(|of| (Some(Text::from(of.name)), of.module));
                for (of_type, handed_on) in whole.chain(types) {
                    reexports.entry((module, of_type)).or_default().push(handed_on.into());
                }
            }
            reexports
        })
    }

    /// The modules that an alias takes the name from (`typealias Lineup = Design.Lineup`) in a type around the call, or in one
    /// that such a type is based on or conforms to.
    // port: src/core/symbol-linker.ts#modulesAliasedAround@e22ec14a523f
    fn modules_aliased_around(self, file: FileId, name: Text) -> Res<Vec<Text>> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let line = self.caches.calls.call_at.get().filter(|at| at.file == file).map_or(0, |at| at.line);
        let mut types: Vec<TypeRef> = Vec::new();
        for class in run.analysis(file).classes.of(model).iter().filter(|class| class.line <= line && line <= class.end_line) {
            types.extend(self.scope_chain(run.class_name(class), file)?);
        }
        let mut known = types.clone();
        let mut modules = Vec::new();
        let mut next = 0;
        while let Some(&at) = types.get(next) {
            next += 1;
            for part in self.parts_at(at)?.iter().map(|part| part.of(model)) {
                let alias = self.own_value(part.member_type_aliases(model), name).map_or("", |alias| texts.get(alias));
                let mut path = alias.split('<').next().unwrap_or("").split('.');
                if let (Some(module), Some(of_type), None) = (path.next(), path.next(), path.next()) {
                    if trim(of_type) == texts.get(name) {
                        modules.push(texts.keep(trim(module)));
                    }
                }
                for written in part.implements.of(model) {
                    let face = texts.keep(bare_class_name(run.text(*written)));
                    let holder = self.type_file_for(face, at.file, project_of(run, at.file), face)?;
                    let face = holder.map(|file| TypeRef { name: face, file }).filter(|face| !known.contains(face));
                    known.extend(face);
                    types.extend(face);
                }
            }
        }
        Ok(modules)
    }

    /// Whether the build puts the type of the name that `other` declares into a module that the file does not see: the file does
    /// not import it, and neither the own module nor an imported one hands it on, itself or through others, as a whole or by an
    /// alias of the one type. Where no build file says the module of the one or of the other, nothing is known.
    // port: src/core/symbol-linker.ts#moduleUnseen@658694eb255b
    pub(crate) fn module_unseen(self, file: FileId, other: FileId, name: Text) -> Res<bool> {
        let run = self.run;
        let by_module = |file| run.states(run.language_of(file), |facts| facts.imports_reach_whole_module);
        if file == other || !by_module(file) || !by_module(other) {
            return Ok(false);
        }
        let (Some(target), Some(own)) = (self.declared_module_of(other), self.declared_module_of(file)) else { return Ok(false) };
        if own == target {
            return Ok(false);
        }
        let reexports = self.module_reexports();
        let mut seen = vec![own, Text::EMPTY];
        seen.extend(run.imports_of(file).iter().map(|import| Text::from(import.source)));
        let reaches = |seen: &mut Vec<Text>| {
            let mut next = 0;
            while let Some(&module) = seen.get(next) {
                next += 1;
                for handed_on in [None, Some(name)].into_iter().filter_map(|of_type| reexports.get(&(module, of_type))).flatten() {
                    if !seen.contains(handed_on) {
                        seen.push(*handed_on);
                    }
                }
            }
            seen.contains(&target)
        };
        if reaches(&mut seen) {
            return Ok(false);
        }
        seen.extend(self.modules_aliased_around(file, name)?);
        Ok(!reaches(&mut seen))
    }
}
