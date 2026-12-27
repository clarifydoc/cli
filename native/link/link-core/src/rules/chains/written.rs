//! The receiver of a call as its text writes it: cut into steps.

use super::MAX_RECEIVER_CHAIN;
use crate::basics::names::receiver_segment;
use crate::calls::Chain;
use crate::{Cx, Res, Segment, Site};
use link_api::{Run, Text};
use model::{is_space, Language};

/// The head of `new Report(…).render`: the name, and where the bracket behind it opens.
fn built_head(call: &str) -> Option<(&str, usize)> {
    let behind = call.trim_start_matches(is_space).strip_prefix("new")?;
    let written = behind.trim_start_matches(is_space);
    let end = written.find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '$' | '\\' | '.'))).filter(|end| *end > 0)?;
    let rest = written[end..].trim_start_matches(is_space);
    (written.len() < behind.len() && rest.starts_with('(')).then(|| (&written[..end], call.len() - rest.len()))
}

/// Where the round bracket ends that opens at `open`. No other bracket and no string counts.
// port: src/core/symbol-linker.ts#closingParen@9bd1be59b63d
pub(super) fn closing_paren(text: &str, open: usize) -> Option<usize> {
    closing(text, open, (b'(', b')'))
}

/// What stands in the square brackets that open at `open`, and the place behind them.
// port: src/core/symbol-linker.ts#bracketGroup@bc5bb0c0d0c2
fn bracket_group(text: &str, open: usize) -> Option<(&str, usize)> {
    text[open..].starts_with('[').then(|| closing(text, open, (b'[', b']')))?.map(|end| (&text[open + 1..end], end + 1))
}

fn closing(text: &str, from: usize, (opens, closes): (u8, u8)) -> Option<usize> {
    let mut depth = 0i32;
    text.bytes().enumerate().skip(from).find_map(|(at, c)| {
        if c == opens {
            depth += 1;
        } else if c == closes {
            depth -= 1;
            return (depth == 0).then_some(at);
        }
        None
    })
}

/// The steps before the last one: the pieces that `.` and `::` part outside of every bracket. None where the brackets do not
/// pair.
fn steps_before_last(call: &str, from: usize) -> Option<Vec<&str>> {
    let (bytes, mut steps) = (call.as_bytes(), Vec::new());
    let (mut start, mut at, mut depth) = (from, from, 0i32);
    while let Some(c) = bytes.get(at) {
        let parts = match c {
            b'(' | b'[' | b'{' => {
                depth += 1;
                0
            }
            b')' | b']' | b'}' => {
                depth -= 1;
                if depth < 0 {
                    return None;
                }
                0
            }
            b'.' if depth == 0 => 1,
            b':' if depth == 0 && bytes.get(at + 1) == Some(&b':') => 2,
            _ => 0,
        };
        if parts > 0 {
            steps.push(&call[start..at]);
            start = at + parts;
        }
        at += parts.max(1);
    }
    (depth == 0).then_some(steps)
}

/// The step of an index. No name is written: [`Cx::receiver_chain_of`] says which member it calls.
fn index_step(run: &Run, inner: &str) -> Segment {
    Segment { call: true, index: true, args: Some(run.texts.keep(inner)), ..Segment::named(Text::EMPTY) }
}

fn is_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// Adds the step, and those of the brackets behind it. `None` where it is no name, no call and no index.
fn add_step(run: &Run, step: &str, steps: &mut Vec<Segment>) -> Option<()> {
    if !step.is_empty() && step.chars().all(is_word) {
        steps.push(Segment::named(run.texts.keep(step)));
        return Some(());
    }
    let step = &*receiver_segment(step);
    let Some(open) = step.find('(') else {
        let head = step.find(|c: char| !(is_word(c) || c == '$')).unwrap_or(step.len());
        if head > 0 && !step.starts_with(|c: char| c.is_ascii_digit()) {
            if let Some((inner, _)) = bracket_group(step, head).filter(|(_, end)| *end == step.len()) {
                steps.extend([Segment::named(run.texts.keep(&step[..head])), index_step(run, inner)]);
                return Some(());
            }
        }
        let is_name = !step.is_empty() && !step.contains(['[', '<']);
        return is_name.then(|| steps.push(Segment::named(run.texts.keep(step))));
    };
    let name = &step[..open];
    let close = closing_paren(step, open).filter(|_| !name.is_empty() && !name.contains(['[', '<']))?;
    steps.push(Segment { call: true, args: Some(run.texts.keep(&step[open + 1..close])), ..Segment::named(run.texts.keep(name)) });
    let mut behind = &step[close + 1..];
    while let Some((inner, end)) = bracket_group(behind, 0) {
        steps.push(index_step(run, inner));
        behind = &behind[end..];
    }
    behind.is_empty().then_some(())
}

