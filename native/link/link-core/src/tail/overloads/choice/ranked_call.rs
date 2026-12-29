//! The choice of one call by how well each argument fits (in `chooseIn`, symbol-linker.ts:3900).

use super::super::chosen::ArgumentKinds;
use super::super::groups::keys::{plain_param_type, variadic_element};
use super::super::kinds::{is_temporary_kind, is_type_argument_kind};
use super::super::{Choice, Line, OverloadId, Param, RankedParams, VariadicTail};
use super::bound_value::{Mark, Value};
use super::boxing::Unboxed;
use super::fits::fit_of;
use super::one_call::{Compared, OneCall};
use super::rank::rank;
use crate::basics::arg_fit::{declared_of_cast, Ranking, ASSIGNABLE, BRACED_LIST, EXACT, NOT_A_LAMBDA_TARGET, NOT_FROM_BRACED_LIST, NOT_FROM_TEMPORARY};
use crate::basics::type_hierarchy::WrittenIn;
use crate::rules::chains::walk::bound_parameter;
use crate::Res;
use js_regex::js_regex;
use link_api::Text;
use model::{CallExtractionHooksClosureFitsFunctionalTypes as ClosureFits, CallFactsHas, FileId, Language};
use std::rc::Rc;

/// What a closure that the call passes is held against, by what the language of the call states.
#[derive(Clone, Copy, PartialEq, Eq)]
enum ClosureRule {
    /// Nothing is stated, or the call passes no closure that a file declares the type of.
    Refusals,
    /// A type of the project takes one where it has a single method.
    Declared,
    /// Only a function type takes one (`functions`).
    Functions,
}

/// The arguments of the call, read for the language of the first overload.
pub(super) struct RankedCall<'s, 'c, 'a, 'r, 'm> {
    call: &'s OneCall<'c, 'a, 'r, 'm>,
    raw: &'s [Text],
    read: Rc<ArgumentKinds>,
    language: Language,
    ranked: Ranking<'m>,
    boxing: Option<&'s Unboxed>,
    /// The file whose language says how its calls are chosen.
    file: FileId,
    closures: ClosureRule,
    /// The class that the receiver is declared as, with its type arguments.
    received: Option<(Text, Vec<Text>)>,
}

fn is_closure(kind: &str) -> bool {
    kind.starts_with("->")
}

/// The key in front of its type arguments.
fn head_of(key: &str) -> &str {
    key.split('<').next().unwrap_or(key)
}

impl<'s, 'c, 'a, 'r, 'm> RankedCall<'s, 'c, 'a, 'r, 'm> {
    pub(super) fn new(
        call: &'s OneCall<'c, 'a, 'r, 'm>,
        raw: &'s [Text],
        language: Language,
        first: OverloadId,
        boxing: Option<&'s Unboxed>,
        file: FileId,
    ) -> Res<Self> {
        let picking = call.picking;
        let read = picking.arguments_of(call.site, call.link, first)?;
        let received = picking.receiver_arguments(call.site)?;
        let passes_closure = read.kinds.iter().any(|kind| is_closure(picking.cx.run.texts.get(*kind)));
        let stated = picking.facts_of(call.site.file).filter(|_| passes_closure).and_then(|facts| facts.closure_fits_functional_types);
        let closures = match stated {
            None | Some(ClosureFits::Boolean(false)) => ClosureRule::Refusals,
            Some(ClosureFits::Boolean(true)) => ClosureRule::Declared,
            Some(ClosureFits::Text(_)) => ClosureRule::Functions,
        };
        Ok(RankedCall { call, raw, read, language, ranked: picking.overload(first).ranked, boxing, file, closures, received })
    }

