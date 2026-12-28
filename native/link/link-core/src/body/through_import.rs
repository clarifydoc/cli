//! A name behind an import that leads to a package or to a file (strategy 6).

use super::{Asked, Found, Step};
use crate::basics::names::{after_last, before_last};
use crate::context::Told;
use crate::imports::Defined;
use crate::languages::package_scoped;
use crate::rules::Declarer;
use crate::{Cx, Link, Res, Site};
use link_api::Text;
use model::{Confidence, FileId, ImportInfo, SymbolLinkStrategy};
use std::ops::ControlFlow;

/// What binds the head: an import, or an alias that a module brings which the file uses.
#[derive(Clone, Copy)]
struct Binding<'m> {
    source: Text,
    /// The head is one of the names it brings. The name of a header is none.
    lists_head: bool,
    import: Option<&'m ImportInfo>,
}

impl<'m> Cx<'_, 'm> {
    /// `repository.NewUserRepository()`: what the package or the file defines that the import of the head names.
    pub(super) fn through_the_import(self, site: Site<'m>, asked: &Asked<'m>, found: Found) -> Res<Step<Found>> {
        if !asked.is_qualified {
            return Ok(ControlFlow::Continue(found));
        }
        let parts = asked.parts(self);
        let Some(binding) = self.binding_of(site, asked, parts[0])? else { return Ok(ControlFlow::Continue(found)) };
        let source = self.run.texts.get(binding.source);
        let dir = if package_scoped(self.run, asked.analysis.language) { self.tables.import_directory.exact(self, source, site.file)? } else { Told::Unsaid };
        let answer = match dir {
            Told::Is(dir) => self.in_the_package(site, asked, dir, parts)?.map(|hit| (hit, SymbolLinkStrategy::ImportDir)),
            // The standard library, a download.
            Told::Nothing => None,
            Told::Unsaid => match self.import_path(binding.source, site.file)? {
                Some(file) if file != site.file => return self.in_the_imported_file(site, asked, found, (file, binding), parts),
                Some(_) => None,
                None => self.in_a_directory_named(source, site.file, parts[parts.len() - 1]).map(|hit| (hit, SymbolLinkStrategy::ImportDir)),
            },
        };
        Ok(match answer {
            Some((hit, strategy)) => ControlFlow::Break(Some(self.inferred(site, hit, strategy)?)),
            None => ControlFlow::Continue(found),
        })
    }

    fn inferred(self, site: Site<'m>, hit: Defined, strategy: SymbolLinkStrategy) -> Res<Link> {
        self.make_link(site, hit, Confidence::Inferred, strategy)
    }

    /// The import that binds the head at the call. An include says what its header is called, as the qualifier of what that
    /// declares. A nearer local of the name hides what the function itself imports under it.
    fn binding_of(self, site: Site<'m>, asked: &Asked<'m>, head: Text) -> Res<Option<Binding<'m>>> {
        let (run, model) = (self.run, self.run.model());
        let rebound = site.call.receiver_rebound(model).is_some();
        let lists_head = |import: &ImportInfo| asked.imports_here.lists(run, import, head);
        let binds = |import: &&ImportInfo| {
            let is_hidden = rebound && import.scope(model).is_some();
            !import.is_type && !is_hidden && (lists_head(import) || import.include_stem.is_some_and(|stem| stem == head))
        };
        if let Some(import) = asked.imports_here.iter().find(binds) {
            return Ok(Some(Binding { source: import.source.into(), lists_head: lists_head(import), import: Some(import) }));
        }
        let alias = self.injected_alias(site.file, head, site.line)?.and_then(Text::said);
        Ok(alias.map(|source| Binding { source, lists_head: true, import: None }))
    }

    /// The one declaration of the name in the package. Where a type's method shares the name, `pkg.Name` is the one of the
    /// package.
    fn in_the_package(self, site: Site<'m>, asked: &Asked<'m>, dir: Text, parts: &[Text]) -> Res<Option<Defined>> {
        let (run, texts) = (self.run, &self.run.texts);
        let leaf = parts[parts.len() - 1];
        let class = |hit: &Defined| self.tables.class_at.get(hit.file, hit.def.name).map(|class| class.of(run.model()));
        let hits: Vec<Defined> = (self.package_files_of(dir, site.file).into_iter())
            .filter_map(|file| self.tables.symbols.get(file, leaf).map(|def| Defined::of(file, *def)))
            .collect();
        let of_package: Vec<Defined> = hits.iter().filter(|hit| !texts.get(hit.def.name).contains('.')).copied().collect();
        // What is written behind a call (`pkg.Builder().Create`) is of its result: a method can be that, a function cannot.
        let after_call = parts[1..parts.len() - 1].iter().any(|part| texts.get(*part).ends_with("()"));
        if let [hit] = hits[..] {
            return Ok((!after_call || of_package.is_empty()).then_some(hit));
        }
        if !asked.of_two {
            return Ok(None);
        }
        if let [hit] = of_package[..] {
            return Ok(Some(hit));
        }
        // A type that gets methods in other files has a class there too, which only holds those: the file that declares the
        // type is the one that is named.
        let mut declaring = of_package.iter().filter(|hit| !class(hit).is_some_and(|class| class.member_span_only(run.model()).is_some()));
        let one = declaring.next().filter(|_| declaring.next().is_none() && of_package.iter().all(|hit| class(hit).is_some()));
        Ok(one.copied())
    }

    /// The one file of the directories that end like the source which defines the name.
    fn in_a_directory_named(self, source: &str, from: FileId, leaf: Text) -> Option<Defined> {
        let tail = source.rsplit(['/', '.']).next()?;
        let files = self.run.texts.find(tail).and_then(|tail| self.tables.dir_tail_index.get(tail)).map_or(&[][..], Vec::as_slice);
        let defines = |file: &FileId| self.tables.symbols.get(*file, leaf).map(|def| Defined::of(*file, *def));
        let mut found = files.iter().filter(|file| **file != from).filter_map(defines);
        found.next().filter(|_| found.next().is_none())
    }

    /// The import leads to one file: what that defines under the name, or what a module defines for it that it uses.
    fn in_the_imported_file(self, site: Site<'m>, asked: &Asked<'m>, found: Found, to: (FileId, Binding<'m>), parts: &[Text]) -> Res<Step<Found>> {
        let ((file, binding), texts, symbols) = (to, &self.run.texts, &self.tables.symbols);
        let (head, leaf) = (parts[0], parts[parts.len() - 1]);
        let bare = symbols.get(file, leaf);
        let rest = texts.get(site.name).split_once('.').map_or("", |(_, rest)| rest);
        let by_path = if parts.len() > 2 { texts.find(rest).and_then(|rest| symbols.get(file, rest)) } else { None };
        let is_open = by_path.or(bare).is_none() && symbols.several_declared(file, leaf);
        let declarer = if is_open { self.declarer_under_written_path(file, parts, leaf, Declarer::OwnOrInside) } else { None };
        let mut def = by_path.or(bare).or(declarer.as_ref());
        // Found by the leaf alone: the member of the class that is written, never that of another one of the file.
        let by_leaf = def.filter(|def| bare.is_some_and(|bare| std::ptr::eq(*def, bare)));
        if let Some(by_leaf) = by_leaf.filter(|_| site.call.receiver_rebound(self.run.model()).is_none()) {
            if let Some(written) = self.class_written_of(asked, (file, binding), parts)? {
                match self.member_meant(file, written, leaf, *by_leaf)? {
                    Told::Is(meant) => return Ok(ControlFlow::Break(Some(self.inherited_link(site, meant, written, file)?))),
                    Told::Nothing if !site.head_is_subject => def = None,
                    _ => {}
                }
            }
        }
        def = def.filter(|def| found.lacked != Some(**def) || file != found.file);
        if let (Some(own), true) = (def, asked.of_two) {
            // What the module gives under the name, never the one that it keeps.
            def = self.exported_by_module(&asked.imports_here, head, (file, leaf), own)?;
            if def.is_none() {
                return Ok(ControlFlow::Break(None));
            }
        }
        // `league::Check` through `league.h`: a member of a class of the header is not meant unless the path writes the class
        // or the member constructs it. A local that is called like the header states no such receiver.
        if let Some(own) = def.filter(|def| !binding.lists_head && texts.get(def.name).contains('.')) {
            let receiver = site.receiver_type.map(|receiver| texts.get(receiver)).unwrap_or_default();
            if receiver.strip_prefix("::").unwrap_or(receiver).split("::").next() == Some(texts.get(head)) {
                let owner = self.member_class_of(file, own);
                let owner = owner.map(|owner| after_last(texts.get(owner), "."));
                if owner.is_some_and(|owner| owner != texts.get(parts[parts.len() - 2]) && owner != texts.get(leaf)) {
                    def = None;
                }
            }
        }
        let link = if let Some(def) = def {
            let is_class = self.tables.class_at.has(file, def.name);
            // `league::Club(3)` through `league.h` constructs the class that the header declares.
            let built = if is_class && self.has_class_namespaces(asked.analysis.language)? { self.construction_through_namespace(site, leaf)? } else { None };
            if let Some(built) = built {
                self.make_link(site, built, Confidence::Inferred, SymbolLinkStrategy::Constructor)?
            } else {
                // A name that the module only passes on is the definition it leads to.
                let passed_on = if def.reexport() { self.forwarded_definition(file, def.name)? } else { None };
                let hit = passed_on.filter(|passed_on| !passed_on.namespace).unwrap_or(Defined::of(file, *def));
                self.inferred(site, hit, SymbolLinkStrategy::ImportFile)?
            }
        } else {
            // A module that it uses may define the member for its users.
            let before = before_last(texts.get(site.name), ".");
            let Some(injected) = self.injected_member(file, &[binding.source, texts.keep(before), head], leaf)? else {
                return Ok(ControlFlow::Continue(found));
            };
            self.make_link(site, injected, Confidence::Inferred, SymbolLinkStrategy::ImportFile)?
        };
        Ok(ControlFlow::Break(Some(link)))
    }

    /// The class of the imported file that is written before the member. The head may as well be a module, or the alias of one.
    fn class_written_of(self, asked: &Asked<'m>, (file, binding): (FileId, Binding<'m>), parts: &[Text]) -> Res<Option<Text>> {
        let head = parts[0];
        let written = if parts.len() > 2 {
            self.class_written_before_member(&asked.imports_here, file, parts)?
        } else if !binding.lists_head || self.binds_whole_module(&asked.imports_here, head, file) {
            None
        } else {
            let aliases = binding.import.and_then(|import| import.aliases(self.run.model()));
            Some(self.exported_class_name(file, self.own_value(aliases, head).unwrap_or(head))?)
        };
        Ok(written.filter(|class| *class != Text::EMPTY && self.tables.class_at.has(file, *class)))
    }
}
