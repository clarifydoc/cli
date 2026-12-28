//! What a file binds outside of every function, and what such a name is.

use crate::basics::limits::{MAX_INITIALIZER_DEPTH, SELF_HEADS};
use crate::basics::packages::same_directory_package;
use crate::calls::guards::open;
use crate::calls::{BindingOf, FactoryBinding, InScopeBinding};
use crate::groups::keep_last;
use crate::imports::MAX_REEXPORT_DEPTH;
use crate::languages::imports_share_scope;
use crate::name_set::NameSet;
use crate::shape::{is_plain_name, SETUP};
use crate::tables::nested_are_members;
use crate::{Cx, Initializer, Place, Point, Res, Told};
use link_api::Text;
use link_shared::dir_with_slash;
use link_shared::written::is_one_word;
use model::{said, ExportInfoKind, FileAnalysis, FileId, Id, ModuleBindingInfo, Str};
use std::rc::Rc;

/// As many files deep a `require` is followed for the variables of a file.
const MOST_REQUIRES: usize = 3;

impl<'r, 'm> Cx<'r, 'm> {
    /// The bindings of the name in the files that share their scope with this one: a library and its parts, and what an import
    /// puts in scope without a name of its own.
    // port: src/core/symbol-linker.ts#inScopeModuleBindings@db9e6b95b375
    pub(crate) fn in_scope_module_bindings(self, file: FileId, name: Text) -> Res<Rc<[InScopeBinding]>> {
        let key = self.name_key(self.run.language_of(file), name);
        self.caches.rules.names.in_scope_bindings.get_or_try((file, key), || self.collect_in_scope_module_bindings(file, name, key).map(Rc::from))
    }

    // port: src/core/symbol-linker.ts#collectInScopeModuleBindings@6efaf3be0da9
    fn collect_in_scope_module_bindings(self, file: FileId, name: Text, key: Text) -> Res<Vec<InScopeBinding>> {
        let (run, model) = (self.run, self.run.model());
        let mut walk = Walk { cx: self, asker: file, name, key, seen: Vec::new(), found: Vec::new() };
        let libraries = self.scope_libraries(file)?;
        for library in libraries {
            walk.visit(*library, 0, false)?;
        }
        for from in [&[file], libraries].concat() {
            for scope in run.imports_of(from).iter().filter_map(|import| import.in_scope) {
                let scope = scope.of(model);
                let lists = |names: model::List<Str>| names.of(model).iter().any(|listed| Text::from(*listed) == name);
                if scope.shared.is_some() || scope.names.is_some_and(|names| !lists(names)) || scope.except.is_some_and(lists) {
                    continue;
                }
                if let Some(library) = self.import_path(scope.module.into(), from)?.filter(|library| *library != file) {
                    walk.visit(library, 0, true)?;
                }
            }
        }
        Ok(walk.found)
    }

