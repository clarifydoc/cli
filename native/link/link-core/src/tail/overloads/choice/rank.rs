//! The best of several overloads by the keys of their parameters (`src/core/overload-args.ts`). It knows no overload and no
//! link, only keys.

use super::super::kinds::is_value_kind;
use super::super::{Ranked, RankedParams, VariadicTail};
use crate::basics::arg_fit::{arg_fit, Fitness, Ranking, TypeFacts, ASSIGNABLE, NEVER, RANKED_EXACT, SPREAD, UNKNOWN};
use crate::basics::names::is_deferred_kind;
use link_api::{Text, Texts};
use lookup::LookupMap;

/// The overloads that are possible by the same rules, and the best of them.
#[derive(Default)]
struct Tier {
    /// Each one by its place, with what its fixed parameters are worth and what the element of its tail adds.
    possible: Vec<(usize, Worth)>,
    best: Option<(usize, Worth)>,
    tie: bool,
}

/// What an overload is worth: first by its parameters, then by the element of its tail. So the tail tells two variadic ones
/// apart and never lifts one above an overload of a fixed count.
type Worth = (u32, u32);

impl Tier {
    fn add(&mut self, at: usize, worth: Worth) {
        self.possible.push((at, worth));
        match self.best {
            Some((_, best)) if worth < best => {}
            Some((_, best)) if worth == best => self.tie = true,
            _ => (self.best, self.tie) = (Some((at, worth)), false),
        }
    }
}

impl RankedParams {
    /// Whether the argument stands behind the fixed parameters.
    fn is_in_tail(&self, at: usize) -> bool {
        self.variadic && at >= self.rest_from.map_or(self.types.len().saturating_sub(1), |from| from as usize)
    }

    /// The argument is the only one that can stand behind the fixed parameters.
    fn has_one_in_tail(&self, count: usize) -> bool {
        count == self.rest_from.map_or(self.types.len(), |from| from as usize + 1)
    }

    pub(super) fn type_at(&self, at: usize) -> Option<Text> {
        self.types.get(at).copied().flatten()
    }

    /// The key that the argument is held against.
    // port: src/core/overload-args.ts#keyAt@329f9d6522e7
    fn key_at(&self, at: usize) -> Option<Text> {
        if !self.is_in_tail(at) {
            return self.type_at(at);
        }
        match self.tail {
            VariadicTail::Of { element, .. } => Some(element),
            VariadicTail::Untyped | VariadicTail::Unknown { .. } => None,
        }
    }
}

