//! The file that the call is looked for in, and which of the definitions it has under the name the call can mean.

use super::{Asked, Found, Step};
use crate::basics::names::after_last;
use crate::catalogs::class_catalog::own_constructor;
use crate::classes::Hit;
use crate::languages::namespaced_owner_path;
use crate::lookup::pick::path_to;
use crate::shape::{before, HAS_COLONS, NEW_WORD};
use crate::tables::{bare_supertype_name, class_key, classes_open_at, names_module, Point, TwinSide, TypeRef};
use crate::visible::project_of;
use crate::{Cx, Fit, Link, MemberSide, Res, Site, SymbolDef, Told};
use link_api::{is_said, Text};
use model::{is_word, Confidence, ExportInfoKind, FileId, FunctionInfo, Id, ImportInfo, ManifestFactsHas, SymbolLinkStrategy};
use std::ops::ControlFlow::{Break, Continue};

/// Where the class of a receiver stands whose type is written through its owner (`HomeTable.Entry`) or its module
/// (`away::Club`).
enum Elsewhere {
    /// The path may mean the class of the file itself.
    Unsaid,
    /// The owner is imported and no file of the project declares it, or the module is a library's: a class of a library.
    Outside,
    /// In another file, inside the owner or the module that the path names.
    In(TypeRef),
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The first and the last part of the name.
    pub(super) fn ends_of(self, site: Site<'m>, asked: &Asked<'m>) -> (Text, Text) {
        let texts = &self.run.texts;
        let name = texts.get(site.name);
        let first = || texts.keep(name.split('.').next().unwrap_or(""));
        (asked.shape.head.unwrap_or_else(first), asked.shape.tail.unwrap_or_else(|| texts.keep(after_last(name, "."))))
    }

    /// The link to the class of that name, to its constructor where it has one of its own. `None` where the file has no such
    /// class.
    pub(super) fn class_constructed(self, site: Site<'m>, file: FileId, name: Text) -> Option<Link> {
        let (run, model) = (self.run, self.run.model());
        let class = self.tables.class_at.get(file, name)?;
        let class = class.of(model);
        let spelled_new = self.shape(site.name).is & NEW_WORD != 0;
        let own = own_constructor(run, class, run.language_of(file), spelled_new);
        let target = self.constructor_or_class(TypeRef { name: run.class_name(class), file }, class.line, own);
        Some(self.make_link(site, target, Confidence::Inferred, SymbolLinkStrategy::Constructor))
    }

