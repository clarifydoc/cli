//! A construction: the class that is built, by the path or the name that the call writes (strategy 5).

use super::{Asked, Found, Step};
use crate::catalogs::class_catalog::own_constructor;
use crate::classes::declaration::is_constructor;
use crate::classes::{Hit, MemberSide};
use crate::languages::{namespaced_owner_path, nested_needs_owner, package_scoped};
use crate::tables::TwinSide;
use crate::{Cx, Link, Res, Site, Told, TypeRef};
use link_api::Text;
use link_shared::written::is_word;
use link_shared::{is_namespace_path, owner_type_path};
use model::{
    is_space, trim, CallInfoConstruction, CallInfoKind, ClassInfo, Confidence, FileId, ImportInfo, LanguagePluginMetaNestedTypeSeparator, SymbolLinkStrategy,
};
use std::ops::ControlFlow::{Break, Continue};

/// What a call that builds something writes.
#[derive(Clone, Copy)]
struct Written<'t> {
    class: Text,
    /// What stands before the class, with a dot between two names; empty for nothing.
    qualifier: Text,
    /// The whole path where the text itself says that it builds: `new league.Club()`, `Club{…}`, `com.example.league.Club()`.
    path: Option<&'t str>,
    /// `Club{…}`, which runs no constructor.
    is_literal: bool,
}

impl Written<'_> {
    /// The call is spelled as a construction and is no literal: a class that has a constructor by another name builds so.
    fn spelled_new(&self) -> bool {
        self.path.is_some() && !self.is_literal
    }

    /// A literal that writes a path names one class and no other.
    fn is_path_literal(&self) -> bool {
        self.is_literal && self.qualifier != Text::EMPTY
    }
}

impl<'r, 'm> Cx<'r, 'm> {
    /// `new Garage(…)` and what stands for it in a language.
    pub(super) fn as_a_construction(self, site: Site<'m>, asked: &Asked<'m>, found: Found) -> Res<Step<Found>> {
        if !asked.is_qualified {
            if let Break(link) = self.by_its_namespace_path(site)? {
                return Ok(Break(link));
            }
        } else if let Some(link) = self.nested_by_its_path(site)? {
            return Ok(Break(Some(link)));
        }
        let Some(written) = self.written_construction(site, asked) else { return Ok(Continue(found)) };
        let rules = [Cx::by_its_owners, Cx::by_its_package, Cx::by_its_name];
        for rule in rules {
            if let Break(link) = rule(self, site, asked, written)? {
                return Ok(Break(link));
            }
        }
        Ok(Continue(found))
    }

    /// `new league::Player(…)`, read as `Player` of the type `league::Player`: the class of that namespace and never a namesake
    /// that the bare name would find. No class is meant where no declaration bears the path out.
    fn by_its_namespace_path(self, site: Site<'m>) -> Res<Step<()>> {
        let (run, name) = (self.run, site.name);
        let receiver = site.receiver_type.and_then(Text::said).filter(|_| !model::says(site.call.receiver_qualifier(run.model())));
        let Some(receiver) = receiver else { return Ok(Continue(())) };
        let written = trim(run.texts.get(receiver));
        let written = written.strip_prefix("::").unwrap_or(written);
        let Some((qualifier, _)) = written.rsplit_once("::").filter(|(_, leaf)| *leaf == run.texts.get(name)) else { return Ok(Continue(())) };
        if !is_namespace_path(written) {
            return Ok(Continue(()));
        }
        let namespace_in = |file| self.class_info(TypeRef { name, file }).and_then(|class| run.class_namespace(class)).unwrap_or(Text::EMPTY);
        let holders = self.tables.class_files.of(name);
        let scope = || self.namespace_scope(site.file, site.symbol);
        let class = match self.namespaced_type_ref(written, site.file, Some(&scope))? {
            Told::Is(class) => class,
            Told::Unsaid => return Ok(Continue(())),
            Told::Nothing => {
                // One that a header and its body file share is read as before.
                let exists = holders.iter().any(|file| {
                    let namespace = run.texts.get(namespace_in(*file));
                    namespace == qualifier || namespace.strip_suffix(qualifier).is_some_and(|outer| outer.ends_with("::"))
                });
                return Ok(if exists { Continue(()) } else { Break(None) });
            }
        };
        let Some(info) = self.class_info(class) else { return Ok(Continue(())) };
        // Where the name is one class, its own rules are right already.
        let mut namespaces = holders.iter().map(|file| namespace_in(*file));
        let first = namespaces.next();
        if !run.texts.get(class.name).contains("::") && namespaces.all(|namespace| Some(namespace) == first) {
            return Ok(Continue(()));
        }
        // The definition of the constructor as a call on a member finds it: a header declares it, a body file defines it.
        if let Some(Hit { file, symbol, line }) = self.find_method_in_class(class.name, class.file, name, Some(site.file), MemberSide::Instance, false)? {
            return self.make_link(site, (file, symbol, line), Confidence::Inferred, SymbolLinkStrategy::Constructor).map(|link| Break(Some(link)));
        }
        let Some(own) = own_constructor(run, info, run.language_of(class.file), true) else { return Ok(Continue(())) };
        let target = (class.file, self.dotted(class.name, own.name.into()), own.line);
        self.make_link(site, target, Confidence::Inferred, SymbolLinkStrategy::Constructor).map(|link| Break(Some(link)))
    }

