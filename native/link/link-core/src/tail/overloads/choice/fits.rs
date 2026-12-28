//! Whether an overload takes the arguments of a call. `kinds` are those of [`Picking::arguments_of`].

use super::super::chosen::{By, Passing};
use super::super::groups::keys::plain_param_type;
use super::super::kinds::{is_value_kind, passing_of, TypedBy};
use super::super::{CallSite, LinkId, OverloadId, Param, Picking, Taking};
use crate::basics::arg_fit::{arg_fit, Fitness, Ranking, TypeFacts, ASSIGNABLE, NEVER, UNKNOWN};
use crate::basics::filled::FitParam;
use crate::basics::names::{before_last, is_value_key};
use crate::{Fit, Res};
use js_regex::js_regex;
use link_api::Text;
use model::CallFactsHas;

/// How well an argument fits a parameter of the key. One without a key is not known.
pub(super) fn fit_of<'m>(kind: &str, key: Option<&str>, types: &TypeFacts<'_, 'm>, ranked: Ranking<'m>) -> Fitness {
    key.map_or(UNKNOWN, |key| arg_fit(kind, key, types, ranked))
}

impl<'r, 'm> Picking<'_, 'r, 'm> {
    /// How the overload takes each argument, where the languages on both sides order overloads by whether they box. None
    /// where they do not (`takingOf`, symbol-linker.ts:3326).
    pub(in crate::tail::overloads) fn taking_of(&self, overload: OverloadId, site: &CallSite<'m>, link: LinkId) -> Res<Option<Taking>> {
        let (run, own) = (self.cx.run, self.overload(overload));
        let Some(language) = own.type_key.filter(|_| self.has_hook(own.file, CallFactsHas::ValueForm)) else { return Ok(None) };
        if site.arg_kinds(run.model()).is_none() {
            return Ok(None);
        }
        let read = self.arguments_of(site, link, overload)?;
        let Some(forms) = &read.forms else { return Ok(None) };
        let form_of = self.hooks_of(own.file).map_or(Ok(None), |calls| calls.value_form())?;
        let types = self.types_of_language(own.file)?;
        let mut at = Vec::with_capacity(read.kinds.len());
        for (place, kind) in read.kinds.iter().enumerate() {
            let param = own.params.get(place).copied().filter(|param| !param.is_variadic(run.model()));
            let Some((param, written)) = param.and_then(|param| Some((param, param.typed()?))) else {
                at.push(Passing { by: By::Unknown, taken: None, exact: false });
                continue;
            };
            let name = plain_param_type(run.texts.get(written));
            let of_method = || own.own_type_parameters.iter().any(|own| run.text(*own) == name);
            let typed_by = self.is_open_type(overload, written).then(|| if of_method() { TypedBy::Method } else { TypedBy::Class });
            let key = self.key_for(overload, param, Some(*kind), language, written)?;
            let declared = form_of.and_then(|form_of| form_of(run.texts.get(written)));
            at.push(passing_of(run.texts.get(*kind), forms[place], key.map(|key| run.texts.get(key)), declared, &types, typed_by));
        }
        let taken = !own.variadic && at.iter().all(|passing| passing.taken == Some(true));
        Ok(Some(Taking {
            taken,
            misfits: at.iter().any(|passing| passing.taken == Some(false)),
            boxes: at.iter().any(|passing| passing.by == By::Boxing),
            strict: taken && at.iter().all(|passing| passing.by == By::Strict),
            exact: taken && at.iter().all(|passing| passing.exact),
            at,
        }))
    }

    /// Whether the call may reach an overload of a library that the class does not declare: the language says what a value may
    /// be passed as, so the type of a library's parameter is known, and the class has a supertype that the project does not
    /// declare or only adds to (`reachesLibrary`, symbol-linker.ts:3452).
    pub(super) fn reaches_library(&self, link: LinkId) -> Res<bool> {
        let (run, link) = (self.cx.run, self.link(link));
        let owner = before_last(run.texts.get(link.target_symbol), ".");
        if owner.is_empty() || !self.has_hook(link.target_file, CallFactsHas::ValueSupertypes) {
            return Ok(false);
        }
        Ok(self.cx.type_hierarchy()?.ancestors(run, owner).is_some_and(|above| above.library_reached))
    }

    /// Whether a literal, a primitive or an array cannot be passed: the parameter is of a reference type that the value does
    /// not convert to, whether the project declares that type or not (`valueMisfit`, symbol-linker.ts:3462).
    pub(in crate::tail::overloads) fn value_misfit(&self, overload: OverloadId, kinds: &[Text]) -> Res<bool> {
        let run = self.cx.run;
        let is_value = |kind: &str| is_value_kind(run, kind, &[]) || kind.ends_with("[]");
        self.any_misfit(overload, &self.overload(overload).params, kinds, |kind, _| is_value(kind))
    }

    /// Whether an argument of a class of the project meets a parameter of a value: `RgbKit(colour)`, whose one constructor of
    /// the count takes a byte. A `null` and a value say nothing here, since the box of a value reads as the value, nor does a
    /// parameter of a class, which a hierarchy that is declared in part may still take (`classArgumentMisfit`,
    /// symbol-linker.ts:3477).
    pub(super) fn class_argument_misfit(&self, overload: OverloadId, kinds: &[Text], params: &[Param<'m>]) -> Res<bool> {
        let (run, own) = (self.cx.run, self.overload(overload));
        if own.type_key.is_none() {
            return Ok(false);
        }
        let types = self.types_of_language(own.file)?;
        let among = own.ranked.among(run);
        // A key of the language's own is a value too, and one without a sign where its twin with one is.
        let takes_value = |key: &str| {
            let twin = || own.ranked.signed_twin(run, key).is_some_and(|twin| is_value_key(run, twin, among));
            is_value_key(run, key, among) || twin()
        };
        let is_class =
            |kind: &str| kind != "null" && js_regex!(r"^[A-Za-z_][\w.:]*$").test(kind) && !is_value_kind(run, kind, &[]) && types.ancestors(kind).is_some();
        self.any_misfit(overload, params, kinds, |kind, key| key.map_or_else(|| is_class(kind), takes_value))
    }

    /// Whether an argument misfits a parameter whose type is known. `counts` is asked of the kind first, and then with the key
    /// of the parameter.
    fn any_misfit(&self, overload: OverloadId, params: &[Param<'m>], kinds: &[Text], counts: impl Fn(&str, Option<&str>) -> bool) -> Res<bool> {
        let (texts, own) = (&self.cx.run.texts, self.overload(overload));
        let Some(language) = own.type_key else { return Ok(false) };
        let types = self.types_of_language(own.file)?;
        for (kind, param) in kinds.iter().zip(params) {
            let kind = texts.get(*kind);
            let Some((_, written)) = self.closed(overload, *param).filter(|_| counts(kind, None)) else { continue };
            let key = texts.get(self.key_in(language, own.file, written, own.ranked, None)?);
            if counts(kind, Some(key)) && arg_fit(kind, key, &types, own.ranked) == NEVER {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether nothing that the arguments are confirms the overload, so that one of a library may be meant: it has a parameter
    /// of a class, and each such parameter meets an argument that nothing is known of. Its parameters of values say nothing,
    /// since the library's overload may take the same ones. `raw`: the kinds as the call has them (`unconfirmedBy`,
    /// symbol-linker.ts:3497).
    pub(super) fn unconfirmed_by(&self, overload: OverloadId, kinds: &[Text], raw: Option<&[Text]>) -> Res<bool> {
        let (run, own) = (self.cx.run, self.overload(overload));
        let Some(language) = own.type_key else { return Ok(false) };
        let types = self.types_of_language(own.file)?;
        let mut class_typed = false;
        for (at, kind) in kinds.iter().enumerate() {
            let Some((_, written)) = self.closed_param(overload, at) else { continue };
            let key = self.key_in(language, own.file, written, own.ranked, None)?;
            let spelled = run.texts.get(key);
            if !is_class_key(self, spelled) {
                continue;
            }
            if arg_fit(run.texts.get(*kind), spelled, &types, own.ranked) != UNKNOWN {
                return Ok(false);
            }
            // The language may say by its conventions what a chain gives (`cs.getTime(12)` a `Time`).
            let chain = raw.and_then(|raw| raw.get(at)).map(|raw| run.texts.get(*raw)).filter(|raw| raw.starts_with('.'));
            if let Some(chain) = chain.filter(|_| self.has_hook(own.file, CallFactsHas::ResultTypeHint)) {
                let hint = self.hooks_of(own.file).map_or(Ok(None), |calls| calls.result_type_hint())?;
                let named = hint.and_then(|hint| hint(chain)).filter(|named| !named.is_empty());
                if let Some(named) = named {
                    if self.groups.type_key(self.cx, language, run.texts.keep(named))? == key {
                        return Ok(false);
                    }
                }
            }
            class_typed = true;
        }
        Ok(class_typed)
    }

    /// Whether the arguments confirm the overload: none misfits, and one is known to be what a parameter of a class takes
    /// (`confirmedBy`, symbol-linker.ts:3520).
    pub(in crate::tail::overloads) fn confirmed_by(&self, overload: OverloadId, kinds: &[Text]) -> Res<bool> {
        let (texts, own) = (&self.cx.run.texts, self.overload(overload));
        let Some(language) = own.type_key else { return Ok(false) };
        let types = self.types_of_language(own.file)?;
        let mut confirming = false;
        for (at, kind) in kinds.iter().enumerate() {
            let Some((param, written)) = self.closed_param(overload, at) else { continue };
            let key = self.key_for(overload, param, Some(*kind), language, written)?.map(|key| texts.get(key));
            let fit = fit_of(texts.get(*kind), key, &types, own.ranked);
            if fit == NEVER {
                return Ok(false);
            }
            confirming |= fit >= ASSIGNABLE && key.is_some_and(|key| is_class_key(self, key));
        }
        Ok(confirming)
    }

    /// Whether an argument is known to misfit the overload (`misfitBy`, symbol-linker.ts:3535).
    pub(super) fn misfit_by(&self, overload: OverloadId, kinds: &[Text]) -> Res<bool> {
        let (texts, own) = (&self.cx.run.texts, self.overload(overload));
        let Some(language) = own.type_key else { return Ok(false) };
        let types = self.types_of_language(own.file)?;
        for (at, kind) in kinds.iter().enumerate() {
            let Some((param, written)) = self.closed_param(overload, at) else { continue };
            let key = self.key_for(overload, param, Some(*kind), language, written)?.map(|key| texts.get(key));
            if fit_of(texts.get(*kind), key, &types, own.ranked) == NEVER {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether a function is passed where the overload takes a value: `tall { m => m.id }` on `tall(s: String)`
    /// (`functionForValue`, symbol-linker.ts:3614).
    pub(super) fn function_for_value(&self, overload: OverloadId, kinds: &[Text]) -> Res<bool> {
        let (run, own) = (self.cx.run, self.overload(overload));
        let Some(language) = own.type_key else { return Ok(false) };
        for (kind, param) in kinds.iter().zip(&own.params) {
            let written = param.typed().filter(|_| run.texts.get(*kind).starts_with("->") && !param.is_variadic(run.model()));
            let Some(written) = written else { continue };
            if is_value_key(run, run.texts.get(self.key_in(language, own.file, written, own.ranked, None)?), &[]) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The overloads whose parameters take the labels of the call, in the order of the list.
    // `picks` has a method of a supertype to ask about that is no overload: `Cx::overloads_fitting` answers that one.
    // port: src/core/overload-fit.ts#overloadsLabelsFit@af727650791d
    pub(in crate::tail::overloads) fn labels_fit(&self, list: &[OverloadId], call: &Fit) -> Res<Vec<OverloadId>> {
        Ok(list.iter().copied().filter(|overload| self.takes_labels(*overload, call)).collect())
    }

    /// Those of them that take the count of the call and its labels (`overloadsFitting` without a pick, overload-fit.ts).
    pub(super) fn fitting(&self, list: &[OverloadId], count: u32, call: &Fit) -> Vec<OverloadId> {
        let takes_count = |own: &OverloadId| (self.overload(*own).min..=self.overload(*own).max).contains(&count);
        list.iter().copied().filter(|own| takes_count(own) && self.takes_labels(*own, call)).collect()
    }

    fn takes_labels(&self, overload: OverloadId, call: &Fit) -> bool {
        let Some(labels) = &call.labels else { return true };
        self.cx.labels_fit(&self.fit_params(overload), self.overload(overload).variadic, labels, call)
    }

    /// The parameters of the overload as the labels of a call are held against them.
    pub(super) fn fit_params(&self, overload: OverloadId) -> Vec<FitParam> {
        let run = self.cx.run;
        let of = |param: &Param<'m>| param.declared().map_or_else(|| FitParam::required(run.texts.keep("this")), |param| FitParam::of(run.model(), param));
        self.overload(overload).params.iter().map(of).collect()
    }
}

/// Whether the key is that of a class: no value, not the type that every other one is, and no function.
fn is_class_key(picking: &Picking, key: &str) -> bool {
    key != "object" && !key.starts_with("->") && !is_value_key(picking.cx.run, key, &[])
}