    /// The file that is looked in: the one the import of the call names, else the caller's. An import that names a module or
    /// a type, and no file, answers here.
    pub(super) fn target_file(self, site: Site<'m>, asked: &Asked<'m>) -> Res<Step<FileId>> {
        let (run, file) = (self.run, site.file);
        let Some(target) = asked.imported_from.filter(|_| asked.cross_file) else {
            return Ok(if asked.internal { Continue(file) } else { Break(None) });
        };
        let &Asked { analysis, is_qualified, of_two, .. } = asked;
        let (head, leaf) = self.ends_of(site, asked);
        if !is_qualified {
            match self.foreign_import_member(site, target)? {
                Told::Is(link) => return Ok(Break(Some(link))),
                Told::Nothing => return Ok(Break(None)),
                Told::Unsaid => {}
            }
        }
        let own_rules = run.gives(analysis.language, ManifestFactsHas::ResolveImport);
        let mut found = if own_rules {
            self.resolve_import(file, target, if site.module_member { site.member } else { Some(leaf) })?
        } else {
            self.import_path(target, file)?
        };
        if !is_qualified {
            // `use function League\Kit\wash as rinse;` names a function by its namespace and no file. A file that the end of the
            // path finds, and that has only functions of other namespaces, does not have it.
            match self.imported_namespaced_function(file, target, found)? {
                Told::Is(hit) => return Ok(Break(Some(self.make_link(site, hit, Confidence::Extracted, SymbolLinkStrategy::Direct)))),
                Told::Nothing => found = None,
                Told::Unsaid => {}
            }
        } else if let Some(at) = found {
            // The import was matched by the name of the receiver alone, and its declared type is another class.
            if self.declared_namesake(site, at, true)? {
                return Ok(Break(self.resolve_call_to_definition(site.internal())?));
            }
        }
        // `Rules.open()` beside `import club.house.Rules as HouseRules`: the call was matched by the last name of an import
        // that gives it another. The file's own `Rules` is meant.
        if is_qualified && self.own_class_beside(file, asked.parts(self)[0], target) {
            return Ok(Break(self.resolve_call_to_definition(site.internal())?));
        }
        let by_path = run.texts.get(target).contains('/');
        if of_two && !by_path && !found.is_some_and(|at| self.tables.symbols.get(at, site.name).is_some()) {
            if let Some(link) = self.member_of_a_submodule(site, asked, (head, leaf), (target, found))? {
                return Ok(Break(Some(link)));
            }
        }
        let parts = asked.parts(self);
        // `league._table.rows()`: the dotted name walks down the modules of the package.
        if parts.len() >= 3 && !by_path {
            if let Some(hit) = self.dotted_module_member(site, parts, found)? {
                if let Some(link) = self.class_constructed(site, hit.file, hit.def.name) {
                    return Ok(Break(Some(link)));
                }
                let target = hit;
                return Ok(Break(Some(self.make_link(site, target, Confidence::Extracted, SymbolLinkStrategy::Direct))));
            }
        }
        if let Some(found) = found {
            return Ok(Continue(found));
        }
        let nested_lookup = run.states(analysis.language, |facts| facts.nested_package_lookup);
        let hit = self.member_of_an_import_without_file(site, asked, target, parts, nested_lookup)?;
        if hit.is_some() || !nested_lookup || !is_qualified {
            return Ok(Break(hit));
        }
        // The head is an import's name for a class that the project does not have.
        let renamed = self.imported_type_ref(parts[0], file, project_of(run, file))?;
        if renamed.is_some_and(|(name, at)| at.is_none() && name != parts[0]) {
            return Ok(Break(None));
        }
        // A qualified name goes on as one that no import answers.
        Ok(Continue(file))
    }

    /// Whether the file declares the class itself and every import of the target brings other names only.
    // port: src/core/symbol-linker.ts#ownClassBeside@c36960f4a2ce
    fn own_class_beside(self, file: FileId, head: Text, target: Text) -> bool {
        let Some(own) = self.class_info(TypeRef { name: head, file }) else { return false };
        let mut of_target = self.run.imports_of(file).iter().filter(|import| import.source == target).peekable();
        of_target.peek().is_some() && of_target.all(|import| self.brings_another(import, head, head, own.extension.is_none()))
    }

    /// The member of a module that a dotted import gives by its name (`from league.api import kits` and `kits.wash()`), which
    /// the file of the package itself does not have.
    fn member_of_a_submodule(
        self,
        site: Site<'m>,
        asked: &Asked<'m>,
        (head, leaf): (Text, Text),
        (target, entry): (Text, Option<FileId>),
    ) -> Res<Option<Link>> {
        let (run, model, file) = (self.run, self.run.model(), site.file);
        let imports = &asked.imports_here;
        let binds = |import: &&ImportInfo| import.source == target && !import.is_type && imports.lists(run, import, head);
        let Some(import) = imports.iter().find(binds) else { return Ok(None) };
        if self.shadowed_locally(file, site.symbol, head) {
            return Ok(None);
        }
        let module = run.texts.get(self.own_value(import.aliases(model), head).unwrap_or(head));
        let package = run.texts.get(target);
        let source = [package, if package.ends_with('.') { "" } else { "." }, module].concat();
        let own_rules = run.gives(asked.analysis.language, ManifestFactsHas::ResolveImport);
        let found = if own_rules { self.resolve_import(file, run.texts.keep(&source), Some(leaf))? } else { self.paths.resolve_target(&source, file)? };
        // Only a file that is that module, never one that a re-export leads to.
        let Some(found) = found.filter(|found| names_module(run.path(*found), module)) else { return Ok(None) };
        // Nor where the index file of the package binds the name to something else (`draw = make()` in it).
        if let Some(stems) = self.member_module_stems(asked.analysis.language) {
            if self.package_binds_other(stems, run.texts.keep(module), found)? {
                return Ok(None);
            }
        }
        if found == file || Some(found) == entry {
            return Ok(None);
        }
        let link = |hit: Hit| self.make_link(site, hit, Confidence::Inferred, SymbolLinkStrategy::ImportFile);
        if let Some(def) = self.tables.symbols.get(found, leaf) {
            return Ok((def.name == leaf).then(|| link(Hit::of(found, def))));
        }
        // A module that stands for another one hands its members on.
        let hands_all_on = |export: &model::ExportInfo| export.kind == ExportInfoKind::ReExport && run.text(export.name) == "*";
        if !run.analysis(found).exports.of(model).iter().any(hands_all_on) {
            return Ok(None);
        }
        let forwarded = self.forwarded_definition(found, leaf)?.filter(|forwarded| !forwarded.namespace && forwarded.def.name == leaf);
        Ok(forwarded.map(|forwarded| link(forwarded.into())))
    }