    /// `new Table::Iterator(3)`, read as `Table.Iterator`: the class that `Table` nests.
    fn nested_by_its_path(self, site: Site<'m>) -> Res<Option<Link>> {
        let (run, model, texts, files) = (self.run, self.run.model(), &self.run.texts, &self.tables.class_files);
        let (language, name) = (run.language_of(site.file), texts.get(site.name));
        let facts = run.loaded_facts_for(language).filter(|facts| facts.nested_type_paths.is_some());
        let Some(facts) = facts.filter(|_| !name.contains('(')) else { return Ok(None) };
        let mut path = self.dealias(texts.keep(&name.replace('.', "::")), site.file, None)?;
        // `Sizes.Badge(…)` in a class that nests `Sizes` is read from there first.
        if let Some(nested) = self.nested_head_path(site.file, site.symbol, &self.dotted_parts(site.name))? {
            if !files.of(nested.path).is_empty() {
                path = nested.path;
            }
        }
        if facts.nested_type_separator == Some(LanguagePluginMetaNestedTypeSeparator::U2e) {
            // A module may lead the path (`Club.League.Table`): the longest end of it that some class is declared at.
            while files.of(path).is_empty() {
                let Some((_, rest)) = texts.get(path).split_once("::") else { break };
                path = texts.keep(rest);
            }
        }
        if files.of(path).is_empty() {
            return Ok(None);
        }
        let project = run.analysis(site.file).project_id.into();
        let Some(class) = self.type_ref_for(path, site.file, project, None, Told::Unsaid)?.map(|found| found.class) else { return Ok(None) };
        let Some(info) = self.class_info(class) else { return Ok(None) };
        let own = info.methods.of(model).iter().find(|method| is_constructor(run, method, info));
        let target = if let Some(own) = own {
            (class.file, self.dotted(class.name, own.name.into()), own.line)
        } else {
            let leaf = texts.keep(texts.get(path).rsplit("::").next().unwrap_or_default());
            let defined = self.find_method_in_class(class.name, class.file, leaf, Some(site.file), MemberSide::Instance, false)?;
            defined.map_or((class.file, class.name, info.line), |hit| (hit.file, hit.symbol, hit.line))
        };
        self.make_link(site, target, Confidence::Inferred, SymbolLinkStrategy::Constructor).map(Some)
    }

