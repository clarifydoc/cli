//! Prints the ported hooks of each language as JSON, by their names in the plugins: `{"rust":["resolveImport"]}`. A script
//! that asks the crates over real files reads it, so no second list has to be kept.

use link_plugins::PLUGINS;
use model::Key;
use serde_json::{Map, Value};

/// `calls.super_start_class` → `calls.superStartClass`.
fn in_typescript(path: &str) -> String {
    let mut words = path.split('_');
    let first = words.next().unwrap_or("").to_string();
    words.fold(first, |name, word| name + &word[..1].to_uppercase() + &word[1..])
}

fn main() {
    let rows = PLUGINS.iter().map(|plugin| {
        let hooks: Value = plugin.hooks.ported().into_iter().map(in_typescript).collect();
        (plugin.language.text(&()).to_string(), hooks)
    });
    println!("{}", Value::Object(rows.collect::<Map<_, _>>()));
}