    /// What a call reaches whose import names no file: a module or a type by its declared name.
    fn member_of_an_import_without_file(self, site: Site<'m>, asked: &Asked<'m>, target: Text, parts: &[Text], nested_lookup: bool) -> Res<Option<Link>> {
        if let Some(link) = self.declared_module_member(site, target, parts)? {
            return Ok(Some(link));
        }
        if let Some(link) = self.packaged_type_member(site, target, parts)? {
            return Ok(Some(link));
        }
        if let Some(link) = self.aliased_namespace_member(site, target, parts)? {
            return Ok(Some(link));
        }
        if let Some(link) = self.through_declared_type(site, asked)? {
            return Ok(Some(link));
        }
        if let [head, leaf] = *parts {
            if let Some(link) = self.aliased_class_member(site, head, leaf)? {
                return Ok(Some(link));
            }
        }
        if nested_lookup {
            self.namespace_head_member(site, parts)
        } else {
            Ok(None)
        }
    }

    /// What that file defines under the name, or under the one it exports it by.
    pub(super) fn named_in(self, site: Site<'m>, asked: &Asked<'m>, target_file: FileId) -> Res<Found> {
        let (model, Site { file, call, name, .. }) = (self.run.model(), site);
        let &Asked { shape, is_qualified, cross_file, .. } = asked;
        // Every file that is analyzed has symbols, so the look for a file without any is not made.
        let symbols = &self.tables.symbols;
        let renamed = |import: &ImportInfo| self.own_value(import.aliases(model), name).and_then(Text::said);
        let exported = if !is_qualified && cross_file { asked.imports_here.iter().find_map(renamed).or(site.member) } else { None };
        let asked_name = exported.unwrap_or(name);
        let imported = target_file != file && site.member.is_none();
        // A receiver that the caller binds itself is no object of the file that has its name.
        let rebound = call.receiver_rebound(model).is_some();
        let mut def = if is_qualified {
            if rebound && target_file == file {
                None
            } else {
                symbols.get(target_file, name)
            }
        } else if imported {
            self.member_symbol_in(target_file, asked_name, true)?
        } else {
            self.symbol_in(target_file, asked_name)
        };
        let mut renamed_there = false;
        if imported && !is_qualified {
            let as_exported = self.exported_symbol(target_file, asked_name, def)?;
            (def, renamed_there) = (as_exported.def, as_exported.renamed);
        }
        // `Garage.open` where the class has a member of the instance and one of the class object under the name.
        if let (Some(_), true, Some(head), Some(tail)) = (def, asked.of_two && target_file == file && !rebound, shape.head, shape.tail) {
            if self.tables.class_at.has(file, head) {
                def = self.class_level_key(head, tail).and_then(|key| symbols.get(file, key)).or(def);
            }
        }
        // `const { kickoff } = useMatch()`: the member of the factory that the call takes it from.
        if let (false, Some(member), Some(via)) = (is_qualified, site.member, site.via(model).and_then(Text::said)) {
            if cross_file && target_file != file {
                def = self.factory_member_def(target_file, via, exported.unwrap_or(member))?.or(def);
            }
        }
        // The function that the path of the import names, where the file has another one of the name.
        if let Some(target) = asked.imported_from.filter(|_| asked.bare_name && cross_file && !site.module_member) {
            if let Some(item) = self.imported_item_name_in(file, target, asked_name, target_file)?.and_then(Text::said) {
                def = self.symbol_in(target_file, item).or(def);
            }
        }
        Ok(Found {
            file: target_file,
            def: def.copied(),
            strategy: SymbolLinkStrategy::Direct,
            exported,
            renamed_there,
            owner_class: None,
            other_refused: false,
            bound_name: None,
            bound_default: false,
            lacked: None,
        })
    }

