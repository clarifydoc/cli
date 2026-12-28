//! The overload that one call means (`chooseIn`, symbol-linker.ts:3755).

use super::super::{CallSite, Choice, Line, LinkId, OverloadId, Param, Picking};
use super::boxing::Unboxed;
use super::ranked_call::RankedCall;
use crate::basics::arg_fit::Ranking;
use crate::basics::filled::filled_params;
use crate::{Fit, Res};
use link_api::Text;
use lookup::LookupSet;
use model::{says, CallFactsHas, CallInfo, FileId, FunctionInfoTemplateParameterKinds as TemplateKind, Num};
use std::borrow::Cow;
use std::rc::Rc;

/// The parameters that the arguments of the call stand at.
pub(super) struct Compared<'o, 'm> {
    pub params: Cow<'o, [Param<'m>]>,
    /// These are all the parameters of the overload, as it lists them: its labels line nothing up.
    pub whole: bool,
    pub variadic: bool,
}

/// One call, while it chooses.
pub(super) struct OneCall<'c, 'a, 'r, 'm> {
    pub picking: &'c Picking<'a, 'r, 'm>,
    pub site: &'c CallSite<'m>,
    pub call: &'m CallInfo,
    pub link: LinkId,
    pub class_link: bool,
    /// How many arguments the call passes.
    pub count: u32,
    /// The kinds of the arguments as the call has them.
    pub raw: Option<Rc<[Text]>>,
    /// The labels that the call writes, and whether they decide which parameter an argument fills.
    named: Fit,
    binds: bool,
}

impl<'m> Picking<'_, '_, 'm> {
    /// The overload that the call means. Where the link names the class that a construction builds, it moves to a constructor only
    /// where the arguments allow it: the one constructor of the count that an argument cannot fill is none, since the call means
    /// one that the project holds elsewhere.
    pub(super) fn choose_in(&self, all: &[OverloadId], site: &CallSite<'m>, link: LinkId, class_link: bool) -> Res<Option<Choice>> {
        let model = self.cx.run.model();
        let call = site.call.of(model);
        let Some(count) = site.arg_count(model) else { return Ok(None) };
        // A constructor that hands its construction on hands it to another one.
        let others: Vec<OverloadId> = match call.delegates(model) {
            Some(_) => all.iter().copied().filter(|overload| !self.is_caller(*overload, site)).collect(),
            None => Vec::new(),
        };
        let list = if others.is_empty() { all } else { &others };
        let named = self.labels_of(site, list, link)?;
        let binds = named.bound && list.iter().all(|overload| self.overload(*overload).stated || named.positional.is_some());
        OneCall { picking: self, site, call, link, class_link, count, raw: site.arg_kinds(model), named, binds }.choose(list)
    }

    /// Whether the overload is the function that holds the call: its declaration, or a body of it.
    fn is_caller(&self, overload: OverloadId, site: &CallSite<'m>) -> bool {
        let own = self.overload(overload);
        let line = site.function.of(self.cx.run.model()).line;
        own.file == site.file && own.line == Line::of(line) || own.defined.iter().chain(&own.twins).any(|body| (body.file, body.line) == (site.file, line))
    }

    /// Those that pass the test, where it leaves any of them and not all.
    fn narrowed(&self, fits: Vec<OverloadId>, mut passes: impl FnMut(OverloadId) -> Res<bool>) -> Res<Vec<OverloadId>> {
        let mut left = Vec::with_capacity(fits.len());
        for overload in &fits {
            if passes(*overload)? {
                left.push(*overload);
            }
        }
        Ok(if left.is_empty() { fits } else { left })
    }
}

