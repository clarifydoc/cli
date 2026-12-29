//! `store-watch`: a watcher that reads the state of a store (`watch(() => store.filters.league, …)`) runs when an action, or
//! another component, writes what it reads. The store is the class or the composable that the factory resolves to, so a
//! `filters` of another store and a ref of the component's own run nothing.

use super::typed_values::{functions_of, home_of, import_of, Declares};
use super::{inferred, Code};
use crate::components::is_nuxt_config;
use link_api::{Cached, NotAnswered, NumberMap, NumberSet, Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::same_cell;
use link_shared::written::first_part;
use model::{said, FileAnalysis, FileId, List, StoreWatch, StoreWatchWatchers, StoreWatchWrites, Str};
use std::borrow::Cow;
use std::cell::OnceCell;

/// How many modules a factory is followed through that only hand it on.
const MAX_HOPS: u32 = 4;

/// A store: its file and the class that its factory returns, or a composable by its own name.
type Store = (FileId, Text);

/// What a factory stands for in each file that asks for it, and what is known of the stores.
struct Stores<'c, 'r, 'm> {
    cx: &'c DispatchCx<'r, 'm>,
    /// The files that declare a factory, by its name, once for each function of that name.
    declaring: OnceCell<NumberMap<Text, Vec<FileId>>>,
    /// The projects of Nuxt, which finds a composable without an import.
    nuxt: OnceCell<NumberSet<Str>>,
    known: Cached<(FileId, Text), Option<Store>>,
}

/// The links of `store-watch`.
// port: src/extractors/plugins/javascript/store-watch.ts#JsStoreWatchResolver.resolve@48d1cd2cedc3
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let any = |has: fn(StoreWatch) -> bool| cx.files().any(|file| facts_of(cx, file).is_some_and(has));
    if !any(|facts| !facts.watchers.unwrap_or_default().is_empty()) || !any(|facts| !facts.writes.unwrap_or_default().is_empty()) {
        return Ok(Vec::new());
    }
    let stores = Stores { cx, declaring: OnceCell::new(), nuxt: OnceCell::new(), known: Cached::default() };
    // A file of a store writes to the class it names, a component to what its factory stands for.
    let mut writes: NumberMap<Store, Vec<(&FileAnalysis, &StoreWatchWrites)>> = NumberMap::default();
    // What each computed that a store returns reads: who watches it runs when that is written.
    let mut derived: NumberMap<(Store, Text), List<Str>> = NumberMap::default();
    for file in cx.files() {
        let Some(facts) = facts_of(cx, file) else { continue };
        for write in facts.writes.unwrap_or_default().of(model) {
            let own = (file.file_path, write.store.into());
            let store = if write.via_factory.is_some() { stores.of(file, own.1)? } else { Some(own) };
            if let Some(store) = store {
                writes.entry(store).or_default().push((file, write));
            }
        }
        for computed in facts.derived.unwrap_or_default().of(model) {
            derived.insert(((file.file_path, computed.store.into()), computed.member.into()), computed.reads);
        }
    }
    let mut links = Vec::new();
    let mut seen: NumberSet<(Spot, FileId, Str)> = NumberSet::default();
    let mut started: NumberSet<(FileId, u32, Str)> = NumberSet::default();
    for file in cx.files() {
        for watcher in facts_of(cx, file).and_then(|facts| facts.watchers).unwrap_or_default().of(model) {
            let Some(code) = Code::named(run, file, watcher.function.into()) else { continue };
            let target = Spot { file: file.file_path, symbol: watcher.function.into(), line: code.function.line };
            if runs_at_once(cx, file, watcher) && started.insert((file.file_path, watcher.line, watcher.function)) {
                let source = Spot { file: file.file_path, symbol: run.texts.keep("<setup>"), line: watcher.line };
                links.push(inferred(source, run.texts.keep("immediate"), target));
            }
            for read in watcher.reads.of(model) {
                let Some(store) = stores.of(file, read.factory.into())? else { continue };
                let path = run.text(read.path);
                let read_of = |name: &str| run.texts.find(name).and_then(|name| derived.get(&(store, name)));
                let paths = match read_of(first_part(without_star(path), '.')) {
                    Some(reads) if path.ends_with('*') => reads.of(model).iter().map(|read| Cow::from([without_star(run.text(*read)), "*"].concat())).collect(),
                    Some(reads) => reads.of(model).iter().map(|read| run.text(*read).into()).collect(),
                    None => vec![Cow::from(path)],
                };
                for (writer, write) in writes.get(&store).into_iter().flatten() {
                    if writer.file_path == file.file_path && write.function == watcher.function {
                        continue;
                    }
                    if watcher.truthy_only == Some(true) && write.falsy == Some(true) {
                        continue;
                    }
                    let written = run.text(write.path);
                    if !written.is_empty() && path != "*" && !paths.iter().any(|read| same_cell(written, read)) {
                        continue;
                    }
                    // Each call of a composable makes a state of its own, which only what the component itself calls can change.
                    if write.instance.is_some() && !calls_function(cx, file, run.text(write.function)) {
                        continue;
                    }
                    let source = Spot { file: writer.file_path, symbol: write.function.into(), line: write.line };
                    if seen.insert((source, file.file_path, watcher.function)) {
                        let call_name = said(write.spelling).map_or_else(|| run.texts.keep(without_star(path)), Text::from);
                        links.push(inferred(source, call_name, target));
                    }
                }
            }
        }
    }
    Ok(links)
}

