//! Which methods of one name in a class answer one requirement (`src/core/fanout-overloads.ts`).

use super::requirement::{own_params, same_labels, stated_type, takes_count, Same};
use super::type_arguments::ClosedOver;
use super::written::{bare_type, spelled, wrapping};
use link_api::{Run, Text};
use model::{FunctionInfo, FunctionInfoVisibility, Id};
use std::borrow::Cow;
use std::cell::RefCell;
use std::rc::Rc;

/// How well two parameters fit: [`APART`], or more than that the closer they are.
type Score = i32;

/// The types of the two parameters are not one.
const APART: Score = -1;

/// A requirement, the methods of its name in a class, and what tells which of them answer it.
pub(super) struct Requirement<'a, 'm> {
    /// The method of the interface, or the abstract one.
    pub method: Id<FunctionInfo>,
    /// The type parameters of the type that states it.
    pub letters: &'a [&'m str],
    pub candidates: Vec<Id<FunctionInfo>>,
    /// The type parameters of the class.
    pub class_letters: &'a [&'m str],
    pub same: Same,
    /// The number of parameters tells the methods of a name apart: one that cannot take as many arguments as the requirement
    /// states is another overload, also where the class declares no other. Only within one language: two may count one method
    /// differently.
    pub count_binds: bool,
    /// The other requirements of the name. A method that answers one of them and not this one is that one's.
    pub siblings: Vec<Id<FunctionInfo>>,
    /// What the class says of the type parameters by names of its own (`typealias Pad = Data`).
    pub bindings: Vec<(&'m str, &'m str)>,
    /// What the class closes the type parameters over, once for each way in which it does. Empty where nothing states it.
    pub type_arguments: Rc<[ClosedOver]>,
    /// The methods of the name that other parts of the class declare. A type argument that one of them takes is answered there.
    pub elsewhere: Vec<Id<FunctionInfo>>,
}

/// One parameter as it is compared.
struct ReadParam<'m> {
    /// Empty where the parameter states no type.
    spelled: Cow<'m, str>,
    key: Cow<'m, str>,
    /// The type parameter that it is written as, with the marks around it.
    letter: Option<Cow<'m, str>>,
    /// The type parameter is one of the method, which hides one of its type of the name.
    own: bool,
    /// The type parameter of its type that it is written as, without a mark: what the class binds.
    placeholder: Option<Cow<'m, str>>,
}

/// What a type parameter is bound to.
struct Binding<'m> {
    name: &'m str,
    spelled: Cow<'m, str>,
    key: Cow<'m, str>,
}

/// Each method is read once, with the type parameters of the side that it was first asked on.
type ReadParams<'m> = RefCell<Vec<(Id<FunctionInfo>, Rc<[ReadParam<'m>]>)>>;

struct Comparison<'c, 'a, 'm> {
    run: &'c Run<'m>,
    of: &'c Requirement<'a, 'm>,
    read: ReadParams<'m>,
}

