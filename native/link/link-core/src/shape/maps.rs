//! The call of a function that a map holds: `handlers.goal()`, `handlers[]()`.

use super::{behind, record_call_parts, NameShape, DEEP_MEMBER_CALL, MAP_CALL, RECORD_CALL, SETUP};
use crate::body::Step;
use crate::calls::{guards::open, Made, MapCall};
use crate::{groups::add_once, name_set::NameSet, Cx, Link, Res, Site};
use link_api::{Run, Text};
use link_shared::extension_family;
use model::{says, CallInfo, CallInfoPassed, Confidence, FileAnalysis, List, Str, SymbolLinkRelation, SymbolLinkStrategy};
use std::ops::ControlFlow;

/// `memos.mapFamilies` and `MAP_HOLDERS`: the names that hold a map of functions, by file, and the families of the files
/// that have one.
#[derive(Default)]
pub struct MapFamilies {
    pub(crate) holders: Vec<NameSet>,
    pub(crate) families: Vec<Option<Text>>,
}

/// `/^[^.[]*/`: the map that a held function is an entry of.
// port: src/core/symbol-linker.ts#holderOf@051efb6e4d47
fn holder_of(returned_as: &str) -> &str {
    returned_as.split(['.', '[']).next().unwrap_or("")
}

// port: src/core/symbol-linker.ts#mapHoldersOf@48c2838bdf16
fn map_holders_of(run: &Run, file: &FileAnalysis) -> NameSet {
    let model = run.model();
    let mut found = Vec::new();
    let mut scan = |calls: List<CallInfo>| {
        for call in calls.of(model).iter().filter(|call| call.passed(model) == Some(CallInfoPassed::Property)) {
            let returned_as = call.returned_as(model).map_or("", |text| run.text(text));
            let holder = holder_of(returned_as);
            if !holder.is_empty() && holder != "this" && holder.len() < returned_as.len() {
                found.push(run.texts.keep(holder));
            }
        }
    };
    file.functions.of(model).iter().for_each(|function| scan(function.calls));
    file.classes.of(model).iter().flat_map(|class| class.methods.of(model)).for_each(|method| scan(method.calls));
    found.into_iter().collect()
}

/// The part of `familyHoldsMaps` that is made once; [`Cx::family_holds_maps`] is the question.
pub fn family_holds_maps(run: &Run) -> MapFamilies {
    let holders: Vec<NameSet> = run.files().iter().map(|file| map_holders_of(run, file)).collect();
    let mut families = Vec::new();
    for (file, _) in run.files().iter().zip(&holders).filter(|(_, holders)| !holders.is_empty()) {
        let family = extension_family(run.path(file.file_path), run).map(|family| run.texts.keep(family));
        add_once(&mut families, family);
    }
    MapFamilies { holders, families }
}

impl<'r, 'm> Cx<'r, 'm> {
    /// Whether some file of the caller's language family holds a map of functions.
    // port: src/core/symbol-linker.ts#familyHoldsMaps@2389874a3842
    fn family_holds_maps(self, site: Site<'m>) -> bool {
        let held = self.caches.shape.family_has_maps.of(site.file, || {
            let families = &self.tables.map_families.families;
            // A file of no family can take a map from each.
            let Some(family) = extension_family(self.run.path(site.file), self.run) else { return !families.is_empty() };
            // A family that no text of the run spells is none of the list.
            self.run.texts.find(family).is_some_and(|family| families.contains(&Some(family)))
        });
        *held
    }

    /// The call of a function that a map of the caller, of its file or of another one holds. A written key names one entry, a
    /// key that only the run knows can mean each: then the first link is the answer, the others are links beside it.
    /// `Continue` where the call is not one through a map, `Break(None)` where no entry is a function.
    // port: src/core/symbol-linker.ts#dispatchMapCall@d501547ae8f9
    pub(crate) fn dispatch_map_call(self, site: Site<'m>, shape: NameShape) -> Res<Step<()>> {
        let own = &self.tables.map_families.holders[site.file.index()];
        let holds = |name: Option<Text>| name.is_some_and(|name| own.contains(name));
        let mut holder = shape.head;
        if shape.is & MAP_CALL != 0 {
            // `bays[].park` has the dot behind the brackets.
            if let Some((listed, _)) = (shape.is & RECORD_CALL != 0).then(|| record_call_parts(self.run.texts.get(site.name))).flatten() {
                holder = self.run.texts.find(listed);
            }
            if !holds(holder) && !self.family_holds_maps(site) {
                return Ok(ControlFlow::Continue(()));
            }
        } else if shape.is & DEEP_MEMBER_CALL == 0 || !holds(shape.head) {
            return Ok(ControlFlow::Continue(()));
        }
        // An entry whose value leads back to this call names no function.
        let key = MapCall { file: site.file, symbol: site.symbol, name: site.name };
        let Some(_open) = open(&self.caches.calls.map_calls_in_flight, key) else { return Ok(ControlFlow::Break(None)) };
        self.dispatch_map_call_once(site, shape, holder)
    }

