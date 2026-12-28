//! Whether a bare call can name a member of a class that its caller is not in, where the reader leaves some receivers out.

use super::memo::MemberHolders;
use crate::basics::overloads::may_take_count;
use crate::calls::Site;
use crate::{Cx, Res};
use link_api::Text;
use model::{ClassInfo, Id};

/// What becomes of a member that another class of the file declares, where a bare name found it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum OtherMember {
    /// The caller stands in a class inside that one, which has the member in reach.
    Keep,
    /// It may be called on a receiver that the reader left out.
    Guess,
    Drop {
        /// The call names no member of that class at all.
        refused: bool,
    },
}

/// The path of each class around a class and its own, from the outermost one on (`Car`, `Car::Engine`).
pub(crate) fn paths_down_to(class: &str) -> impl Iterator<Item = &str> {
    class.match_indices("::").map(|(at, _)| at).chain([class.len()]).map(move |end| &class[..end])
}

impl<'m> Cx<'_, 'm> {
    /// `otherClassMember`: what a member of the class `other` is to a bare call. `None` for a class that the file does not hold
    /// under the name of its member.
    pub(crate) fn other_class_member(self, site: Site<'m>, owner_class: Option<Text>, other: Option<Id<ClassInfo>>, name: Text) -> Res<OtherMember> {
        let (run, model, language) = (self.run, self.run.model(), self.run.language_of(site.file));
        let around = other.map(|other| other.of(model)).is_some_and(|other| other.line <= site.line && site.line <= other.end_line);
        if around && !run.states_loaded(language, |facts| facts.nested_classes_share_nothing) {
            return Ok(OtherMember::Keep);
        }
        if !run.states(language, |facts| facts.bare_calls_hide_receivers) {
            return Ok(OtherMember::Drop { refused: false });
        }
        let refused = match other {
            Some(other) => self.names_no_member_of(site, owner_class, &MemberHolders { classes: vec![other], ..MemberHolders::default() }, name)?,
            None => false,
        };
        Ok(if refused { OtherMember::Drop { refused } } else { OtherMember::Guess })
    }

    /// Whether a bare call names no member of `others`, classes that its caller is not in. The parser must have read all of the
    /// file, and nothing may say that a receiver was cut off. Then either none of these members takes as many arguments, or
    /// the caller is known, and the project declares every base of its class and of the classes around that one. `false`
    /// wherever one of these is not known.
    // port: src/core/symbol-linker.ts#namesNoMemberOf@4ba30d09d384
    pub(crate) fn names_no_member_of(self, site: Site<'m>, owner_class: Option<Text>, others: &MemberHolders, name: Text) -> Res<bool> {
        let (run, model) = (self.run, self.run.model());
        let Some(count) = self.counted_arguments(Some(site.file), site.call) else { return Ok(false) };
        if site.receiver_cut(model).is_some() || site.receiver_type.and_then(Text::said).is_some() {
            return Ok(false);
        }
        let by_bare_name = || others.classes.iter().any(|class| self.reached_by_bare_name(class.of(model), name));
        if *others.by_bare_name.get_or_init(by_bare_name) {
            return Ok(false);
        }
        let mut all_known = true;
        for around in owner_class.and_then(Text::said).into_iter().flat_map(|class| paths_down_to(run.texts.get(class))) {
            let above = self.classes_above(run.texts.keep(around))?;
            if above.classes.iter().any(|class| others.classes.contains(class)) {
                return Ok(false);
            }
            all_known &= above.closed && above.classes.iter().all(|class| class.of(model).opaque_base(model).is_none());
        }
        let caller = self.find_enclosing_callable(site, site.symbol)?.map(|caller| caller.of(model));
        let is_known = caller.is_some_and(|caller| caller.open_owner(model).is_none() && caller.test_case.is_none())
            && owner_class.is_some_and(|class| class != Text::EMPTY || !run.texts.get(site.symbol).contains('.'));
        if is_known && all_known {
            return Ok(true);
        }
        let one_fits = || others.classes.iter().any(|class| may_take_count(model, class.of(model), name, count));
        Ok(!others.fits.get_or(count, one_fits))
    }

    /// Whether the bare name reaches a method of the class from outside of it: a friend, or the constructor of a class that is
    /// nested in another.
    // port: src/core/symbol-linker.ts#reachedByBareName@3031e4ad9e4b
    fn reached_by_bare_name(self, class: &ClassInfo, name: Text) -> bool {
        let (texts, model) = (&self.run.texts, self.run.model());
        let class_name = self.run.class_name(class);
        let is_nested = || texts.get(class_name).strip_suffix(texts.get(name)).is_some_and(|around| around.ends_with("::"));
        let methods = || class.methods.of(model).iter().filter(|method| Text::from(method.name) == name);
        class_name == name || is_nested() || methods().any(|method| method.friend(model).is_some() || method.is_constructor(model).is_some())
    }
}