    /// Whether the call can mean the definition, and which one where the file declares several of the name.
    pub(super) fn which_of_several(self, site: Site<'m>, asked: &Asked<'m>, found: Found) -> Res<Step<Found>> {
        let (run, model, Site { file, call, name, .. }) = (self.run, self.run.model(), site);
        let &Asked { shape, analysis, is_qualified, of_two, bare_name, .. } = asked;
        let own_file = found.file == file;
        let rebound = call.receiver_rebound(model).is_some();
        let mut def = found.def.filter(|def| !(asked.bare_is_function && run.texts.get(def.name).contains('.')));
        if def.is_some() && is_qualified && self.written_from_top(site) && !self.declared_at_top(file, self.ends_of(site, asked).0)? {
            def = None;
        }
        if let Some(own) = def.filter(|_| bare_name && call.arg_kinds(model).is_some_and(|kinds| !kinds.is_empty())) {
            if self.direct_call_misfit(site, found.file, &own)? {
                return Ok(Break(None));
            }
        }
        if def.is_some()
            && own_file
            && of_two
            && run.states(analysis.language, |facts| facts.bare_member_receivers)
            && self.own_member_of_other_type(site, asked)
        {
            def = None;
        }
        let through = |sign: &str| site.receiver_type.filter(|receiver| of_two && run.texts.get(*receiver).contains(sign));
        let through_owner = through(".");
        if let Some(written) = through_owner.or_else(|| through("::")) {
            let (head, leaf) = self.ends_of(site, asked);
            match self.class_elsewhere((file, site.line), written, (head, leaf))? {
                Elsewhere::Outside => return Ok(Break(None)),
                Elsewhere::In(class) if own_file && self.tables.class_at.has(file, head) => {
                    let caller = run.texts.get(site.symbol);
                    let consumer = run.texts.keep(caller.split_once('.').map_or("", |(class, _)| class));
                    let point = Point::of_type(class.name, Some(class.file), Text::EMPTY, consumer);
                    return Ok(Break(self.link_through_point(site, point, leaf, Some(&Fit::of_call(run, call)))?));
                }
                _ => {}
            }
        }
        if of_two && own_file && !rebound && shape.is & HAS_COLONS == 0 {
            // A head that the run has no text of is no class that a table knows.
            let twin = |head| self.twins(file).function_twin(run, site.line, head, false).is_some();
            if let Some(head) = shape.head.filter(|head| def.is_some() || twin(*head)) {
                if let Some(key) = self.twin_of_the_head(site, head, through_owner)? {
                    let (_, leaf) = self.ends_of(site, asked);
                    let symbols = &self.tables.symbols;
                    let of_class = self.class_level_key(key, leaf).and_then(|key| symbols.get(file, key));
                    def = of_class.or_else(|| self.member_name(key, leaf).and_then(|name| symbols.get(file, name))).copied();
                    let Some(def) = def else { return self.inherited_by_the_twin(site, (key, head), leaf).map(Break) };
                    self.settle_twin(file, def.line);
                }
            }
        }
        if bare_name && own_file && def.is_some_and(|def| def.name == name) && self.tables.class_at.has(file, name) {
            if let Some(key) = self.lexical_twin_key((file, site.line), name, TypeRef { name, file }, TwinSide::Class)? {
                def = self.tables.symbols.get(file, key).copied().or(def);
            }
        }
        if let Some(own) = def.filter(|_| is_qualified && own_file && !rebound) {
            def = self.innermost_in_sight(site, own);
        }
        if site.module_member {
            // The module's own item, never a member of a type that it declares.
            def = def.filter(|def| self.member_class_of(found.file, def).is_none());
            if def.is_none() {
                return Ok(Break(None));
            }
        }
        Ok(Continue(Found { def, ..found }))
    }

