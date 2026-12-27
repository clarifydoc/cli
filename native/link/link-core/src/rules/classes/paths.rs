//! `league.fixtures.Club.table`: the class or the function that a written path leads to, by a package, a namespace, an alias or
//! the class around the call.

use super::packages::completes;
use crate::basics::names::receiver_segment;
use crate::calls::BareClass;
use crate::catalogs::class_catalog::own_constructor;
use crate::classes::Hit;
use crate::groups::Groups;
use crate::languages::nested_needs_owner;
use crate::link::relation_for_strategy;
use crate::packages::packages_around;
use crate::tables::InFile;
use crate::visible::project_of;
use crate::{Cx, Link, MemberSide, Res, Site, TypeRef};
use link_api::{NumberMap, Text};
use link_shared::written::{is_capitalized, is_name};
use link_shared::{extension_family, only};
use model::{says, ClassInfoKind, Confidence, FileId, FunctionInfoVisibility, SymbolLinkStrategy};

/// What a path that the caller's class completes names: the class by its whole path, and the file of the class at its head.
pub(crate) struct NestedPath {
    pub(crate) path: Text,
    head_file: FileId,
}

impl<'r, 'm> Cx<'r, 'm> {
    /// `Clock.tick()` where `import a.Clock` finds no file of that name: the member of the one `Clock` that package `a` declares.
    // port: src/core/symbol-linker.ts#packagedTypeMember@d947956b1b3f
    pub(crate) fn packaged_type_member(self, site: Site<'m>, target: Text, parts: &[Text]) -> Res<Option<Link>> {
        let texts = &self.run.texts;
        let &[head, member] = parts else { return Ok(None) };
        if !texts.get(target).strip_suffix(texts.get(head)).is_some_and(|package| package.ends_with('.')) {
            return Ok(None);
        }
        let Some(found) = self.packaged_type_files(site.file, texts.get(target)) else { return Ok(None) };
        let &[file] = &found.files[..] else { return Ok(None) };
        let member = texts.keep(&receiver_segment(texts.get(member)));
        self.linked(
            site,
            self.find_method_in_class(found.type_name, file, member, None, MemberSide::Instance, false)?,
            Confidence::Extracted,
            SymbolLinkStrategy::ImportFile,
        )
    }

    /// `ScoreCalc.add()` where `ScoreCalc` is an alias of a class: that class's member.
    // port: src/core/symbol-linker.ts#aliasedClassMember@ff7c14ba388c
    pub(crate) fn aliased_class_member(self, site: Site<'m>, head: Text, leaf: Text) -> Res<Option<Link>> {
        let target = self.dealias(head, site.file, None)?;
        if target == head {
            return Ok(None);
        }
        let Some(file) = self.type_file_for(target, site.file, project_of(self.run, site.file), target)? else { return Ok(None) };
        self.linked(
            site,
            self.find_method_in_class(target, file, leaf, None, MemberSide::Instance, false)?,
            Confidence::Inferred,
            SymbolLinkStrategy::ClassName,
        )
    }

    /// The class of another file that a bare `Match(3)` builds though no import binds the name by itself, where a package holds
    /// top-level classes only: one that the package or a wildcard puts in scope, or the nested one whose path an import spells.
    // port: src/core/symbol-linker.ts#bareConstructedClass@8577691d86a4
    pub(crate) fn bare_constructed_class(self, file: FileId, symbol: Text, name: Text) -> Res<Option<BareClass>> {
        let (run, model) = (self.run, self.run.model());
        if !says(run.analysis(file).package_name(model))
            || !nested_needs_owner(run, run.language_of(file))
            || self.tables.class_files.of(name).is_empty()
            || self.value_named_nearer(file, symbol, name)?
        {
            return Ok(None);
        }
        let Some(holder) = self.type_file_for(name, file, project_of(run, file), name)?.filter(|holder| *holder != file) else { return Ok(None) };
        let Some(class) = self.tables.class_at.get(holder, name).copied() else { return Ok(None) };
        if self.private_class_elsewhere(holder, file, name) || !self.named_bare_from(file, holder, name)? {
            return Ok(None);
        }
        let named = || run.analysis(holder).classes.of(model).iter().filter(|class| run.class_name(class) == name && class.companion_object(model).is_none());
        let is_abstract = named().next().is_some() && named().all(|class| class.kind == Some(ClassInfoKind::Interface));
        Ok(Some(BareClass { file: holder, class, is_abstract }))
    }