/// The methods of a class that answer a requirement, where it declares several of the name.
///
/// Where labels bind, one with other labels is none of them, and the only one with the same labels answers whatever types it
/// writes, unless another requirement has those labels too. Where the number of parameters binds, one that cannot take as many
/// arguments is none of them. A method that this requirement does not fit and another one of the name does is that one's. The
/// types are compared for those that are left: two keys that differ leave a method out, and the closest ones are the answer. A
/// type parameter takes any type, except where the class binds it: then it takes that type, and any again where no method takes
/// it.
///
/// `None` where nothing can tell: the class has one method of the name, or no side states parameters. An empty list: no method
/// of the class answers the requirement.
// port: src/core/fanout-overloads.ts#implementingOverloads@ef4d20dc52dc
pub(super) fn implementing_overloads<'m>(run: &Run<'m>, of: &Requirement<'_, 'm>) -> Option<Vec<Id<FunctionInfo>>> {
    let model = run.model();
    let (method, siblings) = (of.method, &of.siblings);
    let mut candidates = of.candidates.clone();
    if candidates.is_empty() {
        return None;
    }
    let compare = Comparison { run, of, read: RefCell::default() };
    let ways: Vec<Vec<Binding>> = match &*of.type_arguments {
        [] => vec![compare.bound(&[])],
        ways => ways.iter().map(|way| compare.bound(way)).collect(),
    };
    let same_arity = |own: Id<FunctionInfo>| type_parameter_count(run, own) == type_parameter_count(run, method);
    // The only method of the name in the class stays the answer, unless the labels or another requirement rule it out.
    let lone = candidates.len() == 1;
    let mut narrowed = false;
    if of.same.labels_bind {
        let is_labelled = |own: &Id<FunctionInfo>| same_labels(run, own.of(model), method.of(model));
        let labelled: Vec<_> = candidates.iter().copied().filter(is_labelled).collect();
        if labelled.is_empty() {
            return Some(labelled);
        }
        if labelled.len() == 1 && !siblings.iter().any(is_labelled) {
            return (!lone).then_some(labelled);
        }
        narrowed = labelled.len() < candidates.len();
        candidates = labelled;
    }
    if of.count_binds {
        let taking: Vec<_> = candidates.iter().copied().filter(|own| compare.takes(*own, compare.wanted(method).len())).collect();
        if taking.is_empty() {
            return Some(taking);
        }
        narrowed |= taking.len() < candidates.len();
        candidates = taking;
    }
    if !siblings.is_empty() {
        let unbound = [Vec::new()];
        let bounds = if of.type_arguments.is_empty() { &unbound[..] } else { &ways[..] };
        let own: Vec<_> = candidates.iter().copied().filter(|own| compare.is_not_a_siblings(*own, bounds)).collect();
        if own.is_empty() {
            return Some(own);
        }
        narrowed |= own.len() < candidates.len();
        candidates = own;
    }
    if lone {
        return None;
    }
    let count_of = |own: Id<FunctionInfo>| own_params(run, own.of(model)).count();
    let wanted = count_of(method);
    let arity_tells = candidates.iter().any(|own| same_arity(*own)) && !candidates.iter().all(|own| same_arity(*own));
    if wanted == 0 && !arity_tells && candidates.iter().all(|own| count_of(*own) == 0) {
        return narrowed.then_some(candidates);
    }
    let mut pool: Vec<_> = candidates.iter().copied().filter(|own| count_of(*own) == wanted).collect();
    if pool.is_empty() {
        pool = candidates.iter().copied().filter(|own| compare.takes(*own, wanted)).collect();
        // A requirement whose parameters were not read has none where every method takes some: its count tells nothing.
        if pool.is_empty() && wanted == 0 {
            return narrowed.then_some(candidates);
        }
    }
    let is_private = |own: Id<FunctionInfo>| own.of(model).visibility == Some(Some(FunctionInfoVisibility::Private));
    let pool = keep_if_any(pool, |own| !is_private(own));
    let rank = |bound: &[Binding]| {
        let (mut best, mut closest) = (APART, Vec::new());
        for own in pool.iter().copied() {
            let score = compare.score(method, own, bound);
            if score > best {
                best = score;
                closest = vec![own];
            } else if score == best && score != APART {
                closest.push(own);
            }
        }
        // Of equal ones those that declare as many type parameters are the answer, then those that no other requirement of the
        // name states more closely.
        let closest = keep_if_any(closest, same_arity);
        let is_claimed = |own| siblings.iter().any(|other| compare.shape_fits(*other, own) && compare.score(*other, own, bound) > best);
        keep_if_any(closest, |own| !is_claimed(own))
    };
    let answered_elsewhere = |bound: &[Binding]| of.elsewhere.iter().any(|own| compare.shape_fits(method, *own) && compare.score(method, *own, bound) > 0);
    let mut taken = Vec::new();
    for bound in &ways {
        let own = rank(bound);
        let is_answered = !own.is_empty() || answered_elsewhere(bound);
        taken.extend(if is_answered { own } else { rank(&[]) });
    }
    Some(pool.iter().copied().filter(|own| taken.contains(own)).collect())
}