    /// Whether the file declares the class outside every namespace.
    // port: src/core/symbol-linker.ts#declaredAtTop@39f0fe7b74e0
    fn declared_at_top(self, file: FileId, name: Text) -> Res<bool> {
        Ok(self.type_paths()?.get(name).is_some_and(|paths| paths.iter().any(|declared| declared.file == file)))
    }

    /// Whether the class around the caller has a member of the head's name whose declared type is not called so: the head is that
    /// member and no class.
    // port: src/core/symbol-linker.ts#ownMemberOfOtherType@8806c24dc34e
    fn own_member_of_other_type(self, site: Site<'m>, asked: &Asked<'m>) -> bool {
        let (run, model) = (self.run, self.run.model());
        let Some(owner) = self.caller_class(site).and_then(Text::said) else { return false };
        let (head, _) = self.ends_of(site, asked);
        for class in asked.analysis.classes.of(model) {
            if run.class_name(class) != owner || site.line < class.line || site.line > class.end_line {
                continue;
            }
            let member = class.properties.of(model).iter().find(|property| property.name == head);
            if let Some(written) = member.and_then(|member| member.r#type).filter(|written| !run.text(*written).is_empty()) {
                return self.receiver_type_name(Some(run.text(written)), asked.analysis.language, false) != Some(head);
            }
        }
        false
    }

    // port: src/core/symbol-linker.ts#classElsewhere@b889a3b699a3
    fn class_elsewhere(self, at: (FileId, u32), written: Text, (name, member): (Text, Text)) -> Res<Elsewhere> {
        let file = at.0;
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let analysis = run.analysis(file);
        let language = analysis.language;
        let path = self.receiver_type_name(Some(texts.get(written)), language, true).map(|path| texts.get(path));
        let of_owner = |path: &&str| before(path, ".", texts.get(name)).is_some() && self.written_through_owner(language, path);
        let Some(path) = path.filter(of_owner) else { return self.class_through_module(at, texts.get(written), (name, member)) };
        if let Some(found) = self.owner_path_type(path, file, Some(analysis.project_id.into()), Some(texts.get(written)))? {
            return Ok(if found.file == file { Elsewhere::Unsaid } else { Elsewhere::In(found) });
        }
        // Where a namespace reads like an owner the head may be that of the file.
        if namespaced_owner_path(run, language) {
            return Ok(Elsewhere::Unsaid);
        }
        let head = texts.keep(path.split('.').next().unwrap_or(""));
        let brings = |import: &ImportInfo| run.specifiers(import).has(head) || self.own_value(import.aliases(model), head).is_some();
        let imported = !analysis.classes.of(model).iter().any(|class| run.class_name(class) == head) && run.imports_of(file).iter().any(brings);
        Ok(if imported { Elsewhere::Outside } else { Elsewhere::Unsaid })
    }

