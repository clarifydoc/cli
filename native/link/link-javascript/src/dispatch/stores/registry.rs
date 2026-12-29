//! The Vuex stores of a project: which files build one, the modules of each by their namespace, and which one an app uses.

use super::factories::{factory_actions, FactoryActions, Section};
use super::names::{imported_name, local_name};
use crate::prop_values::at_key;
use link_api::{NotAnswered, NumberMap, NumberSet, NumberTable, PerFile, Res, Stop, Text};
use link_shared::dispatch::DispatchCx;
use link_shared::shared_directories;
use model::{FileAnalysis, FileId, Id, ShapeExpr, StoreShapes};
use std::rc::Rc;

/// How deep the modules of a module are followed.
const MAX_MODULES_DEEP: u32 = 6;

/// What JavaScript gives every object. The TypeScript asks the values of a file for a name without a look at whose they are, and
/// comes to one of these functions, of which it then reads the arguments.
const OF_EVERY_OBJECT: [&str; 11] = [
    "constructor",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "toString",
    "valueOf",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
];

/// A module of a store: its file and the name that this exports it under.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Module {
    pub file: FileId,
    pub exported: Text,
}

/// A root store, by its place among them.
pub type Root = usize;

/// The stores of the files that a resolver sees, made once for all resolvers that ask for them.
#[derive(Default)]
pub struct Registry {
    /// The files whose module some store registers.
    registered: NumberSet<FileId>,
    /// The stores that no other one registers.
    roots: Vec<FileId>,
    /// The modules of each root by their namespace (`club/players`).
    trees: Vec<NumberTable<Text, Module>>,
    /// The modules that a file belongs to, also as one that the module imports. One that it imports twice counts twice.
    owners: NumberMap<FileId, Vec<(Root, Text)>>,
    /// The files that mount an app.
    mounts: Vec<FileId>,
    files_of: PerFile<Vec<FileId>>,
    reached: PerFile<NumberSet<FileId>>,
    preferred: PerFile<Vec<Root>>,
}

/// The stores, for one resolver.
pub struct Stores<'c, 'r, 'm> {
    pub cx: &'c DispatchCx<'r, 'm>,
    registry: Rc<Registry>,
}

/// What a file says of the stores that it builds.
pub fn shapes_of<'m>(cx: &DispatchCx<'_, 'm>, file: FileId) -> Option<&'m StoreShapes> {
    cx.run.analysis(file).store_shapes(cx.run.model()).map(|shapes: Id<StoreShapes>| shapes.of(cx.run.model()))
}

/// Whether a module says `namespaced: true` of itself: only then its getters and actions answer to its name alone.
pub fn is_namespaced(cx: &DispatchCx, module: Module) -> bool {
    let shapes = shapes_of(cx, module.file);
    let named = shapes.and_then(|shapes| shapes.namespaced).unwrap_or_default().of(cx.run.model());
    !named.is_empty() && [module.exported, local_name(cx, module.file, module.exported)].iter().any(|name| named.iter().any(|named| *named == *name))
}

/// The tables that a table of the file spreads in (`mutations: { ...baseMutations }`).
pub fn spread_in<'m>(cx: &DispatchCx<'_, 'm>, file: FileId, table: Text) -> impl Iterator<Item = Text> + use<'m> {
    let spreads = shapes_of(cx, file).and_then(|shapes| at_key(cx.run, shapes.spreads, table));
    spreads.map_or(&[][..], |names| names.of(cx.run.model())).iter().map(|name| Text::from(*name))
}