    /// What a call names through the class that a compiler makes of something else: a top-level function through the class of its
    /// file, a member of a class through the holder of its `object` or companion.
    // port: src/core/symbol-linker.ts#compiledNameMember@8d33ea78e149
    pub(crate) fn compiled_name_member(self, site: Site<'m>, parts: &[Text]) -> Res<Option<Link>> {
        let (run, model) = (self.run, self.run.model());
        let head = parts[0];
        let named = self.tables.class_name_index.get(head);
        if let (&[_, holder, member], Some(named)) = (parts, named) {
            let stated = run.facts_for(run.language_of(site.file)).and_then(|facts| facts.class_member_holders).unwrap_or_default().of(model);
            let is_stated = stated.iter().any(|stated| *stated == holder);
            // A class that names its own holder is reached through that name alone.
            let holds = |file: &FileId| {
                let own = self.class_info(TypeRef { name: head, file: *file }).and_then(|class| class.member_holder(model)).filter(|own| says(Some(*own)));
                own.map_or(is_stated, |own| own == holder)
            };
            if named.iter().any(holds) {
                let mut declaring = named.iter().filter_map(|file| self.class_info(TypeRef { name: head, file: *file }));
                let declares = declaring.any(|class| class.properties.of(model).iter().any(|property| property.name == holder));
                return if declares { Ok(None) } else { self.class_name_member(site, &[head, member], false, None, None, false) };
            }
        }
        let (&[_, member], None) = (parts, named) else { return Ok(None) };
        let facades = self.caches.rules.classes.facade_files.get_or_init(|| {
            let mut files = NumberMap::<Text, Vec<FileId>>::default();
            for file in run.files() {
                if let Some(facade) = file.facade_class(model).filter(|name| says(Some(*name))) {
                    files.entry(facade.into()).or_default().push(file.file_path);
                }
            }
            files
        });
        let family = extension_family(run.path(site.file), run);
        let files = || facades.get(&head).into_iter().flatten().copied().filter(|file| extension_family(run.path(*file), run) == family);
        let is_own = |file: &FileId| project_of(run, *file) == project_of(run, site.file);
        let own_only = files().any(|file| is_own(&file));
        // The parts of one class share its name: the part that declares the function is meant.
        let hits = files().filter(|file| !own_only || is_own(file)).filter_map(|file| self.tables.symbols.get(file, member).map(|def| (file, def)));
        let Some((file, def)) = only(hits.filter(|(_, def)| !run.texts.get(def.name).contains('.'))) else { return Ok(None) };
        self.make_link(site, (file, def.name, def.line), Confidence::Inferred, SymbolLinkStrategy::ClassName).map(Some)
    }

    /// What a type or a namespace of the project is named by through the end of its namespace, which the caller's own namespace or
    /// an import completes: the member of the one class that exactly that namespace declares.
    // port: src/core/symbol-linker.ts#namespaceHeadMember@e78f3572991c
    pub(crate) fn namespace_head_member(self, site: Site<'m>, parts: &[Text]) -> Res<Option<Link>> {
        let texts = &self.run.texts;
        if parts.len() == 2 {
            return if self.tables.class_name_index.get(parts[0]).is_some() { self.class_name_member(site, parts, false, None, None, false) } else { Ok(None) };
        }
        let path: Vec<&str> = parts.iter().map(|part| texts.get(*part)).collect();
        let key = (site.file, texts.keep(&path.join(".")));
        let hit = self.caches.rules.classes.namespace_head.get_or_try(key, || self.namespace_head(site.file, parts, &path))?;
        self.linked(site, hit, Confidence::Inferred, SymbolLinkStrategy::ClassName)
    }

    fn namespace_head(self, file: FileId, parts: &[Text], path: &[&str]) -> Res<Option<Hit>> {
        let (run, model) = (self.run, self.run.model());
        let &[.., class, member] = parts else { return Ok(None) };
        let qualifier = path[..path.len() - 2].join(".");
        let mut roots: Vec<&str> = packages_around(self.package_of(file)).collect();
        roots.push("");
        roots.extend(run.imports_of(file).iter().filter(|import| import.is_namespace).map(|import| run.text(import.source)));
        let in_wanted = |holder: &FileId| {
            let package = run.analysis(*holder).package_name(model).map(|name| run.text(name));
            package.is_some_and(|package| roots.iter().any(|root| completes(package, root, &qualifier))) && project_of(run, *holder) == project_of(run, file)
        };
        let Some(holder) = only(self.tables.class_name_index.get(class).into_iter().flatten().copied().filter(in_wanted)) else { return Ok(None) };
        self.find_method_in_class(class, holder, member, Some(file), MemberSide::Instance, false)
    }

