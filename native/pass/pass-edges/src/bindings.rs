//! Calls through the modules that a generator of bindings writes, each to the function that it runs.

use crate::rules::{Declared, Rule, Rules};
use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, NumberTable, Text};
use link_core::{Cx, Link, LinkForm};
use link_shared::{dir_of, normalize_join, only};
use lookup::LookupMap;
use model::{CallInfo, ClassInfo, Confidence, FileAnalysis, FileId, FunctionInfo, ImportInfoInScope, List, Str, SymbolLinkStrategy};

/// A declaration that a name of a module is bound to.
#[derive(Clone, Copy, PartialEq, Eq)]
struct Bound {
    file: FileId,
    symbol: Text,
    line: u32,
}

/// Names with what they are bound to; None is one that two declarations bind.
type Names = NumberMap<Text, Option<Bound>>;

/// A generated class: what constructing it runs, and its methods.
struct BoundClass {
    own: Bound,
    constructor: Option<Bound>,
    methods: Names,
}

struct Module<'a> {
    path: String,
    rule: Rule<'a>,
    names: Names,
    classes: NumberTable<Text, Option<BoundClass>>,
}

/// The place of a module in [`Modules::all`].
type ModuleId = usize;

/// The generated modules, and the names that an import has for them.
struct Modules<'a> {
    all: Vec<Module<'a>>,
    by_path: LookupMap<String, ModuleId>,
    spelled: LookupMap<String, ModuleId>,
    /// None is a package that two modules share.
    packages: LookupMap<&'a str, Option<ModuleId>>,
}

// port: src/core/foreign-bindings.ts#setBound@26786cbbf66f
// port: src/core/foreign-bindings.ts#sameBound@8e77e7d0e21f
fn set_bound(names: &mut Names, name: Text, bound: Bound) {
    names.entry(name).and_modify(|prior| *prior = prior.filter(|prior| *prior == bound)).or_insert(Some(bound));
}

impl<'a> Modules<'a> {
    fn new(cx: Cx, rules: &'a Rules) -> Self {
        let mut modules = Modules { all: Vec::new(), by_path: LookupMap::new(), spelled: LookupMap::new(), packages: LookupMap::new() };
        for rule in rules.iter() {
            for file in cx.run.files() {
                let Some(path) = rule.module_of(cx.run.path(file.file_path)) else { continue };
                let module = modules.at(path, rule);
                for function in file.functions.of(cx.run.model()) {
                    if let Some(name) = rule.bound_name(&declared(cx, function.name.into(), function.is_exported, function.decorators), None) {
                        let bound = Bound { file: file.file_path, symbol: function.name.into(), line: function.line };
                        set_bound(&mut module.names, cx.run.texts.keep(&name), bound);
                    }
                }
                if rule.binds_classes() {
                    bind_classes(cx, file, rule, module);
                }
            }
        }
        for rule in rules.iter().filter(|rule| rule.binds_classes()) {
            for file in cx.run.files().iter().filter(|file| file.classes.of(cx.run.model()).iter().any(|class| class.extension.is_some())) {
                if let Some(path) = rule.module_of(cx.run.path(file.file_path)) {
                    bind_extensions(cx, file, rule, modules.at(path, rule));
                }
            }
        }
        modules.name_classes();
        modules.spell();
        modules
    }

