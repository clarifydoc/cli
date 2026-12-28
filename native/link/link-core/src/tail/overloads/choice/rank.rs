//! The best of several overloads by the keys of their parameters (`src/core/overload-args.ts`). It knows no overload and no
//! link, only keys.

use super::super::{Ranked, RankedParams};
use crate::basics::arg_fit::{Ranking, TypeFacts};
use crate::Res;
use link_api::Text;

/// Ranks the candidates against the kinds of the arguments. `family`: all of them are wanted that are possible, else the best
/// one alone. `bestOverload` is [`Ranked::best`] without the family, `possibleOverloads` is [`Ranked::possible`] with it.
pub(in crate::tail::overloads) fn rank(kinds: &[Text], candidates: &[RankedParams], types: &TypeFacts, ranked: Ranking, family: bool) -> Res<Ranked> {
    unwritten!("rank", 470; kinds, candidates, types.builds, ranked.ranks(), family)
}
