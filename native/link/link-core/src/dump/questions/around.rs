//! Questions about what stands around the resolution of a call: overloads, arguments, targets.

use super::Question;
use crate::imports::Defined;
use crate::Site;

pub(super) fn question(name: &str) -> Option<Question> {
    let question: Question = match name {
        "methodOverloads" => |cx, asked, answer| {
            // The map of the TypeScript has its keys in the order of their first methods, which no rule reads.
            let mut rows: Vec<_> = cx.method_overloads(asked.file(0))?.by_key().collect();
            rows.sort_by_key(|(_, methods)| methods[0].index());
            answer.functions_by_name(rows.iter().map(|(symbol, methods)| (*symbol, &methods[..])))
        },
        "isSafeHeuristicTarget" => |cx, asked, answer| {
            let allow_cross_project = asked.flag_or_none(3) == Some(true);
            answer.flag(cx.is_safe_heuristic_target(*asked.entry(0), asked.file(1), asked.text(2), allow_cross_project)?)
        },
        "overloadsTakingCount" => |cx, asked, answer| {
            let (file, def) = asked.definition(2);
            answer.definition(cx.overloads_taking_count(asked.file(0), asked.text(1), Defined::of(file, def), asked.text_or_none(3))?)
        },
        "resolveCallAt" => |cx, asked, answer| {
            let site = asked.site(2, asked.file(0), asked.text(1));
            answer.link(cx.resolve_call_at(Site { reference: asked.flag_or_none(4) == Some(true), ..site })?)
        },
        _ => return None,
    };
    Some(question)
}