    fn at(&mut self, path: String, rule: Rule<'a>) -> &mut Module<'a> {
        let Modules { all, by_path, .. } = self;
        let at = *by_path.entry(path).or_insert_with_key(|path| {
            all.push(Module { path: path.clone(), rule, names: Names::default(), classes: NumberTable::default() });
            all.len() - 1
        });
        &mut all[at]
    }

    /// A class answers to its name with its constructor, or with itself.
    fn name_classes(&mut self) {
        for Module { names, classes, .. } in &mut self.all {
            for (name, class) in classes.rows() {
                let bound = class.as_ref().filter(|_| !names.contains_key(name)).map(|class| class.constructor.unwrap_or(class.own));
                names.insert(*name, bound);
            }
        }
    }

    fn spell(&mut self) {
        for (at, Module { path, rule, .. }) in self.all.iter().enumerate() {
            if let Some(prefix) = rule.import_prefix() {
                let within = path.strip_prefix(rule.output()).unwrap_or("");
                self.spelled.insert(format!("{prefix}{within}{}", rule.output_extension()), at);
            }
            for name in rule.package_names() {
                self.packages.entry(name).and_modify(|prior| *prior = prior.filter(|prior| *prior == at)).or_insert(Some(at));
            }
        }
    }

    /// A module whose path is empty is none that an import can name.
    fn with_path(&self, module: Option<ModuleId>) -> Option<ModuleId> {
        module.filter(|at| !self.all[*at].path.is_empty())
    }

    /// The module, and the one name of it, that an import by the name of a package brings in.
    fn by_package<'s>(&self, importer: &str, source: &'s str) -> Option<(ModuleId, Option<&'s str>)> {
        let named = |name: &str| self.with_path(*self.packages.get(name)?).filter(|at| self.all[*at].rule.may_import(importer));
        if let Some(whole) = named(source) {
            return Some((whole, None));
        }
        let (module, member) = source.rsplit_once('.').filter(|(module, member)| !module.is_empty() && !member.contains('/'))?;
        named(module).map(|at| (at, Some(member)))
    }

    /// The module that an import names by its spelling, or by a path with or without its ending.
    fn by_path(&self, importer: &str, source: &str) -> Option<ModuleId> {
        if let Some(spelled) = self.with_path(self.spelled.get(source).copied()) {
            return Some(spelled);
        }
        let is_relative = source.starts_with('.');
        let named = |path: &str| self.by_path.get(path).copied().filter(|at| is_relative || self.all[*at].rule.has_bare_paths());
        let path = normalize_join(dir_of(importer), source);
        if let Some(at) = named(&path) {
            return self.with_path(Some(at));
        }
        let dot = path.rfind('.').filter(|dot| !path[*dot..].contains('/'))?;
        self.with_path(named(&path[..dot])).filter(|at| self.all[*at].rule.output_extension() == &path[dot..])
    }

    fn name(&self, module: ModuleId, name: Text) -> Option<Bound> {
        *self.all[module].names.get(&name)?
    }

    fn class(&self, module: ModuleId, name: Text) -> Option<&BoundClass> {
        self.all[module].classes.get(name)?.as_ref()
    }
}

/// What a rule asks of a declaration.
fn declared<'r>(cx: Cx<'r, '_>, name: Text, is_exported: bool, decorators: List<Str>) -> Declared<'r> {
    let decorators = decorators.of(cx.run.model()).iter().map(|written| cx.run.text(*written)).collect();
    Declared { name: cx.run.texts.get(name), is_exported, decorators }
}

/// The types that a file declares and the rule binds, with the methods beside them.
// port: src/core/foreign-bindings.ts#bindClasses@cf40807c1f91
fn bind_classes(cx: Cx, file: &FileAnalysis, rule: Rule, module: &mut Module) {
    for class in file.classes.of(cx.run.model()).iter().filter(|class| class.extension.is_none()) {
        let symbol = cx.run.class_name(class);
        let Some(name) = rule.bound_class_name(&declared(cx, symbol, class.is_exported, class.decorators)) else { continue };
        let own = Bound { file: file.file_path, symbol, line: class.line };
        let mut bound = BoundClass { own, constructor: None, methods: Names::default() };
        bind_methods(cx, file.file_path, class, rule, &mut bound);
        let name = cx.run.texts.keep(&name);
        match module.classes.get_mut(name) {
            Some(prior) => *prior = prior.take().filter(|prior| (prior.own.file, prior.own.line) == (own.file, own.line)),
            None => module.classes.set(name, Some(bound)),
        }
    }
}

/// The methods of a type that is declared in another file.
fn bind_extensions(cx: Cx, file: &FileAnalysis, rule: Rule, module: &mut Module) {
    let names: Vec<Text> = module.classes.rows().iter().map(|(name, _)| *name).collect();
    for class in file.classes.of(cx.run.model()).iter().filter(|class| class.extension.is_some()) {
        let symbol = cx.run.class_name(class);
        for name in &names {
            if let Some(Some(bound)) = module.classes.get_mut(*name) {
                if bound.own.symbol == symbol && bound.own.file != file.file_path {
                    bind_methods(cx, file.file_path, class, rule, bound);
                }
            }
        }
    }
}

