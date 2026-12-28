//! Namespaces that have a second name, and the names of the namespaces of the project.

use crate::basics::names::{after_last, outward_names};
use crate::calls::NamespaceCall;
use crate::groups::Groups;
use crate::languages::imports_share_scope;
use crate::name_set::NameSet;
use crate::tables::InFile;
use crate::{Cx, Res, Told};
use link_api::{Run, Text};
use model::{says, FileAnalysis, FileId, Id, Language, NamespaceAliasInfo, Str};
use std::rc::Rc;

/// The parts of a path of namespaces.
fn segments(path: &str) -> std::str::Split<'_, &'static str> {
    path.split("::")
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The path with its first name replaced by the namespace that it is an alias of (`fixtures::detail` where `namespace fixtures =
    /// club::fixtures;`), and how many namespaces are around the alias: `u32::MAX` for one in a block, which nothing hides. An alias
    /// of the file goes first, the latest one before the call; one in a block holds up to the end of the block, one in a namespace
    /// for code inside of that. Then come those of the included files: nothing where they disagree.
    // port: src/core/symbol-linker.ts#aliasedQualifier@448455d2fa10
    pub(crate) fn aliased_qualifier(self, file: FileId, call: NamespaceCall, path: Text, caller_namespace: Option<Text>) -> Res<Told<(Text, u32)>> {
        let (run, model) = (self.run, self.run.model());
        let any = || run.files().iter().any(|file| file.namespace_aliases(model).is_some());
        if !self.caches.rules.modules.namespace_aliases_seen.get_or_init(any) {
            return Ok(Told::Unsaid);
        }
        let written = run.texts.get(path);
        let head = segments(written).next().unwrap_or("");
        let around = caller_namespace.map_or("", |namespace| run.texts.get(namespace));
        let seen_from = |alias: &NamespaceAliasInfo| {
            let inside = || {
                let declared_in = run.text(alias.declared_in.unwrap_or(Str::EMPTY));
                around.strip_prefix(declared_in).is_some_and(|rest| rest.is_empty() || rest.starts_with("::"))
            };
            alias.end_line.is_some() || !says(alias.declared_in) || inside()
        };
        let rewrite = |(holder, alias): InFile<NamespaceAliasInfo>| {
            let target = self.alias_target(run.language_of(holder), alias)?;
            let of = alias.of(model);
            let depth = match of.end_line {
                Some(_) => u32::MAX,
                None if says(of.declared_in) => segments(run.text(of.declared_in.unwrap_or(Str::EMPTY))).count() as u32,
                None => 0,
            };
            Ok(Told::Is((run.texts.keep(&[run.texts.get(target), &written[head.len()..]].concat()), depth)))
        };
        let mut own: Option<InFile<NamespaceAliasInfo>> = None;
        for id in run.analysis(file).namespace_aliases(model).unwrap_or_default().ids() {
            let alias = id.of(model);
            let holds = alias.line <= call.line && alias.end_line.is_none_or(|end| call.line <= end.get());
            if holds && run.text(alias.name) == head && seen_from(alias) && own.is_none_or(|(_, own)| alias.line > own.of(model).line) {
                own = Some((file, id));
            }
        }
        if let Some(own) = own {
            return rewrite(own);
        }
        // A name that the run has no text of is that of no alias.
        let Some(head) = run.texts.find(head) else { return Ok(Told::Unsaid) };
        let mut included = self.included_aliases(file)?.of(head).filter(|(_, alias)| seen_from(alias.of(model)));
        let Some(first) = included.next() else { return Ok(Told::Unsaid) };
        let target = |(holder, alias): InFile<NamespaceAliasInfo>| self.alias_target(run.language_of(holder), alias);
        let meant = target(first)?;
        for other in included {
            if target(other)? != meant {
                return Ok(Told::Nothing);
            }
        }
        rewrite(first)
    }

    /// The aliases of the other files that the file includes, those outside of every block; none where an import does not share its
    /// scope.
    // port: src/core/symbol-linker.ts#includedAliases@9697532ba747
    fn included_aliases(self, file: FileId) -> Res<&'r Groups<InFile<NamespaceAliasInfo>>> {
        let (run, model) = (self.run, self.run.model());
        let language = run.language_of(file);
        self.caches.rules.modules.included_aliases.of_or_try(self.run, file, || {
            let mut rows = Vec::new();
            if imports_share_scope(run, language) {
                for (holder, ()) in self.include_closure(file)?.rows() {
                    if *holder == file || run.language_of(*holder) != language {
                        continue;
                    }
                    let aliases = run.analysis(*holder).namespace_aliases(model).unwrap_or_default().ids();
                    let shared = aliases.filter(|alias| alias.of(model).end_line.is_none());
                    rows.extend(shared.map(|alias| (alias.of(model).name.into(), (*holder, alias))));
                }
            }
            Ok(Groups::new(rows))
        })
    }

    /// The namespace that an alias names, as a whole path: the target read from where the alias stands outwards, the first one in
    /// which something is declared. A target from the top (`::club`) is as it is written, and so is one that is nowhere.
    // port: src/core/symbol-linker.ts#aliasTarget@3c9c3deb4d96
    fn alias_target(self, language: Language, alias: Id<NamespaceAliasInfo>) -> Res<Text> {
        let run = self.run;
        self.caches.rules.modules.alias_targets.get_or_try(alias, || {
            let alias = alias.of(run.model());
            let written = run.text(alias.target);
            let target = written.strip_prefix("::").unwrap_or(written);
            if let Some(declared_in) = alias.declared_in.filter(|_| target.len() == written.len()).filter(|declared_in| says(Some(*declared_in))) {
                let declared = self.known_namespaces(language);
                let paths = outward_names(Some(run.text(declared_in)), target);
                if let Some(path) = paths.iter().filter_map(|path| run.texts.find(path)).find(|path| declared.contains(*path)) {
                    return Ok(path);
                }
            }
            Ok(run.texts.keep(target))
        })
    }

    /// Every namespace that a file of the language declares a function or a class in, with those around it.
    // port: src/core/symbol-linker.ts#knownNamespaces@17578ece2e24
    pub(crate) fn known_namespaces(self, language: Language) -> Rc<NameSet> {
        let (run, model) = (self.run, self.run.model());
        self.caches.rules.modules.known_namespaces.get_or(language, || {
            let mut named: Vec<Text> = Vec::new();
            for file in files_of(run, language) {
                let of_functions = file.functions.of(model).iter().filter_map(|function| function.namespace(model).or(function.scope_namespace(model)));
                named.extend(of_functions.map(Text::from));
                // A file that only extends a class which another one declares has no namespace by it.
                let declared = file.classes.of(model).iter().filter(|class| class.extension.is_none());
                named.extend(declared.filter_map(|class| run.class_namespace(class)));
            }
            let named: NameSet = named.into_iter().filter_map(Text::said).collect();
            let around = |path: &Text| {
                let path = run.texts.get(*path);
                let outer: Vec<Text> = path.match_indices("::").map(|(at, _)| run.texts.keep(&path[..at])).collect();
                outer.into_iter()
            };
            Rc::new(named.iter().copied().chain(named.iter().flat_map(around)).collect())
        })
    }

    /// Every name in a path of the namespaces of the project: `league` and `pitch` of `league::pitch`. A namespace with a body
    /// counts, though it may declare nothing.
    // port: src/core/symbol-linker.ts#projectNamespaceNames@61e66e9dba3b
    pub(crate) fn project_namespace_names(self, language: Language) -> Res<Rc<NameSet>> {
        let run = self.run;
        let made = || {
            let known = self.known_namespaces(language);
            let last = known.iter().map(|path| run.texts.get(*path)).map(|path| after_last(path, ":"));
            let bodies = files_of(run, language).flat_map(|file| file.namespace_bodies(run.model()).unwrap_or_default().of(run.model()));
            Rc::new(last.chain(bodies.flat_map(|path| segments(run.text(*path)))).map(|name| run.texts.keep(name)).collect())
        };
        Ok(self.caches.rules.modules.project_namespace_names.get_or(language, made))
    }
}

fn files_of<'r, 'm>(run: &'r Run<'m>, language: Language) -> impl Iterator<Item = &'r FileAnalysis> {
    run.files().iter().filter(move |file| file.language == language)
}
