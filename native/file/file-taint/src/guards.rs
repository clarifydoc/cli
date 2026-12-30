//! The calls of a condition that check a value: which node each one is, and whether the condition holds when the check
//! fails.

use js_regex::{js_regex, JsRegex};

use crate::names::mentions;
use crate::part::Part;

/// A call that checks a value before it is used, by its name.
///
// port: src/extractors/plugins/shared/handler-taint.ts#GUARD_RE@898c630eda8d
// port: src/extractors/plugins/shared/handler-taint.ts#GUARD_RE_ALL@f7f33fd1829d
fn shared_guard() -> &'static JsRegex {
    js_regex!(
        r"\b(?:\w*safe\w*|\w*[Vv]alid\w*|\w*[Aa]llowed\w*|\w*whitelist\w*|\w*[Ww]ithin\w*|\w*[Ii]nside\w*|startswith|startsWith|StartsWith|endswith|endsWith|EndsWith|commonpath|is_relative_to|isAbsolute|realpath|IsMatch|matches|preg_match)\s*\(|\bin\s+[A-Z_]{3,}\b|\.includes\s*\(",
        "g"
    )
}

/// What stands between the parts of a condition in its text.
const BETWEEN: &str = "; ";

pub(crate) struct Guard<'a> {
    /// The call or the comparison that it is.
    call: Option<Part<'a>>,
    is_negated: bool,
}

/// The parts of a condition where a check is looked for, with their text.
pub(crate) struct Condition<'a> {
    roots: Vec<Part<'a>>,
    /// Where the text of each one begins.
    starts: Vec<usize>,
    pub text: String,
}

impl<'a> Condition<'a> {
    pub fn new(roots: Vec<Part<'a>>) -> Self {
        let mut starts = Vec::with_capacity(roots.len());
        let mut text = String::new();
        for (at, root) in roots.iter().enumerate() {
            text.push_str(if at > 0 { BETWEEN } else { "" });
            starts.push(text.len());
            text.push_str(root.text());
        }
        Condition { roots, starts, text }
    }

    pub fn has_guard(&self, own: Option<&JsRegex>) -> bool {
        shared_guard().test(&*self.text) || own.is_some_and(|own| own.test(&*self.text))
    }

    /// The first name in a part behind another one that stands on the left there: `ok` of `_, ok := allowed[x]; !ok`, where
    /// the check is the first part and its answer is read in the second. `at` is the place of the check.
    ///
    // port: src/extractors/plugins/shared/handler-taint.ts#boundFlagAt@6c887a6dad8c
    // port: src/extractors/plugins/shared/handler-taint.ts#rootAt@b28cbbbd92eb
    fn answer_of(&self, at: usize) -> Option<usize> {
        let before_last = self.roots.len().checked_sub(1)?;
        let of = (0..before_last).find(|of| at < self.starts[*of] + self.roots[*of].text().len())?;
        let root = self.roots[of];
        // Two bytes that stand between two parts are taken for the first ones of the next part.
        let mut near = Some(deepest(root, at as isize - self.starts[of] as isize));
        let left = loop {
            let part = near?;
            if let Some(left) = part.field("left") {
                break left;
            }
            near = if part == root { None } else { part.parent() };
        };
        let answer = left.named().last().copied().unwrap_or(left).text();
        (of + 1..self.roots.len()).find_map(|next| Some(self.starts[next] + place_of(self.roots[next], answer)?))
    }

