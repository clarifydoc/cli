//! The choice of overloads, to be asked about piece by piece.

use super::chosen::Ranked;
use super::{choice, ArgumentKinds, Body, Choice, Group, Line, Overload, OverloadId, Picking, Sites};
use crate::basics::arg_fit::Ranking;
use crate::dump::lines::{list, texts, Record};
use crate::dump::{Answer, Params};
use crate::tail::{LinkId, Links};
use crate::{Cx, Res};
use link_api::{Run, ValueForm};
use model::recording::{Caller, CallerPlace};
use model::{FunctionInfo, Writer};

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
        Ok(OverloadQuestions { picking: Picking::new(cx, links, false)?, order })
    }

    /// Answers the question of the name. `None`: there is none of it. `whole` says that the lines are those of the whole class
    /// of a part (`wholeClass`) and not of the group of the file.
    ///
    /// * `overloads` (file, symbol, whole): the group, or null.
    /// * `sitesOfLink`, `referencesAt` (link): the calls that it stands for.
    /// * `argumentsOf` (link, number of the site, line, whole): what the call passes to the overload.
    /// * `choose` (link, lines, whole, class link), `uncountedTie` (link, lines, whole): the [`Choice`], or null.
    /// * `boundBest` (link, number of the site, lines, whole): the lines that are left.
    /// * `keyIn` (language, file, written, whether it ranks, the caller or nothing): the key.
    /// * `rank` (file whose language ranks, whether it does, family, kinds, candidates): the best place, or -1, and the possible ones.
    /// * `visit` (link): the link afterwards, with `touched` and `unfit` where it is that.
    pub fn ask(&mut self, name: &str, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Option<Res<()>> {
        Some(match name {
            "overloads" => self.overloads(asked, answer),
            "sitesOfLink" => self.picking.sites_of_link(self.order[place(asked)]).and_then(|sites| self.sites(&sites, answer)),
            "referencesAt" => self.picking.references_at(self.order[place(asked)]).and_then(|sites| self.sites(&sites, answer)),
            "argumentsOf" => self.arguments_of(asked, answer),
            "choose" => self.choose(asked, answer),
            "uncountedTie" => self.uncounted_tie(asked, answer),
            "boundBest" => self.bound_best(asked, answer),
            "keyIn" => self.key_in(asked, answer),
            "rank" => self.rank(asked, answer),
            "visit" => self.visit(asked, answer),
            _ => return None,
        })
    }

    fn overloads(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let key = (asked.file(0), asked.text(1));
        let group = match asked.flag(2) {
            true => self.picking.groups.whole_class.get(key).map(|whole| whole.list.clone()),
            false => self.picking.group(key.0, key.1),
        };
        let run = self.picking.cx.run;
        answer.json(|line| match group {
            Some(group) => list(line, group.iter(), |line, overload| tell_overload(run, line, self.picking.overload(*overload))),
            None => line.null(),
        })
    }

    fn sites(&self, sites: &Sites<'m>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let (run, model) = (self.picking.cx.run, self.picking.cx.run.model());
        answer.json(|line| {
            list(line, sites.iter(), |line, site| {
                let call = site.call.of(model);
                let columns = |line: &mut Writer| {
                    list(line, &site.columns, |line, column| match column {
                        Some(column) => line.whole(i64::from(*column)),
                        None => line.null(),
                    });
                };
                let record = Record::new(run).number("line", call.line).number("column", call.column.map(model::Num::get));
                record.number("caller", site.function.of(model).line).with("columns", columns).write(line);
            });
        })
    }

    fn arguments_of(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let link = self.order[place(asked)];
        let sites = self.picking.sites_of_link(link)?;
        let overload = self.picking.on_line(&self.group_of(link, asked.flag(3)), told(asked.number(2))).expect("an overload of the line");
        let read = self.picking.arguments_of(&sites[asked.number(1) as usize], link, overload)?;
        let run = self.picking.cx.run;
        answer.json(|line| tell_arguments(run, line, &read))
    }

    fn choose(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let link = self.order[place(asked)];
        let choice = self.picking.choose(&self.on_lines(link, asked, 1), link, asked.flag(3))?;
        self.choice(choice.as_ref(), answer)
    }

    fn uncounted_tie(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let link = self.order[place(asked)];
        let choice = self.picking.uncounted_tie(&self.on_lines(link, asked, 1), link)?;
        self.choice(choice.as_ref(), answer)
    }

    fn bound_best(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let link = self.order[place(asked)];
        let sites = self.picking.sites_of_link(link)?;
        let best = self.picking.bound_best(self.on_lines(link, asked, 2), &sites[asked.number(1) as usize], link)?;
        answer.json(|line| lines(line, best.iter().map(|overload| self.picking.overload(*overload).line)))
    }

    fn key_in(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let run = self.picking.cx.run;
        let (language, file) = (asked.language(0), asked.file(1));
        let caller = asked.calls_or_none(4).map(|_| function_at(run, asked.caller(4)));
        let key = self.picking.key_in(language, file, asked.text(2), ranking(run, asked.flag(3), language), caller)?;
        answer.text(key)
    }

    fn rank(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let run = self.picking.cx.run;
        let types = self.picking.types_of_language(asked.file(0))?;
        let ranked = ranking(run, asked.flag(1), run.language_of(asked.file(0)));
        let Ranked { best, possible } = choice::rank(asked.texts(3), asked.candidates(4), &types, ranked, asked.flag(2))?;
        answer.json(|line| {
            let best = |line: &mut Writer| line.whole(best.map_or(-1, |best| best as i64));
            let possible = |line: &mut Writer| list(line, &possible, |line, at| line.whole(*at as i64));
            Record::new(run).with("best", best).with("possible", possible).write(line);
        })
    }

    fn visit(&self, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let link = self.order[place(asked)];
        self.picking.visit(link)?;
        let picks = &self.picking.picks;
        let is_in = [&picks.touched, &picks.unfit].map(|set| set.borrow().contains(link));
        let line = self.picking.line_of(link);
        answer.link_with(&self.picking.link(link), |record| record.with("targetLine", |to| spell(to, line)).flag("touched", is_in[0]).flag("unfit", is_in[1]))
    }

    fn choice(&self, choice: Option<&Choice>, answer: &mut Answer<'r, 'm>) -> Res<()> {
        let run = self.picking.cx.run;
        answer.json(|line| match choice {
            Some(choice) => tell_choice(run, line, choice),
            None => line.null(),
        })
    }

    /// The group that the link rests in.
    fn group_of(&self, link: LinkId, whole: bool) -> Group {
        let at = self.picking.link(link);
        let key = (at.target_file, at.target_symbol);
        let group = match whole {
            true => self.picking.groups.whole_class.get(key).map(|whole| whole.list.clone()),
            // A link onto a class is asked about with the constructors of it.
            false => self.picking.group(key.0, key.1).or_else(|| self.picking.group(key.0, self.picking.constructors_of(key.0, key.1)?)),
        };
        group.expect("the link rests in a group")
    }

    /// The overloads of the lines that are parameter `at`, in their order. Whether they are of the whole class stands behind it.
    fn on_lines(&self, link: LinkId, asked: Params<'r, 'm>, at: usize) -> Vec<OverloadId> {
        let group = self.group_of(link, asked.flag(at + 1));
        let on_line = |line: &u32| self.picking.on_line(&group, told(*line)).expect("an overload of the line");
        asked.numbers(at).iter().map(on_line).collect()
    }
}

/// The place of the link that is asked about.
fn place(asked: Params) -> usize {
    asked.number(0) as usize
}

fn told(line: u32) -> Line {
    Line { past: line / PAST_EVERY_LINE, line: line % PAST_EVERY_LINE }
}

fn ranking<'m>(run: &Run<'m>, ranks: bool, language: model::Language) -> Ranking<'m> {
    Ranking::of(run.call_facts(language).filter(|_| ranks))
}

fn function_at<'m>(run: &Run<'m>, CallerPlace { file, of }: CallerPlace) -> &'m FunctionInfo {
    let model = run.model();
    let file = &run.files()[file as usize];
    match of {
        Caller::Function(at) => &file.functions.of(model)[at as usize],
        Caller::Method { class, method } => &file.classes.of(model)[class as usize].methods.of(model)[method as usize],
        Caller::Route(_) | Caller::DataSource(_) => panic!("the caller is no function"),
    }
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
}
