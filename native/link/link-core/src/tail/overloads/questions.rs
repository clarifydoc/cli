//! The choice of overloads, to be asked about piece by piece.

use super::chosen::Ranked;
use super::{choice, ArgumentKinds, Body, Choice, Group, Line, Overload, OverloadId, Picking, ProjectGroups, RankedParams, Sites, VariadicTail};
use crate::basics::arg_fit::{Fitness, Ranking};
use crate::dump::lines::{list, texts, Record};
use crate::dump::{Answer, Params};
use crate::tail::{LinkId, Links};
use crate::{Cx, Res};
use link_api::{Run, Text, ValueForm};
use model::Writer;

/// How often a line is past every line, as the TypeScript counts it into the number.
const PAST_EVERY_LINE: u32 = 1_000_000_000;

/// One pass over the links that has made its groups and visited no link yet.
///
/// A link is asked about by its place in the list and answers as it is then. An overload is told by its line in its group, as
/// the TypeScript spells that ([`Line::spelled`]).
pub struct OverloadQuestions<'a, 'r, 'm> {
    picking: Picking<'a, 'r, 'm>,
    order: Vec<LinkId>,
}

impl<'a, 'r, 'm> OverloadQuestions<'a, 'r, 'm> {
    pub fn new(cx: Cx<'r, 'm>, links: &'a mut Links) -> Res<Self> {
        let order = links.order().to_vec();
        Ok(OverloadQuestions { picking: Picking::new(cx, links, &ProjectGroups::default(), false)?, order })
    }

