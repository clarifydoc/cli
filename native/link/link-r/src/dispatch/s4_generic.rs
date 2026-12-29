//! The methods of a generic function of R: `setGeneric("describe", …)` declares it, and `setMethod("describe", "Club", …)` is one of
//! the bodies that a call of it can run. Which one, the class of the argument says and not the call, so it links to all.

use link_api::{NumberMap, NumberSet, Res};
use link_shared::dispatch::{functions_of, symbol_of, DispatchCx, DispatchLink, Spot};
use model::{Confidence, Str};

/// The links of `s4-generic`.
// port: src/extractors/plugins/r/generic-resolver.ts#RGenericResolver.resolve@fcaa576e282a
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let model = run.model();
    let mut links = Vec::new();
    let is_generic = |markers: model::List<Str>| markers.of(model).iter().any(|marker| run.text(*marker) == "setGeneric");
    let functions = cx.files().flat_map(|file| file.functions.of(model));
    let generics: NumberSet<Str> = functions.filter(|function| function.markers(model).is_some_and(is_generic)).map(|function| function.name).collect();
    if generics.is_empty() {
        return Ok(links);
    }
    let mut methods: NumberMap<Str, Vec<Spot>> = NumberMap::default();
    for file in cx.files() {
        for (class, method) in functions_of(run, file).filter(|(class, method)| class.is_some() && generics.contains(&method.name)) {
            methods.entry(method.name).or_default().push(Spot { file: file.file_path, symbol: symbol_of(run, class, method), line: method.line });
        }
    }
    let mut seen = NumberSet::default();
    for file in cx.files() {
        for (class, function) in functions_of(run, file) {
            for call in function.calls.of(model) {
                for target in methods.get(&call.name).into_iter().flatten() {
                    let source = Spot { file: file.file_path, symbol: symbol_of(run, class, function), line: call.line };
                    if seen.insert((source, (target.file, target.symbol))) {
                        links.push(DispatchLink::between(source, call.name.into(), *target, Confidence::Inferred));
                    }
                }
            }
        }
    }
    Ok(links)
}
