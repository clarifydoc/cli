//! What a closure can be passed as.

use super::super::kinds::function_arities_match;
use super::super::{OverloadId, Picking};
use crate::basics::arg_fit::NOT_A_LAMBDA_TARGET;
use crate::basics::names::{before_generics, is_value_key, last_step};
use crate::name_set::NameSet;
use crate::Res;
use link_api::{ByText, Cached, NamesInSight, NumberMap, Run, Text};
use link_shared::written::is_dotted_name;
use model::{is_space, said, ClassInfo, ClassInfoKind, FunctionInfo, Model};
use std::cell::OnceCell;

/// What the project's types and the languages say of closures, each read when it is first asked for.
#[derive(Default)]
pub(super) struct Closures {
    /// What the language says of a kind and a type at an overload (`closureRefusals`).
    refusals: Cached<(OverloadId, Text, Text), Option<bool>>,
    /// The aliases of tuples (`tupleAliases`).
    tuple_aliases: OnceCell<NameSet>,
    /// The aliases of function types (`functionAliases`).
    function_aliases: OnceCell<NameSet>,
    targets: OnceCell<LambdaTargets>,
}

/// Which types of the project a closure can stand for, by their simple names.
struct LambdaTargets(NumberMap<Text, Option<bool>>);

/// `league.Action<T>` and `Outer::Action` are `Action`.
// port: src/core/lambda-targets.ts#simple@9984b24ad3b4
fn simple(name: &str) -> &str {
    last_step(before_generics(name))
}

/// Whether a method is only a signature. A default method and a static one have a body.
// port: src/core/lambda-targets.ts#isSignature@e7a43b62fb6b
fn is_signature(method: &FunctionInfo) -> bool {
    method.calls.is_empty() && method.end_line == method.line
}

/// An interface that has one method without a body and extends nothing takes a closure. No closure becomes a class that is not
/// abstract, or an enum. The declarations settle nothing else.
fn takes_closure(model: &Model, class: &ClassInfo) -> Option<bool> {
    match class.kind.unwrap_or(ClassInfoKind::Class) {
        ClassInfoKind::Interface => {
            let one = class.methods.of(model).iter().filter(|method| is_signature(method)).count() == 1;
            (one && said(class.extends).is_none() && class.implements.is_empty()).then_some(true)
        }
        ClassInfoKind::Class | ClassInfoKind::Enum if class.r#abstract(model).is_none() => Some(false),
        _ => None,
    }
}

impl LambdaTargets {
    /// A name that two declarations settle in different ways is not settled.
    // port: src/core/lambda-targets.ts#lambdaTargets@1e625033091b
    fn of(run: &Run) -> Self {
        let mut by_name: NumberMap<Text, Option<bool>> = NumberMap::default();
        for class in run.files().iter().flat_map(|file| file.classes.of(run.model())) {
            let takes = takes_closure(run.model(), class);
            let known = by_name.entry(run.texts.keep(simple(run.texts.get(run.class_name(class))))).or_insert(takes);
            if *known != takes {
                *known = None;
            }
        }
        LambdaTargets(by_name)
    }
}