    /// What the call builds by its text. `None` for a path that says nothing of a construction.
    fn written_construction(self, site: Site<'m>, asked: &Asked<'m>) -> Option<Written<'r>> {
        let texts = &self.run.texts;
        let name: &'r str = texts.get(site.name);
        let is_literal = site.call.construction(self.run.model()) == Some(CallInfoConstruction::Literal);
        let path: Option<&'r str> = if let Some(path) = behind_new(name) {
            Some(path)
        } else if is_literal && !name.is_empty() && name.chars().all(|c| is_word(c) || matches!(c, '.' | ':')) {
            Some(if name.contains("::") { texts.get(texts.keep(&name.replace("::", "."))) } else { name })
        } else {
            Some(name).filter(|name| asked.is_qualified && is_package_path(name))
        };
        let Some(path) = path else {
            let bare = Written { class: site.name, qualifier: Text::EMPTY, path, is_literal };
            return (!asked.is_qualified && site.name != Text::EMPTY).then_some(bare);
        };
        let (qualifier, class) = path.rfind(['.', '\\']).map_or(("", path), |at| (&path[..at], &path[at + 1..]));
        let qualifier = if qualifier.contains('\\') { texts.keep(&qualifier.replace('\\', ".")) } else { texts.keep(qualifier) };
        Some(Written { class: texts.keep(class), qualifier, path: Some(path), is_literal })
    }

    /// The link to the constructor of the class, or to the class where it declares none.
    fn built(self, site: Site<'m>, class: TypeRef, info: &ClassInfo, spelled_new: bool, confidence: Confidence) -> Res<Step<()>> {
        let own = own_constructor(self.run, info, self.run.language_of(class.file), spelled_new);
        let (symbol, line) = own.map_or((class.name, info.line), |own| (self.dotted(class.name, own.name.into()), own.line));
        self.make_link(site, (class.file, symbol, line), confidence, SymbolLinkStrategy::Constructor).map(|link| Break(Some(link)))
    }

    /// `new Right.Builder()`: the class that `Right` nests, or none, and never a namesake. Where a namespace is written so too
    /// (`Example.League.Club`), one that no class bears out is read on.
    fn by_its_owners(self, site: Site<'m>, asked: &Asked<'m>, written: Written) -> Res<Step<()>> {
        let (run, language) = (self.run, asked.analysis.language);
        let Some(path) = written.path.filter(|_| !written.is_literal && run.states(language, |facts| facts.owner_path_types)) else { return Ok(Continue(())) };
        let Some(owners) = owner_type_path(path) else { return Ok(Continue(())) };
        let class = self.owner_path_type(&owners, site.file, Some(asked.analysis.project_id.into()), Some(path))?;
        match class.map(|class| (class, self.class_info(class))) {
            Some((class, Some(info))) => self.built(site, class, info, true, Confidence::Inferred),
            None if namespaced_owner_path(run, language) => Ok(Continue(())),
            _ => Ok(Break(None)),
        }
    }

    /// `new B.Club()` where `A.Club` and `B.Club` are declared: the package that is written decides, never that of the caller.
    fn by_its_package(self, site: Site<'m>, asked: &Asked<'m>, written: Written) -> Res<Step<()>> {
        let (run, model, texts, Written { class, qualifier, .. }) = (self.run, self.run.model(), &self.run.texts, written);
        if qualifier == Text::EMPTY || class == Text::EMPTY {
            return Ok(Continue(()));
        }
        let path = texts.get(qualifier);
        let of_package = |file: &FileId| {
            let package = self.package_or_namespace_of(*file);
            package == path || package.strip_suffix(path).is_some_and(|outer| outer.ends_with('.'))
        };
        let mut in_package = self.packaged_files_of(class).filter(of_package);
        let (first, second) = (in_package.next(), in_package.next());
        if let (Some(file), None) = (first, second) {
            let info = run.analysis(file).classes.of(model).iter().find(|info| run.class_name(info) == class);
            let head = texts.keep(path.split('.').next().unwrap_or_default());
            // A path from the root, whole, is as certain as an import.
            let is_whole = self.package_or_namespace_of(file) == path && self.written_from_root(site, head)?;
            let confidence = if is_whole { Confidence::Extracted } else { Confidence::Inferred };
            return self.built(site, TypeRef { name: class, file }, info.expect("the file declares it"), !written.is_literal, confidence);
        }
        let binds = |import: &&ImportInfo| !import.is_type && (run.specifiers(import).has(qualifier) || import.include_stem.map(Text::from) == Some(qualifier));
        let import = asked.imports_here.iter().find(binds).filter(|_| package_scoped(run, asked.analysis.language));
        if let Some(import) = import {
            let (directory, source) = (&self.tables.import_directory, run.text(import.source));
            let exact = directory.exact(self, source, site.file)?;
            let folder = match exact {
                Told::Is(folder) => Some(folder),
                Told::Nothing => None,
                Told::Unsaid => directory.of(self, source, site.file)?,
            };
            if let Some(folder) = folder.and_then(Text::said) {
                let files = self.package_files_of(folder, site.file);
                let mut declaring = files.into_iter().filter_map(|file| Some((file, self.class_info(TypeRef { name: class, file })?)));
                if let (Some((file, info)), None) = (declaring.next(), declaring.next()) {
                    return self.built(site, TypeRef { name: class, file }, info, !written.is_literal, Confidence::Inferred);
                }
            }
            return Ok(if exact == Told::Nothing { Break(None) } else { Continue(()) });
        }
        // The namespace of a library (`System.Threading.Timer`) makes no class of the project out of its own.
        let files_of = |name| self.nameable_class_files(name, site.file);
        let of_library = first.is_none() && !self.may_be_nested_or_alias(path, class, &files_of, site.file)?;
        Ok(if of_library { Break(None) } else { Continue(()) })
    }

    /// The class by its name alone: of the calling file, of an import, of the class around the caller, of the project.
    fn by_its_name(self, site: Site<'m>, asked: &Asked<'m>, written: Written) -> Res<Step<()>> {
        let (run, Site { file, .. }, name) = (self.run, site, written.class);
        let (language, project) = (asked.analysis.language, asked.analysis.project_id.into());
        if name == Text::EMPTY || written.is_path_literal() {
            return Ok(Continue(()));
        }
        // An import of a class that no file of the project declares binds the name to it: no namesake of the project is built.
        let of_library = written.qualifier == Text::EMPTY && !written.is_literal && self.imported_library_class(file, name, None)?;
        let is_said = written.path.is_some();
        if is_said {
            // Of two that the file declares it is the one that the nesting of the caller reaches.
            let twin = self.lexical_twin_key((file, site.line), name, TypeRef { name, file }, TwinSide::Class)?;
            if let Some(info) = self.class_info(TypeRef { name: twin.unwrap_or(name), file }) {
                return self.built(site, TypeRef { name, file }, info, written.spelled_new(), Confidence::Extracted);
            }
        }
        if of_library {
            return Ok(Continue(()));
        }
        // `new Footballer()` for `use App\Models\Player as Footballer`: the class of the module, or none.
        if let Some((name, holder)) = self.imported_type_ref(name, file, project)? {
            let class = holder.map(|file| TypeRef { name, file });
            return match class.and_then(|class| Some((class, self.class_info(class)?))) {
                Some((class, info)) => self.built(site, class, info, written.spelled_new(), Confidence::Inferred),
                None => Ok(Break(None)),
            };
        }
        if !asked.is_qualified && !is_said && !written.is_literal {
            // A function of the name in the folder of the caller is what a bare call means.
            if site.kind == CallInfoKind::Internal && run.states(language, |facts| facts.directory_scope) && self.own_directory_function(file, name)? {
                return Ok(Continue(()));
            }
            // So is a parameter, a local or a field that has the name of the class (`Match(3)` on a `Match: Int => Int`).
            let is_class = nested_needs_owner(run, language) && !self.tables.class_files.of(name).is_empty();
            if is_class && self.value_named_nearer(file, site.symbol, name)? {
                return Ok(Continue(()));
            }
        }
        // `new Lap(…)` inside `LapLog`, which nests `LapLog::Lap`.
        let symbol = run.texts.get(site.symbol);
        if let Some((around, _)) = symbol.split_once('.').filter(|(around, _)| !around.is_empty() && !symbol.starts_with("route:")) {
            let nested = self.nested_type_ref(run.texts.keep(around), name, file, false)?.map(|nested| nested.class);
            if let Some((class, info)) = nested.and_then(|class| Some((class, self.class_info(class)?))) {
                return self.built(site, class, info, written.spelled_new(), Confidence::Inferred);
            }
        }
        let Some(entry) = self.class_entry_for(self.tables.class_catalog.get(name), file, None)? else { return Ok(Continue(())) };
        // A name that several namespaces declare: the one that the caller's namespace and imports reach.
        let by_package = || run.states(language, |facts| facts.nested_package_lookup) || run.states(language, |facts| facts.imports_declared_packages);
        if entry.count > 1 && by_package() {
            let class = self.type_file_for(name, file, project, name)?.map(|file| TypeRef { name, file });
            if let Some((class, info)) = class.and_then(|class| Some((class, self.class_info(class)?))) {
                return self.built(site, class, info, written.spelled_new(), Confidence::Inferred);
            }
        }
        let holder = TypeRef { name, file: entry.file };
        // The class may be one of another sub-project: nothing else in the whole project has its name.
        if !self.bare_name_visible(file, entry.file, name, None) || !self.means_only_class(file, entry, name)? || self.type_unseen(file, holder)? {
            return Ok(Continue(()));
        }
        let (symbol, line) = entry.constructor.filter(|_| !written.is_literal).unwrap_or((name, entry.line));
        self.make_link(site, (entry.file, symbol, line), Confidence::Inferred, SymbolLinkStrategy::Constructor).map(|link| Break(Some(link)))
    }
}

