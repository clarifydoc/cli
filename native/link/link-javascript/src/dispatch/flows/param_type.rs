//! `param-type`: a parameter without a type is what its callers pass (`refresh(clubApi)` for `function refresh(api: any)`), so
//! `api.load()` in it runs the member of that value. Every place that calls the function has to pass a local of the same type,
//! and nobody may hand the function on by its name: who receives it calls it with something else.

use super::typed_values::{functions_of, home_of, Declares, Stated, TypedValue};
use super::{inferred, names};
use link_api::{NumberMap, NumberSet, Res, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::{is_identifier, only};
use model::{said, trim, FileAnalysis, FileId, PropFlowsArgLocals, Str};

/// A function with the places that name it.
struct Called<'m> {
    file: FileId,
    name: Text,
    sites: Vec<(&'m FileAnalysis, &'m PropFlowsArgLocals)>,
}

/// The links of `param-type`.
// port: src/extractors/plugins/javascript/prop-flows.ts#JsParamTypeResolver.resolve@4c82282f0783
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let is_untyped = |stated: Option<Str>| matches!(trim(stated.map_or("", |stated| run.text(stated))), "" | "any" | "unknown");
    let mut links = Vec::new();
    let mut seen: NumberSet<(Spot, Text)> = NumberSet::default();
    for Called { file, name, sites } in called(cx)? {
        // The TypeScript parts the file and the name of its key at the last `#`, so a private name leads to no file.
        if sites.iter().any(|(_, site)| site.reference.is_some()) || run.texts.get(name).contains('#') {
            continue;
        }
        let file = run.analysis(file);
        let Some(callee) = only(functions_of(run, file, name)) else { continue };
        for (index, param) in callee.params.of(model).iter().enumerate() {
            if !is_identifier(run.text(param.name)) || !is_untyped(param.r#type) {
                continue;
            }
            // A local of that name with a type is another value.
            let locals = callee.local_types.unwrap_or_default().of(model);
            if locals.iter().any(|local| local.name == param.name && !is_untyped(Some(local.r#type))) {
                continue;
            }
            let passed = sites.iter().map(|(caller, site)| match site.args.of(model).get(index).copied().flatten().and_then(said) {
                Some(name) => TypedValue::of(cx, caller, Stated::Local { name, within: Some(site.function) }),
                None => Ok(None),
            });
            let Some(value) = TypedValue::agreed(passed)? else { continue };
            for function in file.functions.of(model) {
                if function.line < callee.line || function.end_line > callee.end_line {
                    continue;
                }
                if !std::ptr::eq(function, callee) && function.params.of(model).iter().any(|own| own.name == param.name) {
                    continue;
                }
                for call in function.calls.of(model) {
                    if call.bound_locally(model).is_some() {
                        continue;
                    }
                    let Some([_, member]) = names(run.text(call.name)).filter(|[head, _]| *head == run.text(param.name)) else { continue };
                    let Some(target) = value.member(cx, member) else { continue };
                    let source = Spot { file: file.file_path, symbol: function.name.into(), line: call.line };
                    if seen.insert((source, call.name.into())) {
                        links.push(inferred(source, call.name.into(), target));
                    }
                }
            }
        }
    }
    Ok(links)
}

/// The functions that the files name with arguments, in the order in which they are found.
fn called<'m>(cx: &DispatchCx<'_, 'm>) -> Res<Vec<Called<'m>>> {
    let model = cx.run.model();
    let mut called: Vec<Called> = Vec::new();
    let mut places: NumberMap<(FileId, Text), usize> = NumberMap::default();
    for caller in cx.files() {
        let sites = caller.prop_flows.and_then(|flows| flows.of(model).arg_locals).unwrap_or_default();
        for site in sites.of(model) {
            let Some((file, name)) = home_of(cx, caller, site.callee.into(), Declares::Function)? else { continue };
            let place = *places.entry((file, name)).or_insert(called.len());
            if place == called.len() {
                called.push(Called { file, name, sites: Vec::new() });
            }
            called[place].sites.push((caller, site));
        }
    }
    Ok(called)
}
