//! The best of several overloads by the keys of their parameters (`src/core/overload-args.ts`). It knows no overload and no
//! link, only keys.

use super::super::{Ranked, RankedParams};
use crate::basics::arg_fit::{Fitness, Ranking, TypeFacts};
use crate::Res;
use link_api::Text;

/// Ranks the candidates against the kinds of the arguments. `family`: all of them are wanted that are possible, else the best
/// one alone. `bestOverload` is [`Ranked::best`] without the family, `possibleOverloads` is [`Ranked::possible`] with it.
pub(in crate::tail::overloads) fn rank(kinds: &[Text], candidates: &[RankedParams], types: &TypeFacts, ranked: Ranking, family: bool) -> Res<Ranked> {
    unwritten!("rank", 470; kinds, candidates, types.builds, ranked.ranks(), family)
}

/// The places among `possible` that no other one outranks. `fits` says of each of them how every argument fits it, and nothing of
/// an overload of a variable count.
pub(in crate::tail::overloads) fn least_specialized_out(possible: &[usize], fits: &[Option<Vec<Fitness>>], candidates: &[RankedParams]) -> Res<Vec<usize>> {
    unwritten!("leastSpecializedOut", 538; possible, fits, candidates)
}
