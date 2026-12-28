//! The entries of a record of call results that the users of a component pick.

use crate::prop_values::{constant_value, prop_literals};
use js_regex::js_regex;
use link_api::{NotAnswered, Picked, ResolveTarget, Run, Text};
use model::FileId;

/// `stores[props.kind].actions.create()` under `<Picker kind="player" />` and `<Picker :kind="Kind.Club" />`: what the users of the
/// component bind its prop to is compared with the value of each key (`'club'` as written, `Kind.Club` as its module declares it).
/// An entry that no user names is left out. Nothing where a key cannot be read, where a user binds a value that is no name, which
/// can pick any entry, and where no user names an entry.
///
/// The TypeScript is handed what the key is read from, and gives nothing for all but a prop. Here the linker asks for props alone.
// port: src/extractors/plugins/javascript/record-choice.ts#recordChoice@ec6b3869d2fa
pub(crate) fn record_choice(file: FileId, prop: &str, keys: &[&str], resolve: ResolveTarget, run: &Run) -> Result<Option<Picked>, NotAnswered> {
    let mut values: Vec<Text> = Vec::with_capacity(keys.len());
    for &key in keys {
        let quoted = js_regex!(r"^'(.*)'$").exec(key, 0);
        let value = match quoted.as_ref().and_then(|quoted| quoted.get(1)) {
            Some(quoted) => Some(run.texts.keep(quoted)),
            None => constant_value(run, resolve, file, key)?,
        };
        let Some(value) = value else { return Ok(None) };
        values.push(value);
    }
    let bound = prop_literals(run, resolve, file, run.texts.keep(prop))?;
    if bound.incomplete {
        return Ok(None);
    }
    let users_of = |value: Text| bound.names.iter().find(|(name, _)| *name == value).map(|(_, sites)| sites.clone());
    let chosen: Vec<_> = values.into_iter().enumerate().filter_map(|(place, value)| Some((place, users_of(value)?))).collect();
    Ok(if chosen.is_empty() { None } else { Some(chosen) })
}
