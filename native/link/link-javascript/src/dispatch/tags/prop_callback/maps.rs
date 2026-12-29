//! The functions that an object of a module holds: `export const ACTIONS = { save: saveClub, remove: removeClub }`.

use crate::dispatch::tags::modules::{behind_exports, import_of, Imported};
use crate::dispatch::tags::scripts::Scripts;
use js_regex::js_regex;
use link_api::{NotAnswered, Run, Text};
use model::{says, CallInfoPassed, FileId, FunctionPropBindingMapImport, Str};

/// A function that the object holds under a key.
#[derive(Clone, Copy, Debug)]
pub struct Held<'m> {
    pub key: &'m str,
    pub name: Str,
    /// Where the function comes from, when the module of the object imports it.
    pub import: Option<Imported>,
}

/// The functions of an object that a file imports, with the module that declares it, however many hand it on.
pub fn imported_map<'m>(
    scripts: &Scripts<'_, '_, 'm>,
    from: FileId,
    map: &FunctionPropBindingMapImport,
) -> Result<Option<(FileId, Vec<Held<'m>>)>, NotAnswered> {
    let run = scripts.cx.run;
    let declared = |module: FileId, name: Text| Some((module, held_under(run, module, name))).filter(|(_, held)| !held.is_empty());
    let Some((module, held)) = behind_exports(scripts, (map.source, from), map.name.into(), &declared)? else { return Ok(None) };
    let with_import = |held: Held<'m>| Ok(Held { import: import_of(run, module, held.name.into(), |_| Ok(true))?, ..held });
    Ok(Some((module, held.into_iter().map(with_import).collect::<Result<_, NotAnswered>>()?)))
}

/// The functions that the object of a name holds in a module, each once under its key. A function that a library runs is none of
/// them.
// port: src/extractors/plugins/javascript/dispatch-map-props.ts#dispatchMapHoldersOf@0db5d8331547
fn held_under<'m>(run: &Run<'m>, module: FileId, holder: Text) -> Vec<Held<'m>> {
    let model = run.model();
    let mut held: Vec<Held> = Vec::new();
    let Some(setup) = run.analysis(module).functions.of(model).iter().find(|function| run.text(function.name) == "<setup>") else { return held };
    for call in setup.calls.of(model) {
        if call.passed(model) != Some(CallInfoPassed::Property) || says(call.library_option(model)) {
            continue;
        }
        let Some((owner, key)) = call.returned_as(model).and_then(|place| run.text(place).split_once('.')) else { continue };
        let is_name = |text: &str| js_regex!(r"^[A-Za-z_$][\w$]*$").test(text);
        if owner == run.texts.get(holder)
            && [owner, key, run.text(call.name)].into_iter().all(is_name)
            && !held.iter().any(|one| one.key == key && one.name == call.name)
        {
            held.push(Held { key, name: call.name, import: None });
        }
    }
    held
}