impl<'c, 'm> Comparison<'c, '_, 'm> {
    /// The parameters of a method with these type parameters of its type in scope.
    // port: src/core/fanout-overloads.ts#readParams@b959b440b3dd
    fn side(&self, method: Id<FunctionInfo>, letters: &[&'m str]) -> Rc<[ReadParam<'m>]> {
        if let Some((_, read)) = self.read.borrow().iter().find(|(known, _)| *known == method) {
            return read.clone();
        }
        let (run, model) = (self.run, self.run.model());
        let function = method.of(model);
        let own_letters = function.type_parameter_names(model).unwrap_or_default().of(model);
        let is_own = |name: &str| own_letters.iter().any(|own| run.text(*own) == name);
        let read = own_params(run, function).map(|param| {
            let Some(written) = stated_type(run, param) else {
                return ReadParam { spelled: "".into(), key: "".into(), letter: None, own: false, placeholder: None };
            };
            let stated = param.type_parameter(model).map(|letter| run.text(letter));
            let (spelled, key) = (spelled(written), self.of.same.key_of(written));
            let letter = stated.map_or_else(|| spelled.clone(), Cow::Borrowed);
            let name = bare_type(&letter).into_owned();
            let own = is_own(&name);
            let is_letter = stated.is_some() || own || letters.contains(&&*name);
            let placeholder = (letters.contains(&&*letter) && !is_own(&letter)).then(|| letter.clone());
            ReadParam { spelled, key, letter: is_letter.then_some(letter), own: is_letter && own, placeholder }
        });
        let read: Rc<[ReadParam]> = read.collect();
        self.read.borrow_mut().push((method, read.clone()));
        read
    }

    /// The parameters of a requirement.
    fn wanted(&self, requirement: Id<FunctionInfo>) -> Rc<[ReadParam<'m>]> {
        self.side(requirement, self.of.letters)
    }

    /// What the type parameters are bound to in one of the ways, before what the class says of them by names of its own.
    // port: src/core/fanout-overloads.ts#readBindings@5d424f5eaae3
    fn bound(&self, way: &[(Text, Text)]) -> Vec<Binding<'c>>
    where
        'm: 'c,
    {
        let texts = &self.run.texts;
        let stated = way.iter().rev().map(|(name, argument)| (texts.get(*name), texts.get(*argument)));
        let read = |(name, argument)| Binding { name, spelled: spelled(argument), key: self.of.same.key_of(argument) };
        stated.chain(self.of.bindings.iter().copied()).map(read).collect()
    }

    /// A requirement against a method, parameter by parameter: [`APART`] where the types that both state are not one, 2 for one
    /// spelling, 1 for one key, 0 where a side states none. A type parameter on either side takes any and scores 0, and 1
    /// where both sides write one of the method. One of the interface that is bound reads as what it is bound to; a method that
    /// writes the name of the type parameter itself, which the class gives to that type, scores 3.
    // port: src/core/fanout-overloads.ts#pairScores@887646d160b9
    fn pairs(&self, requirement: Id<FunctionInfo>, own: Id<FunctionInfo>, bound: &[Binding]) -> Vec<Score> {
        let (want, have) = (self.wanted(requirement), self.side(own, self.of.class_letters));
        let pair = |(at, want): (usize, &ReadParam)| {
            let Some(have) = have.get(at).filter(|have| !want.spelled.is_empty() && !have.spelled.is_empty()) else { return 0 };
            let binding = want.placeholder.as_ref().and_then(|name| bound.iter().find(|binding| binding.name == name));
            if let Some(to) = binding {
                return match &have.letter {
                    Some(letter) if *letter == to.spelled => 2,
                    Some(_) => 0,
                    None if have.spelled == to.spelled => 2,
                    None if Some(&have.spelled) == want.placeholder.as_ref() => 3,
                    None if !self.of.class_letters.contains(&&*to.spelled) && to.key == have.key => 1,
                    None => APART,
                };
            }
            match (&want.letter, &have.letter) {
                (None, None) if want.spelled == have.spelled => 2,
                (None, None) if want.key == have.key => 1,
                (None, None) => APART,
                (Some(want_letter), Some(letter)) if want.own && have.own && wrapping(want_letter) == wrapping(letter) => 1,
                _ => 0,
            }
        };
        want.iter().enumerate().map(pair).collect()
    }

    fn score(&self, requirement: Id<FunctionInfo>, own: Id<FunctionInfo>, bound: &[Binding]) -> Score {
        sum(&self.pairs(requirement, own, bound))
    }

    /// Whether a call can pass so many arguments.
    fn takes(&self, own: Id<FunctionInfo>, count: usize) -> bool {
        takes_count(self.run, own.of(self.run.model()), count)
    }

    /// Whether the method takes the arguments of a requirement as far as labels and their number tell.
    fn shape_fits(&self, requirement: Id<FunctionInfo>, own: Id<FunctionInfo>) -> bool {
        let model = self.run.model();
        if self.of.same.labels_bind && !same_labels(self.run, requirement.of(model), own.of(model)) {
            return false;
        }
        self.takes(own, self.wanted(requirement).len())
    }

    /// Whether no other requirement of the name has a better right to the method than this one.
    fn is_not_a_siblings(&self, own: Id<FunctionInfo>, bounds: &[Vec<Binding>]) -> bool {
        let (run, method, siblings) = (self.run, self.of.method, &self.of.siblings);
        let fits = self.shape_fits(method, own);
        let readings: Vec<Vec<Score>> = if fits { bounds.iter().map(|bound| self.pairs(method, own, bound)).collect() } else { Vec::new() };
        if readings.iter().any(|pairs| !pairs.contains(&APART)) {
            // Where both fit it is that one's which declares as many type parameters (`Get<T>(url)` beside `Get(url)`).
            let count = type_parameter_count(run, own);
            let fits_as_well = |other: Id<FunctionInfo>| bounds.iter().zip(&readings).all(|(bound, pairs)| self.score(other, own, bound) >= sum(pairs));
            let claims = |other: &Id<FunctionInfo>| type_parameter_count(run, *other) == count && self.shape_fits(*other, own) && fits_as_well(*other);
            return count == type_parameter_count(run, method) || !siblings.iter().any(claims);
        }
        // Two types that are not one may still be a spelling that no key joins, such as an alias. Another requirement then has
        // the method only where it states the type at each place where this one's differs. A type parameter that takes any there
        // is not enough.
        let mine = readings.first();
        let claims = |other: &Id<FunctionInfo>| {
            if !self.shape_fits(*other, own) {
                return false;
            }
            let theirs = self.pairs(*other, own, &[]);
            let states = |(at, mine): (usize, &Score)| *mine != APART || theirs.get(at).is_some_and(|score| *score > 0);
            !theirs.contains(&APART) && mine.is_none_or(|mine| mine.iter().enumerate().all(states))
        };
        !siblings.iter().any(claims)
    }
}