    /// Whether the `member` that the file states for `name` may be another class's of that name: an implementation of a trait
    /// names its type by the last name alone (`impl From<Club> for away::Club`). Only one that the file may write for the type
    /// of another module: of a trait of the project, or with type arguments, none of which is that other type.
    // port: src/core/symbol-linker.ts#implementsFor@11a09fdb4857
    fn implements_for(self, file: FileId, name: Text, member: Text) -> bool {
        let (run, model) = (self.run, self.run.model());
        let class_name = run.texts.get(name);
        let other = |of: &str| match of.contains('<') {
            true => !of.split(|sign: char| !is_word(sign) && sign != ':').any(|part| part.strip_suffix(class_name).is_some_and(|path| path.ends_with("::"))),
            false => run.texts.find(bare_supertype_name(of)).is_some_and(|of| !self.tables.class_files.of(of).is_empty()),
        };
        let mut classes = run.analysis(file).classes.of(model).iter().filter(|class| run.class_name(class) == name);
        classes.any(|class| {
            let methods = class.methods.of(model);
            methods.iter().any(|method| method.name == member && method.trait_impl(model).is_some_and(|of| other(run.text(of))))
        })
    }

    /// The class `name` that the file, which declares a namesake, writes through a module: `away::Club`, `away.Club` where an
    /// import binds `away`.
    // port: src/core/symbol-linker.ts#classThroughModule@2ae2f77d9b05
    fn class_through_module(self, (file, line): (FileId, u32), written: &str, (name, member): (Text, Text)) -> Res<Elsewhere> {
        if !self.tables.class_at.has(file, name) || self.implements_for(file, name, member) {
            return Ok(Elsewhere::Unsaid);
        }
        let scoped = written.contains("::");
        let found = if scoped {
            self.path_type_ref(written, name, file, Some(line))?.map(|file| TypeRef { name, file })
        } else {
            self.through_imported_module(written, file)?
        };
        Ok(match found {
            Told::Is(class) if class.file != file => Elsewhere::In(class),
            // A path that leads to no declaration may be one that the linker cannot follow (`#[path]`, a glob import).
            Told::Nothing if !scoped || self.path_of_library(written, name, file)? => Elsewhere::Outside,
            _ => Elsewhere::Unsaid,
        })
    }

    /// The key of the one of several classes of the file that the head means: the class that the type of the receiver says
    /// (`HomeTable.Entry`), else the one that the scopes around the call hold.
    fn twin_of_the_head(self, site: Site<'m>, head: Text, through_owner: Option<Text>) -> Res<Option<Text>> {
        let (run, file, class) = (self.run, site.file, TypeRef { name: head, file: site.file });
        if let Some(written) = through_owner {
            let path: Vec<Text> = path_to(Some(run.texts.get(written)), run.texts.get(head)).into_iter().map(|part| run.texts.keep(part)).collect();
            if path.len() > 1 {
                if let Some(twin) = self.twin_as_written((file, Some(site.line)), &path, class, TwinSide::Class, None)? {
                    return Ok(Some(class_key(run, &run.analysis(file).classes.of(run.model())[twin as usize])));
                }
            }
        }
        let side = if is_said(site.receiver_type) { TwinSide::Class } else { TwinSide::Object };
        self.lexical_twin_key((file, site.line), head, class, side)
    }

    /// What the twin lacks is a member of its own ancestors: the plain name has that of the other one.
    fn inherited_by_the_twin(self, site: Site<'m>, (key, name): (Text, Text), leaf: Text) -> Res<Option<Link>> {
        let hit = self.find_method_in_class(key, site.file, leaf, Some(site.file), MemberSide::Class, false)?;
        Ok(hit.map(|hit| self.link_through_base(site, hit, name, SymbolLinkStrategy::Inheritance)))
    }