/// The steps of the receiver in a call's text, without the name that is called. None where the text is not made of steps. A
/// name written from the outermost scope keeps its `::`.
// port: src/core/symbol-linker.ts#receiverChain@f5b24eaffd82
fn receiver_chain(run: &Run, call: &str) -> Option<Vec<Segment>> {
    let mut steps = Vec::new();
    let mut from = 0;
    let built = built_head(call);
    if let Some((name, open)) = built {
        let close = closing_paren(call, open).filter(|close| call[close + 1..].starts_with('.'))?;
        steps.push(Segment { call: true, ctor: true, ..Segment::named(run.texts.keep(name)) });
        from = close + 2;
    }
    let absolute = built.is_none() && call.strip_prefix("::").is_some_and(|name| name.starts_with(|c: char| c.is_ascii_uppercase()));
    if absolute {
        from = 2;
    }
    for step in steps_before_last(call, from)? {
        add_step(run, step, &mut steps)?;
    }
    if let Some(first) = steps.first_mut().filter(|_| absolute) {
        first.name = run.texts.keep(&["::", run.texts.get(first.name)].concat());
    }
    Some(steps)
}

impl<'m> Cx<'_, 'm> {
    /// The steps before the last name of a call's text. One that is an index is there only where a language says what an index
    /// gives, and has the name of the member that it calls. That name is empty where a list has no such member.
    // port: src/core/symbol-linker.ts#receiverChainOf@0e46c1d3116c
    pub(crate) fn receiver_chain_of(self, call_name: Text, language: Option<Language>) -> Res<Option<Chain>> {
        let run = self.run;
        let Some(mut steps) = receiver_chain(run, run.texts.get(call_name)) else { return Ok(None) };
        if steps.iter().any(|step| step.index) {
            let stated = language.and_then(|language| run.facts_for(language)?.value_out).map(|out| out.of(run.model()));
            let Some(out) = stated.filter(|out| out.index.is_some() || out.array_index.is_some()) else { return Ok(None) };
            let member = out.index.map_or(Text::EMPTY, Text::from);
            steps.iter_mut().filter(|step| step.index).for_each(|step| step.name = member);
        }
        Ok(Some(steps.into()))
    }

    /// The steps before the called name; none where the text does not say them.
    // port: src/core/symbol-linker.ts#callReceiver@25a5fc6a4f49
    pub(crate) fn call_receiver(self, site: Site<'m>, language: Language) -> Res<Option<Chain>> {
        let texts = &self.run.texts;
        let name = if self.written_from_top(site)? { texts.keep(&["::", texts.get(site.name)].concat()) } else { site.name };
        self.receiver_chain_of(name, Some(language))
    }

    /// The steps of a value that is a call or a path itself. `None` for none, and for more than a receiver may have.
    pub(super) fn chain_of_value(self, value: Text, language: Language) -> Res<Option<Chain>> {
        let texts = &self.run.texts;
        let chain = self.receiver_chain_of(texts.keep(&[texts.get(value), ".x"].concat()), Some(language))?;
        Ok(chain.filter(|chain| (1..=MAX_RECEIVER_CHAIN + 1).contains(&chain.len())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{calls, function, list, with_run, Given};

    /// The steps as text: `new` before one that builds, `()` with what stands in them behind a call, `[]` behind an index.
    fn told(cx: Cx, chain: Option<&[Segment]>) -> String {
        let text = |text: Option<Text>| text.map_or("?", |text| cx.run.texts.get(text));
        let step = |step: &Segment| match (step.ctor, step.index, step.call) {
            (true, ..) => format!("new {}({})", text(Some(step.name)), text(step.args)),
            (_, true, _) => format!("{}[{}]", text(Some(step.name)), text(step.args)),
            (_, _, true) => format!("{}({})", text(Some(step.name)), text(step.args)),
            _ => text(Some(step.name)).to_owned(),
        };
        chain.map_or("none".into(), |chain| chain.iter().map(step).collect::<Vec<_>>().join(" "))
    }

    #[test]
    fn a_receiver_is_cut_outside_of_brackets() {
        let steps = [
            ("wash", ""),
            ("team.kit.wash", "team kit"),
            ("Cup::Match::play", "Cup Match"),
            ("team.kit(home.first, x::y).wash", "team kit(home.first,x::y)"),
            ("team ?.kit!!.wash", "team kit"),
            ("kit()?.wash", "kit()"),
            ("a:b.wash", "a:b"),
            ("::Club.find().crest", "::Club find()"),
            ("::club.find", "none"),
            ("rows[i].wash", "rows [i]"),
            ("$rows[a[0]].wash", "$rows [a[0]]"),
            ("all()[0][1].wash", "all() [0] [1]"),
            ("rows[0][1].wash", "none"),
            ("9a[0].wash", "none"),
            ("all()x.wash", "none"),
            ("all<Kit>().wash", "none"),
            ("List<Kit>.wash", "none"),
            ("(kit).wash", "none"),
            ("team..wash", "none"),
            (".wash", "none"),
            ("kit).wash", "none"),
            ("kit(.wash", "none"),
            ("kit(].wash", "none"),
            ("größe.wash", "größe"),
        ];
        with_run(Given::default(), |cx| {
            for (call, wanted) in steps {
                assert_eq!(told(cx, receiver_chain(cx.run, call).as_deref()), wanted, "{call:?}");
            }
        });
    }

    #[test]
    fn a_receiver_that_is_built_begins_with_its_class() {
        let steps = [
            ("new Kit(a, b()).wash", "new Kit(?)"),
            (" new  league.Kit (1).home().wash", "new league.Kit(?) home()"),
            (r"new \League\Kit().wash", r"new \League\Kit(?)"),
            ("new Kit()", "none"),
            ("new Kit(.wash", "none"),
            ("newKit().wash", "newKit()"),
            ("new Kit.wash", "newKit"),
            ("new (Kit).wash", "new(Kit)"),
        ];
        with_run(Given::default(), |cx| {
            for (call, wanted) in steps {
                assert_eq!(told(cx, receiver_chain(cx.run, call).as_deref()), wanted, "{call:?}");
            }
        });
    }

    #[test]
    fn an_index_calls_the_member_that_the_language_says() {
        let stated = [
            ("", ["none", "rows"]),
            (r#""valueOut":{}"#, ["none", "rows"]),
            (r#""valueOut":{"index":"get"}"#, ["rows get[i]", "rows"]),
            (r#""valueOut":{"arrayIndex":true}"#, ["rows [i]", "rows"]),
        ];
        for (stated, wanted) in stated {
            with_run(Given { stated, ..Given::default() }, |cx| {
                let of = |call, language| told(cx, cx.receiver_chain_of(cx.name(call), language).unwrap().as_deref());
                assert_eq!([of("rows[i].wash", Some(Language::Go)), of("rows.wash", Some(Language::Go))], wanted);
                assert_eq!([of("rows[i].wash", None), of("rows.wash", None)], ["none", "rows"]);
            });
        }
    }

    #[test]
    fn the_receiver_of_a_call_is_that_of_the_name_that_is_asked_for() {
        let row = |more| list("functions", &[function("play", [1, 9], &calls("team.kit.wash", 5, more))]);
        with_run(Given { files: &[("a.go", &row("")), ("b.go", &row(r#""globalScope":true"#))], ..Given::default() }, |cx| {
            let site = cx.site("a.go", "play", 5);
            let of = |site| cx.call_receiver(site, Language::Go).map(|chain| told(cx, chain.as_deref()));
            assert_eq!([of(site), of(Site { name: cx.name("rest"), ..site })], [Ok("team kit".into()), Ok(String::new())]);
            assert_eq!(of(cx.site("b.go", "play", 5)), Ok("team kit".into()), "a name from the outermost scope");
        });
    }
}
