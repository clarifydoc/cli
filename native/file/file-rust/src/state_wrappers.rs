//! What a web or desktop framework hands a handler its shared state in.
//!
//! Each gives the members of its value out as its own (`Deref`), so `store.sign()` on a `store: web::Data<ClubStore>` is
//! `ClubStore.sign`. Known by the whole path: a project's own `State<T>` is a type like any other.

use std::borrow::Cow;

use file_core::undecorated;
use file_program::{Forms, Function, Local};
use js_regex::js_regex;
use lookup::LookupMap;
use model::trim;

use crate::imports::imports;
use crate::params::split_list;
use crate::type_steps::next;

// port: src/extractors/plugins/rust/state-wrappers.ts#WRAPPERS@10ddfe9b8ddf
const WRAPPERS: [&str; 8] = [
    "activitypub_federation::config::Data",
    "actix_web::web::Data",
    "axum::Extension",
    "axum::extract::Extension",
    "axum::extract::State",
    "poem::web::Data",
    "rocket::State",
    "tauri::State",
];

/// The names that the `use` lines of a file give to items and modules, each with its whole path: `TauriState` is `tauri::State`.
pub struct Used<'t>(LookupMap<Cow<'t, str>, String>);

impl<'t> Used<'t> {
    /// None where the file names no such framework.
    ///
    // port: src/extractors/plugins/rust/state-wrappers.ts#usedPaths@11236480fa03
    // port: src/extractors/plugins/rust/state-wrappers.ts#FRAMEWORK@e60a09bd4753
    pub fn of(forms: &'t Forms<'t>) -> Option<Self> {
        if !js_regex!(r"\b(?:activitypub_federation|actix_web|axum|poem|rocket|tauri)\b").test(forms.text) {
            return None;
        }
        let mut out = LookupMap::new();
        for import in imports(forms) {
            for name in &import.specifiers {
                out.entry(name.clone()).or_insert_with(|| [&*import.source, "::", import.own_name(name)].concat());
            }
        }
        Some(Self(out))
    }
}

/// The type that a wrapper holds, as it is written: `TauriState<'_, super::squad::State>` holds `super::squad::State`. None for
/// any other type.
///
// port: src/extractors/plugins/rust/state-wrappers.ts#wrappedState@11ab6d3ef5e6
pub fn wrapped<'x>(of: &'x str, used: &Used) -> Option<&'x str> {
    let found = js_regex!(r"^(?:&\s*(?:'\w+\s+)?(?:mut\s+)?)?(\w+)((?:::\w+)*)\s*<([^]*)>$").exec(of, 0)?;
    let (head, rest) = (found.get(1)?, found.get(2)?);
    let path = [used.0.get(head).map_or(head, String::as_str), rest].concat();
    if !WRAPPERS.contains(&&*path) {
        return None;
    }
    let held = split_list(found.get(3)?).into_iter().map(trim).find(|of| !of.is_empty() && !of.starts_with('\''))?;
    Some(undecorated(held))
}

/// A parameter that is a wrapper answers as what is in it: a local says so, and the parameter keeps its type as written.
///
// port: src/extractors/plugins/rust/state-wrappers.ts#addWrappedStates@3b349ec72aa1
pub fn add<'t>(function: &mut Function<'t>, used: &Used) {
    for param in &function.params {
        let Some(of) = param.of.clone().filter(|_| !param.is_part) else { continue };
        let Some(of) = next(of, |of| wrapped(of, used).map(Cow::Borrowed)) else { continue };
        if !of.is_empty() && !function.locals.iter().any(|local| local.name == param.name) {
            function.locals.push(Local { name: param.name.clone(), of, ..Local::default() });
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::testkit::with_classes;

    /// What each function states of the values of its parameters.
    fn held(text: &str) -> Vec<String> {
        with_classes(text, |classes, functions| {
            let all = functions.iter().chain(classes.iter().flat_map(|class| &class.methods));
            all.flat_map(|function| &function.locals).map(|local| format!("{}: {}", local.name, local.of)).collect()
        })
    }

    #[test]
    fn a_wrapper_answers_as_what_is_in_it() {
        let text = "use actix_web::web;\nuse axum::{extract::State, Extension};\nfn sign(clubs: web::Data<ClubStore>) {}\nfn play(State(clubs): State<Arc<ClubStore>>, Extension(mut cup): Extension<Cup>, page: Query<Page>) {\n}\nfn whole(kits: poem::web::Data<&KitRoom>) {}\n";
        assert_eq!(held(text), ["clubs: ClubStore", "clubs: Arc<ClubStore>", "cup: Cup", "kits: KitRoom"]);
        let text = "use tauri::State as DeskState;\nstruct State;\nimpl State {\n    fn train(&self, squad: DeskState<'_, super::squad::State>, own: DeskState<'_, State>) {}\n}\n";
        assert_eq!(held(text), ["squad: super::squad::State", "own: State"]);
    }

    #[test]
    fn a_type_of_the_project_and_a_part_of_the_value_are_none() {
        assert_eq!(held("use crate::pitch::State;\nuse axum::Router;\nfn sign(clubs: State<ClubStore>) {}\n"), [""; 0]);
        let text = "use axum::extract::State;\nfn sign(State(Clubs { db, .. }): State<Clubs>, State(Bench(sub)): State<Bench<Sub>>) {}\n";
        assert_eq!(held(text), [""; 0]);
        assert_eq!(held("fn sign(clubs: State<ClubStore>) {}\n"), [""; 0]);
    }
}