impl Picking<'_, '_, '_> {
    /// What the language of the overload says of a closure of the kind, where a parameter is written with the type
    /// (`refusesClosure`, symbol-linker.ts:3011). None where it says nothing. `written_out`: the call writes the closure itself;
    /// that a parameter takes one of any number of parameters is said of such a closure alone, since a value keeps the count
    /// that it is declared with.
    pub(in crate::tail::overloads) fn refuses_closure(&self, overload: OverloadId, kind: &str, r#type: &str, written_out: bool) -> Res<Option<bool>> {
        let (run, texts, state) = (self.cx.run, &self.cx.run.texts, &self.groups.closures);
        let declared = self.overload(overload);
        let refuses = match run.ask(run.language_of(declared.file)).calls() {
            Some(calls) => calls.refuses_argument()?,
            None => None,
        };
        let Some(refuses) = refuses else { return Ok(None) };
        let refused = state.refusals.get_or((overload, texts.keep(kind), texts.keep(r#type)), || {
            let tuples = state.tuple_aliases.get_or_init(|| {
                let of_files = run.files().iter().flat_map(|file| file.tuple_type_aliases(run.model()).unwrap_or_default().of(run.model()));
                of_files.copied().map(Text::from).collect()
            });
            let open = |name: &str| declared.type_parameters.as_ref().is_some_and(|own| own.has_text(texts, name)) || tuples.has_text(texts, name);
            refuses(kind, r#type, &NamesInSight { open: &open, ..NamesInSight::NONE })
        });
        Ok(refused.filter(|refused| *refused || written_out))
    }

    /// The overloads without those that a closure of no parameters fills only by a type parameter standing for nothing
    /// (`(T) -> Void`), where the language calls another one that takes the closure as it is written, whatever the bodies of
    /// the closures do (`withoutVoidFills`, symbol-linker.ts:3141). `kinds` is what was read of the arguments, `written` what
    /// the call states of them.
    pub(in crate::tail::overloads) fn without_void_fills(&self, family: Vec<OverloadId>, kinds: &[Text], written: &[Text]) -> Res<Vec<OverloadId>> {
        let (cx, run, texts) = (self.cx, self.cx.run, &self.cx.run.texts);
        if family.len() < 2 || !kinds.iter().any(|kind| function_arities_match(texts.get(*kind), "->0")) {
            return Ok(family);
        }
        let picks = match run.ask(run.language_of(self.overload(family[0]).file)).calls() {
            Some(calls) => calls.empty_closure_picks()?,
            None => None,
        };
        let Some(picks) = picks else { return Ok(family) };
        let is_closure = |at: usize| texts.get(kinds[at]).starts_with("->");
        let closures: Vec<usize> = (0..kinds.len()).filter(|at| is_closure(*at)).collect();
        // The types of the parameters as they are written, with single blanks. Empty where nothing says which argument fills which.
        let types_of = |overload: OverloadId| -> Vec<String> {
            let params = &self.overload(overload).params;
            let of = |at: usize| if params.len() == kinds.len() { params[at].written().map_or("", |of| texts.get(of)) } else { "" };
            (0..kinds.len()).map(|at| of(at).split(is_space).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ")).collect()
        };
        let arity_matches = |overload: OverloadId, types: &[String], at: usize| -> Res<bool> {
            let Some(language) = self.overload(overload).type_key else { return Ok(false) };
            let key = self.groups.type_key(cx, language, texts.keep(&types[at]))?;
            Ok(function_arities_match(texts.get(kinds[at]), texts.get(key)))
        };
        let mut fitting: Vec<Vec<String>> = Vec::new();
        for overload in &family {
            let types = types_of(*overload);
            let mut fits = true;
            for at in &closures {
                fits = fits && arity_matches(*overload, &types, *at)?;
            }
            if fits {
                fitting.push(types);
            }
        }
        if fitting.is_empty() {
            return Ok(family);
        }
        let by_void = |overload: OverloadId, types: &[String]| -> Res<bool> {
            for at in closures.iter().copied().filter(|at| function_arities_match(texts.get(kinds[*at]), "->0")) {
                let written_out = written.get(at).is_some_and(|kind| texts.get(*kind).starts_with("->"));
                if !arity_matches(overload, types, at)? && self.refuses_closure(overload, texts.get(kinds[at]), &types[at], written_out)? == Some(false) {
                    return Ok(true);
                }
            }
            Ok(false)
        };
        // Where the parameter of another argument has another type, that argument may be what chooses.
        let alike = |one: &[String], other: &[String]| (0..kinds.len()).all(|at| is_closure(at) || !one[at].is_empty() && one[at] == other[at]);
        let of_closures = |types: &'_ [String]| closures.iter().map(|at| types[*at].clone()).collect::<Vec<_>>();
        let mut kept = Vec::with_capacity(family.len());
        for overload in family {
            let types = types_of(overload);
            let is_picked_over = |fitting: &Vec<String>| {
                let [own, open] = [of_closures(fitting), of_closures(&types)];
                let [own, open] = [&own, &open].map(|types| types.iter().map(String::as_str).collect::<Vec<_>>());
                alike(&types, fitting) && picks(&own, &open)
            };
            if !by_void(overload, &types)? || !fitting.iter().any(is_picked_over) {
                kept.push(overload);
            }
        }
        Ok(kept)
    }

    /// The key that a closure is held against where only a function type takes one (`onlyFunctions`, symbol-linker.ts:2999). A
    /// type of the project takes none. A name that nothing declares may be an alias of a function type.
    pub(in crate::tail::overloads) fn only_functions(&self, key: Text) -> Res<Text> {
        let (run, texts) = (self.cx.run, &self.cx.run.texts);
        let written = texts.get(key);
        if !is_dotted_name(written) || written == "object" || is_value_key(run, written, &[]) {
            return Ok(key);
        }
        let functions = self.groups.closures.function_aliases.get_or_init(|| {
            let of_files = run.files().iter().flat_map(|file| file.function_type_aliases(run.model()).unwrap_or_default().of(run.model()));
            of_files.copied().map(Text::from).collect()
        });
        let takes_none = self.cx.type_hierarchy()?.declares(run, written) && !functions.contains(key);
        Ok(texts.keep(if takes_none { NOT_A_LAMBDA_TARGET } else { "->" }))
    }

    /// Whether a closure can stand for the type of the project (`src/core/lambda-targets.ts`). None where the declarations do
    /// not settle that.
    pub(in crate::tail::overloads) fn lambda_target(&self, name: &str) -> Res<Option<bool>> {
        let run = self.cx.run;
        let targets = self.groups.closures.targets.get_or_init(|| LambdaTargets::of(run));
        Ok(targets.0.get_text(&run.texts, simple(name)).copied().flatten())
    }
}