impl<'c, 'm> OneCall<'c, '_, '_, 'm> {
    fn choose(&self, list: &[OverloadId]) -> Res<Option<Choice>> {
        let (picking, model) = (self.picking, self.picking.cx.run.model());
        let mut fits = picking.fitting(list, self.count, &self.named);
        if fits.iter().any(|overload| picking.overload(*overload).copies) {
            fits = self.without_copies(fits)?;
        }
        if self.class_link && picking.copies_implicitly(list, self.site, self.link, true)? {
            return Ok(Some(Choice::ClassOnly { constructor: picking.overload(list[0]).line }));
        }
        if let Some(by_getter) = self.through_getter(list, &fits)? {
            return Ok(by_getter);
        }
        if self.binds {
            // A call whose labels fit no definition means one of a library or of a supertype. The count, read off the call alone,
            // never refuses one that they fit.
            let labelled = picking.labels_fit(list, &self.named)?;
            if labelled.is_empty() {
                return Ok(Some(Choice::None));
            }
            if fits.is_empty() {
                fits = labelled;
            }
        }
        if self.call.template_args(model).is_none() {
            // A type parameter that nothing deduces, or that only a parameter would which the call leaves to its default.
            fits = picking.narrowed(fits, |overload| Ok(picking.overload(overload).function.requires_template_args(model).is_none()))?;
            fits = picking.narrowed(fits, |overload| {
                let deducing = picking.overload(overload).function.deducing_arg_count(model).map_or(0, Num::get);
                Ok(deducing == 0 || self.count >= deducing)
            })?;
        }
        let Some(first) = fits.first() else { return Ok(None) };
        let file = picking.overload(*first).file;
        fits = self.taking_template_args(fits, file)?;
        if fits.len() > 1 {
            fits = picking.without_pointees(fits, self.site, self.link)?;
        }
        if fits.len() > 1 {
            fits = picking.with_same_pointers(fits, self.site, self.link)?;
        }
        if fits.len() > 1 && (self.call.object_value(model).is_some_and(says) || self.call.arg_values(model).is_some_and(says)) {
            fits = picking.bound_best(fits, self.site, self.link)?;
        }
        let mut boxing = None;
        if fits.len() > 1 {
            let mut unboxed = picking.without_boxing(fits, self.site, self.link)?;
            fits = std::mem::take(&mut unboxed.left);
            boxing = Some(unboxed);
        }
        self.among(&fits, boxing.as_ref(), file)
    }

    /// The choice among those that the count, the labels and the forms of the arguments leave.
    fn among(&self, fits: &[OverloadId], boxing: Option<&Unboxed>, file: FileId) -> Res<Option<Choice>> {
        let picking = self.picking;
        let Some(first) = fits.first() else { return Ok(None) };
        let own = picking.overload(*first);
        let ranking = self.raw.as_deref().zip(own.type_key);
        if let ([only], false) = (fits, self.class_link && ranking.is_some()) {
            // A value that its parameters cannot take: the overload is one of a supertype that a library declares.
            let Some((raw, _)) = ranking else { return Ok(Some(Choice::one(own.line))) };
            if !picking.reaches_library(self.link)? {
                return Ok(Some(Choice::one(own.line)));
            }
            let read = picking.arguments_of(self.site, self.link, *only)?;
            if picking.value_misfit(*only, &read.kinds)? {
                return Ok(Some(Choice::None));
            }
            return Ok(Some(Choice::One { line: own.line, unconfirmed: picking.unconfirmed_by(*only, &read.kinds, Some(raw))? }));
        }
        match ranking {
            Some((raw, language)) => RankedCall::new(self, raw, language, *first, boxing, file)?.choose(fits),
            None => self.tied_exactly(fits, own.ranked),
        }
    }

    /// Without the constructors that copy and that no body was read of: one of them is meant only by a value of the class.
    fn without_copies(&self, fits: Vec<OverloadId>) -> Res<Vec<OverloadId>> {
        let picking = self.picking;
        let mut left = Vec::with_capacity(fits.len());
        for overload in fits {
            let own = picking.overload(overload);
            let is_meant = match (own.copies, &self.raw, own.type_key) {
                (false, ..) => true,
                (true, Some(_), Some(language)) => {
                    let Some(written) = own.params.first().and_then(Param::written) else { outside!(3764) };
                    let read = picking.arguments_of(self.site, self.link, overload)?;
                    read.kinds.first() == Some(&picking.groups.type_key(picking.cx, language, written)?)
                }
                _ => false,
            };
            if is_meant {
                left.push(overload);
            }
        }
        Ok(left)
    }

    /// A getter whose result takes the list (`def wall: Guard` beside `wall(a, b)`, called as `wall { … }`) is what the call means
    /// where no overload of the count can be: one that the arguments do not misfit and that needs no list more. Not where its
    /// result takes only other arguments (`def crest: String`, called as `crest("late")`). The outer answer is none where the
    /// call goes on to choose.
    #[expect(clippy::option_option, reason = "the inner one is the choice, which may be none")]
    fn through_getter(&self, list: &[OverloadId], fits: &[OverloadId]) -> Res<Option<Option<Choice>>> {
        let picking = self.picking;
        if self.count == 0 {
            return Ok(None);
        }
        let (mut hands_on, mut handing) = (false, Vec::new());
        for overload in list {
            if picking.hands_on(*overload)? {
                hands_on = true;
                if picking.result_takes_arguments(*overload, self.site, self.link)? {
                    handing.push(*overload);
                }
            }
        }
        let counted = || fits.iter().copied().filter(|overload| picking.overload(*overload).lists != Some(0));
        if handing.is_empty() {
            return Ok((hands_on && counted().next().is_none()).then_some(Some(Choice::None)));
        }
        let written = self.lists().unwrap_or(1);
        let needs_no_more = |overload: &OverloadId| picking.overload(*overload).lists.unwrap_or(1) <= written;
        let (mut others, mut converted) = (Vec::new(), Vec::new());
        for overload in counted() {
            let read = match picking.overload(overload).type_key {
                Some(_) => Some(picking.arguments_of(self.site, self.link, overload)?),
                None => None,
            };
            let kinds = read.as_ref().map_or(&[][..], |read| &read.kinds);
            if !picking.misfit_by(overload, kinds)? {
                others.push(overload);
            } else if needs_no_more(&overload) && !picking.function_for_value(overload, kinds)? {
                // The argument may still be converted to the parameter. No conversion explains a function that is passed for a value.
                converted.push(overload);
            }
        }
        if others.iter().any(needs_no_more) {
            return Ok(None);
        }
        let family = [handing, others, converted].concat();
        Ok(Some(match family[..] {
            [only] => Some(Choice::one(picking.overload(only).line)),
            _ => picking.tied(&family, Ranking::default()),
        }))
    }

