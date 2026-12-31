//! The type that a path means where paths bind types by the scopes around them (`crate::spare::Store`).

use super::namesakes::{holds, module_name_of};
use crate::basics::names::{after_last, before_generics};
use crate::classes::declaration::is_type_part;
use crate::context::Told;
use crate::groups::add_once;
use crate::imports::bindings::takes_all;
use crate::lookup::pick::Keep;
use crate::tables::TypeRef;
use crate::{Cx, Res};
use link_api::{NumberMap, Text};
use link_shared::only;
use link_shared::written::is_word;
use model::{FileId, ImportInfo, LanguagePluginManifestPathCallTypesNeedScope as Rule};
use std::rc::Rc;

/// The most modules in a row that hand a type on.
const MAX_HANDS: u32 = 3;

/// The files that a walk over what modules hand on has reached, and the fewest hops to each under a name.
#[derive(Default)]
struct Walk {
    files: Vec<FileId>,
    hops: NumberMap<(FileId, Text), u32>,
}

impl<'m> Cx<'_, 'm> {
    pub(crate) fn scope_rule(self, file: FileId) -> Option<(&'m Rule, &'m str)> {
        let rule = self.run.facts_for(self.run.language_of(file))?.path_call_types_need_scope?.of(self.run.model());
        Some((rule, self.run.text(rule.separator)))
    }

    /// The file of the type that a path in the file leads to (`crate::spare::Store`, `spare::Store` under `use crate::spare;`):
    /// the one declaration that the path reaches. [`Told::Nothing`] where it reaches none while the file declares a type of the
    /// name itself, which no path out of it means. [`Told::Unsaid`] where the written type is no such path.
    // port: src/core/symbol-linker.ts#pathTypeRef@6267b58eefee
    pub(crate) fn path_type_ref(self, written: &str, name: Text, file: FileId, line: Option<u32>) -> Res<Told<FileId>> {
        let Some((rule, separator)) = self.scope_rule(file).filter(|(_, separator)| written.contains(separator)) else { return Ok(Told::Unsaid) };
        let (run, model, analysis) = (self.run, self.run.model(), self.run.analysis(file));
        // The first name of the type in the text decides: `Result<Store, spare::Store>` hands back the bare one.
        let Some(receiver) = written_name_of(written, run.texts.get(name), separator) else { return Ok(Told::Unsaid) };
        let segments: Vec<&str> = receiver.split(separator).collect();
        // `super::Store` in an inline module names the file's own: each such module takes one step up.
        let is_parent = |segment: &str| rule.parent_module.is_some_and(|parent| run.text(parent) == segment);
        let up = if segments.len() > 1 && is_parent(segments[0]) { self.path_depth(written, file, line) } else { Some(0) };
        let Some(up) = up else { return Ok(Told::Unsaid) };
        if up >= segments.len() || segments[..up].iter().any(|segment| !is_parent(segment)) {
            return Ok(Told::Unsaid);
        }
        let own = || Told::or_unsaid(self.declares_at_file_level(file, name).then_some(file));
        if up > 0 && segments.len() == up + 1 {
            return Ok(own());
        }
        let segments = &segments[up..];
        let head = segments[..segments.len() - 1].join(separator);
        if head.is_empty() || rule.self_types.of(model).iter().any(|own| run.text(*own) == head) {
            return Ok(Told::Unsaid);
        }
        // `parts::Store` for the file's own `mod parts { .. }`: what stands in it, which no other file answers.
        let is_own = |segment: &str| rule.own_module.is_some_and(|own| run.text(own) == segment);
        let first = head.split(separator).find(|segment| !is_own(segment));
        let mut parts = analysis.inline_modules.unwrap_or_default().of(model).iter().filter(|module| Some(run.text(module.name)) == first).peekable();
        if parts.peek().is_some() {
            let classes = || analysis.classes.of(model).iter().filter(|class| run.class_name(class) == name);
            let inside = parts.any(|module| classes().any(|class| holds(module, class.line, class.end_line)));
            return Ok(Told::or_unsaid(inside.then_some(file)));
        }
        let reached = self.path_reaches(file, segments, name, separator)?;
        if !reached.is_empty() || is_own(&head) {
            return Ok(Told::or_unsaid(only(reached.iter().copied())));
        }
        if self.declares_at_file_level(file, name) {
            return Ok(Told::Nothing);
        }
        if !self.has_hidden_namesake(name, file)? {
            return Ok(Told::Unsaid);
        }
        self.path_past_hidden(name, file, &self.paths_before(file, segments, separator), separator)
    }

    /// The type of a path that leads to no file, where the file cannot name some of its namesakes. With those gone the bare
    /// name would settle for the one that is left.
    fn path_past_hidden(self, name: Text, file: FileId, paths: &[String], separator: &str) -> Res<Told<FileId>> {
        let library = self.each_hands_library_type(name, file, paths)?;
        let extends = |file: &FileId| self.class_info(TypeRef { name, file: *file }).is_some_and(|class| class.extension.is_some());
        let nameable: Vec<FileId> = self.nameable_class_files(name, file)?.into_iter().filter(|file| !library || extends(file)).collect();
        let open = self.declaration_candidates(&self.tables.class_at, name, &nameable, Keep::Declared);
        // `tempfile::TempDir` is a library's type, of which the project declares parts at most.
        if library {
            return Ok(match open[..] {
                [] => Told::Nothing,
                [one] => Told::Is(one),
                _ => Told::Unsaid,
            });
        }
        // `league::Club` of `league.rs`, or of `league/club.rs`: a module hands on what the files below it declare. A path that
        // leads nowhere the linker can follow says nothing, and the rules of the bare name choose.
        let modules: Vec<&str> = paths.iter().map(|path| after_last(path, separator)).collect();
        let named = open.into_iter().filter(|other| {
            let within = self.run.path(*other).rsplit('/').skip(1).any(|directory| modules.contains(&directory));
            within || modules.contains(&self.module_name(*other, file).unwrap_or(""))
        });
        Ok(Told::or_unsaid(only(named)))
    }

    /// The name of the module that the file is, by the rule of the language of the file that asks.
    fn module_name(self, file: FileId, asked_by: FileId) -> Option<&'m str> {
        let stated = self.run.facts_for(self.run.language_of(asked_by));
        let stems = stated.and_then(|stated| stated.directory_index_stems).unwrap_or_default().of(self.run.model());
        module_name_of(self.run.path(file), |stem| stems.iter().any(|index| self.run.text(*index) == stem))
    }

    /// Whether the path that a type is written with (`kit::Club`) is a library's, by every import that binds its first name.
    // port: src/core/symbol-linker.ts#pathOfLibrary@06913fb5eae8
    pub(crate) fn path_of_library(self, written: &str, name: Text, file: FileId) -> Res<bool> {
        let Some((_, separator)) = self.scope_rule(file) else { return Ok(false) };
        let Some(receiver) = written_name_of(written, self.run.texts.get(name), separator) else { return Ok(false) };
        let segments: Vec<&str> = receiver.split(separator).collect();
        Ok(segments.len() > 1 && self.each_hands_library_type(name, file, &self.paths_before(file, &segments, separator))?)
    }

    fn each_hands_library_type(self, name: Text, file: FileId, paths: &[String]) -> Res<bool> {
        for path in paths {
            if !self.hands_library_type(path, name, file)? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// Whether the source leads to a library, or to a module of the project that hands on a library's type (`pub use
    /// tempfile::TempDir;`).
    // port: src/core/symbol-linker.ts#handsLibraryType@929b49d8ff2c
    fn hands_library_type(self, source: &str, name: Text, file: FileId) -> Res<bool> {
        if self.leads_to_library(source, name, file)? {
            return Ok(true);
        }
        for module in self.import_files(source, &[name], file)? {
            let mut binding = self.run.imports_of(module).iter().filter(|import| self.run.specifiers(import).has(name)).peekable();
            if binding.peek().is_none() {
                continue;
            }
            let mut every = true;
            for import in binding {
                let original = self.own_value(import.aliases(self.run.model()), name).unwrap_or(name);
                every = every && self.binds_library(module, import.source.into(), original)?;
            }
            if every {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether an import of the source would bind the name to a library's type.
    fn leads_to_library(self, source: &str, name: Text, file: FileId) -> Res<bool> {
        self.binds_library(file, self.run.texts.keep(source), name)
    }

    /// How many inline modules stand around the line, for a type whose path starts at the module above; 0 for any other, and
    /// `None` where the line is not known and the file has such modules.
    // port: src/core/symbol-linker.ts#pathDepth@5be9b0ba0b3b
    pub(crate) fn path_depth(self, written: &str, file: FileId, line: Option<u32>) -> Option<usize> {
        let modules = self.run.analysis(file).inline_modules.unwrap_or_default().of(self.run.model());
        let parent = self.scope_rule(file).and_then(|(rule, separator)| Some(format!("{}{separator}", self.run.text(rule.parent_module?))));
        if modules.is_empty() || !parent.is_some_and(|parent| written.contains(&parent)) {
            return Some(0);
        }
        let line = line?;
        Some(modules.iter().filter(|module| holds(module, line, line)).count())
    }

    /// The module path in front of a written type with its head spelled out as each import that binds it does.
    // port: src/core/symbol-linker.ts#pathFromImports@79af0ec147f7
    fn path_from_imports(self, file: FileId, segments: &[&str], separator: &str) -> Vec<String> {
        let (head, rest) = (segments[0], &segments[1..segments.len().max(2) - 1]);
        let Some(bound) = self.run.texts.find(head) else { return Vec::new() };
        let imports = self.run.imports_of(file).iter().filter(|import| self.run.specifiers(import).has(bound));
        let spelled = imports.map(|import| {
            let own = self.own_value(import.aliases(self.run.model()), bound).unwrap_or(bound);
            let front = [self.run.text(import.source), self.run.texts.get(own)];
            front.iter().chain(rest).copied().collect::<Vec<_>>().join(separator)
        });
        spelled.collect()
    }

    /// The module paths that a written type may stand behind: those of the imports that bind its first name, else the one it is
    /// written with.
    // port: src/core/symbol-linker.ts#pathsBefore@aff13a98ab6c
    fn paths_before(self, file: FileId, segments: &[&str], separator: &str) -> Vec<String> {
        let paths = self.path_from_imports(file, segments, separator);
        if paths.is_empty() {
            vec![segments[..segments.len() - 1].join(separator)]
        } else {
            paths
        }
    }

    /// The files that declare the type and that the path leads to, in one walk however many files declare the name.
    // port: src/core/symbol-linker.ts#pathReaches@1779ea90b448
    pub(crate) fn path_reaches(self, file: FileId, segments: &[&str], name: Text, separator: &str) -> Res<Rc<[FileId]>> {
        let key = (file, self.run.texts.keep(&segments.join(separator)));
        self.caches.type_files.path_reaches.get_or_try(key, || {
            let mut reached = Vec::new();
            self.follow_path(file, segments, name, separator, &mut |other| {
                let declares = self.class_info(TypeRef { name, file: other }).is_some_and(|class| !is_type_part(self.run, class));
                if declares && self.run.language_of(other) == self.run.language_of(file) {
                    add_once(&mut reached, other);
                }
                false
            })?;
            Ok(reached.into())
        })
    }

    /// The files that the module path in front of a written type leads to, each handed to `take` until it answers true.
    // port: src/core/symbol-linker.ts#followPath@ca61ac7ef6db
    fn follow_path(self, file: FileId, segments: &[&str], name: Text, separator: &str, take: &mut dyn FnMut(FileId) -> bool) -> Res<bool> {
        let [head @ .., last] = segments else { return Ok(false) };
        if head.is_empty() {
            return Ok(false);
        }
        let written = self.run.texts.keep(last);
        // The module that the path names, looked up for the type as an import of it would be. Then the module that an import
        // binds, also under another name (`use crate::garage as g;`), with the rest of the path.
        let sources = std::iter::once(head.join(separator)).chain(self.path_from_imports(file, segments, separator));
        for source in sources {
            for module in self.import_files(&source, &[name], file)? {
                if self.passed_on(module, name, written, separator)?.iter().any(|file| take(*file)) {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    /// Whether the type of a path is in scope in the file: declared there, imported, or reached by the module path that is
    /// written.
    // port: src/core/symbol-linker.ts#computePathCallInScope@886a20409592
    pub(crate) fn path_in_scope(self, file: FileId, receiver: &str, class: TypeRef) -> Res<bool> {
        if class.file == file || self.tables.class_at.has(file, class.name) || self.imports_file(file, class.file)? {
            return Ok(true);
        }
        let separator = self.scope_rule(file).map_or("", |(_, separator)| separator);
        let segments: Vec<&str> = model::trim(receiver).split(separator).collect();
        let written = self.run.texts.keep(segments[segments.len() - 1]);
        for (module, ()) in self.imported_files_of(file)?.rows() {
            if self.passed_on(*module, class.name, written, separator)?.contains(&class.file) {
                return Ok(true);
            }
        }
        self.follow_path(file, &segments, class.name, separator, &mut |file| file == class.file)
    }

    /// The files that are reached from the module through what it passes on under the name: a barrel's export, a `pub use`, an
    /// import of the type that its own users then reach, a type alias. `written` is what the path calls the type: the first hop
    /// also takes an alias of that name. One walk for all who import the module.
    // port: src/core/symbol-linker.ts#passedOn@f4056cbe99a6
    pub(crate) fn passed_on(self, module: FileId, name: Text, written: Text, separator: &str) -> Res<Rc<[FileId]>> {
        self.caches.type_files.passed_on.get_or_try((module, name, written), || {
            let mut walk = Walk::default();
            self.pass_on(&mut walk, (module, 0, name), [name, written], separator)?;
            Ok(walk.files.into())
        })
    }

    /// One module of the walk: `name` is what the path calls the type at this hop, its own name or the target of an alias
    /// that renames it.
    fn pass_on(self, walk: &mut Walk, (at, depth, name): (FileId, u32, Text), [own, written]: [Text; 2], separator: &str) -> Res<()> {
        let hops = walk.hops.entry((at, name)).or_insert(u32::MAX);
        if *hops <= depth {
            return Ok(());
        }
        *hops = depth;
        if name == own {
            let forwarded = self.forwarded_class(at, own)?.map(|class| class.file);
            for file in std::iter::once(at).chain(forwarded) {
                add_once(&mut walk.files, file);
            }
        }
        if depth >= MAX_HANDS {
            return Ok(());
        }
        let mut onward = |files: Vec<FileId>, name: Text| {
            let mut onward = files.into_iter().filter(|next| *next != at);
            onward.try_for_each(|next| self.pass_on(walk, (next, depth + 1, name), [own, written], separator))
        };
        let (run, model, imports) = (self.run, self.run.model(), self.run.imports_of(at));
        // A type alias of the name (`pub type Squad = squad::Squad;`) stands for its target: the type passes on where the path
        // of the target leads to it from the module, through further aliases too.
        for alias in run.analysis(at).type_aliases(model).unwrap_or_default().of(model) {
            if alias.name != name && !(depth == 0 && alias.name == written) {
                continue;
            }
            let target = run.text(alias.r#type);
            let target = model::trim(before_generics(target));
            let path: Vec<&str> = target.split(separator).collect();
            let [module @ .., leaf] = &path[..] else { continue };
            if module.is_empty() {
                continue;
            }
            let leaf = run.texts.keep(leaf);
            onward(self.import_files(&module.join(separator), &[leaf], at)?, leaf)?;
            // The path starts at a module that the file declares or imports (`pub mod squad;` and `squad::Squad`).
            let Some(first) = run.texts.find(module[0]) else { continue };
            for import in imports.iter().filter(|import| run.specifiers(import).has(first)) {
                let files = match &module[1..] {
                    [] => self.files_of(import, at)?,
                    rest => self.import_files(&[&[run.text(import.source)], rest].concat().join(separator), &[leaf], at)?,
                };
                onward(files, leaf)?;
            }
        }
        for import in imports.iter().filter(|import| run.specifiers(import).has(name) || takes_all(run, import)) {
            onward(self.files_of(import, at)?, name)?;
        }
        Ok(())
    }

    /// Whether what is left of the namesakes of a type, once those that the file cannot name are gone, can be what the bare
    /// name means there. Where paths bind types by scope, to be the last one left is no evidence against what the file states:
    /// an alias of its own of that name for something else, an import into a library, or one whose path ends in the module that
    /// another namesake's file is named as. What the file states nothing about rules nothing out. True where nothing is hidden.
    // port: src/core/symbol-linker.ts#survivorInScope@de551c04a82f
    pub(super) fn survivor_in_scope(self, source: FileId, class: TypeRef) -> Res<bool> {
        let name = class.name;
        let Some((_, separator)) = self.scope_rule(source).filter(|_| class.file != source) else { return Ok(true) };
        if !self.has_hidden_namesake(name, source)? {
            return Ok(true);
        }
        let (run, model) = (self.run, self.run.model());
        let aliases = run.analysis(source).type_aliases(model).unwrap_or_default().of(model);
        let mut own = aliases.iter().filter(|alias| alias.name == name).peekable();
        if own.peek().is_some() {
            // `type Lane = crate::gear::Lane;` keeps the name of the type and says where it is.
            for alias in own {
                let head = written_head(run.text(alias.r#type));
                if after_last(head, separator) == run.texts.get(name) {
                    match self.path_type_ref(head, name, source, Some(alias.line))? {
                        Told::Is(file) if file != class.file => {}
                        Told::Nothing => {}
                        Told::Is(_) | Told::Unsaid => return Ok(true),
                    }
                }
            }
            return Ok(false);
        }
        let binding: Vec<&ImportInfo> = run.imports_of(source).iter().filter(|import| self.names(import, name)).collect();
        if binding.is_empty() {
            return Ok(true);
        }
        let mut library = true;
        for import in &binding {
            library = library && self.binds_library(source, import.source.into(), name)?;
        }
        if library {
            return Ok(self.class_info(class).is_some_and(|class| class.extension.is_some()));
        }
        let modules: Vec<&str> = binding.iter().map(|import| after_last(run.text(import.source), separator)).collect();
        let named = |file: FileId| modules.contains(&self.module_name(file, source).unwrap_or(""));
        if named(class.file) || self.path_in_scope(source, run.texts.get(name), class)? {
            return Ok(true);
        }
        for other in self.namesake_files(name, source).iter().filter(|other| **other != class.file && named(**other)) {
            if !self.hidden_type(*other, name, source)? {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

/// The first name of the type in a type as it is written, with the path in front of it (`spare::Store` of
/// `Result<spare::Store, Store>`): the matches of `\w+(?:<separator>\w+)*` whose last word is the name.
// port: src/core/symbol-linker.ts#writtenNameOf@1982e596fc76
pub(super) fn written_name_of<'w>(written: &'w str, name: &str, separator: &str) -> Option<&'w str> {
    let word_end = |from: usize| written[from..].find(|c| !is_word(c)).map_or(written.len(), |at| from + at);
    let mut from = 0;
    while let Some(start) = written[from..].find(is_word).map(|at| from + at) {
        let mut end = word_end(start);
        while let Some(rest) = written[end..].strip_prefix(separator).filter(|rest| rest.starts_with(is_word)) {
            end = word_end(written.len() - rest.len());
        }
        if after_last(&written[start..end], separator) == name {
            return Some(&written[start..end]);
        }
        from = end;
    }
    None
}

/// A type as it is written, without its reference signs and its arguments: `replace(/^[&*\s]+|<.*$/gs, "").trim()`.
// port: src/core/symbol-linker.ts#writtenHead@c4b42c70429f
pub(super) fn written_head(written: &str) -> &str {
    let bare = written.trim_start_matches(|c| c == '&' || c == '*' || model::is_space(c));
    model::trim(before_generics(bare))
}