    /// The member of a class, or of one nested in it, that is written through a package or a namespace
    /// (`com.example.league.Fixtures.Kickoff.open()`).
    // port: src/core/symbol-linker.ts#packagePathMember@bd37adf5d140
    pub(crate) fn package_path_member(self, site: Site<'m>, parts: &[Text]) -> Res<Option<Link>> {
        let Some(owner) = self.package_path_owner(site.file, &parts[..parts.len() - 1])? else { return Ok(None) };
        let Some(link) = self.class_name_member(site, &parts[owner.k..], false, None, Some(&[owner.file]), false)? else { return Ok(None) };
        // A path from the root whose first names a file declares as its package is as certain as an import of the class.
        let is_guess = link.confidence == Some(Confidence::Inferred) && link.strategy == SymbolLinkStrategy::ClassName;
        if !is_guess || owner.relative || !self.written_from_root(site, parts[0])? {
            return Ok(Some(link));
        }
        let strategy = SymbolLinkStrategy::DeepQualified;
        Ok(Some(Link { confidence: Some(Confidence::Extracted), strategy, relation: relation_for_strategy(strategy), ..link }))
    }

    /// Whether a path with the head begins at the root: not where the language completes a path from the caller's namespaces, nor
    /// where a local or a field of the caller's class has the name.
    // port: src/core/symbol-linker.ts#writtenFromRoot@9e1387833421
    pub(crate) fn written_from_root(self, site: Site<'m>, head: Text) -> Res<bool> {
        let completed = self.run.states(self.run.language_of(site.file), |facts| facts.nested_package_lookup);
        Ok(!completed && !self.shadowed_by_scope(site.file, site.symbol, head)?)
    }

    /// What a declared package itself holds: its function (`com.example.league.whistle(1)`), or a class built through a package of
    /// one name (`league.Kit(3)`). The file says that it binds the head nowhere. A value that the caller's package or a wildcard
    /// puts in scope goes before a package, and so does a member of any receiver around the call, which the call does not show:
    /// a head that some class has as a member is left alone.
    // port: src/core/symbol-linker.ts#packagePathLeaf@8e43dd2491d4
    pub(crate) fn package_path_leaf(self, site: Site<'m>, parts: &[Text]) -> Res<Option<Link>> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let analysis = run.analysis(site.file);
        let (head, [before @ .., leaf]) = (parts[0], parts) else { return Ok(None) };
        if !analysis.package_heads(model).unwrap_or_default().of(model).iter().any(|stated| *stated == head) {
            return Ok(None);
        }
        let (family, index) = (self.family_text(site.file), self.package_index());
        let before: Vec<&str> = before.iter().map(|part| texts.get(*part)).collect();
        let Some(members) = texts.find(&before.join(".")).and_then(|package| index.packages.get(&(family, package))) else { return Ok(None) };
        if index.member_names.contains_key(&(family, head)) {
            return Ok(None);
        }
        let shares = |name: Text| name != Text::EMPTY && index.packages.get(&(family, name)).is_some_and(|package| package.values.contains(head));
        let wildcards = run.imports_of(site.file).iter().filter(|import| import.glob(model).is_some()).map(|import| Text::from(import.source));
        if analysis.package_name(model).map(Text::from).into_iter().chain(wildcards).any(shares) {
            return Ok(None);
        }
        let in_test = self.is_test_file(site.file);
        let reachable = |file: FileId| in_test || !self.is_test_file(file);
        let mut functions = reached(&members.functions, *leaf, reachable);
        functions.retain(|(file, id)| *file == site.file || id.of(model).visibility != Some(Some(FunctionInfoVisibility::Private)));
        let mut classes = reached(&members.classes, *leaf, reachable);
        // The caller's own sub-project answers first.
        let is_own = |file: FileId| project_of(run, file) == project_of(run, site.file);
        if functions.iter().any(|(file, _)| is_own(*file)) || classes.iter().any(|(file, _)| is_own(*file)) {
            functions.retain(|(file, _)| is_own(*file));
            classes.retain(|(file, _)| is_own(*file));
        }
        let certain = |alone: bool| if alone { Confidence::Extracted } else { Confidence::Ambiguous };
        if !functions.is_empty() {
            // Beside a class of the name, the name does not say which of the two is meant.
            if !classes.is_empty() {
                return Ok(None);
            }
            let count = site.call.arg_count.filter(|_| site.call.arg_count_approximate.is_none());
            let mut takers = Vec::new();
            for (file, id) in functions {
                let takes = match count {
                    Some(count) => self.takes_call(site, id.of(model), count.get())?,
                    None => true,
                };
                if takes {
                    takers.push((file, id.of(model)));
                }
            }
            let Some((file, function)) = takers.first() else { return Ok(None) };
            let target = (*file, function.name.into(), function.line);
            return self.make_link(site, target, certain(takers.len() == 1), SymbolLinkStrategy::DeepQualified).map(Some);
        }
        let Some((file, id)) = classes.first().filter(|_| parts.len() == 2) else { return Ok(None) };
        let class = id.of(model);
        let target = match own_constructor(run, class, run.language_of(*file), true) {
            Some(constructor) => (*file, self.dotted(*leaf, constructor.name.into()), constructor.line),
            None => (*file, *leaf, class.line),
        };
        self.make_link(site, target, certain(classes.len() == 1), SymbolLinkStrategy::Constructor).map(Some)
    }