    /// The entries of `calls` that the call can mean: the one under its key, or each of the map.
    fn entries_held(self, calls: List<CallInfo>, wanted: Wanted<'_>, library_only: bool) -> impl Iterator<Item = &'m CallInfo> + use<'r, 'm, '_> {
        let (run, model) = (self.run, self.run.model());
        calls.of(model).iter().filter(move |call| {
            let is_entry = || {
                let under = call.returned_as(model).map(|text| run.text(text));
                under.is_some_and(|under| match wanted {
                    Wanted::Entry(name) => under == name,
                    Wanted::Any(holder) => behind(under, holder).is_some(),
                })
            };
            call.passed(model) == Some(CallInfoPassed::Property) && (!library_only || says(call.library_option(model))) && is_entry()
        })
    }

    // port: src/core/symbol-linker.ts#dispatchMapCallOnce@3b6847405a51
    fn dispatch_map_call_once(self, site: Site<'m>, shape: NameShape, holder: Option<Text>) -> Res<Step<()>> {
        let (model, file, texts) = (self.run.model(), self.run.analysis(site.file), &self.run.texts);
        // `bays.park` and what only a library runs, `bay.door.open`.
        let keyed = shape.is & RECORD_CALL == 0;
        let Some(holder) = holder.filter(|holder| self.tables.map_families.holders[site.file.index()].contains(*holder)) else {
            return self.imported_dispatch_map_call(site, holder, keyed);
        };
        let name = texts.get(site.name);
        let wanted = if name.ends_with("[]") { Wanted::Any(texts.get(holder)) } else { Wanted::Entry(name) };
        let deep = shape.is & MAP_CALL == 0;
        let setup = texts.keep(SETUP);
        let caller = self.find_enclosing_callable(site, site.symbol)?;
        let own_entries = caller.map(|caller| self.entries_held(caller.of(model).calls, wanted, deep));
        let mut scoped: Vec<(Text, &CallInfo)> = own_entries.into_iter().flatten().map(|entry| (site.symbol, entry)).collect();
        if scoped.is_empty() {
            let binds = |caller| self.param_binds(caller, holder) || self.caller_locals(site, caller).any(|local| local.name == holder);
            if site.symbol != setup && caller.is_some_and(binds) {
                return Ok(ControlFlow::Continue(()));
            }
            let top = file.functions.of(model).iter().find(|function| setup == function.name.into());
            scoped.extend(top.into_iter().flat_map(|top| self.entries_held(top.calls, wanted, deep)).map(|entry| (setup, entry)));
        }
        // A member that another function writes while it runs (`dialog.onClose = sell`): each that does can be the last one.
        let mut assigned = false;
        if scoped.is_empty() && keyed {
            for function in file.functions.of(model) {
                let scope = Text::from(function.name);
                if scope != setup && scope != site.symbol {
                    scoped.extend(self.entries_held(function.calls, wanted, deep).map(|entry| (scope, entry)));
                }
            }
            for class in file.classes.of(model) {
                for method in class.methods.of(model) {
                    let mut entries = self.entries_held(method.calls, wanted, deep).peekable();
                    if entries.peek().is_some() {
                        let scope = texts.keep(&[texts.get(self.run.class_name(class)), ".", self.run.text(method.name)].concat());
                        scoped.extend(entries.map(|entry| (scope, entry)));
                    }
                }
            }
            assigned = !scoped.is_empty();
        }
        if scoped.is_empty() {
            return Ok(ControlFlow::Continue(()));
        }
        let mut found = Vec::new();
        for (scope, entry) in scoped {
            self.add_entry(&mut found, site, Site::new(site.file, scope, entry, false), keyed && !assigned)?;
        }
        Ok(ControlFlow::Break(self.first_of_several(found)))
    }