/// The path that a call spelled `new league.Club<Kit>` builds: `/^[Nn]ew\s+\\?([\w.\\]+)(?:<.*>)?$/s`.
fn behind_new(name: &str) -> Option<&str> {
    let rest = name.strip_prefix(['N', 'n'])?.strip_prefix("ew")?;
    let written = rest.trim_start_matches(is_space);
    if written.len() == rest.len() {
        return None;
    }
    let end = written.find(|c: char| !is_word(c) && c != '.' && c != '\\').unwrap_or(written.len());
    let (path, arguments) = written.split_at(end);
    let is_whole = arguments.is_empty() || arguments.len() > 1 && arguments.starts_with('<') && arguments.ends_with('>');
    let path = path.strip_prefix('\\').filter(|path| !path.is_empty()).unwrap_or(path);
    Some(path).filter(|path| is_whole && !path.is_empty())
}

/// Whether the name is a path through packages to a type (`com.example.league.Scout`): every name before the last is written
/// small. A value has a small head too, but two names are a receiver and its member, and later names are types or fields.
fn is_package_path(name: &str) -> bool {
    let mut names = name.rsplit('.');
    let is_type = names.next().is_some_and(|last| last.starts_with(|c: char| c.is_ascii_uppercase()) && last.chars().all(is_word));
    let mut packages = 0;
    is_type
        && names.all(|package| {
            packages += 1;
            package.starts_with(|c: char| c.is_ascii_lowercase()) && package.chars().all(is_word)
        })
        && packages > 1
}