    /// The function that a local is made with which the file imports (`const cup = useCup()`), where the file declares functions
    /// behind the name of the local (`cup.draw`) and none of that name: they are not what the local has.
    // port: src/core/symbol-linker.ts#localFactoryBinding@1f597d076af3
    pub(crate) fn local_factory_binding(self, file: FileId, symbol: Text, name: Text) -> Res<Option<FactoryBinding>> {
        let (run, model) = (self.run, self.run.model());
        let names = self.function_name_index(file)?;
        if !is_plain_name(run.texts.get(name)) || !names.prefixes.contains(name) || names.names.contains(name) {
            return Ok(None);
        }
        let functions = run.analysis(file).functions.of(model);
        let first = |name: &str| functions.iter().find(|function| run.text(function.name) == name);
        let locals =
            [first(run.texts.get(symbol)), first(SETUP)].into_iter().flatten().filter_map(|function| function.local_types).flat_map(|locals| locals.of(model));
        let mut made = locals.filter(|local| Text::from(local.name) == name && said(local.r#type).is_none()).filter_map(|local| local.from.and_then(said));
        let (Some(from), None) = (made.next(), made.next()) else { return Ok(None) };
        let Some((factory, _)) = run.text(from).split_once('(').filter(|(factory, _)| is_plain_name(factory)) else { return Ok(None) };
        let factory = run.texts.keep(factory);
        Ok(self.import_of_factory(file, factory).map(|source| FactoryBinding { factory, source }))
    }

    /// The module that the file imports the function from as a value: neither as a type nor by an import that only runs it.
    // port: src/core/symbol-linker.ts#importOfFactory@45ac62fa533d
    pub(crate) fn import_of_factory(self, file: FileId, factory: Text) -> Option<Text> {
        let (run, model) = (self.run, self.run.model());
        let import = self.import_binding(file, factory, |import| !import.is_type && import.executes(model).is_none() && run.specifiers(import).has(factory));
        import.and_then(|import| said(import.source)).map(Text::from)
    }

    /// What a local is by a class that is read off something (`kit = self.Kit()`, `club.Kit.Badge()`), where a nested class is an
    /// attribute of its owner. Off a value it is what the chain of nested classes and methods leads to, off a class the one that
    /// this class nests. [`Told::Nothing`]: the owner is a class of the project that holds no such one, or only the nested class
    /// of another owner has the name. [`Told::Unsaid`]: the name decides.
    // port: src/core/symbol-linker.ts#memberConstructionPoint@80eaff56d584
    pub(crate) fn member_construction_point(self, place: Place, written: Text, depth: u32) -> Res<Told<Point>> {
        let (run, Place { file, symbol, consumer }) = (self.run, place);
        let (language, path) = (run.language_of(file), run.texts.get(written));
        if !nested_are_members(run, language) || !path.contains('.') || !path.split('.').all(is_one_word) {
            return Ok(Told::Unsaid);
        }
        let steps: Vec<Text> = path.split('.').map(|step| run.texts.keep(step)).collect();
        let of_self = SELF_HEADS.contains(&run.texts.get(steps[0]));
        if !of_self && !self.held_by_value(file, symbol, steps[0])? {
            let class = self.class_by_path(path, file, None)?;
            return Ok(class.map(|class| Point::of_type(class.name, Some(class.file), Text::EMPTY, consumer)));
        }
        let from = Some(run.texts.keep(&[path, "()"].concat()));
        let point = self.initializer_point(place, &Initializer { from, ..Initializer::default() }, depth)?;
        if point.is_some() || depth >= MAX_INITIALIZER_DEPTH {
            return Ok(Told::or_nothing(point));
        }
        let known = match self.receiver_chain_of(run.texts.get(written), Some(language))? {
            None => true,
            Some(owner) if owner.len() == 1 && of_self => self.tables.class_at.has(file, consumer),
            Some(owner) => self.chain_point(place, &owner, depth + 1, false, None, None)?.is_some_and(|owner| owner.type_file.is_some()),
        };
        // The value may be the module of its name, never a module of the package that it hides.
        let (last, package) = steps.split_last().expect("a path has steps");
        let settled = known || self.package_submodule(file, package)?.is_some() || self.name_reaches_nested(*last, file)?;
        Ok(if settled { Told::Nothing } else { Told::Unsaid })
    }

    /// What a bare name is that no local, parameter or field takes: the variable that the file declares outside of every
    /// function, else the exported one of a file that its imports put in scope. A name in the body of the namespace that
    /// declares it comes before a namesake at the top; `at` is the line that says which body. The type is read where the
    /// variable is declared. Two files that type the name differently decide nothing.
    // port: src/core/symbol-linker.ts#moduleBindingPoint@0c4e4e3e4d78
    pub(crate) fn module_binding_point(self, file: FileId, consumer: Text, name: Text, at: Option<u32>) -> Res<Option<Point>> {
        let run = self.run;
        let language = run.language_of(file);
        let key = self.name_key(language, name);
        let bound = |holder: FileId, exported_only: bool| self.binding_called(holder, key, exported_only);
        let lexical = at.and_then(|at| self.innermost_lexical_binding(file, name, at)).map(|binding| InScopeBinding { holder: file, binding });
        if let Some(own) = lexical.or_else(|| bound(file, false)) {
            return self.point_of_binding(own, name, consumer);
        }
        let mut held = self.in_scope_module_bindings(file, name)?.to_vec();
        if run.states(language, |stated| stated.directory_names_shared) {
            // A binding of a test is never read by code that is none.
            let from_test = self.is_test_file(file);
            let beside = self.binding_files_in(language, dir_with_slash(run.path(file))).iter().copied();
            let seen = beside.filter(|other| *other != file && (from_test || !self.is_test_file(*other)) && same_directory_package(run, file, *other));
            held.extend(seen.filter_map(|other| bound(other, false)));
        }
        if run.states(language, |stated| stated.module_bindings_follow_imports) {
            // Nothing is brought in where no file at all exports a variable of the name.
            if self.exported_binding_names().contains(key) {
                held.extend(self.required_module_bindings(file, key)?);
            }
        } else if imports_share_scope(run, language) {
            for import in run.imports_of(file) {
                let holder = self.import_path(import.source.into(), file)?.filter(|holder| *holder != file);
                held.extend(holder.and_then(|holder| bound(holder, true)));
            }
        }
        let mut found: Option<Point> = None;
        for binding in held {
            let Some(point) = self.point_of_binding(binding, name, consumer)? else { return Ok(None) };
            if found.is_some_and(|found| (found.type_name, found.type_file) != (point.type_name, point.type_file)) {
                return Ok(None);
            }
            found = Some(point);
        }
        Ok(found)
    }

    /// The first variable of the file whose name its own language folds to this one.
    fn binding_called(self, holder: FileId, key: Text, exported_only: bool) -> Option<InScopeBinding> {
        let (run, model) = (self.run, self.run.model());
        let own = run.analysis(holder).module_bindings(model).unwrap_or_default();
        let is_it = |own: &ModuleBindingInfo| (own.exported || !exported_only) && self.name_key(run.language_of(holder), own.name.into()) == key;
        own.ids().find(|own| is_it(own.of(model))).map(|binding| InScopeBinding { holder, binding })
    }

    /// The exported variables of the name in the files that the file requires, and in those that they require in turn, three
    /// files deep. Each file is read once, and never the one that asks. The import rule of its language reads the paths of
    /// all of them.
    // port: src/core/symbol-linker.ts#requiredModuleBindings@d6dd5051ef7b
    fn required_module_bindings(self, file: FileId, key: Text) -> Res<Vec<InScopeBinding>> {
        let run = self.run;
        let language = run.language_of(file);
        let rule = run.ask(language).resolve_import()?;
        let (mut found, mut seen, mut frontier) = (Vec::new(), vec![file], vec![file]);
        for _ in 0..MOST_REQUIRES {
            let mut next = Vec::new();
            for from in frontier {
                for import in run.imports_of(from) {
                    let source = Text::from(import.source);
                    let by_rule = match rule {
                        None => None,
                        Some(_) if run.language_of(from) == language => self.resolve_import(from, source, None)?,
                        Some(rule) => rule(from, run.texts.get(source), None, run.imports()),
                    };
                    let holder = match by_rule {
                        None => self.import_path(source, from)?,
                        some => some,
                    };
                    let Some(holder) = holder.filter(|holder| !seen.contains(holder)) else { continue };
                    seen.push(holder);
                    next.push(holder);
                    found.extend(self.binding_called(holder, key, true));
                }
            }
            frontier = next;
        }
        Ok(found)
    }

    fn exported_binding_names(self) -> &'r NameSet {
        let (run, model) = (self.run, self.run.model());
        self.caches.rules.names.exported_bindings.get_or_init(|| {
            let of_file = |file: &'m FileAnalysis| {
                let own = file.module_bindings(model).unwrap_or_default().of(model).iter();
                own.filter(|own| own.exported).map(|own| self.name_key(file.language, own.name.into()))
            };
            run.files().iter().flat_map(of_file).collect()
        })
    }