    /// Answers the question of the name. `None`: there is none of it.
    ///
    /// Three parameters name a group: its file, its symbol and whether the list of the whole class is meant that a part of it
    /// belongs to (`wholeClass`). A list of numbers comes as texts.
    ///
    /// * `overloads` (group): its overloads, or null.
    /// * `sitesOfLink`, `referencesAt` (link): the calls that it stands for.
    /// * `keyIn` (language, file, written, whether it ranks, the calls of the caller or nothing): the key.
    /// * `argumentsOf` (link, number of the site, group, line): what the call passes to the overload.
    /// * `boundBest` (link, number of the site, group, lines): the lines that are left.
    /// * `rank` (file whose language ranks, whether it does, family, kinds, candidates): the best place, or -1, and the possible
    ///   ones. For a candidate see [`candidate`].
    /// * `leastSpecializedOut` (possible places, the fits of each with commas or nothing, candidates): the places that are left.
    /// * `choose` (link, group, lines, class link), `uncountedTie` (link, group, lines): the [`Choice`], or null.
    /// * `visit` (link): the link afterwards and what the visit left it as: "touched", "unfit" or null.
    pub fn ask(&mut self, name: &str, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Option<Res<()>> {
        Some(match name {
            "overloads" => self.overloads(asked, answer),
            "sitesOfLink" => self.picking.sites_of_link(self.link(asked)).and_then(|sites| self.sites(&sites, answer)),
            "referencesAt" => self.picking.references_at(self.link(asked)).and_then(|sites| self.sites(&sites, answer)),
            "keyIn" => self.key_in(asked, answer),
            "argumentsOf" => self.arguments_of(asked, answer),
            "boundBest" => self.bound_best(asked, answer),
            "rank" => self.rank(asked, answer),
            "leastSpecializedOut" => self.least_specialized_out(asked, answer),
            "choose" => self.choose(asked, answer),
            "uncountedTie" => self.uncounted_tie(asked, answer),
            "visit" => self.visit(asked, answer),
            _ => return None,
        })
    }

    /// The link that is the first parameter.
    fn link(&self, asked: Params) -> LinkId {
        self.order[asked.number(0) as usize]
    }

    /// The group that the three parameters from `at` on name.
    fn group(&self, asked: Params<'r, 'm>, at: usize) -> Option<Group> {
        let (file, symbol) = (asked.file(at), asked.text(at + 1));
        match asked.flag(at + 2) {
            true => self.picking.groups.whole_class.get((file, symbol)).map(|whole| whole.list.clone()),
            // The one constructor of a class is in no group, and a question may be about it.
            false => self.picking.group(file, symbol).or_else(|| self.picking.groups.lone_constructors.get((file, symbol)).cloned()),
        }
    }

    fn on_line(&self, group: &[OverloadId], line: u32) -> OverloadId {
        self.picking.on_line(group, told(line)).expect("an overload of the line")
    }

    /// The overloads of the group from `at` on whose lines are the parameter behind it, in the order of these. A line that is given
    /// again is the next overload that stands on it.
    fn on_lines(&self, asked: Params<'r, 'm>, at: usize) -> Vec<OverloadId> {
        let group = self.group(asked, at).expect("the group of the lines");
        let lines = numbers(self.picking.cx.run, asked.texts(at + 3));
        // A line that is told twice means one overload after the other.
        let earlier = |n: usize| lines[..n].iter().filter(|line| **line == lines[n]).count();
        let on_line = |line: u32| group.iter().copied().filter(move |overload| self.picking.overload(*overload).line == told(line));
        lines.iter().enumerate().map(|(n, line)| on_line(*line).nth(earlier(n)).expect("an overload of the line")).collect()
    }

    fn overloads(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let run = self.picking.cx.run;
        answer.json(|line| match self.group(asked, 0) {
            Some(group) => list(line, group.iter(), |line, overload| tell_overload(run, line, self.picking.overload(*overload))),
            None => line.null(),
        })
    }

    fn sites(&self, sites: &Sites<'m>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let (run, model) = (self.picking.cx.run, self.picking.cx.run.model());
        answer.json(|line| {
            list(line, sites.iter(), |line, site| {
                let call = site.call.of(model);
                let columns = |line: &mut Writer| list(line, &site.columns, |line, column| or_null(line, *column));
                let record = Record::new(run).number("line", call.line).with("column", |line| or_null(line, call.column.map(model::Num::get)));
                record.with("columns", columns).number("caller", site.function.of(model).line).write(line);
            });
        })
    }

    fn key_in(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let run = self.picking.cx.run;
        let language = asked.language(0);
        let caller = asked.function_or_none(run, 4).map(|function| function.of(run.model()));
        answer.text(self.picking.key_in(language, asked.file(1), asked.text(2), ranking(run, asked.flag(3), language), caller)?)
    }

    fn arguments_of(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let link = self.link(asked);
        let sites = self.picking.sites_of_link(link)?;
        let overload = self.on_line(&self.group(asked, 2).expect("the group of the line"), asked.number(5));
        let language = self.picking.overload(overload).type_key.expect("the types of the overload are compared");
        let read = self.picking.arguments_of(&sites[asked.number(1) as usize], link, overload, language)?;
        let run = self.picking.cx.run;
        answer.json(|line| tell_arguments(run, line, &read))
    }

    fn bound_best(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let link = self.link(asked);
        let sites = self.picking.sites_of_link(link)?;
        let best = self.picking.bound_best(self.on_lines(asked, 2), &sites[asked.number(1) as usize], link)?;
        answer.json(|line| lines(line, best.iter().map(|overload| self.picking.overload(*overload).line)))
    }

    fn rank(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let run = self.picking.cx.run;
        let types = self.picking.types_of_language(asked.file(0))?;
        let ranked = ranking(run, asked.flag(1), run.language_of(asked.file(0)));
        let Ranked { best, possible } = choice::rank(asked.texts(3), &candidates(run, asked.texts(4)), &types, ranked, asked.flag(2));
        answer.json(|line| {
            let best = |line: &mut Writer| line.whole(best.map_or(-1, |best| best as i64));
            Record::new(run).with("best", best).with("possible", |line| places(line, &possible)).write(line);
        })
    }

    fn least_specialized_out(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let run = self.picking.cx.run;
        let fits = |fits: &Text| Some(run.texts.get(*fits)).filter(|fits| !fits.is_empty()).map(|fits| fits.split(',').map(fitness).collect());
        let possible: Vec<usize> = numbers(run, asked.texts(0)).into_iter().map(|at| at as usize).collect();
        let fits: Vec<Option<Vec<Fitness>>> = asked.texts(1).iter().map(fits).collect();
        let left = choice::least_specialized_out(&run.texts, &possible, &fits, &candidates(run, asked.texts(2)));
        answer.json(|line| places(line, &left))
    }

    fn choose(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let choice = self.picking.choose(&self.on_lines(asked, 1), self.link(asked), asked.flag(5))?;
        self.choice(choice.as_ref(), answer)
    }

    fn uncounted_tie(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let choice = self.picking.uncounted_tie(&self.on_lines(asked, 1), self.link(asked))?;
        self.choice(choice.as_ref(), answer)
    }

    fn choice(&self, choice: Option<&Choice>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let run = self.picking.cx.run;
        answer.json(|line| match choice {
            Some(choice) => tell_choice(run, line, choice),
            None => line.null(),
        })
    }

    fn visit(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let link = self.link(asked);
        self.picking.visit(link)?;
        let picks = &self.picking.picks;
        let mark = |line: &mut Writer| match [&picks.unfit, &picks.touched].map(|set| set.borrow().contains(link)) {
            [true, _] => line.text("unfit"),
            [false, true] => line.text("touched"),
            [false, false] => line.null(),
        };
        let line = self.picking.line_of(link);
        answer.link_with(&self.picking.link(link), |told| told.with("targetLine", |to| spell(to, line)), |link| link.with("mark", mark))
    }
}

fn told(line: u32) -> Line {
    Line { past: line / PAST_EVERY_LINE, line: line % PAST_EVERY_LINE }
}

fn ranking<'m>(run: &Run<'m>, ranks: bool, language: model::Language) -> Ranking<'m> {
    Ranking::of(run.call_facts(language).filter(|_| ranks))
}