    /// Every check of the condition. The checks that only the language has are asked for where none of the shared ones is.
    ///
    /// A check in the first part whose answer has a name is read at two places: the call where it stands, and whether it is
    /// negated where its answer stands.
    ///
    // port: src/extractors/plugins/shared/handler-taint.ts#readGuards@8a083d0d072e
    // port: src/extractors/plugins/shared/handler-taint.ts#globalOf@b3b564bf1e3b
    pub fn guards(&self, own: Option<&JsRegex>) -> Vec<Guard<'a>> {
        let places = |guard: &JsRegex| -> Vec<(usize, &str)> { guard.match_all(&*self.text).map(|found| (found.start(), found.as_str())).collect() };
        let mut found = places(shared_guard());
        if let (true, Some(own)) = (found.is_empty(), own) {
            found = places(own);
        }
        let mut guards: Vec<_> = found.iter().map(|_| Guard { call: None, is_negated: false }).collect();
        let mut stops = Vec::new();
        for (guard, (at, _)) in found.iter().enumerate() {
            let in_front = self.roots.len() > 1 && *at < self.starts[self.roots.len() - 1];
            match in_front.then(|| self.answer_of(*at)).flatten() {
                Some(answer) => stops.extend([Stop { guard, at: *at, reads: Reads::Call }, Stop { guard, at: answer, reads: Reads::Negation }]),
                None => stops.push(Stop { guard, at: *at, reads: Reads::Both }),
            }
        }
        stops.sort_by_key(|stop| stop.at);
        let mut stops = stops.into_iter().peekable();
        for (root, start) in self.roots.iter().zip(&self.starts) {
            let mut way = Vec::new();
            enter(&mut way, *root);
            while let (Some(level), true) = (way.last_mut(), stops.peek().is_some()) {
                if level.children.is_empty() {
                    let end = start + level.part.node.end_byte() - root.node.start_byte();
                    while let Some(stop) = stops.next_if(|stop| stop.at < end) {
                        let word = found[stop.guard].1;
                        read(&way, &stop, js_regex!(r"^in\s").test(word), &mut guards[stop.guard]);
                    }
                    way.pop();
                } else if let Some(child) = level.children.get(level.next).copied() {
                    level.next += 1;
                    enter(&mut way, child);
                } else {
                    way.pop();
                }
            }
        }
        guards
    }
}

/// Whether the check of a name is negated: that of the first call that says the name, else that of the first one.
///
// port: src/extractors/plugins/shared/handler-taint.ts#polarityOf@b324b81625b7
pub(crate) fn is_negated(guards: &[Guard], name: Option<&str>) -> bool {
    let of_name = name.filter(|name| !name.is_empty()).and_then(|name| guards.iter().find(|guard| guard.call.is_some_and(|call| mentions(call.text(), name))));
    of_name.or(guards.first()).is_some_and(|guard| guard.is_negated)
}

/// A place of the condition's text where a check is read.
struct Stop {
    guard: usize,
    at: usize,
    reads: Reads,
}

#[derive(Clone, Copy, PartialEq)]
enum Reads {
    Call,
    Negation,
    Both,
}

/// A node on the way from the root of a condition to the one that is read.
struct Level<'a> {
    part: Part<'a>,
    children: Vec<Part<'a>>,
    next: usize,
    /// Whether what stands on the way down to here turns the condition round.
    is_turned: bool,
    /// Whether the node is compared to `false`.
    is_compared: bool,
    /// The level of the argument that it stands in, or the root.
    argument: usize,
    /// That of the call that it stands in.
    call: Option<usize>,
}

fn enter<'a>(way: &mut Vec<Level<'a>>, part: Part<'a>) {
    let level = way.len();
    let above = way.last();
    let is_compared = above.is_some_and(|above| is_compared_to_false(above.part, part));
    let is_argument = above.is_some_and(|above| above.part.kind().contains("argument"));
    let is_call = js_regex!(r"call|invocation").test(part.kind());
    way.push(Level {
        part,
        children: part.children(),
        next: 0,
        is_turned: above.is_some_and(|above| above.is_turned) ^ negates(part) ^ is_compared,
        is_compared,
        argument: if is_argument { level } else { above.map_or(0, |above| above.argument) },
        call: if is_call { Some(level) } else { above.and_then(|above| above.call) },
    });
}