    /// Where the call writes template arguments: those whose head can take them, and of a function with explicit specializations
    /// the one that names them, else the primary template.
    fn taking_template_args(&self, mut fits: Vec<OverloadId>, file: FileId) -> Res<Vec<OverloadId>> {
        let (picking, run, model) = (self.picking, self.picking.cx.run, self.picking.cx.run.model());
        let Some(written) = self.call.template_args(model) else { return Ok(fits) };
        if fits.len() > 1 && picking.has_hook(file, CallFactsHas::TemplateArgumentKind) {
            let kind_of = picking.hooks_of(file).map_or(Ok(None), |calls| calls.template_argument_kind())?;
            let kinds: Vec<Option<TemplateKind>> = written.of(model).iter().map(|written| kind_of.and_then(|kind_of| kind_of(run.text(*written)))).collect();
            fits = picking.narrowed(fits, |overload| {
                let function = picking.overload(overload).function;
                let declared = function.template_parameter_kinds(model).filter(|_| function.specialized_on(model).is_none());
                Ok(declared.is_none_or(|declared| takes_kinds(declared.of(model), &kinds)))
            })?;
        }
        let first = picking.overload(fits[0]);
        let Some(language) = first.type_key.filter(|_| fits.len() > 1 && first.explicit) else { return Ok(fits) };
        let key = |written: &model::Str| picking.groups.type_key(picking.cx, language, Text::from(*written));
        let (mut named, mut primary) = (Vec::new(), Vec::new());
        for overload in &fits {
            let Some(special) = picking.overload(*overload).function.specialized_on(model) else {
                primary.push(*overload);
                continue;
            };
            let (special, written) = (special.of(model), written.of(model));
            let mut is_same = special.len() == written.len();
            for (one, other) in special.iter().zip(written) {
                is_same = is_same && key(one)? == key(other)?;
            }
            if is_same {
                named.push(*overload);
            }
        }
        let chosen = if named.is_empty() { primary } else { named };
        Ok(if chosen.is_empty() { fits } else { chosen })
    }

    /// The parameters that the arguments fill. Where labels bind, those that the call fills and in the order of its arguments:
    /// `url` and `done` of `book(with url: URL?, seats: Int = 1, done:)` for `book(with: url) { }`. A variadic parameter that the
    /// last arguments fill is a tail and is compared as one; any other one is as many parameters as it takes.
    pub(super) fn compared(&self, overload: OverloadId) -> Res<Compared<'c, 'm>> {
        let (picking, run) = (self.picking, self.picking.cx.run);
        let own = picking.overload(overload);
        let whole = Compared { params: Cow::Borrowed(&own.params), whole: true, variadic: own.variadic };
        let Some(mut filled) = self.filled(overload)? else { return Ok(whole) };
        let mut variadic = false;
        if let Some(last) = filled.last().copied().filter(|last| own.variadic && own.params[*last].is_variadic(run.model())) {
            variadic = true;
            filled.truncate(filled.iter().position(|at| *at == last).map_or(0, |first| first + 1));
        }
        Ok(Compared { params: filled.iter().map(|at| own.params[*at]).collect(), whole: false, variadic })
    }

    /// The places of the parameters that the arguments fill by their labels. None where labels do not bind or do not fit
    /// (`passed`, symbol-linker.ts:3804).
    fn filled(&self, overload: OverloadId) -> Res<Option<Vec<usize>>> {
        if !self.binds {
            return Ok(None);
        }
        let (picking, texts) = (self.picking, &self.picking.cx.run.texts);
        let own = picking.overload(overload);
        let is_function = picking.hooks_of(own.file).map_or(Ok(None), |calls| calls.is_function_type())?;
        let takes_function = |at: usize| {
            let written = own.params[at].typed();
            is_function.zip(written).is_some_and(|(is_function, written)| is_function(texts.get(written)))
        };
        Ok(filled_params(texts.find("_"), &picking.fit_params(overload), own.variadic, &self.named, &takes_function))
    }