    /// What the variable is where it is declared: one that a call makes and that states no type is what the callee is declared to
    /// give.
    fn point_of_binding(self, InScopeBinding { holder, binding }: InScopeBinding, name: Text, consumer: Text) -> Res<Option<Point>> {
        let run = self.run;
        let binding = binding.of(run.model());
        let of_module = |point: Point| Point { member: name, consumer, container: Some(false), ..point };
        if let (None, Some(from)) = (said(binding.r#type), binding.from.and_then(said)) {
            // `var a = b.New()` beside `var b = a.New()`: a binding whose initializer reads itself again types nothing.
            let from = Text::from(from);
            let Some(_open) = open(&self.caches.calls.resolving_bindings, BindingOf { file: holder, from }) else { return Ok(None) };
            let place = Place { file: holder, symbol: run.texts.keep(SETUP), consumer: Text::EMPTY };
            return Ok(self.initializer_point(place, &Initializer { from: Some(from), ..Initializer::default() }, 0)?.map(of_module));
        }
        let Some(type_name) = self.receiver_type_name(Some(run.text(binding.r#type)), run.language_of(holder), false) else { return Ok(None) };
        // Written with its package (`*squad.Lineup` beside the file's own `Lineup`) it is the type of the package.
        let project = run.analysis(holder).project_id.into();
        let written = Told::Is(binding.r#type.into());
        let class = self.typed_at_line(holder, Some(binding.line), || self.type_ref_for(type_name, holder, project, None, written))?;
        let (type_name, type_file) = class.map_or((type_name, None), |found| (found.class.name, Some(found.class.file)));
        Ok(Some(of_module(Point::of_type(type_name, type_file, name, consumer))))
    }

    /// The variable that the bare name stands for on the line, of those that the body of a namespace declares: that of the
    /// innermost body.
    // port: src/core/symbol-linker.ts#innermostLexicalBinding@92502b490680
    fn innermost_lexical_binding(self, file: FileId, name: Text, at: u32) -> Option<Id<ModuleBindingInfo>> {
        let model = self.run.model();
        let bindings = self.run.analysis(file).module_bindings(model).unwrap_or_default();
        let lines = |own: Id<ModuleBindingInfo>| {
            let body = own.of(model).lexical?.of(model);
            (body.name == name && (body.line..=body.end_line).contains(&at)).then(|| (body.end_line - body.line, own))
        };
        bindings.ids().filter_map(lines).min_by_key(|(lines, _)| *lines).map(|(_, own)| own)
    }
}

/// The files that are gone through for the bindings of one name.
struct Walk<'r, 'm> {
    cx: Cx<'r, 'm>,
    asker: FileId,
    name: Text,
    key: Text,
    /// A file, and whether only what it exports was looked at.
    seen: Vec<(FileId, bool)>,
    /// One for each file: where a file is seen in both ways, the last one at the place of the first.
    found: Vec<InScopeBinding>,
}

impl Walk<'_, '_> {
    fn visit(&mut self, file: FileId, depth: u32, exported_only: bool) -> Res<()> {
        let (cx, run) = (self.cx, self.cx.run);
        let model = run.model();
        if depth > MAX_REEXPORT_DEPTH || self.seen.contains(&(file, exported_only)) {
            return Ok(());
        }
        self.seen.push((file, exported_only));
        let analysis = run.analysis(file);
        if file != self.asker {
            let bindings = analysis.module_bindings(model).unwrap_or_default();
            let is_it = |own: &model::ModuleBindingInfo| (own.exported || !exported_only) && cx.name_key(analysis.language, own.name.into()) == self.key;
            if let Some((binding, _)) = bindings.ids().zip(bindings.of(model)).find(|(_, own)| is_it(own)) {
                keep_last(&mut self.found, InScopeBinding { holder: file, binding }, |known| known.holder);
            }
        }
        for scope in run.imports_of(file).iter().filter_map(|import| import.in_scope) {
            let scope = scope.of(model);
            if scope.shared.is_some() {
                self.pass(scope.module, file, depth, exported_only)?;
            }
        }
        if exported_only {
            for export in analysis.exports.of(model) {
                let passes_on = export.kind == ExportInfoKind::ReExport && (run.text(export.name) == "*" || Text::from(export.name) == self.name);
                if let Some(source) = said(export.source).filter(|_| passes_on) {
                    self.pass(source, file, depth, true)?;
                }
            }
        }
        Ok(())
    }

    /// The file that this one names, where there is one beside itself.
    fn pass(&mut self, source: Str, file: FileId, depth: u32, exported_only: bool) -> Res<()> {
        match self.cx.import_path(source.into(), file)?.filter(|target| *target != file) {
            Some(target) => self.visit(target, depth + 1, exported_only),
            None => Ok(()),
        }
    }
}