fn facts_of(cx: &DispatchCx, file: &FileAnalysis) -> Option<StoreWatch> {
    let model = cx.run.model();
    file.store_watch(model).map(|facts| *facts.of(model))
}

/// Whether the setup of the component runs the watcher once, before anything is written. The cells of the component say so
/// already for those that they have.
fn runs_at_once(cx: &DispatchCx, file: &FileAnalysis, watcher: &StoreWatchWatchers) -> bool {
    let (run, model) = (cx.run, cx.run.model());
    if watcher.immediate != Some(true) || run.text(watcher.function) == "<setup>" {
        return false;
    }
    let cells = file.reactive_cells(model).map(|cells| cells.of(model).triggers).unwrap_or_default();
    let is_said = cells.of(model).iter().any(|trigger| trigger.immediate == Some(true) && trigger.function == watcher.function);
    !is_said && file.functions.of(model).iter().any(|function| run.text(function.name) == "<setup>")
}

fn without_star(path: &str) -> &str {
    path.strip_suffix('*').unwrap_or(path)
}

/// Whether some function of the file calls the name, by itself or as a member (`load()`, `clubs.load()`).
// port: src/extractors/plugins/javascript/store-watch.ts#callsFunction@f3dd499f870e
fn calls_function(cx: &DispatchCx, file: &FileAnalysis, name: &str) -> bool {
    let (run, model) = (cx.run, cx.run.model());
    let is_meant = |call: &str| call.strip_suffix(name).is_some_and(|before| before.is_empty() || before.ends_with('.'));
    Code::all_of(run, run.analysis(file.file_path)).any(|code| code.function.calls.of(model).iter().any(|call| is_meant(run.text(call.name))))
}

/// Whether the name is a composable of the file: it writes state of its own or gives computeds of it.
fn is_composable(cx: &DispatchCx, file: &FileAnalysis, name: Text) -> bool {
    let model = cx.run.model();
    facts_of(cx, file).is_some_and(|facts| {
        let is_written = |write: &StoreWatchWrites| write.via_factory.is_none() && write.store == name;
        facts.writes.unwrap_or_default().of(model).iter().any(is_written)
            || facts.derived.unwrap_or_default().of(model).iter().any(|computed| computed.store == name)
    })
}

impl<'m> Stores<'_, '_, 'm> {
    /// The store that a factory stands for in a file: through its import, else the one function of the project with that name.
    fn of(&self, file: &'m FileAnalysis, factory: Text) -> Result<Option<Store>, NotAnswered> {
        self.known.get_or_try((file.file_path, factory), || self.found(file, factory))
    }

