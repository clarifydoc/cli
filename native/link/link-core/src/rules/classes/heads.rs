//! What the first name of a call may mean before it is taken for a class: a value of the caller, a module, a library's class.

use crate::languages::nested_needs_owner;
use crate::packages::from_import_root;
use crate::tables::TypeRef;
use crate::{Cx, InFile, Res, Site, Told};
use link_api::{NumberMap, Text};
use link_shared::written::{is_capitalized, is_word};
use model::{says, FileId, FunctionInfo, Id, ImportInfo, ManifestFactsHas, PropertyInfo, PropertyInfoVisibility, Str};
use std::iter::once;

/// How far up the bases of a class are followed (`MAX_BASE_DEPTH`).
const MOST_BASES: usize = 8;

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether the name of a call keeps only the last names of a path of values, in a language where such a path never names
    /// a type: there is no class in it to find.
    // port: src/core/symbol-linker.ts#cutNameNamesNoType@ac125783ab59
    pub(crate) fn cut_name_names_no_type(self, site: Site<'m>) -> Res<bool> {
        Ok(site.receiver_cut(self.run.model()).is_some() && self.run.states(self.run.language_of(site.file), |stated| stated.value_paths_name_no_type))
    }

    /// A class name as the tables have it: one with its namespace (`\App\Other\Garage`) by its last name.
    // port: src/core/symbol-linker.ts#simpleClassName@3466d0c43e46
    pub(crate) fn simple_class_name(self, file: FileId, written: Text) -> Res<Text> {
        let name = self.run.texts.get(written);
        let last = self.evidence_separator(file).and_then(|separator| name.rsplit_once(separator)).map(|(_, last)| last);
        Ok(last.map_or(written, |last| self.run.texts.keep(last)))
    }

    /// What stands between the namespaces of a class name where a language finds classes by what the file says of them.
    pub(super) fn evidence_separator(self, file: FileId) -> Option<&'m str> {
        let run = self.run;
        let rule = run.facts_for(run.language_of(file))?.class_names_by_evidence?;
        Some(run.text(rule.of(run.model()).separator)).filter(|separator| !separator.is_empty())
    }

    /// The names of the call with the first as the source writes it: `::Club` for `::Club.find(id)`, where constants are looked
    /// up by their scopes.
    // port: src/core/symbol-linker.ts#scopedHead@85011344c9c4
    pub(crate) fn scoped_head(self, site: Site<'m>, parts: &[Text]) -> Res<Vec<Text>> {
        let Some((head, rest)) = parts.split_first() else { return Ok(Vec::new()) };
        if !self.written_from_top(site)? {
            return Ok(parts.to_vec());
        }
        let head = self.run.texts.keep(&["::", self.run.texts.get(*head)].concat());
        Ok(once(head).chain(rest.iter().copied()).collect())
    }

    /// Whether a parameter of the caller has a type that is written through a path (`const garage::bench::gear&`) and names no
    /// class of the project, which declares classes of that name in namespaces. A declaration in a namespace that ends in the
    /// qualifier answers the path, also where two of them leave the choice open.
    // port: src/core/symbol-linker.ts#paramTypedThroughForeignPath@155edb6beeaf
    pub(crate) fn param_typed_through_foreign_path(self, file: FileId, symbol: Text, name: Text) -> Res<bool> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(file));
        let Some(function) = self.enclosing_callable(file, symbol)? else { return Ok(false) };
        let Some(param) = function.of(model).params.of(model).iter().find(|param| param.name == name) else { return Ok(false) };
        let written = param.type_as_written.map(|written| run.text(written)).filter(|written| !written.is_empty());
        let stated = param.r#type.map(|stated| run.text(stated)).filter(|stated| !stated.is_empty());
        let (Some(written), Some(stated)) = (written, stated) else { return Ok(false) };
        let Some(leaf) = self.receiver_type_name(Some(stated), language, false).and_then(Text::said) else { return Ok(false) };
        let Some(path) = self.written_type_path(Some(written), run.texts.get(leaf), language) else { return Ok(false) };
        if self.namespaced_type_ref(&path, file, Some(&|| self.namespace_scope(file, symbol)))? != Told::Nothing {
            return Ok(false);
        }
        let Some((qualifier, last)) = path.rsplit_once("::") else { return Ok(true) };
        Ok(!run.texts.find(last).is_some_and(|last| self.declared_under(last, qualifier)))
    }

    /// Whether a class of the name is declared in a namespace that ends in the qualifier (`league::Club` in `home::league`).
    // port: src/core/symbol-linker.ts#declaredUnder@b7dbaee2e16f
    pub(crate) fn declared_under(self, name: Text, qualifier: &str) -> bool {
        self.tables.class_files.of(name).iter().any(|file| {
            let namespace = self.class_info(TypeRef { name, file: *file }).and_then(|class| self.run.class_namespace(class));
            let around = namespace.and_then(|namespace| self.run.texts.get(namespace).strip_suffix(qualifier));
            around.is_some_and(|around| around.is_empty() || around.ends_with("::"))
        })
    }

    /// Whether the caller has a parameter or a local of the name with another type, which the head of a call is before a class
    /// of that name. Where a language states no more, only a type that is written and ends in another name says so, and no
    /// type that the class of the name is one of.
    // port: src/core/symbol-linker.ts#localHidesClassHead@672f62ad8086
    pub(crate) fn local_hides_class_head(self, file: FileId, symbol: Text, name: Text) -> Res<bool> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(file));
        let Some(function) = self.enclosing_callable(file, symbol)? else { return Ok(false) };
        let as_type = |stated: Str| match self.receiver_type_name(Some(run.text(stated)), language, false).and_then(Text::said) {
            Some(name) => run.texts.get(name),
            None => run.text(stated),
        };
        let states = |stated: Option<Str>| stated.filter(|stated| says(Some(*stated)));
        let params = |of: &dyn Fn(Option<Str>) -> bool| function.of(model).params.of(model).iter().any(|param| param.name == name && of(param.r#type));
        let locals = |of: &dyn Fn(Option<Str>) -> bool| self.locals_in_sight(symbol, function).any(|local| local.name == name && of(Some(local.r#type)));
        let untyped = || self.has_untyped_local(function, name);
        if !run.states(language, |stated| stated.bare_member_receivers) {
            let other = |stated: Option<Str>| {
                let leaf = states(stated).map_or("", |stated| last_identifier(as_type(stated).split('<').next().unwrap_or_default()));
                !leaf.is_empty() && leaf != run.texts.get(name) && !self.namesake_is_of_type(name, run.texts.keep(leaf))
            };
            return Ok(params(&other) || self.param_typed_through_foreign_path(file, symbol, name)? || locals(&other) || untyped());
        }
        let typed = |stated: Option<Str>| states(stated).is_none_or(|stated| as_type(stated) != run.texts.get(name));
        Ok(params(&typed) || locals(&typed) || untyped())
    }

    /// Whether the function has a local of the name whose type its reader could not tell.
    fn has_untyped_local(self, function: Id<FunctionInfo>, name: Text) -> bool {
        let model = self.run.model();
        function.of(model).untyped_locals(model).unwrap_or_default().of(model).iter().any(|local| Text::from(*local) == name)
    }

    /// Whether the call begins with a class that the file takes from a library, where a package holds top-level classes only.
    /// A parameter, a local or a field of the name goes before it, and a name without its first parts says nothing. Where a
    /// value may give a class another name, an import has to name it by a path that is certainly a library's.
    // port: src/core/symbol-linker.ts#namesLibraryClassHead@b17b9919f4ea
    pub(crate) fn names_library_class_head(self, site: Site<'m>, name: Text) -> Res<bool> {
        let (run, file) = (self.run, site.file);
        let language = run.language_of(file);
        if site.receiver_cut(run.model()).is_some()
            || !nested_needs_owner(run, language)
            || self.tables.class_files.of(name).is_empty()
            || !self.imported_library_class(file, name, None)?
        {
            return Ok(false);
        }
        let spells = |import: &ImportInfo| self.import_names_type(import, name) && self.spells_library_path(file, import, name);
        if run.states(language, |stated| stated.values_rename_types) && !run.imports_of(file).iter().any(spells) {
            return Ok(false);
        }
        Ok(!self.value_named_nearer(file, site.symbol, name)?)
    }

    /// Whether the path by which the import names a class certainly begins at a package of a library, where an import may run
    /// through a value too: at one that the language lists, or at two packages or more that are none of the project's.
    // port: src/core/symbol-linker.ts#spellsLibraryPath@7b3745f54079
    fn spells_library_path(self, file: FileId, import: &ImportInfo, name: Text) -> bool {
        let (run, model) = (self.run, self.run.model());
        let written = from_import_root(run.text(import.source));
        let path = written.strip_suffix(run.texts.get(name)).and_then(|path| path.strip_suffix('.')).unwrap_or(written);
        if self.under_project_package(path) {
            return false;
        }
        let names: Vec<&str> = path.split('.').collect();
        let analysis = run.analysis(file);
        if analysis.classes.of(model).iter().any(|class| class.properties.of(model).iter().any(|property| run.text(property.name) == names[0])) {
            return false;
        }
        let listed = run.facts_for(analysis.language).and_then(|stated| stated.external_module_prefixes).unwrap_or_default().of(model);
        let below = [path, "."].concat();
        if listed.iter().any(|prefix| below.starts_with(run.text(*prefix))) {
            return true;
        }
        let segments = self.caches.rules.classes.package_segments.get_or_init(|| {
            let packages = run.files().iter().filter_map(|file| file.package_name(model)).map(|package| run.text(package));
            packages.flat_map(|package| package.split('.').skip(1)).map(|name| run.texts.keep(name)).collect()
        });
        names.len() >= 2 && !names.iter().any(|name| is_capitalized(name)) && !run.texts.find(names[0]).is_some_and(|first| segments.contains(first))
    }

    /// Whether a value has the name nearer to the caller than a class of another file: one of the caller
    /// ([`Cx::shadowed_by_scope`]), a local without a type, or a field of a type whose members an import brings.
    // port: src/core/symbol-linker.ts#valueNamedNearer@e8be7f9370f0
    pub(crate) fn value_named_nearer(self, file: FileId, symbol: Text, name: Text) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        if self.shadowed_by_scope(file, symbol, name)? || self.enclosing_callable(file, symbol)?.is_some_and(|function| self.has_untyped_local(function, name))
        {
            return Ok(true);
        }
        Ok(run.imports_of(file).iter().filter(|import| import.glob(model).is_some()).any(|import| {
            let source = run.text(import.source);
            let Some(owner) = run.texts.find(source.rsplit('.').next().unwrap_or_default()) else { return false };
            let path = from_import_root(source);
            self.tables.class_files.of(owner).iter().any(|holder| {
                let has_field = |class: &model::ClassInfo| class.properties.of(model).iter().any(|property| property.name == name);
                self.declared_path_of(*holder, owner).is_some_and(|declared| run.texts.get(declared) == path)
                    && run.analysis(*holder).classes.of(model).iter().any(|class| run.class_name(class) == owner && has_field(class))
            })
        }))
    }

    /// Whether a parameter or a typed local of the caller has the name, or a field of its class or of an ancestor: what a
    /// package path begins with is a member then.
    // port: src/core/symbol-linker.ts#shadowedByScope@c2d9358030fa
    pub(crate) fn shadowed_by_scope(self, file: FileId, symbol: Text, name: Text) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        if self.shadowed_locally(file, symbol, name)? {
            return Ok(true);
        }
        let owner = run.texts.get(symbol).split_once('.').map(|(owner, _)| owner).filter(|owner| !owner.is_empty() && !owner.starts_with("route:"));
        let Some(class) = owner.and_then(|owner| self.class_of(TypeRef { name: run.texts.find(owner)?, file })) else { return Ok(false) };
        Ok(class.of(model).properties.of(model).iter().any(|property| property.name == name) || self.inherited_field((file, class), name)?.is_some())
    }

    /// The field of the name that an ancestor of the class declares with a type, one that its heirs see. None whose type is
    /// written over the ancestor's own type parameters.
    // port: src/core/symbol-linker.ts#inheritedFieldWalk@de794d82aab4
    pub(crate) fn inherited_field(self, class: InFile<model::ClassInfo>, name: Text) -> Res<Option<&'m PropertyInfo>> {
        let (run, model) = (self.run, self.run.model());
        let (mut near, mut at) = class;
        let mut seen = Vec::new();
        for _ in 0..MOST_BASES {
            let Some(written) = at.of(model).extends.filter(|base| says(Some(*base))).map(|base| run.text(base)) else { break };
            let Some((base, _)) = self.parse_generic_type(written)? else { return Ok(None) };
            let Some(file) = self.file_of_supertype(written, near, Some(at), Some(base))? else { return Ok(None) };
            let Some(declared) = self.class_of(TypeRef { name: self.declared_type_name(file, base)?, file }) else { return Ok(None) };
            let known = (file, run.class_name(declared.of(model)));
            if seen.contains(&known) {
                return Ok(None);
            }
            seen.push(known);
            if let Some(field) = declared.of(model).properties.of(model).iter().find(|property| property.name == name) {
                return Ok(Some(field).filter(|field| self.is_inherited(declared.of(model), field)));
            }
            (near, at) = (file, declared);
        }
        Ok(None)
    }

    fn is_inherited(self, owner: &model::ClassInfo, field: &PropertyInfo) -> bool {
        let (run, model) = (self.run, self.run.model());
        let Some(stated) = field.r#type.filter(|stated| says(Some(*stated))) else { return false };
        if field.visibility.is_some_and(|visibility| visibility == PropertyInfoVisibility::Private) || field.is_static {
            return false;
        }
        let parameters = [owner.type_parameters(model), owner.type_parameter_names(model)].map(|names| names.unwrap_or_default().of(model));
        !run.text(stated).split(|c| !is_word(c)).any(|word| parameters.iter().any(|names| names.iter().any(|name| run.text(*name) == word)))
    }

    /// The module that an `alias` in what a used module gives its users (however deep) makes of the name on the line. None
    /// where the file uses no such module.
    // port: src/core/symbol-linker.ts#injectedAlias@e5e27bb379db
    pub(crate) fn injected_alias(self, file: FileId, head: Text, line: u32) -> Res<Option<Text>> {
        let (run, model) = (self.run, self.run.model());
        for class in run.analysis(file).classes.of(model).iter().filter(|class| class.line <= line && line <= class.end_line) {
            for mixin in class.mixins(model).unwrap_or_default().of(model).iter().filter(|mixin| mixin.injected_only.is_some()) {
                let mut modules = Vec::new();
                self.injected_modules(mixin.name.into(), file, &mut NumberMap::default(), &mut modules)?;
                let alias = modules.iter().find_map(|(_, module)| self.own_value(module.injected_aliases(model), head).and_then(Text::said));
                if alias.is_some() {
                    return Ok(alias);
                }
            }
        }
        Ok(None)
    }

    /// Whether the linker sees nothing that the file imports, by path or by package. Never where the loader of a language
    /// says what a file reaches by the names that it uses: none is evidence there too.
    // port: src/core/symbol-linker.ts#importsNothing@03ef9f4c8abc
    pub(crate) fn imports_nothing(self, file: FileId) -> Res<bool> {
        if self.run.gives(self.run.language_of(file), ManifestFactsHas::AutoloadedFiles) {
            return Ok(false);
        }
        Ok(self.imported_files_of(file)?.is_empty() && self.imported_projects_of(file)?.is_empty() && self.package_scope_of(file)?.is_empty())
    }
}

/// The last identifier in a text (`const basic_gear&` gives `basic_gear`), empty for none.
// port: src/core/symbol-linker.ts#lastIdentifier@7c0e41b6f1e7
pub(super) fn last_identifier(text: &str) -> &str {
    let is_part = |c: char| is_word(c) || c == '$';
    let end = text.trim_end_matches(|c| !is_part(c));
    &end[end.trim_end_matches(is_part).len()..]
}