fn bind_methods(cx: Cx, file: FileId, class: &ClassInfo, rule: Rule, into: &mut BoundClass) {
    let class_name = cx.run.class_name(class);
    for method in class.methods.of(cx.run.model()) {
        let bound = Bound { file, symbol: cx.run.texts.member(class_name, method.name), line: method.line };
        let of = declared(cx, method.name.into(), method.is_exported, method.decorators);
        if rule.is_constructor(&of, cx.run.texts.get(class_name)) {
            if method.is_exported {
                into.constructor.get_or_insert(bound);
            }
        } else if let Some(name) = rule.bound_name(&of, Some(cx.run.texts.get(class_name))) {
            set_bound(&mut into.methods, cx.run.texts.keep(&name), bound);
        }
    }
}

/// The class that a type names, without its generics or what wraps a promised one.
// port: src/core/foreign-bindings.ts#typeLeaf@6ca3549bfa6f
fn type_leaf(written: &str) -> Option<&str> {
    let settled = js_regex!(r"^\s*(?:Promise|Awaited)<(.*)>\s*$", "s").first_group(written).unwrap_or(written);
    js_regex!(r"^\s*([\w$]+(?:\.[\w$]+)*)\s*(?:<.*>)?\s*(?:\|\s*(?:null|undefined)\s*)*$", "s").first_group(settled)
}

/// `(await this.index).search` as `this.index.search`.
fn without_await(written: &str) -> Option<String> {
    let parts = js_regex!(r"^\(await\s+([\w$]+(?:\.[\w$]+)*)\)\.([\w$]+)$").exec(written, 0)?;
    Some(format!("{}.{}", parts.get(1)?, parts.get(2)?))
}

/// The modules that a file imports, and what it calls them.
struct Importer<'x, 'r, 'm> {
    cx: Cx<'r, 'm>,
    modules: &'x Modules<'x>,
    file: &'m FileAnalysis,
    /// Each once, in the order in which they come.
    bound: Vec<ModuleId>,
    /// `as contracts`, `* as club`.
    prefixes: NumberMap<Text, ModuleId>,
    /// A name that an import brings in, with the one that the module has for it.
    named: NumberMap<Text, (ModuleId, Text)>,
    /// The modules whose names are in scope, all of them or those that the import says.
    scopes: Vec<(ModuleId, Option<&'m ImportInfoInScope>)>,
    /// What the file declares and what other imports bring in: a class of that name is no generated one.
    own: NumberSet<Text>,
    foreign: NumberSet<Text>,
}

impl<'x, 'r, 'm> Importer<'x, 'r, 'm> {
    /// None for a file that no module reaches.
    fn new(cx: Cx<'r, 'm>, modules: &'x Modules<'x>, file: &'m FileAnalysis) -> Option<Self> {
        let (run, model, path) = (cx.run, cx.run.model(), cx.run.path(file.file_path));
        let bound: Vec<_> = (0..modules.all.len()).filter(|at| modules.all[*at].rule.is_in_module(path)).collect();
        let scopes = bound.iter().map(|at| (*at, None)).collect();
        let (prefixes, named, foreign, own) = Default::default();
        let mut importer = Importer { cx, modules, file, bound, prefixes, named, scopes, own, foreign };
        for import in file.imports.of(model) {
            let source = run.text(import.source);
            if let Some((module, member)) = modules.by_package(path, source) {
                importer.bind(module);
                let Some(member) = member else {
                    importer.scopes.push((module, None));
                    continue;
                };
                let (of, member) = (&modules.all[module], run.texts.keep(member));
                if of.names.contains_key(&member) || of.classes.contains(member) {
                    importer.named.insert(run.specifiers(import).first().unwrap_or(member), (module, member));
                }
                continue;
            }
            let Some(module) = modules.by_path(path, source) else {
                run.specifiers(import).iter().for_each(|name| {
                    importer.foreign.insert(name);
                });
                continue;
            };
            importer.bind(module);
            let in_scope = import.in_scope.map(|scope| scope.of(model));
            importer.scopes.extend(in_scope.map(|scope| (module, Some(scope))));
            for name in run.specifiers(import).iter() {
                let exported = cx.own_value(import.aliases(model), name).unwrap_or(name);
                // A name that the module binds is that function; any other name is a prefix.
                if !import.is_namespace && !import.is_default && modules.all[module].names.contains_key(&exported) {
                    importer.named.insert(name, (module, exported));
                } else if import.is_namespace
                    || (in_scope.is_none() && !import.is_default && run.texts.get(name).starts_with(|c: char| c.is_ascii_lowercase() || c == '_'))
                {
                    importer.prefixes.insert(name, module);
                }
            }
        }
        if importer.bound.is_empty() {
            return None;
        }
        let functions = file.functions.of(model).iter().map(|function| function.name.into());
        let classes = file.classes.of(model).iter().filter(|class| class.extension.is_none()).map(|class| run.class_name(class));
        importer.own = functions.chain(classes).collect();
        Some(importer)
    }