/// Ranks the candidates against the kinds of the arguments. `family`: all of them are wanted that are possible, else the best
/// one alone. `bestOverload` is [`Ranked::best`] without the family, `possibleOverloads` is [`Ranked::possible`] with it.
// port: src/core/overload-args.ts#rank@42bce25a7a00
// port: src/core/overload-args.ts#bestOverload@d4a948b002e0
// port: src/core/overload-args.ts#possibleOverloads@53ea1d12ac38
pub(in crate::tail::overloads) fn rank<'m>(
    kinds: &[Text],
    candidates: &[RankedParams],
    types: &TypeFacts<'_, 'm>,
    ranked: Ranking<'m>,
    family: bool,
) -> Ranked {
    let (run, texts) = (types.run, &types.run.texts);
    let says = |kind: &Text| texts.get(*kind) != "?" && !is_deferred_kind(texts.get(*kind));
    if !kinds.iter().any(says) {
        return Ranked { best: None, possible: (0..candidates.len()).collect() };
    }
    // An overload that an argument reaches only by a conversion that may lose something counts where no other one is possible.
    let (among, strict) = (ranked.among(run), ranked.without_narrowing());
    let is_among = |key: &str| among.iter().any(|value| run.text(*value) == key);
    let [mut whole, mut narrowing] = [Tier::default(), Tier::default()];
    let mut fits: Vec<Option<Vec<Fitness>>> = Vec::new();
    'candidates: for (at, candidate) in candidates.iter().enumerate() {
        fits.push(None);
        let (mut score, mut behind, mut narrowed) = (0, 0, false);
        let mut each = Vec::new();
        for (place, kind) in kinds.iter().enumerate() {
            let kind = texts.get(*kind);
            if candidate.is_in_tail(place) {
                let fit = tail_fit(kind, candidate, kinds.len(), types, ranked);
                if fit == NEVER {
                    continue 'candidates;
                }
                score += u32::from(UNKNOWN);
                behind += u32::from(fit.saturating_sub(UNKNOWN));
                continue;
            }
            let param = candidate.type_at(place).map_or("", |param| texts.get(param));
            let fit = arg_fit(kind, param, types, ranked);
            if fit == NEVER {
                continue 'candidates;
            }
            narrowed |= !param.is_empty() && is_among(kind) && is_among(param) && arg_fit(kind, param, types, strict) == NEVER;
            score += u32::from(fit);
            each.push(fit);
        }
        if ranked.ranks() && !candidate.variadic {
            fits[at] = Some(each);
        }
        (if narrowed { &mut narrowing } else { &mut whole }).add(at, (score, behind));
    }
    let used = if whole.possible.is_empty() { narrowing } else { whole };
    let possible: Vec<usize> = used.possible.iter().map(|(at, _)| *at).collect();
    let Some((best, worth)) = used.best else { return Ranked::default() };
    if !used.tie {
        return Ranked { best: Some(best), possible };
    }
    let mut best = None;
    if types.library_ancestors.is_some() {
        let top: Vec<usize> = used.possible.iter().filter(|(_, own)| *own == worth).map(|(at, _)| *at).collect();
        let is_first = |at: &usize| top.iter().all(|other| other == at || more_specific(&candidates[*at], &candidates[*other], kinds, types, ranked));
        let mut specific = top.iter().copied().filter(is_first);
        best = specific.next().filter(|_| specific.next().is_none());
    }
    if !ranked.ranks() || !family {
        return Ranked { best, possible };
    }
    let fits: Vec<Option<Vec<Fitness>>> = possible.iter().map(|at| fits[*at].take()).collect();
    Ranked { best, possible: least_specialized_out(texts, &possible, &fits, candidates) }
}

/// How well an argument behind the fixed parameters fits the element of the tail. One that is alone there may be the array of
/// them.
// port: src/core/overload-args.ts#tailFit@7cc6b596e0aa
fn tail_fit<'m>(kind: &str, params: &RankedParams, count: usize, types: &TypeFacts<'_, 'm>, ranked: Ranking<'m>) -> Fitness {
    let VariadicTail::Of { element, array } = params.tail else { return UNKNOWN };
    if element == Text::EMPTY || kind == SPREAD {
        return UNKNOWN;
    }
    let texts = &types.run.texts;
    let element = texts.get(element);
    let own = arg_fit(kind, element, types, ranked);
    if is_value_kind(types.run, kind, &[]) || !params.has_one_in_tail(count) {
        return own;
    }
    let whole = match array {
        Some(array) => arg_fit(kind, texts.get(array), types, ranked),
        None => arg_fit(kind, &[element, "[]"].concat(), types, ranked),
    };
    own.max(whole)
}

/// Whether the one overload is called before the other because of what is above the classes of the library: `wave(Exception)`
/// before `wave(Throwable)` for an exception of the project. Wherever the two differ the argument has to be known to fit; one
/// of a class that the language does not list may be below neither.
// port: src/core/overload-args.ts#moreSpecific@127790bced3a
fn more_specific<'m>(one: &RankedParams, other: &RankedParams, kinds: &[Text], types: &TypeFacts<'_, 'm>, ranked: Ranking<'m>) -> bool {
    let texts = &types.run.texts;
    let mut narrower = false;
    for (at, kind) in kinds.iter().enumerate() {
        let (own, wider) = (one.key_at(at), other.key_at(at));
        if own == wider {
            continue;
        }
        let Some((own, wider)) = own.zip(wider).map(|(own, wider)| (texts.get(own), texts.get(wider))) else { return false };
        if !library_narrower(own, wider, types) || arg_fit(texts.get(*kind), own, types, ranked) < ASSIGNABLE {
            return false;
        }
        narrower = true;
    }
    narrower
}

