use link_api::Run;
use model::{Dict, Entry, Model, Stored, Str};

/// What a record of the facts holds under a key that is written somewhere. For a key that is a text of the run already:
/// [`Run::at_key`].
// port: src/extractors/shared/own-value.ts#ownValue@73feddd85bf5
pub fn own_value<'m, V: Copy + 'm>(run: &Run<'m>, of: Option<Dict<V>>, key: &str) -> Option<V>
where
    Entry<Str, V>: Stored<Model>,
{
    run.at_key(of, run.texts.find(key)?).copied()
}