    fn found(&self, file: &'m FileAnalysis, factory: Text) -> Result<Option<Store>, NotAnswered> {
        let (cx, run) = (self.cx, self.cx.run);
        let mut home = home_of(cx, file, factory, Declares::Function)?;
        if home.is_none() {
            home = match import_of(run, file, factory) {
                Some((import, exported)) => match cx.resolve_target(run.text(import.source), file.file_path)? {
                    Some(module) => self.forwarded(module, exported, MAX_HOPS)?,
                    None => None,
                },
                None => self.declared_once(file, factory).map(|file| (file, factory)),
            };
        }
        let Some((declaring, name)) = home else { return Ok(None) };
        let declaring = run.analysis(declaring);
        let returned = functions_of(run, declaring, name).next().and_then(|function| function.return_type).and_then(said);
        let class = returned.filter(|returned| declaring.classes.of(run.model()).iter().any(|class| run.class_name(class) == Text::from(*returned)));
        // A composable names itself: the refs that it returns are the state, and its own functions write them.
        let store = class.map(Text::from).or_else(|| Some(name).filter(|name| is_composable(cx, declaring, *name)));
        Ok(store.map(|store| (declaring.file_path, store)))
    }

    /// The file that declares a name below a module that only hands it on (`export * from "./club-store"`).
    fn forwarded(&self, module: FileId, name: Text, hops: u32) -> Result<Option<Store>, NotAnswered> {
        let (cx, run) = (self.cx, self.cx.run);
        let analysis = run.analysis(module);
        if functions_of(run, analysis, name).next().is_some() {
            return Ok(Some((module, name)));
        }
        if hops == 0 {
            return Ok(None);
        }
        for export in analysis.exports.of(run.model()) {
            let is_all = run.text(export.name) == "*";
            let Some(source) = export.source.and_then(said).filter(|_| is_all || export.name == name) else { continue };
            let Some(next) = cx.resolve_target(run.text(source), module)? else { continue };
            let asked = if is_all { name } else { export.source_name.map_or(name, Text::from) };
            if let Some(found) = self.forwarded(next, asked, hops - 1)? {
                return Ok(Some(found));
            }
        }
        Ok(None)
    }

    /// The one file that declares a factory which the caller does not import, as Nuxt finds a store or a composable: where
    /// several do, the one in the project of the caller.
    fn declared_once(&self, caller: &FileAnalysis, factory: Text) -> Option<FileId> {
        let (cx, run) = (self.cx, self.cx.run);
        let states_type = |file: FileId| functions_of(run, run.analysis(file), factory).any(|function| function.return_type.and_then(said).is_some());
        let nuxt = self.nuxt.get_or_init(|| cx.files().filter(|file| is_nuxt_config(run.path(file.file_path))).map(|file| file.project_id).collect());
        // Outside of Nuxt a composable that states no type of what it returns is only a function of the same name.
        let in_nuxt = nuxt.contains(&caller.project_id);
        let declaring = self.declaring.get_or_init(|| self.declaring());
        let all: Vec<FileId> = declaring.get(&factory).into_iter().flatten().copied().filter(|file| in_nuxt || states_type(*file)).collect();
        if let [] | [_] = all[..] {
            return all.first().copied();
        }
        let is_near = |file: &FileId| caller.project_id != Str::EMPTY && run.analysis(*file).project_id == caller.project_id;
        link_shared::only(all.into_iter().filter(is_near))
    }

    fn declaring(&self) -> NumberMap<Text, Vec<FileId>> {
        let mut declaring: NumberMap<Text, Vec<FileId>> = NumberMap::default();
        for file in self.cx.files() {
            for function in file.functions.of(self.cx.run.model()) {
                if function.return_type.and_then(said).is_some() || is_composable(self.cx, file, function.name.into()) {
                    declaring.entry(function.name.into()).or_default().push(file.file_path);
                }
            }
        }
        declaring
    }
}
