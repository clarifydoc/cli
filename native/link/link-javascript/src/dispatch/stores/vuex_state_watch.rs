use super::getters::{store_watch, Getters, OF_GETTER};
use super::registry::{ForeignMutations, Module, Root, Stores};
use crate::dispatch::targets::{span_named, Spans};
use link_api::{Cached, NotAnswered, NumberSet, Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::same_cell;
use link_shared::written::{after_last, before_last, first_part};
use model::{said, Confidence, FileId, StoreWatchStateWrites, StoreWatchWatchers, Str};
use std::rc::Rc;

/// The store of a read, where that is the state of Vuex.
const OF_VUEX: &str = "$vuex";

/// A file that watches state, with the root stores of its app.
struct Watching<'m> {
    file: FileId,
    roots: Vec<Root>,
    /// Each watcher with the first line of the function that it runs.
    watchers: Vec<(&'m StoreWatchWatchers, u32)>,
}

/// Where the mutations of a file write: below the state of a module, or of the root.
#[derive(Clone, Copy)]
struct Place {
    root: Root,
    namespace: Option<Text>,
}

/// The links of `vuex-state-watch`: from a mutation that writes state of a store to the function that watches it.
///
/// A watcher names the path from the root (`club.players`), a mutation that below the state of its own module (`players`). The place at
/// which the module is registered joins the two.
// port: src/extractors/plugins/javascript/vuex-state.ts#VuexStateWatchResolver.resolve@6fee29d9c57d
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let is_of_vuex = |watcher: &&StoreWatchWatchers| watcher.reads.of(model).iter().any(|read| run.text(read.factory) == OF_VUEX);
    let files_with = |holds: &dyn Fn(&model::StoreWatch) -> bool| {
        cx.files().filter(|file| file.store_watch(model).is_some_and(|watch| holds(watch.of(model)))).map(|file| file.file_path).collect::<Vec<_>>()
    };
    let watching = files_with(&|watch| watch.watchers.unwrap_or_default().of(model).iter().any(|watcher| is_of_vuex(&watcher)));
    let writing = files_with(&|watch| watch.state_writes.is_some_and(|writes| !writes.is_empty()));
    if watching.is_empty() || writing.is_empty() {
        return Ok(Vec::new());
    }
    let Some(stores) = Stores::of(cx)? else { return Ok(Vec::new()) };
    let watching = watching.into_iter().map(|file| Watching::of(&stores, file)).collect::<Result<Vec<_>, _>>()?;
    let mutations = Mutations { stores: &stores, getters: Getters::of(&stores), foreign: Cached::default() };
    let mut links = Vec::new();
    let mut known = NumberSet::default();
    for file in writing {
        let places = places_of(&stores, file)?;
        let writes = store_watch(&stores, file).and_then(|watch| watch.state_writes).unwrap_or_default().of(model);
        for Watching { file: watcher_file, roots, watchers } in &watching {
            let places: Vec<Place> = places.iter().copied().filter(|place| roots.contains(&place.root)).collect();
            for (watcher, line) in watchers {
                for read in watcher.reads.of(model).iter().filter(|read| run.text(read.factory) == OF_VUEX) {
                    for write in writes {
                        let runs_nothing = watcher.truthy_only == Some(true) && write.falsy == Some(true);
                        let is_itself = file == *watcher_file && write.function == watcher.function;
                        let id = (file, write.function, write.line, *watcher_file, watcher.function);
                        if runs_nothing || is_itself || known.contains(&id) || !mutations.reach(&places, file, write, read.path)? {
                            continue;
                        }
                        known.insert(id);
                        let source = Spot { file, symbol: write.function.into(), line: write.line };
                        let target = Spot { file: *watcher_file, symbol: watcher.function.into(), line: *line };
                        let written = said(write.spelling).map_or_else(|| run.texts.keep(&name_of(run.text(read.path))), Text::from);
                        links.push(DispatchLink::between(source, written, target, Confidence::Inferred));
                    }
                }
            }
        }
    }
    Ok(links)
}

/// How a link names a read, where the write has no spelling of its own.
fn name_of(read: &str) -> String {
    read.strip_suffix('*').unwrap_or(read).replacen(OF_GETTER, "", 1)
}