    fn bind(&mut self, module: ModuleId) {
        if !self.bound.contains(&module) {
            self.bound.push(module);
        }
    }

    /// A text that nobody holds is no name that is bound.
    fn text(&self, text: &str) -> Option<Text> {
        self.cx.run.texts.find(text)
    }

    /// The generated class that a type names in this file: one that is imported by name, one through a namespace, or the one
    /// that the modules of the file declare.
    fn class_named(&self, written: &str) -> Option<&'x BoundClass> {
        let leaf = type_leaf(written)?;
        if let Some((prefix, class)) = leaf.rsplit_once('.') {
            return self.modules.class(*self.prefixes.get(&self.text(prefix)?)?, self.text(class)?);
        }
        let leaf = self.text(leaf)?;
        if let Some((module, exported)) = self.named.get(&leaf) {
            return self.modules.class(*module, *exported);
        }
        if self.own.contains(&leaf) || self.foreign.contains(&leaf) {
            return None;
        }
        only(self.bound.iter().filter_map(|module| self.modules.class(*module, leaf)))
    }

    /// The type that a function states for a local or a parameter, where it states one.
    fn type_of_local(&self, function: &FunctionInfo, name: Text) -> Option<&'m str> {
        let model = self.cx.run.model();
        let locals = function.local_types.map_or(&[][..], |locals| locals.of(model)).iter().map(|local| (local.name, Some(local.r#type)));
        let params = function.params.of(model).iter().map(|param| (param.name, param.r#type));
        let mut stated = locals.chain(params).filter(|(of, _)| *of == name).filter_map(|(_, written)| model::said(written));
        let first = stated.next()?;
        stated.all(|written| written == first).then(|| self.cx.run.text(first))
    }

    /// The member of a module that is loaded in place: the call names the module as its target.
    fn loaded(&self, call: &CallInfo) -> Option<Bound> {
        let (run, target) = (self.cx.run, model::said(call.target)?);
        if run.text(call.name).contains('.') {
            return None;
        }
        self.modules.name(self.modules.by_path(run.path(self.file.file_path), run.text(target))?, call.name.into())
    }

    fn target(&self, written: &str, function: &FunctionInfo, owner: Option<&ClassInfo>) -> Option<Bound> {
        let settled = without_await(written);
        let name = settled.as_deref().unwrap_or(written);
        match name.split('.').collect::<Vec<_>>()[..] {
            [name] => self.in_scope(self.text(name)?),
            [head, member] => {
                let (of, member) = (self.text(head)?, self.text(member)?);
                if let Some(module) = self.prefixes.get(&of) {
                    return self.modules.name(*module, member);
                }
                let class = if self.named.contains_key(&of) {
                    self.class_named(head)
                } else {
                    let typed = self.type_of_local(function, of).and_then(|written| self.class_named(written));
                    typed.or_else(|| self.class_named(head).filter(|_| head.starts_with(|c: char| c.is_ascii_uppercase())))
                };
                *class?.methods.get(&member)?
            }
            [head, second, member] => {
                let (second, member) = (self.text(second)?, self.text(member)?);
                let class = match self.text(head).and_then(|head| self.prefixes.get(&head)) {
                    Some(module) => self.modules.class(*module, second),
                    None if head == "this" => {
                        let model = self.cx.run.model();
                        let field = owner?.properties.of(model).iter().find(|property| property.name == second)?;
                        self.class_named(self.cx.run.text(model::said(field.r#type)?))
                    }
                    None => None,
                };
                *class?.methods.get(&member)?
            }
            _ => None,
        }
    }

    /// A function by its name alone.
    fn in_scope(&self, name: Text) -> Option<Bound> {
        if let Some((module, exported)) = self.named.get(&name) {
            return self.modules.name(*module, *exported);
        }
        if self.own.contains(&name) {
            return None;
        }
        let model = self.cx.run.model();
        let lists = |names: List<Str>| names.of(model).iter().any(|listed| *listed == name);
        let is_open = |scope: Option<&ImportInfoInScope>| scope.is_none_or(|scope| scope.names.is_none_or(lists) && !scope.except.is_some_and(lists));
        only(self.scopes.iter().filter(|(_, scope)| is_open(*scope)).filter_map(|(module, _)| self.modules.name(*module, name)))
    }

    /// The functions and the methods of the file, by the name that each has as a caller.
    fn callers(&self) -> Vec<(Text, &'m FunctionInfo, Option<&'m ClassInfo>)> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let functions = self.file.functions.of(model).iter().map(|function| (function.name.into(), function, None));
        let methods = self.file.classes.of(model).iter().flat_map(|class| {
            let named = move |method: &'m FunctionInfo| (run.texts.member(run.class_name(class), method.name), method, Some(class));
            class.methods.of(model).iter().map(named)
        });
        functions.chain(methods).collect()
    }

    fn add_links(&self, links: &mut Vec<Link>) {
        let callers = self.callers();
        let (mut seen, mut twice) = (NumberSet::default(), NumberSet::default());
        for (symbol, ..) in &callers {
            if !seen.insert(*symbol) {
                twice.insert(*symbol);
            }
        }
        for (symbol, function, owner) in callers {
            self.links_of(function, symbol, owner, twice.contains(&symbol), links);
        }
    }

    fn links_of(&self, function: &FunctionInfo, symbol: Text, owner: Option<&ClassInfo>, has_twin: bool, links: &mut Vec<Link>) {
        for call in function.calls.of(self.cx.run.model()) {
            let Some(hit) = self.loaded(call).or_else(|| self.target(self.cx.run.text(call.name), function, owner)) else { continue };
            // Two methods of one name are two callers: the id that the link gets last tells them apart.
            let id = has_twin.then(|| self.cx.function_containing(self.file.file_path, symbol, call.line, None));
            links.push(Link {
                twin: id.filter(|id| *id != symbol),
                source_symbol: symbol,
                source_line: call.line,
                call_name: call.name.into(),
                target_file: hit.file,
                target_symbol: hit.symbol,
                target_line: hit.line,
                strategy: SymbolLinkStrategy::DispatchOf(Str::FOREIGN_BINDING),
                confidence: Some(Confidence::Extracted),
                form: LinkForm::Made,
                ..Link::blank(self.file.file_path)
            });
        }
    }
}

/// The links from each call through a generated module to the function that it runs. A name that two files bind in one module
/// means neither.
// port: src/core/foreign-bindings.ts#foreignBindingLinks@706738c6c91d
pub(crate) fn foreign_binding_links(cx: Cx, rules: &Rules) -> Vec<Link> {
    let mut links = Vec::new();
    let modules = Modules::new(cx, rules);
    if modules.all.is_empty() {
        return links;
    }
    for importer in cx.run.files().iter().filter_map(|file| Importer::new(cx, &modules, file)) {
        importer.add_links(&mut links);
    }
    links
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_class_that_a_type_names() {
        let types =
            ["SquadIndex", "Promise<SquadIndex>", " cup.SquadIndex<Kit> | null | undefined", "Awaited<Promise<Kit>>", "SquadIndex | Kit", "Map<A>.B", "[]"];
        assert_eq!(types.map(type_leaf), [Some("SquadIndex"), Some("SquadIndex"), Some("cup.SquadIndex"), Some("Promise"), None, None, None]);
    }

    #[test]
    fn a_promised_receiver_settles() {
        assert_eq!(without_await("(await this.index).search").as_deref(), Some("this.index.search"));
        assert_eq!(without_await("(await load()).search"), None);
        assert_eq!(without_await("this.index.search"), None);
    }
}