    fn kind(&self, at: usize) -> Option<&'r str> {
        self.read.kinds.get(at).map(|kind| self.call.picking.cx.run.texts.get(*kind))
    }

    /// The choice among these, of which the first is the one that the arguments were read for.
    pub(super) fn choose(&self, fits: &[OverloadId]) -> Res<Option<Choice>> {
        let (call, picking, raw) = (self.call, self.call.picking, self.raw);
        let kinds = &self.read.kinds[..];
        let candidates = fits.iter().map(|overload| self.candidate(*overload)).collect::<Res<Vec<RankedParams>>>()?;
        let types = picking.types_of_language(picking.overload(fits[0]).file)?;
        let library = picking.reaches_library(call.link)?;
        let possible = || rank(kinds, &candidates, &types, self.ranked, true).possible;
        let written = call.lists().unwrap_or(1);
        let lists = |at: usize| picking.overload(fits[at]).lists.unwrap_or(1);
        // Where the best one needs a list more than the call writes (`attempt { 3 }` on `attempt(n: Int)(f: => T)`) and another
        // one is possible that does not, they are a tie.
        let best = rank(kinds, &candidates, &types, self.ranked, false).best;
        if let Some(best) = best.filter(|best| lists(*best) <= written || !possible().iter().any(|at| lists(*at) <= written)) {
            let forwarding = self.forwarding(fits, best, &candidates, &types, &possible)?;
            if !forwarding.is_empty() {
                let mut tied = [vec![best], forwarding].concat();
                tied.sort_unstable();
                return call.tied_exactly(&tied.iter().map(|at| fits[*at]).collect::<Vec<_>>(), self.ranked);
            }
            let unconfirmed = library && picking.unconfirmed_by(fits[best], kinds, Some(raw))?;
            return Ok(Some(Choice::One { line: picking.overload(fits[best]).line, unconfirmed }));
        }
        let possible: Vec<OverloadId> = possible().into_iter().map(|at| fits[at]).collect();
        if possible.is_empty() && library && self.all(fits, |overload| picking.value_misfit(overload, kinds))? {
            // A value misfits each of them: the call means the overload of a supertype that a library declares.
            return Ok(Some(Choice::None));
        }
        if let [only] = fits {
            // The one constructor of the count, which an argument of a class misfits: the link stays on the class.
            let line = picking.overload(*only).line;
            let stays = possible.is_empty() && picking.class_argument_misfit(*only, kinds, &call.passed(*only)?)?;
            return Ok(Some(if stays { Choice::ClassOnly { constructor: line } } else { Choice::one(line) }));
        }
        let fitting = if possible.is_empty() { fits.to_vec() } else { possible };
        let several = fitting.len() > 1;
        let family = picking.without_void_fills(fitting, kinds, raw)?;
        let mut choice = match family[..] {
            [only] if several => Some(Choice::one(picking.overload(only).line)),
            _ => call.tied_exactly(&family, self.ranked)?,
        };
        if let Some(Choice::Tie { lines, closest, .. }) = &mut choice {
            *closest = self.closest(&family, lines)?;
        }
        let unconfirmed = choice.is_some() && library && self.all(&family, |overload| picking.unconfirmed_by(overload, kinds, Some(raw)))?;
        if let Some(Choice::One { unconfirmed: is, .. } | Choice::Tie { unconfirmed: is, .. }) = &mut choice {
            *is |= unconfirmed;
        }
        Ok(choice)
    }

    fn all(&self, list: &[OverloadId], test: impl Fn(OverloadId) -> Res<bool>) -> Res<bool> {
        for overload in list {
            if !test(*overload)? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// The places of the overloads that take a temporary as it is by forwarding it (`T&&`), where the best one takes it only
    /// converted. They are tied with it, since nobody states what constrains them.
    fn forwarding(
        &self,
        fits: &[OverloadId],
        best: usize,
        candidates: &[RankedParams],
        types: &crate::basics::arg_fit::TypeFacts<'_, 'm>,
        possible: &dyn Fn() -> Vec<usize>,
    ) -> Res<Vec<usize>> {
        let (picking, texts) = (self.call.picking, &self.call.picking.cx.run.texts);
        if !picking.has_hook(self.file, CallFactsHas::ForwardedParameter) {
            return Ok(Vec::new());
        }
        let mut inexact = Vec::new();
        for (at, kind) in self.read.kinds.iter().enumerate() {
            if self.is_temporary(at)? {
                let key = candidates[best].types.get(at).copied().flatten().map(|key| texts.get(key));
                if matches!(fit_of(texts.get(*kind), key, types, self.ranked), ASSIGNABLE | EXACT) {
                    inexact.push(at);
                }
            }
        }
        if inexact.is_empty() {
            return Ok(Vec::new());
        }
        let Some(forwarded) = picking.hooks_of(self.file).map_or(Ok(None), |calls| calls.forwarded_parameter())? else { return Ok(Vec::new()) };
        let forwards = |at: &usize| {
            let own = picking.overload(fits[*at]);
            inexact.iter().any(|place| {
                let param = own.params.get(*place).filter(|param| param.typed().is_none() && !param.is_variadic(picking.cx.run.model()));
                let name = param.and_then(|param| forwarded(param.as_written().map_or("", |written| texts.get(written))));
                name.is_some_and(|name| !own.class_parameters.is_some_and(|(names, _)| names.iter().any(|own| picking.cx.run.text(*own) == name)))
            })
        };
        Ok(possible().into_iter().filter(|at| *at != best && forwards(at)).collect())
    }

    /// The parameters of the overload as the arguments are ranked against them.
    fn candidate(&self, overload: OverloadId) -> Res<RankedParams> {
        let (picking, model) = (self.call.picking, self.call.picking.cx.run.model());
        let own = picking.overload(overload);
        let compared = self.call.compared(overload)?;
        let types = (0..compared.params.len()).map(|at| self.param_key(overload, &compared, at)).collect::<Res<Vec<_>>>()?;
        let tail = own.params.iter().position(|param| param.is_variadic(model));
        let has_typed_tail = || own.params.iter().any(|param| param.is_variadic(model) && param.typed().is_some());
        Ok(RankedParams {
            types,
            variadic: compared.variadic,
            // The untyped arguments begin at a parameter of any number, and those of a function that takes any number more behind
            // all of its parameters.
            rest_from: (compared.variadic && tail.is_none()).then_some(own.params.len() as u32),
            tail: match tail.filter(|_| compared.variadic && has_typed_tail() && !own.ranked.ranks()) {
                Some(at) => self.tail(overload, at)?,
                None => VariadicTail::Untyped,
            },
        })
    }

    /// What the arguments behind the fixed ones are held against. No closure fits there where the language refuses one of them
    /// the type of the element (`closuresInTail`).
    fn tail(&self, overload: OverloadId, at: usize) -> Res<VariadicTail> {
        let (picking, texts) = (self.call.picking, &self.call.picking.cx.run.texts);
        for kind in self.read.kinds.iter().skip(at).map(|kind| texts.get(*kind)).filter(|kind| is_closure(kind)) {
            let Some(written) = picking.overload(overload).params[at].written() else { outside!(3925) };
            if picking.refuses_closure(overload, kind, variadic_element(texts.get(written)), true)? == Some(true) {
                let never = texts.keep(NOT_A_LAMBDA_TARGET);
                return Ok(VariadicTail::Of { element: never, array: Some(never) });
            }
        }
        picking.variadic_tail(overload, self.language)
    }

    /// The key that the argument at the place is ranked against. None where the parameter says nothing of it.
    fn param_key(&self, overload: OverloadId, compared: &Compared<'_, 'm>, at: usize) -> Res<Option<Text>> {
        let (cx, texts) = (self.call.picking.cx, &self.call.picking.cx.run.texts);
        let Some(key) = self.typed_key(overload, compared.params[at], at)? else { return Ok(None) };
        if key == Text::EMPTY {
            return Ok(Some(key));
        }
        let kind = self.kind(at);
        let key = match kind.filter(|kind| is_closure(kind)) {
            Some(kind) => self.closure_key(overload, compared, at, kind, key)?,
            None => key,
        };
        // A class that a temporary of its own type does not build is out of reach for one. A named value of the type builds it.
        if self.is_temporary(at)? {
            let own = self.call.picking.overload(overload);
            let written = compared.params[at].typed().zip(own.namespace);
            let written = written.map(|(written, namespace)| WrittenIn { written: texts.get(written), namespace: texts.get(namespace) });
            if cx.type_hierarchy()?.refuses_temporary(cx.run, texts.get(key), kind.unwrap_or("?"), written) {
                return Ok(Some(texts.keep(NOT_FROM_TEMPORARY)));
            }
        }
        Ok(Some(key))
    }

    /// The key of the type that the parameter is written with, or that is known of it where it has none.
    fn typed_key(&self, overload: OverloadId, param: Param<'m>, at: usize) -> Res<Option<Text>> {
        let (picking, texts) = (self.call.picking, &self.call.picking.cx.run.texts);
        let own = picking.overload(overload);
        let kind = self.kind(at);
        let Some(written) = param.typed() else { return self.untyped_key(overload, param, kind) };
        if self.boxing.is_some_and(|boxing| boxing.is_unsure(overload, at)) {
            return Ok(None);
        }
        let as_written = param.as_written().filter(|written| texts.get(*written).contains('*'));
        let read = self.read.kinds.get(at).copied();
        let Some(key) = picking.key_for(overload, param, read, self.language, as_written.unwrap_or(written))? else { return Ok(None) };
        let spelled = texts.get(key);
        let is_open = |name: &str| own.type_parameters.as_ref().is_some_and(|names| names.has_text(texts, name));
        let is_exact = kind == Some(spelled);
        if is_exact && is_type_argument_kind(spelled) {
            // `Club.self` is no `Club.Type` where the caller has a type parameter of its own that is named `Club`.
            let seen = picking.type_parameters_at(self.call.site)?;
            if spelled.split(|c: char| !c.is_ascii_alphanumeric() && c != '_').any(|name| seen.has_text(texts, name) && !is_open(name)) {
                return Ok(None);
            }
        }
        if let Some(kind) = kind.filter(|kind| !kind.is_empty() && !is_exact) {
            // The class template under other arguments (`queue<friendly>` and `queue<OtherMatch>`), or named bare as inside
            // itself: the type parameters of the parameter may stand for them.
            if (spelled.contains('<') || kind.contains('<')) && head_of(kind) == head_of(spelled) {
                return Ok(None);
            }
        }
        Ok((is_exact || !is_open(plain_param_type(texts.get(written)))).then_some(key))
    }

    /// The same for a parameter that a template head leaves without a type.
    fn untyped_key(&self, overload: OverloadId, param: Param<'m>, kind: Option<&str>) -> Res<Option<Text>> {
        let (picking, cx, run) = (self.call.picking, self.call.picking.cx, self.call.picking.cx.run);
        let (own, texts) = (picking.overload(overload), &run.texts);
        let written = param.as_written().map(|written| texts.get(written));
        // A class template binds it by the type that the receiver is declared with (`Queue<match> ops; ops.push(item)`). That is
        // read off the receiver, so it speaks for the overload where the argument is of that type or a known one below it, and
        // never against it.
        if let (Some((class, args)), Some((names, owner))) = (&self.received, own.class_parameters) {
            if *class == owner && args.len() == names.len() {
                let names: Vec<&str> = names.iter().map(|name| run.text(*name)).collect();
                if let Some(bound) = written.and_then(|written| bound_parameter(written, &names, args)).and_then(Text::said) {
                    let key = picking.groups.type_key(cx, self.language, bound)?;
                    let is_below = || Res::Ok(cx.type_hierarchy()?.ancestors(run, kind.unwrap_or("")).is_some_and(|above| above.names.contains(key)));
                    return Ok((kind == Some(texts.get(key)) || is_below()?).then_some(key));
                }
            }
        }
        // A list in braces deduces no template parameter: such a parameter is never what it is passed to. One that is written as
        // the list type of the language deduces from it, and stays unknown.
        if kind == Some(BRACED_LIST) && picking.has_hook(self.file, CallFactsHas::BracedListType) {
            let heads = run.analysis(own.file).template_parameter_names(run.model()).map_or(&[][..], |names| names.of(run.model()));
            let written = written.unwrap_or("");
            if !heads.is_empty() {
                let is_list = picking.hooks_of(self.file).map_or(Ok(None), |calls| calls.braced_list_type())?;
                let names_head = || {
                    let mut words = js_regex!(r"[A-Za-z_]\w*", "g").match_all(written);
                    words.any(|word| heads.iter().any(|head| run.text(*head) == word.as_str()))
                };
                if !is_list.is_some_and(|is_list| is_list(written)) && names_head() {
                    return Ok(Some(texts.keep(NOT_FROM_BRACED_LIST)));
                }
            }
        }
        // Written as a type over another one (`std::unique_ptr<Base>&&`) it says what it takes, outermost.
        let Some(written) = written.filter(|written| written.contains('<')) else { return Ok(None) };
        let key = picking.groups.type_key(cx, self.language, texts.keep(written))?;
        Ok(texts.keep(head_of(texts.get(key))).said())
    }

    /// The key where a closure is passed: a function where the type takes one, and one that nothing fits where it surely takes
    /// none (`closureParameter`). An interface of the project with one method takes a closure, a class never does.
    fn closure_key(&self, overload: OverloadId, compared: &Compared<'_, 'm>, at: usize, kind: &str, key: Text) -> Res<Text> {
        let (picking, texts) = (self.call.picking, &self.call.picking.cx.run.texts);
        let written = compared.params[at].typed().map(|written| texts.get(written));
        let refused = |written_out: bool| match written {
            Some(written) => picking.refuses_closure(overload, kind, written, written_out),
            None => Ok(None),
        };
        let taken = |takes: bool| texts.keep(if takes { "->" } else { NOT_A_LAMBDA_TARGET });
        Ok(match self.closures {
            ClosureRule::Refusals if refused(true)? == Some(true) => taken(false),
            ClosureRule::Refusals => key,
            // Without labels an argument behind a parameter that is left to its default stands at the place of another one.
            ClosureRule::Functions if compared.whole && compared.params.len() > self.call.count as usize => taken(true),
            ClosureRule::Functions => match refused(self.raw.get(at).is_some_and(|raw| is_closure(texts.get(*raw))))? {
                Some(refuses) => taken(!refuses),
                None => picking.only_functions(key)?,
            },
            ClosureRule::Declared => picking.lambda_target(texts.get(key))?.map_or(key, taken),
        })
    }

    /// Whether the argument is only there for the call: one that the call makes (`std::string(x)`), or a named value that it
    /// gives away (`std::move(kit)`).
    fn is_temporary(&self, at: usize) -> Res<bool> {
        let (picking, run) = (self.call.picking, self.call.picking.cx.run);
        let raw = self.raw.get(at).map_or("", |raw| run.texts.get(*raw));
        if is_temporary_kind(run, raw, self.ranked) {
            return Ok(true);
        }
        let marks = self.call.call.arg_values(run.model()).map_or("", |marks| run.text(marks));
        let Some(name) = raw.strip_prefix('@').filter(|_| marks.as_bytes().get(at) == Some(&b'r')) else { return Ok(false) };
        let given = Some(Mark::Value(Value::Temporary));
        Ok(picking.settled_value(given, run.texts.keep(name).said(), self.call.site, false)? == Some(Value::Temporary))
    }

    /// Of a tie the lines that the arguments come closest to. None where they say nothing.
    fn closest(&self, family: &[OverloadId], lines: &[Line]) -> Res<Option<Vec<Line>>> {
        let (picking, texts) = (self.call.picking, &self.call.picking.cx.run.texts);
        let states_functions = || {
            let stated = picking.facts_of(self.file).and_then(|facts| facts.closure_fits_functional_types);
            matches!(stated, Some(ClosureFits::Text(_)))
        };
        if self.closures != ClosureRule::Refusals && states_functions() {
            let closest = self.tied_where(family, lines, |overload, compared, at, kind| {
                if !is_closure(kind) {
                    return Ok(true);
                }
                let Some(written) = compared.params.get(at).and_then(|param| param.typed()) else { return Ok(false) };
                let key = picking.groups.type_key(picking.cx, self.language, written)?;
                Ok(js_regex!(r"^->.").test(texts.get(key)) || picking.refuses_closure(overload, kind, texts.get(written), true)? == Some(false))
            })?;
            if closest.is_some() {
                return Ok(closest);
            }
        }
        // A variable that a type test may hold for: the overload of the type that it is declared with.
        if !self.read.kinds.iter().any(|kind| declared_of_cast(texts.get(*kind)).is_some()) {
            return Ok(None);
        }
        self.tied_where(family, lines, |overload, compared, at, kind| {
            let Some((declared, _)) = declared_of_cast(kind) else { return Ok(true) };
            let Some((param, written)) = compared.params.get(at).and_then(|param| Some((*param, param.typed()?))) else { return Ok(false) };
            let declared = texts.keep(declared);
            Ok(picking.key_for(overload, param, Some(declared), self.language, written)? == Some(declared))
        })
    }

    /// The lines of the tie whose overloads pass the test for every argument. None where there is none.
    fn tied_where(
        &self,
        family: &[OverloadId],
        lines: &[Line],
        test: impl Fn(OverloadId, &Compared<'_, 'm>, usize, &str) -> Res<bool>,
    ) -> Res<Option<Vec<Line>>> {
        let picking = self.call.picking;
        let mut closest = Vec::new();
        for overload in family {
            let line = picking.overload(*overload).line;
            if !lines.contains(&line) {
                continue;
            }
            let compared = self.call.compared(*overload)?;
            let mut passes = true;
            for (at, kind) in self.read.kinds.iter().enumerate() {
                passes = passes && test(*overload, &compared, at, picking.cx.run.texts.get(*kind))?;
            }
            if passes {
                closest.push(line);
            }
        }
        Ok((!closest.is_empty()).then_some(closest))
    }
}