    /// The path that the names spell where the caller's own class, or one around it, nests a type of the first name: the nearest
    /// such type is the head, and the rest is read inside of it. Not where a nested type is in scope by its path alone.
    // port: src/core/symbol-linker.ts#nestedHeadPath@5b52a65f41d8
    pub(crate) fn nested_head_path(self, file: FileId, symbol: Text, names: &[Text]) -> Res<Option<NestedPath>> {
        let (run, texts) = (self.run, &self.run.texts);
        let stated = run.loaded_facts_for(run.language_of(file)).and_then(|facts| facts.nested_types_scope_bare);
        let symbol = texts.get(symbol);
        if stated != Some(true) || symbol.starts_with("route:") {
            return Ok(None);
        }
        let consumer = texts.keep(symbol.split('.').next().unwrap_or_default());
        let Some(head) = self.nested_type_ref(consumer, names[0], file, false)? else { return Ok(None) };
        let mut path = texts.get(head.class.name).to_owned();
        for name in &names[1..] {
            path.push_str("::");
            path.push_str(texts.get(*name));
        }
        Ok(Some(NestedPath { path: texts.keep(&path), head_file: head.class.file }))
    }

    /// `Sizes.width()` or `Sizes.Badge.width()` where the caller's own class, or one around it, nests a type `Sizes`. `miss` is
    /// set where the path names a type without bases and without the member: no namesake elsewhere is meant then. A construction
    /// and a path through a value are left to the rules after this one.
    // port: src/core/symbol-linker.ts#nestedHeadMember@0714c654f8fb
    pub(crate) fn nested_head_member(self, site: Site<'m>, parts: &[Text], miss: &mut bool) -> Res<Option<Link>> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let (file, [owners @ .., member]) = (site.file, parts) else { return Ok(None) };
        let Some(NestedPath { path, head_file }) = self.nested_head_path(file, site.symbol, owners)? else { return Ok(None) };
        if !owners.iter().all(|owner| is_type_name(texts.get(*owner))) || self.is_constructor_call(Some(run.language_of(file)), *member)? {
            return Ok(None);
        }
        let holder = if owners.len() == 1 { Some(head_file) } else { self.type_file_for(path, file, project_of(run, file), path)? };
        let Some(holder) = holder else { return Ok(None) };
        let of_member = texts.find(&[texts.get(path), "::", texts.get(*member)].concat());
        if of_member.is_some_and(|nested| !self.tables.class_files.of(nested).is_empty()) {
            return Ok(None);
        }
        // The type's own file first, then those that extend it. What another sub-project holds of it is not read: that settles
        // nothing about a member which these lack.
        let declaring = self.tables.class_files.of(path);
        let is_near = |file: FileId| project_of(run, file) == project_of(run, holder);
        let mut has_bases = declaring.iter().any(|file| !is_near(*file));
        let extending = declaring.iter().copied().filter(|file| *file != holder && is_near(*file));
        for part in std::iter::once(holder).chain(extending) {
            if let Some(hit) = self.find_method_in_class(path, part, *member, Some(file), MemberSide::Class, false)? {
                return self.linked(site, Some(hit), Confidence::Inferred, SymbolLinkStrategy::ClassName);
            }
            has_bases |= self
                .class_info(TypeRef { name: path, file: part })
                .is_none_or(|class| says(class.extends) || !class.implements.is_empty() || class.mixins(model).is_some_and(|mixins| !mixins.is_empty()));
        }
        *miss = !has_bases;
        Ok(None)
    }

    /// The link to what was found.
    fn linked(self, site: Site<'m>, hit: Option<Hit>, confidence: Confidence, strategy: SymbolLinkStrategy) -> Res<Option<Link>> {
        hit.map(|hit| self.make_link(site, (hit.file, hit.symbol, hit.line), confidence, strategy)).transpose()
    }

    /// The symbol of a member of the class.
    pub(crate) fn dotted(self, class: Text, member: Text) -> Text {
        let texts = &self.run.texts;
        texts.keep(&[texts.get(class), ".", texts.get(member)].concat())
    }
}

/// `/^[A-Z]\w*$/`.
fn is_type_name(name: &str) -> bool {
    is_capitalized(name) && is_name(name)
}

fn reached<T>(groups: &Groups<InFile<T>>, name: Text, reachable: impl Fn(FileId) -> bool) -> Vec<InFile<T>> {
    groups.of(name).filter(|(file, _)| reachable(*file)).collect()
}