fn whole(written: &str) -> u32 {
    written.parse().expect("a number")
}

/// Four points for each of the TypeScript, which has quarters of them.
fn fitness(written: &str) -> Fitness {
    (written.parse::<f32>().expect("a number") * 4.0) as Fitness
}

fn numbers(run: &Run, written: &[Text]) -> Vec<u32> {
    written.iter().map(|text| whole(run.texts.get(*text))).collect()
}

fn candidates(run: &Run, written: &[Text]) -> Vec<RankedParams> {
    written.iter().map(|text| candidate(run, run.texts.get(*text))).collect()
}

/// The parameters of an overload with a line for each thing: `v` it is variadic, `f2` where its rest begins, `tint` the key of the
/// element of the tail, `n` a tail of no known type, `aint[]` the key of the array of it, and then each parameter: `=int`, or `-`
/// without a key.
fn candidate(run: &Run, written: &str) -> RankedParams {
    let mut params = RankedParams::default();
    let (mut element, mut array) = (None, None);
    for line in written.split('\n').filter(|line| !line.is_empty()) {
        let (mark, said) = line.split_at(1);
        match mark {
            "v" => params.variadic = true,
            "f" => params.rest_from = Some(whole(said)),
            "n" => element = Some(None),
            "t" => element = Some(Some(run.texts.keep(said))),
            "a" => array = Some(run.texts.keep(said)),
            "-" => params.types.push(None),
            _ => params.types.push(Some(run.texts.keep(said))),
        }
    }
    params.tail = match element {
        None => VariadicTail::Untyped,
        Some(None) => VariadicTail::Unknown { array },
        Some(Some(element)) => VariadicTail::Of { element, array },
    };
    params
}

fn or_null(line: &mut Writer, number: Option<u32>) {
    match number {
        Some(number) => line.whole(i64::from(number)),
        None => line.null(),
    }
}

fn places(line: &mut Writer, of: &[usize]) {
    list(line, of, |line, at| line.whole(*at as i64));
}

fn spell(line: &mut Writer, of: Line) {
    line.whole(of.spelled().cast_signed());
}

fn lines(line: &mut Writer, of: impl IntoIterator<Item = Line>) {
    list(line, of, spell);
}