    /// Adds the function that an entry holds, each only once. `stated`: the code names the entry.
    fn add_entry(self, found: &mut Vec<Link>, site: Site<'m>, entry: Site<'m>, stated: bool) -> Res<()> {
        let Some(link) = self.resolve_passed_name(entry, 0)? else { return Ok(()) };
        if found.iter().any(|other| same_target(other, &link)) {
            return Ok(());
        }
        // What a library runs is said by the library, never by the source.
        let by_library = says(entry.call.library_option(self.run.model()));
        let confidence = if stated && !by_library { link.confidence } else { Some(Confidence::Inferred) };
        let strategy = if by_library { LIBRARY_OPTION } else { OBJECT_MAP };
        found.push(Link { confidence, strategy, relation: SymbolLinkRelation::Dispatch, ..of_this_call(link, site) });
        Ok(())
    }

    /// The first of the links of one call. The others are kept beside it.
    pub(super) fn first_of_several(self, found: Vec<Link>) -> Option<Link> {
        let mut found = found.into_iter();
        let first = found.next()?;
        self.caches.calls.extra.borrow_mut().extend(found.map(|link| Made { link, call: None }));
        Some(first)
    }

    /// The map of another file, whose top level holds it. `Continue` where no import brings the holder, and where none of its
    /// entries is a named function: the member can be one that the literal itself writes.
    // port: src/core/symbol-linker.ts#importedDispatchMapCall@afc5acf4ebf0
    fn imported_dispatch_map_call(self, site: Site<'m>, holder: Option<Text>, keyed: bool) -> Res<Step<()>> {
        const NO_MAP: Res<Step<()>> = Ok(ControlFlow::Continue(()));
        // No parameter, local or import has a name that the run has no text of.
        let Some(local) = holder else { return NO_MAP };
        if let Some(caller) = self.find_enclosing_callable(site, site.symbol)? {
            if self.param_binds(caller, local) || self.caller_locals(site, caller).any(|own| own.name == local) {
                return NO_MAP;
            }
        }
        let Some(exported) = self.imported_definition(site.file, local)?.filter(|found| !found.namespace) else { return NO_MAP };
        if !self.tables.map_families.holders[exported.file.index()].contains(exported.def.name) {
            return NO_MAP;
        }
        let (model, texts) = (self.run.model(), &self.run.texts);
        let functions = self.run.analysis(exported.file).functions.of(model);
        let Some(top) = functions.iter().find(|function| self.run.text(function.name) == SETUP) else { return NO_MAP };
        // The entry as the other file spells it: behind the name that the map has there.
        let (name, holder) = (texts.get(site.name), texts.get(exported.def.name));
        let entry = [holder, &name[texts.get(local).len()..]].concat();
        let wanted = if entry.ends_with("[]") { Wanted::Any(holder) } else { Wanted::Entry(&entry) };
        let mut found = Vec::new();
        for entry in self.entries_held(top.calls, wanted, false) {
            self.add_entry(&mut found, site, Site::new(exported.file, top.name.into(), entry, false), keyed)?;
        }
        Ok(self.first_of_several(found).map_or(ControlFlow::Continue(()), |link| ControlFlow::Break(Some(link))))
    }
}

/// The entry of a map of functions, and a function that a library is given and runs.
pub(super) const OBJECT_MAP: SymbolLinkStrategy = SymbolLinkStrategy::DispatchOf(Str::OBJECT_MAP);
const LIBRARY_OPTION: SymbolLinkStrategy = SymbolLinkStrategy::DispatchOf(Str::LIBRARY_OPTION);

/// Which entries of a map a call can mean.
#[derive(Clone, Copy)]
enum Wanted<'t> {
    /// `bays.park` and `bays[].park`: what stands under that very name.
    Entry(&'t str),
    /// `bays[]`: each entry of the map of the name.
    Any(&'t str),
}

/// A link of an entry, as one that the call itself makes.
pub(super) fn of_this_call(link: Link, site: Site) -> Link {
    Link { source_file: site.file, source_symbol: site.symbol, source_line: site.line, call_name: site.name, ..link }
}

pub(super) fn same_target(one: &Link, other: &Link) -> bool {
    one.target_file == other.target_file && one.target_symbol == other.target_symbol
}
