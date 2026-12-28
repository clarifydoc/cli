//! `resolveCallToDefinitionBody`: the definition that a call means.
//!
//! The rules are asked one after the other, and each is asked only where those before it found nothing. A part of them that
//! belongs together is one step in a file of its own, in the order of [`Cx::resolve_call_to_definition_body`]. What a step
//! leaves for a later one is a field of [`Found`]; what they all read of the call is in [`Asked`].

/// The value a step goes on with; where it is answered, so is the question.
macro_rules! step {
    ($step:expr) => {
        match $step? {
            std::ops::ControlFlow::Continue(value) => value,
            std::ops::ControlFlow::Break(answer) => return Ok(std::ops::ControlFlow::Break(answer)),
        }
    };
}

mod around_class;
mod construction;
mod declared_type;
mod end;
mod factory;
mod head;
mod last_name;
mod member_meant;
mod other_file;
mod own_class;
mod own_type;
mod paths;
mod scopes;
mod target;
mod through_import;
mod writes;

use crate::classes::Hit;
use crate::imports::Imports;
use crate::shape::{behind, NameShape};
use crate::{Cx, Link, MemberSide, Res, Site, SymbolDef};
use link_api::Text;
use model::{Confidence, FileAnalysis, FileId, SymbolLinkStrategy};
use std::cell::OnceCell;
use std::ops::ControlFlow;

/// A step of the question: it goes on with `T`, or it is answered here. `Break(None)` is "no link".
pub(crate) type Step<T> = ControlFlow<Option<Link>, T>;

/// The link as the answer; without one the question goes on with `rest`.
pub(crate) fn answered<T>(link: Option<Link>, rest: T) -> Step<T> {
    link.map_or(ControlFlow::Continue(rest), |link| ControlFlow::Break(Some(link)))
}

/// What a call's name says of itself, read once for all the steps.
pub(crate) struct Asked<'m> {
    pub(crate) shape: NameShape,
    pub(crate) analysis: &'m FileAnalysis,
    /// `Garage.park` and longer.
    pub(crate) is_qualified: bool,
    pub(crate) of_two: bool,
    pub(crate) internal: bool,
    pub(crate) cross_file: bool,
    /// A name without a dot that is called, not read.
    pub(crate) bare_name: bool,
    /// In a language whose members are named through a receiver, a bare name is a function and never a member.
    pub(crate) bare_is_function: bool,
    /// The source of the import that the call goes through.
    pub(crate) imported_from: Option<Text>,
    /// What binds a name at this call: not an import that another function of the file holds.
    pub(crate) imports_here: Imports<'m>,
    name: Text,
    /// [`Asked::parts`].
    parts: OnceCell<Vec<Text>>,
}

impl Asked<'_> {
    /// The parts of the call's name, cut when a step first needs them.
    pub(crate) fn parts(&self, cx: Cx) -> &[Text] {
        self.parts.get_or_init(|| cx.dotted_parts(self.name))
    }
}

/// The definition as far as it is found, and what the steps leave for each other: each takes it from the one before.
#[derive(Clone, Copy)]
struct Found {
    file: FileId,
    def: Option<SymbolDef>,
    /// `defStrategy`: how `def` was found.
    strategy: SymbolLinkStrategy,
    /// The name that the file of the definition has for what the call names otherwise.
    exported: Option<Text>,
    /// That file exports the definition under another name than its own.
    renamed_there: bool,
    /// The class that a bare call of the file stands in: `Some(Text::EMPTY)` is an answer, it stands in none. `None` where
    /// that was not asked.
    owner_class: Option<Text>,
    /// A member of another class was left out because the call names none of its class.
    other_refused: bool,
    /// The name that the receiver has where it is defined, where that is not its local one.
    bound_name: Option<Text>,
    /// The receiver is what its module exports as the default.
    bound_default: bool,
    /// What the leaf alone found in `file` and the class that is written there does not have.
    lacked: Option<SymbolDef>,
}

impl<'r, 'm> Cx<'r, 'm> {
    /// The answer that is the link to the target.
    fn answer<T>(self, site: Site<'m>, target: impl Into<Hit>, confidence: Confidence, strategy: SymbolLinkStrategy) -> Res<Step<T>> {
        Ok(ControlFlow::Break(Some(self.make_link(site, target, confidence, strategy)?)))
    }

    /// The definition that a call means.
    ///
    /// The tests are those of the TypeScript in its order, and so are the steps. The name is `site.name`, the text of the
    /// call until a rule asks again under another one.
    // port: src/core/symbol-linker.ts#resolveCallToDefinitionBody@1c40e0018e15
    pub fn resolve_call_to_definition_body(self, site: Site<'m>) -> Res<Option<Link>> {
        let (ControlFlow::Continue(link) | ControlFlow::Break(link)) = self.step_by_step(site)?;
        Ok(link)
    }

    /// The steps, one after the other. The last of them answers.
    fn step_by_step(self, site: Site<'m>) -> Res<Step<Option<Link>>> {
        let asked = step!(self.asked(site));
        step!(self.named_forms(site, &asked));
        let out_of_reach = step!(self.scopes_of_the_caller(site, &asked));
        let target_file = step!(self.target_file(site, &asked));
        let found = self.named_in(site, &asked, target_file)?;
        let found = step!(self.which_of_several(site, &asked, found));
        let mut found = step!(self.under_its_plain_name(site, &asked, found));
        if out_of_reach {
            found.def = found.def.filter(|def| self.member_class_of(found.file, def).is_some());
        }
        let found = step!(self.member_of_the_callers_class(site, &asked, found));
        let found = step!(self.behind_a_re_export(site, &asked, found));
        let mut found = step!(self.through_self_or_super(site, &asked, found));
        // Every rule from here on is for a name without a definition, and two of them can find one.
        type Rule<'r, 'm> = fn(Cx<'r, 'm>, Site<'m>, &Asked<'m>, Found) -> Res<Step<Found>>;
        let rules: [Rule<'r, 'm>; 9] = [
            Cx::along_the_own_class,
            Cx::by_the_declared_type,
            Cx::in_the_other_file,
            Cx::through_the_factory,
            Cx::by_the_written_path,
            Cx::as_a_construction,
            Cx::through_the_import,
            Cx::in_the_scopes,
            Cx::by_the_last_name,
        ];
        for rule in rules {
            if found.def.is_none() {
                found = step!(rule(self, site, &asked, found));
            }
        }
        self.end(site, &asked, found).map(ControlFlow::Break)
    }

    /// `callerSide`: a caller of the class object reaches the members of the class object.
    fn caller_side(self, site: Site<'m>) -> Res<MemberSide> {
        let caller = self.find_enclosing_callable(site, site.symbol)?;
        let of_class = caller.is_some_and(|caller| caller.of(self.run.model()).class_level(self.run.model()).is_some());
        Ok(if of_class { MemberSide::Class } else { MemberSide::Instance })
    }

    /// `symbol.startsWith(`${owner}.`)`.
    fn is_under(self, symbol: Text, owner: Text) -> bool {
        behind(self.run.texts.get(symbol), self.run.texts.get(owner)).is_some()
    }
}

#[cfg(test)]
mod tests;