fn tell_overload(run: &Run, line: &mut Writer, of: &Overload) {
    let body = |line: &mut Writer, body: &Body| {
        Record::new(run).file("file", body.file).number("line", body.line).text("symbol", body.symbol).write(line);
    };
    // A count without an end is `null` in the JSON of the TypeScript (`Infinity`).
    let max = |line: &mut Writer| match of.max {
        u32::MAX => line.null(),
        max => line.whole(i64::from(max)),
    };
    let record = Record::new(run).with("line", |line| spell(line, of.line)).number("min", of.min).with("max", max).said("stated", of.stated);
    let record = match &of.defined {
        Some(defined) => record.with("defined", |line| body(line, defined)),
        None => record,
    };
    let record = match of.twins.is_empty() {
        true => record,
        false => record.with("twins", |line| list(line, &of.twins, body)),
    };
    record.flag("bodyless", of.bodyless).flag("copies", of.copies).write(line);
}

fn tell_arguments(run: &Run, line: &mut Writer, ArgumentKinds { kinds, forms }: &ArgumentKinds) {
    let record = Record::new(run).with("kinds", |line| texts(run, line, kinds.iter().copied()));
    let form = |line: &mut Writer, form: &Option<ValueForm>| match form {
        Some(ValueForm::Primitive) => line.text("primitive"),
        Some(ValueForm::Boxed) => line.text("boxed"),
        None => line.null(),
    };
    match forms {
        Some(forms) => record.with("forms", |line| list(line, forms, form)),
        None => record,
    }
    .write(line);
}

fn tell_choice(run: &Run, line: &mut Writer, choice: &Choice) {
    let record = Record::new(run);
    match choice {
        Choice::One { line: chosen, unconfirmed } => record.with("line", |line| spell(line, *chosen)).flag("unconfirmed", *unconfirmed),
        Choice::Tie { lines: tied, unconfirmed, closest } => {
            let count = |line: &mut Writer| line.whole(tied.len() as i64);
            let record = record.with("tie", count).with("lines", |line| lines(line, tied.iter().copied())).flag("unconfirmed", *unconfirmed);
            match closest {
                Some(closest) => record.with("closest", |line| lines(line, closest.iter().copied())),
                None => record,
            }
        }
        Choice::None => record.flag("none", true),
        Choice::ClassOnly { constructor } => record.flag("classOnly", true).with("ctorLine", |line| spell(line, *constructor)),
    }
    .write(line);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};

    fn told_choice(choice: &Choice) -> String {
        with_run(Given { files: &[("src/club.ts", "")], ..Given::default() }, |cx| crate::dump::lines::json(|line| tell_choice(cx.run, line, choice)))
    }

    #[test]
    fn a_choice_is_told_with_the_fields_of_the_type_script() {
        let past = Line { past: 1, line: 4 };
        assert_eq!(told_choice(&Choice::One { line: past, unconfirmed: true }), r#"{"line":1000000004,"unconfirmed":true}"#);
        let tie = Choice::Tie { lines: vec![Line::of(3), past], unconfirmed: false, closest: Some(vec![Line::of(3)]) };
        assert_eq!(told_choice(&tie), r#"{"closest":[3],"lines":[3,1000000004],"tie":2}"#);
        assert_eq!(told_choice(&Choice::ClassOnly { constructor: Line::of(9) }), r#"{"classOnly":true,"ctorLine":9}"#);
        assert_eq!(told(2_000_000_009), Line { past: 2, line: 9 });
    }

    #[test]
    fn a_candidate_is_read_from_its_lines() {
        with_run(Given { files: &[("src/club.ts", "")], ..Given::default() }, |cx| {
            let [club, player, players] = ["club", "player", "player[]"].map(|name| Some(cx.run.texts.keep(name)));
            let read = candidate(cx.run, "v\nf2\ntplayer\naplayer[]\n=club\n-\n=player");
            let tail = VariadicTail::Of { element: player.unwrap(), array: players };
            assert_eq!(read, RankedParams { types: vec![club, None, player], variadic: true, rest_from: Some(2), tail });
            assert_eq!(candidate(cx.run, "v\nn").tail, VariadicTail::Unknown { array: None });
            assert_eq!(candidate(cx.run, ""), RankedParams::default());
        });
    }
}
