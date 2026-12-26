//! The call of a function that a map holds: `handlers.goal()`, `handlers[]()`.

use super::{record_call_parts, NameShape, DEEP_MEMBER_CALL, MAP_CALL, RECORD_CALL};
use crate::{name_set::NameSet, Cx, Res, Site};
use link_api::{Run, Text};
use link_shared::extension_family;
use model::{CallInfo, CallInfoPassed, FileAnalysis, List};

/// `memos.mapFamilies` and `MAP_HOLDERS`: the names that hold a map of functions, by file, and the families of the files
/// that have one.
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
        if !families.contains(&family) {
            families.push(family);
        }
    }
    MapFamilies { holders, families }
}

impl<'m> Cx<'_, 'm> {
    /// Whether some file of the caller's language family holds a map of functions.
    // port: src/core/symbol-linker.ts#familyHoldsMaps@2389874a3842
    fn family_holds_maps(self, site: Site<'m>) -> Res<bool> {
        let held = self.caches.shape.family_has_maps[site.file.index()].get_or_init(|| {
            let family = extension_family(self.run.path(site.file), self.run)?;
            // A family that no text of the run spells is none of the list.
            Some(self.run.texts.find(family).is_some_and(|family| self.tables.map_families.families.contains(&Some(family))))
        });
        match held {
            Some(held) => Ok(*held),
            None => outside!(12395),
        }
    }

    /// Finds none so far, so it has no answer but the way on. `ctx.mapCallsInFlight` is not kept: it holds the calls whose
    /// entries are being asked for, and no entry is.
    // port: src/core/symbol-linker.ts#dispatchMapCall@d501547ae8f9
    pub(crate) fn dispatch_map_call(self, site: Site<'m>, shape: NameShape) -> Res<()> {
        let own = &self.tables.map_families.holders[site.file.index()];
        let holds = |name: Option<Text>| name.is_some_and(|name| own.contains(name));
        if shape.is & MAP_CALL != 0 {
            // `bays[].park` has the dot behind the brackets.
            let listed = if shape.is & RECORD_CALL != 0 { record_call_parts(self.run.texts.get(site.name)) } else { None };
            let holder = listed.map_or(shape.head, |(holder, _)| self.run.texts.find(holder));
            if !holds(holder) && !self.family_holds_maps(site)? {
                return Ok(());
            }
            return self.dispatch_map_call_once(site, shape, holder);
        }
        if shape.is & DEEP_MEMBER_CALL == 0 || !holds(shape.head) {
            return Ok(());
        }
        self.dispatch_map_call_once(site, shape, shape.head)
    }

    // port: src/core/symbol-linker.ts#dispatchMapCallOnce@3b6847405a51
    fn dispatch_map_call_once(self, site: Site<'m>, shape: NameShape, holder: Option<Text>) -> Res<()> {
        if !holder.is_some_and(|holder| self.tables.map_families.holders[site.file.index()].contains(holder)) {
            return self.imported_dispatch_map_call(site, holder);
        }
        let (model, file) = (self.run.model(), self.run.analysis(site.file));
        let setup = file.functions.of(model).iter().find(|function| self.run.text(function.name) == "<setup>");
        // An entry of an element, `bays[].park`, is asked for in another way.
        never!(shape.is & RECORD_CALL != 0, 12444);
        let deep = shape.is & DEEP_MEMBER_CALL != 0;
        let held = |calls: List<CallInfo>| {
            let passed = |call: &CallInfo| call.passed(model) == Some(CallInfoPassed::Property) && (!deep || super::says(call.library_option(model)));
            calls.of(model).iter().any(passed)
        };
        let caller = self.find_enclosing_callable(site, site.symbol)?;
        let Some(caller) = caller else { outside!(12447) };
        if self.run.texts.get(site.symbol) != "<setup>" {
            never!(!caller.of(model).params.is_empty() || self.caller_locals(site, caller).next().is_some(), 12450);
        }
        never!(held(caller.of(model).calls), 12447);
        let Some(setup) = setup else { outside!(12454) };
        never!(held(setup.calls), 12454);
        for function in file.functions.of(model) {
            let other = self.run.text(function.name) != "<setup>" && Text::from(function.name) != site.symbol;
            never!(other && held(function.calls), 12460);
        }
        never!(file.classes.of(model).iter().flat_map(|class| class.methods.of(model)).any(|method| held(method.calls)), 12461);
        Ok(())
    }

    /// The map of another file. It ends where no import of the caller's file brings the holder.
    // port: src/core/symbol-linker.ts#importedDispatchMapCall@afc5acf4ebf0
    fn imported_dispatch_map_call(self, site: Site<'m>, holder: Option<Text>) -> Res<()> {
        // No parameter, local or import has a name that the run has no text of.
        let Some(holder) = holder else { return Ok(()) };
        if let Some(caller) = self.find_enclosing_callable(site, site.symbol)? {
            if self.param_binds(caller, holder) || self.caller_locals(site, caller).any(|local| Text::from(local.name) == holder) {
                return Ok(());
            }
        }
        never!(self.imported_definition(site.file, holder)?.is_some(), 12613);
        Ok(())
    }
}