/// Of the methods of one name in a class of a language without overloads, the body that answers a requirement, whatever
/// parameters it lists. The name can still declare two members, a static one beside one of an instance or the two accessors of
/// a property. So those of the kind of the requirement are asked, and of them the last one that takes as many arguments, else
/// the last: a later definition replaces an earlier one, and a stub for the types stands above its body.
// port: src/core/fanout-overloads.ts#bodyAnswering@3988ef660e12
pub(super) fn body_answering(run: &Run, requirement: &FunctionInfo, declared: &[Id<FunctionInfo>]) -> Option<Id<FunctionInfo>> {
    let model = run.model();
    let kind_of = |function: &FunctionInfo| (function.is_static(model).is_some(), function.accessor(model));
    let of_kind: Vec<_> = declared.iter().copied().filter(|own| kind_of(own.of(model)) == kind_of(requirement)).collect();
    let pool = if of_kind.is_empty() { declared } else { &of_kind };
    let count = own_params(run, requirement).count();
    let takes = |own: &&Id<FunctionInfo>| takes_count(run, own.of(model), count);
    pool.iter().rfind(takes).or(pool.last()).copied()
}

// port: src/core/fanout-overloads.ts#typeParameterCount@2d486ee231b4
fn type_parameter_count(run: &Run, function: Id<FunctionInfo>) -> usize {
    let model = run.model();
    function.of(model).type_parameter_names(model).map_or(0, |names| names.len())
}

/// Those that the test keeps, or all where it keeps none.
// port: src/core/fanout-overloads.ts#keepIfAny@31d92053cc99
fn keep_if_any<T: Copy>(items: Vec<T>, test: impl Fn(T) -> bool) -> Vec<T> {
    if items.len() < 2 {
        return items;
    }
    let kept: Vec<T> = items.iter().copied().filter(|item| test(*item)).collect();
    if kept.is_empty() {
        items
    } else {
        kept
    }
}

/// How well a method takes a requirement: [`APART`] where one pair is.
// port: src/core/fanout-overloads.ts#typeScore@52cdfd8f038c
fn sum(pairs: &[Score]) -> Score {
    if pairs.contains(&APART) {
        APART
    } else {
        pairs.iter().sum()
    }
}

#[cfg(test)]
mod tests;