/// Whether the one key is below the other one, a class of the library, by what the language states of its classes. What the
/// project alone puts above a class is not asked.
// port: src/core/overload-args.ts#libraryNarrower@f5a78a86720a
fn library_narrower(own: &str, wider: &str, types: &TypeFacts) -> bool {
    if types.library_ancestors.is_none() || types.declares(wider) {
        return false;
    }
    match types.ancestors(own) {
        Some(above) => types.names(&above, wider) || types.reaches_through_library(&above, wider),
        None => types.above(own).is_some_and(|above| above.contains(&wider)),
    }
}

/// How an argument fits a parameter, for whether two overloads say the same there.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Token {
    Exact,
    /// How well, and the key of the parameter where it has one.
    Fit(Fitness, Option<Text>),
}

/// The places among `possible` that no other one outranks. `fits` says of each of them how every argument fits it, and nothing of
/// an overload of a variable count.
///
/// One overload can outrank another only where it fits exactly wherever that one does, and in more places. So the overloads
/// are put together by where they fit exactly, and are looked up by what they say everywhere else: a tie of thousands is not
/// compared pair by pair.
// port: src/core/overload-args.ts#leastSpecializedOut@39c2ce19f806
pub(in crate::tail::overloads) fn least_specialized_out(
    texts: &Texts,
    possible: &[usize],
    fits: &[Option<Vec<Fitness>>],
    candidates: &[RankedParams],
) -> Vec<usize> {
    let token = |fit: Fitness, param: Option<Text>| match fit {
        RANKED_EXACT => Token::Exact,
        fit => Token::Fit(fit, param.and_then(Text::said).filter(|param| texts.get(*param) != "?")),
    };
    // Of each one in `possible` what it says of every argument. Nothing where its count is not fixed.
    let tokens: Vec<Option<Vec<Token>>> = possible
        .iter()
        .zip(fits)
        .map(|(at, fits)| Some(fits.as_ref()?.iter().enumerate().map(|(place, fit)| token(*fit, candidates[*at].type_at(place))).collect()))
        .collect();
    let said = |one: usize| tokens[one].as_deref().unwrap_or_default();
    let mut masks: Vec<(Vec<bool>, Vec<usize>)> = Vec::new();
    let mut places: LookupMap<Vec<bool>, usize> = LookupMap::new();
    for (one, tokens) in tokens.iter().enumerate() {
        let Some(tokens) = tokens else { continue };
        let mask: Vec<bool> = tokens.iter().map(|token| *token == Token::Exact).collect();
        let place = *places.entry(mask.clone()).or_insert_with(|| {
            masks.push((mask, Vec::new()));
            masks.len() - 1
        });
        masks[place].1.push(one);
    }
    let off_mask = |one: usize, mask: &[bool]| -> Vec<Option<Token>> { said(one).iter().zip(mask).map(|(token, exact)| (!exact).then_some(*token)).collect() };
    let holds = |outer: &[bool], inner: &[bool]| inner.iter().zip(outer).all(|(inner, outer)| *outer || !inner);
    let mut by_rest: Vec<Option<LookupMap<Vec<Option<Token>>, usize>>> = masks.iter().map(|_| None).collect();
    let mut outranked = vec![false; possible.len()];
    for (inner, (mask, members)) in masks.iter().enumerate() {
        let above: Vec<usize> = (0..masks.len()).filter(|outer| *outer != inner && holds(&masks[*outer].0, mask)).collect();
        for outer in &above {
            by_rest[*outer].get_or_insert_with(|| {
                let (mask, members) = &masks[*outer];
                let mut first = LookupMap::new();
                members.iter().for_each(|one| {
                    first.entry(off_mask(*one, mask)).or_insert(*one);
                });
                first
            });
        }
        for under in members {
            outranked[*under] = above.iter().any(|outer| {
                let over = by_rest[*outer].as_ref().and_then(|first| first.get(&off_mask(*under, &masks[*outer].0)));
                over.is_some_and(|over| outranks(said(*over), said(*under)))
            });
        }
    }
    possible.iter().zip(outranked).filter(|(_, outranked)| !outranked).map(|(at, _)| *at).collect()
}