/// Reads a check at the last node of a way.
fn read<'a>(way: &[Level<'a>], stop: &Stop, is_membership: bool, guard: &mut Guard<'a>) {
    let Some(last) = way.last() else { return };
    let call = last.call.map(|call| way[call].part);
    if stop.reads != Reads::Negation {
        guard.call = Some(call.unwrap_or(way[way.len().saturating_sub(2)].part));
        if stop.reads == Reads::Call {
            return;
        }
    }
    let from = last.argument;
    guard.is_negated = last.is_turned ^ (from > 0 && way[from - 1].is_turned) ^ way[from].is_compared;
    if is_membership {
        // Only the nearest comparison says it, of whose result an outer one speaks.
        let nearest = way[from..].iter().rev().find(|level| level.part.kind().contains("comparison"));
        let is_not_in = |part: &Part| !part.node.is_named() && js_regex!(r"^not\s+in$").test(part.text());
        guard.is_negated ^= nearest.is_some_and(|level| level.children.iter().any(is_not_in));
    }
    if stop.reads == Reads::Both {
        guard.is_negated ^= call.is_some_and(is_receiver_negated);
    }
}

/// Whether a node turns round what it holds: `!x` and `not x`, and neither `!=` nor the `x!` that no value is missing for.
///
// port: src/extractors/plugins/shared/handler-taint.ts#negates@6c5e75bf7baf
fn negates(part: Part) -> bool {
    js_regex!(r"unary|prefix|not_operator|logical_not").test(part.kind()) && js_regex!(r"^(?:!(?!=)|not\b)").test(part.text())
}

/// Whether a part stands beside `false`, and both have to be the same.
///
// port: src/extractors/plugins/shared/handler-taint.ts#comparesToFalse@ba5851f39c2b
fn is_compared_to_false(above: Part, part: Part) -> bool {
    if !js_regex!(r"comparison|binary|equality").test(above.kind()) {
        return false;
    }
    let sides: Vec<_> = above.named().into_iter().filter(|side| !side.is("comment")).collect();
    let [left, right] = sides[..] else { return false };
    let other = if left == part { right } else { left };
    if !js_regex!(r"^(?:false|False)$").test(other.text()) {
        return false;
    }
    let operator = above.field("operator").or_else(|| above.children().into_iter().find(|child| !child.node.is_named()));
    operator.is_some_and(|operator| js_regex!(r"^(?:===?|is)$").test(operator.text()))
}

/// Whether the first name of what a call is made on is negated: some grammars have the `!` of `!club.isSafe()` in there. What
/// stands in brackets is on its own.
///
// port: src/extractors/plugins/shared/handler-taint.ts#receiverNegated@218b6da7754e
fn is_receiver_negated(call: Part) -> bool {
    fn first(part: Part) -> Option<Part> {
        part.children().first().copied()
    }
    let mut is_turned = false;
    let mut near = first(call);
    while let Some(part) = near.filter(|part| !part.is_leaf() && !part.kind().contains("parenthesized")) {
        let turns = negates(part);
        is_turned ^= turns;
        near = if turns { part.first_named() } else { first(part) };
    }
    is_turned
}

/// The smallest node of a tree that holds a place, which is counted from the start of its root.
///
// port: src/extractors/plugins/shared/handler-taint.ts#deepestAt@acb9eae6920c
fn deepest(root: Part, at: isize) -> Part {
    let start = root.node.start_byte() as isize;
    let holds = |part: &Part| (part.node.start_byte() as isize - start..part.node.end_byte() as isize - start).contains(&at);
    let mut part = root;
    while let Some(next) = part.children().into_iter().find(holds) {
        part = next;
    }
    part
}

/// The place of the first word of a tree that is this one, counted from the start of its root.
///
// port: src/extractors/plugins/shared/handler-taint.ts#findName@4d990add71e6
fn place_of(root: Part, name: &str) -> Option<usize> {
    fn first<'a>(part: Part<'a>, name: &str) -> Option<Part<'a>> {
        if part.is_leaf() {
            return (part.text() == name).then_some(part);
        }
        part.children().into_iter().find_map(|child| first(child, name))
    }
    first(root, name).map(|part| part.node.start_byte() - root.node.start_byte())
}