    /// The parameters that the arguments fill, a variadic one as often as it takes one.
    pub(super) fn passed(&self, overload: OverloadId) -> Res<Cow<'c, [Param<'m>]>> {
        let own = self.picking.overload(overload);
        Ok(match self.filled(overload)? {
            Some(filled) => filled.iter().map(|at| own.params[*at]).collect(),
            None => Cow::Borrowed(&own.params),
        })
    }

    /// How many argument lists the call writes, where that is stated.
    pub(super) fn lists(&self) -> Option<u32> {
        self.call.arg_lists(self.picking.cx.run.model()).map(Num::get)
    }

    /// What is left of a tie. A call with several argument lists (`warn(ex)("late")`) means one that declares as many, or fewer
    /// where the rest has another taker: the list of the context (`save(m)(ec)`), or the result (`rows(m)(0)`). Else it means one
    /// that declares more.
    ///
    /// One that the call fills without a default comes before one that differs from it by such parameters alone (`move(by:)`
    /// beside `move(by:animated: = true)`), never before one whose arguments take other types: which of those is meant is not
    /// known (`tiedExactly`, symbol-linker.ts:3817).
    pub(super) fn tied_exactly(&self, several: &[OverloadId], ranked: Ranking<'m>) -> Res<Option<Choice>> {
        let (picking, model) = (self.picking, self.picking.cx.run.model());
        let mut curried = Vec::new();
        if let Some(lists) = self.lists().filter(|lists| *lists > 0) {
            let of = |overload: OverloadId| picking.overload(overload).lists.unwrap_or(1);
            for overload in several {
                let own = of(*overload);
                let takes_context = || {
                    let states = picking.overload(*overload).function.context_list(model).is_some();
                    states && self.call.passes_context(model).is_some() && own + 1 == lists
                };
                if own == lists || own < lists && (takes_context() || picking.result_takes_list(*overload)?) {
                    curried.push(*overload);
                }
            }
            if curried.is_empty() {
                curried.extend(several.iter().copied().filter(|overload| of(*overload) > lists));
            }
        }
        if let ([only], [_, _, ..]) = (&curried[..], several) {
            return Ok(Some(Choice::one(picking.overload(*only).line)));
        }
        let family = if curried.is_empty() { several } else { &curried };
        if !self.binds || family.len() < 2 {
            return Ok(picking.tied(family, ranked));
        }
        let is_filled = |overload: OverloadId| {
            let counts = |param: &&Param| !param.is_variadic(model) && !param.declared().is_some_and(|param| param.phantom(model).is_some());
            picking.overload(overload).params.iter().filter(counts).count() <= self.count as usize
        };
        let read = family.iter().map(|overload| Ok((*overload, is_filled(*overload), self.types_of(*overload)?))).collect::<Res<Vec<_>>>()?;
        let exact: LookupSet<&Vec<String>> = read.iter().filter(|(_, filled, _)| *filled).filter_map(|(_, _, types)| types.as_ref()).collect();
        let stays = read.iter().filter(|(_, filled, types)| *filled || !types.as_ref().is_some_and(|types| exact.contains(types)));
        let kept: Vec<OverloadId> = stays.map(|(overload, ..)| *overload).collect();
        Ok(match kept[..] {
            [only] => Some(Choice::one(picking.overload(only).line)),
            _ => picking.tied(&kept, ranked),
        })
    }

    /// The types of the parameters that the arguments fill, without spaces. None where one of them has none.
    fn types_of(&self, overload: OverloadId) -> Res<Option<Vec<String>>> {
        let texts = &self.picking.cx.run.texts;
        let bare = |param: &Param| {
            let bare: String = texts.get(param.typed()?).chars().filter(|c| !model::is_space(*c)).collect();
            Some(bare).filter(|bare| !bare.is_empty())
        };
        Ok(self.passed(overload)?.iter().map(bare).collect())
    }
}

/// Whether a template head of these parameters can take arguments of these kinds. One without parameters takes none.
fn takes_kinds(declared: &[TemplateKind], kinds: &[Option<TemplateKind>]) -> bool {
    let pack = declared.iter().position(|kind| *kind == TemplateKind::Pack);
    kinds.iter().enumerate().all(|(at, kind)| match declared.get(at) {
        None => pack.is_some(),
        Some(_) if pack.is_some_and(|pack| at >= pack) => true,
        Some(TemplateKind::Pack | TemplateKind::Template | TemplateKind::Unknown) => true,
        Some(declared) => kind.is_none_or(|kind| kind == *declared),
    })
}