/// The module that a store registers under a name (`modules: { club: clubStore }`).
fn module_named(cx: &DispatchCx, store: &FileAnalysis, name: Text) -> Result<Option<Module>, NotAnswered> {
    let mut modules = store.store_modules(cx.run.model()).unwrap_or_default().of(cx.run.model()).iter();
    let Some(module) = modules.find(|module| module.name == name) else { return Ok(None) };
    Ok(imported_name(cx, store.file_path, module.r#ref.into())?.map(|(file, exported)| Module { file, exported }))
}

impl Registry {
    // port: src/extractors/plugins/javascript/vuex.ts#vuexStores@7a38af40e8d6
    fn of(cx: &DispatchCx) -> Result<Self, NotAnswered> {
        let model = cx.run.model();
        let registers = |file: &&FileAnalysis| file.store_modules(model).is_some_and(|modules| !modules.is_empty());
        let builds = |file: &&FileAnalysis| !registers(file) && shapes_of(cx, file.file_path).is_some_and(|shapes| shapes.root.is_some());
        let mut stores = Registry::default();
        for store in cx.files().filter(registers) {
            for module in store.store_modules(model).unwrap_or_default().of(model) {
                if let Some(module) = module_named(cx, store, module.name.into())? {
                    stores.registered.insert(module.file);
                }
            }
        }
        // A store without modules is a root too: its own state, mutations and actions are all of it.
        let stores_of_all = cx.files().filter(registers).chain(cx.files().filter(builds)).map(|file| file.file_path);
        stores.roots = stores_of_all.filter(|file| !stores.registered.contains(file)).collect();
        for root in 0..stores.roots.len() {
            stores.trees.push(NumberTable::default());
            stores.walk(cx, root, stores.roots[root], None, 0)?;
        }
        stores.mounts = cx.files().filter(|file| file.app_mount(model).is_some()).map(|file| file.file_path).collect();
        Ok(stores)
    }

    fn walk(&mut self, cx: &DispatchCx, root: Root, file: FileId, above: Option<Text>, depth: u32) -> Result<(), NotAnswered> {
        let store = cx.run.analysis(file);
        for registered in store.store_modules(cx.run.model()).unwrap_or_default().of(cx.run.model()) {
            let name = Text::from(registered.name);
            let Some(module) = module_named(cx, store, name)? else { continue };
            let namespace = above.map_or(name, |above| cx.run.texts.keep(&[cx.run.texts.get(above), "/", cx.run.texts.get(name)].concat()));
            if self.trees[root].contains(namespace) {
                continue;
            }
            self.trees[root].set(namespace, module);
            for file in self.files_of(cx, module.file)?.to_vec() {
                self.owners.entry(file).or_default().push((root, namespace));
            }
            if depth < MAX_MODULES_DEEP {
                self.walk(cx, root, module.file, namespace.said(), depth + 1)?;
            }
        }
        Ok(())
    }

    fn files_of(&self, cx: &DispatchCx, module: FileId) -> Result<&[FileId], NotAnswered> {
        let files = self.files_of.of_or_try(cx.run, module, || {
            let mut files = vec![module];
            for import in cx.run.imports_of(module) {
                files.extend(cx.resolve_target(cx.run.text(import.source), module)?);
            }
            Ok(files)
        });
        files.map(Vec::as_slice)
    }
}

impl<'c, 'r, 'm> Stores<'c, 'r, 'm> {
    /// None where the files build no store.
    pub fn of(cx: &'c DispatchCx<'r, 'm>) -> Result<Option<Self>, NotAnswered> {
        let registry = cx.seen.once(|| Registry::of(cx))?;
        Ok(Some(Stores { cx, registry }).filter(|stores| !stores.registry.roots.is_empty()))
    }

    /// The root stores.
    pub fn roots(&self) -> &[FileId] {
        &self.registry.roots
    }

    /// Whether some store registers a module of the file.
    pub fn is_registered(&self, file: FileId) -> bool {
        self.registry.registered.contains(&file)
    }

    /// The modules of a root by their namespace.
    pub fn tree(&self, root: Root) -> &NumberTable<Text, Module> {
        &self.registry.trees[root]
    }

    /// The modules that a file belongs to.
    pub fn owners(&self, file: FileId) -> &[(Root, Text)] {
        self.registry.owners.get(&file).map_or(&[], Vec::as_slice)
    }

    /// The files that what a module declares may be written in: its own and those that it imports.
    pub fn files_of(&self, module: FileId) -> Result<&[FileId], NotAnswered> {
        self.registry.files_of(self.cx, module)
    }

    /// Those without the files of other modules, which it imports to register them.
    pub fn own_files_of(&self, module: FileId) -> Result<impl Iterator<Item = FileId> + use<'_, 'c, 'r, 'm>, NotAnswered> {
        Ok(self.files_of(module)?.iter().copied().filter(move |file| *file == module || !self.is_registered(*file)))
    }

    /// The root stores that the app of a file uses: those that the file which mounts it reaches, where that reaches the file too, or else
    /// the one that has more folders in common with the file than all others.
    pub fn preferred(&self, caller: FileId) -> Result<&[Root], NotAnswered> {
        let preferred = self.registry.preferred.of_or_try(self.cx.run, caller, || {
            let mut roots = Vec::new();
            for mount in &self.registry.mounts {
                if self.reached(*mount)?.contains(&caller) {
                    self.roots_of(*mount)?.into_iter().for_each(|root| {
                        if !roots.contains(&root) {
                            roots.push(root)
                        }
                    });
                }
            }
            if !roots.is_empty() {
                return Ok(roots);
            }
            let path = self.cx.run.path(caller);
            let shared: Vec<usize> = self.roots().iter().map(|root| shared_directories(path, self.cx.run.path(*root))).collect();
            let most = shared.iter().copied().max().unwrap_or(0);
            let closest = (0..shared.len()).filter(|root| most > 0 && shared[*root] == most).collect();
            Ok(Some(closest).filter(|closest: &Vec<Root>| closest.len() == 1).unwrap_or_default())
        });
        preferred.map(Vec::as_slice)
    }

    /// The stores that an entry imports itself, or else those that it reaches.
    fn roots_of(&self, entry: FileId) -> Result<Vec<Root>, NotAnswered> {
        let imported = &self.files_of(entry)?[1..];
        let among = |holds: &dyn Fn(&FileId) -> bool| (0..self.roots().len()).filter(|root| holds(&self.roots()[*root])).collect::<Vec<_>>();
        let direct = among(&|root| imported.contains(root));
        if !direct.is_empty() {
            return Ok(direct);
        }
        let reached = self.reached(entry)?;
        Ok(among(&|root| reached.contains(root)))
    }

    /// The files that a file comes to over its imports, itself among them.
    fn reached(&self, entry: FileId) -> Result<&NumberSet<FileId>, NotAnswered> {
        let run = self.cx.run;
        self.registry.reached.of_or_try(run, entry, || {
            let mut reached = NumberSet::default();
            reached.insert(entry);
            let mut open = vec![entry];
            while let Some(file) = open.pop() {
                for import in run.imports_of(file).iter().filter(|import| !import.is_type) {
                    let module = self.cx.resolve_target(run.text(import.source), file)?;
                    open.extend(module.filter(|module| reached.insert(*module)));
                }
            }
            Ok(reached)
        })
    }

    /// The table of a module that a function of the project builds. Empty for one that is written out. `line` is where the TypeScript
    /// asks for the value.
    pub fn built_by_factory(&self, module: Module, section: Section, line: u32) -> Res<FactoryActions<'m>> {
        let Some(values) = shapes_of(self.cx, module.file).and_then(|shapes| shapes.values) else { return Ok(FactoryActions::default()) };
        let value_of = |name: Text| -> Res<Option<&'m ShapeExpr>> {
            let own = at_key(self.cx.run, Some(values), name);
            if own.is_none() && OF_EVERY_OBJECT.contains(&self.cx.run.texts.get(name)) {
                return Err(Stop::Outside(("extractors/plugins/javascript/vuex", line)));
            }
            Ok(own)
        };
        // `__proto__` is an object of nothing in the TypeScript, and so the name behind it is not asked for.
        let is_bare = |name: Text| self.cx.run.texts.get(name) == "__proto__";
        let mut value = value_of(module.exported)?;
        if value.is_none() && !is_bare(module.exported) {
            value = value_of(local_name(self.cx, module.file, module.exported))?;
        }
        if let Some(ShapeExpr::Ref(name)) = value {
            let name = Text::from(name.of(self.cx.run.model()).r#ref);
            value = if is_bare(name) { value_of(name)? } else { value_of(name)?.or(value) };
        }
        match value {
            Some(value) => factory_actions(self.cx, module.file, value, section),
            None => Ok(FactoryActions::default()),
        }
    }

    /// The tables and functions of other files that the mutations of a module are made of.
    ///
    /// A helper file that several modules import holds mutations only for those whose table takes them in: to import the file is not to
    /// register what it declares.
    // port: src/extractors/plugins/javascript/vuex.ts#foreignMutations@1fc4b4324f80
    pub fn foreign_mutations(&self, module: Module) -> Res<ForeignMutations> {
        let mut foreign = ForeignMutations::default();
        let mutations = self.cx.run.texts.keep(Section::Mutations.name());
        for file in self.own_files_of(module.file)? {
            for table in spread_in(self.cx, file, mutations) {
                foreign.take(self.cx, file, table, 0)?;
            }
        }
        for (_, actions) in self.built_by_factory(module, Section::Mutations, 285)?.rows() {
            foreign.functions.extend(actions.iter().filter_map(|action| action.function()).map(|(file, function)| (file, function.name.into())));
        }
        Ok(foreign)
    }
}

/// What the mutations of a module are made of that stands in other files.
#[derive(Default)]
pub struct ForeignMutations {
    /// The tables that they spread in, by file and name.
    pub tables: NumberSet<(FileId, Text)>,
    pub functions: Vec<(FileId, Text)>,
}

impl ForeignMutations {
    /// A table that is spread in, and those that this one spreads in.
    fn take(&mut self, cx: &DispatchCx, file: FileId, name: Text, depth: u32) -> Result<(), NotAnswered> {
        let (file, table) = match imported_name(cx, file, name)? {
            Some((module, exported)) => (module, local_name(cx, module, exported)),
            None => (file, name),
        };
        if self.tables.insert((file, table)) && depth < super::MAX_TABLES {
            for inner in spread_in(cx, file, table) {
                self.take(cx, file, inner, depth + 1)?;
            }
        }
        Ok(())
    }
}