/// Whether the one is the more specialized overload: it fits exactly wherever the two differ, and they do. An exact fit is
/// beaten by nothing. A better one that is not exact proves nothing beside a parameter that a template types, which may take
/// the argument exactly.
// port: src/core/overload-args.ts#outranks@74928aa5b9fb
fn outranks(over: &[Token], under: &[Token]) -> bool {
    let mut better = false;
    for (over, under) in over.iter().zip(under) {
        if over == under {
            continue;
        }
        if *over != Token::Exact {
            return false;
        }
        better = true;
    }
    better
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, classes, with_run, Given};
    use crate::Cx;
    use model::Language;

    const FACTS: &str = r#""calls":{"conversionRanks":true,"convertsTo":{"char*":["string"]},"convertsAmong":["int","double","small"]}"#;

    /// The parameters of an overload: keys, and `...` with the key of an element for a tail.
    fn overload(cx: Cx, written: &str) -> RankedParams {
        let mut params = RankedParams::default();
        for key in written.split(',').filter(|key| !key.is_empty()) {
            let Some(element) = key.strip_prefix("...") else {
                params.types.push((key != "-").then(|| cx.run.texts.keep(key)));
                continue;
            };
            (params.variadic, params.rest_from) = (true, Some(params.types.len() as u32));
            params.tail = match element {
                "" => VariadicTail::Untyped,
                "-" => VariadicTail::Unknown { array: None },
                element => VariadicTail::Of { element: cx.run.texts.keep(element), array: None },
            };
        }
        params
    }

    fn library_ancestors(key: &str) -> Option<Vec<&'static str>> {
        match key {
            "Injury" => Some(vec!["Absence", "Report"]),
            "Absence" => Some(vec!["Report"]),
            _ => None,
        }
    }

    /// The best one and the possible ones, in a language that ranks (`ranks`) or does not, with the classes of its library.
    fn ranked(ranks: bool, kinds: &[&str], candidates: &[&str]) -> (Option<usize>, Vec<usize>) {
        let club = classes(&[class("Strain", [1, 1], &[], r#""extends":"Injury""#)]);
        with_run(Given { loaded: FACTS, files: &[("club.go", &club)], ..Given::default() }, |cx| {
            let types = TypeFacts { library_ancestors: Some(library_ancestors), ..TypeFacts::of(cx.run, cx.type_hierarchy().unwrap()) };
            let kinds: Vec<Text> = kinds.iter().map(|kind| cx.run.texts.keep(kind)).collect();
            let candidates: Vec<RankedParams> = candidates.iter().map(|written| overload(cx, written)).collect();
            let ranking = if ranks { Ranking::of(cx.run.call_facts(Language::Go)) } else { Ranking::default() };
            let Ranked { best, possible } = rank(&kinds, &candidates, &types, ranking, true);
            assert_eq!(best, rank(&kinds, &candidates, &types, ranking, false).best);
            (best, possible)
        })
    }

    #[test]
    fn the_best_overload_fits_every_argument_and_most_of_them_exactly() {
        assert_eq!(ranked(false, &["int", "string"], &["long,string", "int,string", "int,boolean"]), (Some(1), vec![0, 1]));
        assert_eq!(ranked(false, &["int"], &["string", "boolean"]), (None, vec![]));
        assert_eq!(ranked(false, &["int"], &["int", "int"]), (None, vec![0, 1]));
        // Nothing is known of any argument.
        assert_eq!(ranked(false, &["?", "@kit", ".kit"], &["int", "string"]), (None, vec![0, 1]));
        assert_eq!(ranked(false, &[], &["int"]), (None, vec![0]));
        // One argument more than the parameters say.
        assert_eq!(ranked(false, &["int", "int"], &["int", "long,-"]), (Some(0), vec![0, 1]));
    }

    #[test]
    fn a_tail_tells_variadic_overloads_apart_and_beats_no_fixed_one() {
        assert_eq!(ranked(false, &["int"], &["...int", "...long", "...string"]), (Some(0), vec![0, 1]));
        assert_eq!(ranked(false, &["Kit"], &["...Kit", "Kit"]), (Some(1), vec![0, 1]));
        assert_eq!(ranked(false, &["Kit[]"], &["...Kit", "...-", "..."]), (Some(0), vec![0, 1, 2]));
        // The array of them is passed alone, and is none of several.
        assert_eq!(ranked(false, &["Strain[]", "Strain[]"], &["...Strain"]), (None, vec![]));
        assert_eq!(ranked(false, &["*"], &["...int", "List"]), (Some(0), vec![0]));
        assert_eq!(ranked(false, &["string", "int"], &["string,...string", "string,...int"]), (Some(1), vec![1]));
    }

    #[test]
    fn a_tail_without_a_place_begins_at_the_last_parameter() {
        with_run(Given { files: &[("club.go", "")], ..Given::default() }, |cx| {
            let of = |types: &str, tail| RankedParams { variadic: true, tail, ..overload(cx, types) };
            let [int, ints] = ["int", "ints"].map(|key| cx.run.texts.keep(key));
            let tail = VariadicTail::Of { element: int, array: Some(ints) };
            let types = TypeFacts::of(cx.run, cx.type_hierarchy().unwrap());
            let fits = |kind: &str, count| tail_fit(kind, &of("string,-", tail), count, &types, Ranking::default());
            assert_eq!([fits("ints", 2), fits("ints", 3), fits("int", 2)], [crate::basics::arg_fit::EXACT, NEVER, crate::basics::arg_fit::EXACT]);
            assert_eq!([of("string,-", tail).key_at(0), of("string,-", tail).key_at(1)], [Some(cx.run.texts.keep("string")), Some(int)]);
            let bare = of("", VariadicTail::Of { element: Text::EMPTY, array: None });
            assert_eq!((bare.is_in_tail(0), bare.has_one_in_tail(0), tail_fit("int", &bare, 1, &types, Ranking::default())), (true, true, UNKNOWN));
        });
    }

    #[test]
    fn a_tie_goes_to_the_narrower_class_of_the_library() {
        assert_eq!(ranked(false, &["Strain"], &["Report", "Absence"]), (Some(1), vec![0, 1]));
        assert_eq!(ranked(false, &["Injury"], &["Report", "Absence"]), (Some(1), vec![0, 1]));
        // Each is narrower at one of the two, and one that nobody lists may be below neither.
        assert_eq!(ranked(false, &["Strain", "Strain"], &["Report,Absence", "Absence,Report"]), (None, vec![0, 1]));
        assert_eq!(ranked(false, &["Recovery"], &["Report", "Absence"]), (None, vec![0, 1]));
        assert_eq!(ranked(false, &["Strain", "Kit"], &["Report,-", "Absence,Car"]), (None, vec![0, 1]));
    }

    #[test]
    fn a_conversion_that_loses_something_counts_where_there_is_no_other() {
        assert_eq!(ranked(true, &["int"], &["small", "long"]), (Some(1), vec![1]));
        assert_eq!(ranked(true, &["int"], &["small", "boolean"]), (Some(0), vec![0]));
    }

    #[test]
    fn a_tie_leaves_out_what_a_more_specialized_overload_outranks() {
        // `int` twice: the first two differ in a parameter that a template types.
        assert_eq!(ranked(true, &["int", "?"], &["int,Kit", "-,Kit", "int,Kit", "-,Car"]), (None, vec![0, 2, 3]));
        // A promotion proves nothing beside a parameter without a type.
        assert_eq!(ranked(true, &["char", "?"], &["int,Kit", "int,Kit", "-,Kit"]), (None, vec![0, 1, 2]));
        assert_eq!(ranked(false, &["int", "?"], &["int,Kit", "-,Kit", "int,Kit"]), (None, vec![0, 1, 2]));
        // A tail is outranked by nothing.
        assert_eq!(ranked(true, &["int"], &["int", "int", "...int"]), (None, vec![0, 1, 2]));
    }

    #[test]
    fn an_overload_is_outranked_by_one_that_is_exact_wherever_they_differ() {
        let [exact, unknown, promoted] = [Token::Exact, Token::Fit(UNKNOWN, None), Token::Fit(ASSIGNABLE, None)];
        assert!(outranks(&[exact, unknown], &[promoted, unknown]));
        assert!(!outranks(&[exact, unknown], &[exact, unknown]));
        assert!(!outranks(&[exact, promoted], &[unknown, unknown]));
    }
}