impl<'m> Watching<'m> {
    fn of(stores: &Stores<'_, '_, 'm>, file: FileId) -> Result<Self, NotAnswered> {
        let (run, model) = (stores.cx.run, stores.cx.run.model());
        let roots = if stores.roots().len() == 1 { vec![0] } else { stores.preferred(file)?.to_vec() };
        let spans = Spans::of(stores.cx);
        let spans = spans.in_file(run, file);
        let watchers = store_watch(stores, file).and_then(|watch| watch.watchers).unwrap_or_default().of(model).iter();
        let runs = |watcher: &'m StoreWatchWatchers| Some((watcher, span_named(spans, watcher.function.into())?.line));
        Ok(Watching { file, roots, watchers: watchers.filter_map(runs).collect() })
    }
}

/// The modules that a file belongs to, and the roots whose own mutations it may hold: a root itself, or a file that it imports and
/// that no store registers.
fn places_of(stores: &Stores, file: FileId) -> Result<Vec<Place>, NotAnswered> {
    let mut places: Vec<Place> = stores.owners(file).iter().map(|(root, namespace)| Place { root: *root, namespace: namespace.said() }).collect();
    if stores.is_registered(file) {
        return Ok(places);
    }
    for (root, store) in stores.roots().iter().enumerate() {
        if !places.iter().any(|place| place.root == root) && stores.files_of(*store)?.contains(&file) {
            places.push(Place { root, namespace: None });
        }
    }
    Ok(places)
}

struct Mutations<'s, 'c, 'r, 'm> {
    stores: &'s Stores<'c, 'r, 'm>,
    getters: Getters<'s, 'c, 'r, 'm>,
    foreign: Cached<Module, Rc<ForeignMutations>>,
}

impl Mutations<'_, '_, '_, '_> {
    /// Whether the write changes what is read, at one of the places. All places are asked whether they hold the mutation, also after one
    /// has met the read: the TypeScript throws at a module that it cannot work out.
    fn reach(&self, places: &[Place], file: FileId, write: &StoreWatchStateWrites, read: Str) -> Res<bool> {
        let texts = &self.stores.cx.run.texts;
        let mut meets = false;
        for place in places {
            if !self.hold(*place, file, write.function)? || meets {
                continue;
            }
            let path = self.stores.cx.run.text(write.path);
            let written = match place.namespace.map(|namespace| texts.get(namespace).replace('/', ".")) {
                Some(module) if path.is_empty() => module,
                Some(module) => [&module, ".", path].concat(),
                None => path.to_owned(),
            };
            let reads = self.getters.paths(place.root, read)?;
            // A write of members that the file cannot name meets every read that is not below a module.
            let is_of_module = |read: &str| {
                let head = first_part(read.strip_suffix('*').unwrap_or(read), '.');
                self.stores.tree(place.root).rows().iter().any(|(namespace, _)| first_part(texts.get(*namespace), '/') == head)
            };
            meets = reads.iter().any(|read| if written.is_empty() { !is_of_module(read) } else { same_cell(&written, read) });
        }
        Ok(meets)
    }

    /// Whether a mutation of the file is one of the module at the place: in its own file, in a table `mutations` of a file that it
    /// imports, or in what its own table is made of. It is none in a helper that the module only imports.
    fn hold(&self, place: Place, file: FileId, function: Str) -> Res<bool> {
        let run = self.stores.cx.run;
        let tree = self.stores.tree(place.root);
        let module = match place.namespace {
            // A module with a dot in its name is looked for as one below another, and is not found: then every mutation counts.
            Some(namespace) => run.texts.find(&run.texts.get(namespace).replace('.', "/")).and_then(|namespace| tree.get(namespace).copied()),
            None => Some(Module { file: self.stores.roots()[place.root], exported: run.texts.keep("default") }),
        };
        let Some(module) = module.filter(|module| module.file != file) else { return Ok(true) };
        let name = run.text(function);
        let table = if name.contains('.') { before_last(name, ".") } else { "" };
        if after_last(table, ".") == "mutations" {
            return Ok(true);
        }
        let foreign = self.foreign.get_or_try(module, || self.stores.foreign_mutations(module).map(Rc::new))?;
        Ok(run.texts.find(table).is_some_and(|table| foreign.tables.contains(&(file, table))) || foreign.functions.contains(&(file, function.into())))
    }
}