    /// Of several functions of the name some of which stand inside another one: the innermost that the call sees. `None` where
    /// two stand alike.
    fn innermost_in_sight(self, site: Site<'m>, def: SymbolDef) -> Option<SymbolDef> {
        let model = self.run.model();
        let all = self.run.analysis(site.file).functions.of(model);
        if self.functions_named(site.file, site.name).len() < 2 {
            return Some(def);
        }
        let holders = |of: &FunctionInfo| {
            let (line, end_line) = (of.line, of.end_line);
            all.iter().filter(move |other| other.line < line && end_line <= other.end_line)
        };
        let twins = || self.functions_named(site.file, site.name).map(|id: Id<FunctionInfo>| id.of(model));
        if !twins().any(|twin| holders(twin).next().is_some()) {
            return Some(def);
        }
        let in_sight = |twin: &&FunctionInfo| holders(twin).all(|other| other.line <= site.line && site.line <= other.end_line);
        let seen: Vec<_> = twins().filter(in_sight).map(|twin| (holders(twin).count(), twin)).collect();
        let deepest = seen.iter().map(|(depth, _)| *depth).max()?;
        let mut top = seen.iter().filter(|(depth, _)| *depth == deepest).map(|(_, twin)| *twin);
        let (Some(only), None) = (top.next(), top.next()) else { return None };
        let rest = self.rest_of(def);
        if (def.line, rest.end_line) == (only.line, only.end_line) {
            return Some(def);
        }
        Some(self.changed_definition((def.name, only.line, def.flags), crate::tables::Rest { end_line: only.end_line, ..rest.clone() }))
    }

    /// The name as it is written, where the one the import states for it is not defined there.
    pub(super) fn under_its_plain_name(self, site: Site<'m>, asked: &Asked<'m>, mut found: Found) -> Res<Step<Found>> {
        let Site { file, name, .. } = site;
        let &Asked { analysis, is_qualified, .. } = asked;
        if found.def.is_none() && !found.renamed_there && !is_qualified && !asked.bare_is_function {
            found.def = self.symbol_in(found.file, name).copied();
            let hide_receivers = || self.run.states(analysis.language, |facts| facts.bare_calls_hide_receivers);
            if found.def.is_none() && self.several_there(name, asked, found) && asked.internal && found.file == file && hide_receivers() {
                found.def = self.member_of_the_suite(site);
            }
        }
        // Where the only class of the name is one that another class nests, it is reached through that one, unless the file
        // binds the name itself.
        if let Some(def) = found.def.filter(|_| !is_qualified && found.file == file) {
            let apart = self.only_nested_in(file, name) && self.nested_elsewhere(file, def, false);
            if apart && !self.module_assigns(file, name) && !self.nested_in_body(file, name, site.line) {
                return Ok(Break(None));
            }
        }
        Ok(Continue(found))
    }

    /// The member of the one class that the test suite around the caller names, where the body of a test is one of that class.
    fn member_of_the_suite(self, site: Site<'m>) -> Option<SymbolDef> {
        let (run, model) = (self.run, self.run.model());
        let caller = self.find_enclosing_callable(site, site.symbol);
        let suite = caller.and_then(|caller| caller.of(model).test_case).map(|case| case.of(model).path).unwrap_or_default().of(model);
        if suite.is_empty() {
            return None;
        }
        let mut named = run.analysis(site.file).classes.of(model).iter().filter(|class| {
            let has = || class.methods.of(model).iter().any(|method| method.name == site.name && method.is_constructor(model).is_none());
            suite.iter().any(|name| *name == run.class_name(class)) && has()
        });
        let (Some(only), None) = (named.next(), named.next()) else { return None };
        self.member_symbol(TypeRef { name: run.class_name(only), file: site.file }, site.name).copied()
    }

    /// Whether the line stands in the body of the class that nests the name, outside its functions: there the bare name is read.
    // port: src/core/symbol-linker.ts#nestedInBody@19abaea79841
    fn nested_in_body(self, file: FileId, name: Text, line: u32) -> bool {
        let (run, model) = (self.run, self.run.model());
        let classes = run.analysis(file).classes.of(model);
        let Some(owner) = classes_open_at(model, classes, line, true).first().copied() else { return false };
        if self.twins(file).inside_function_of(run, owner, line) {
            return false;
        }
        let nesting = self.class_nesting(file);
        let mut named = nesting.named.of(name);
        named.any(|class| nesting.around[class as usize] == Some(owner) && classes[class as usize].line < line)
    }

    /// `severalHere`: whether several declare the name of a bare call there, so that none is the definition.
    pub(super) fn several_there(self, name: Text, asked: &Asked, found: Found) -> bool {
        asked.bare_name && self.tables.symbols.several_declared(found.file, name)
    }
}
