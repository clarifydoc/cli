//! Overloads of a language that boxes: it looks for one that takes the arguments as they are before one that boxes any.

use super::super::chosen::By;
use super::super::{CallSite, LinkId, OverloadId, Picking, Taking};
use crate::Res;
use link_api::Text;

/// The overloads that are left.
pub(super) struct Unboxed {
    pub left: Vec<OverloadId>,
    /// The arguments that one of those boxes while another may take all of them as they are, so that neither is the better.
    pub unsure: Vec<(OverloadId, Vec<usize>)>,
}

impl Unboxed {
    fn all(left: Vec<OverloadId>) -> Self {
        Unboxed { left, unsure: Vec::new() }
    }

    pub(super) fn is_unsure(&self, overload: OverloadId, at: usize) -> bool {
        self.unsure.iter().any(|(own, places)| *own == overload && places.contains(&at))
    }
}

/// Overloads that take the arguments as they are but at the places `at`, and what each of them declares there.
struct Open {
    at: Vec<usize>,
    keys: Vec<Vec<Option<Text>>>,
}

impl<'m> Picking<'_, '_, 'm> {
    /// The overloads without those that take an argument only boxed or unboxed while another one surely takes every argument as
    /// it is, and without those that declare the box of another type. The other is sure where each argument is known to be
    /// taken, or stands at a parameter that the two declare alike (`withoutBoxing`). The list is not
    /// empty.
    pub(super) fn without_boxing(&self, fits: Vec<OverloadId>, site: &CallSite<'m>, link: LinkId) -> Res<Unboxed> {
        let language = self.overload(fits[0]).type_key.filter(|_| site.arg_kinds(self.cx.run.model()).is_some());
        let Some(language) = language else { return Ok(Unboxed::all(fits)) };
        let first = self.arguments_of(site, link, fits[0], language)?;
        if !first.forms.as_ref().is_some_and(|forms| forms.iter().any(Option::is_some)) {
            return Ok(Unboxed::all(fits));
        }
        let mut read: Vec<(OverloadId, Taking)> = Vec::with_capacity(fits.len());
        for own in &fits {
            let Some(taking) = self.taking_of(*own, site, link)? else { return Ok(Unboxed::all(fits)) };
            read.push((*own, taking));
        }
        read.retain(|(_, taking)| !taking.misfits);
        if read.is_empty() {
            return Ok(Unboxed::all(fits));
        }
        if !read.iter().any(|(_, taking)| taking.boxes) {
            return Ok(Unboxed::all(read.into_iter().map(|(own, _)| own).collect()));
        }
        let mut open: Vec<Open> = Vec::new();
        for (own, taking) in read.iter().filter(|(own, taking)| !taking.boxes && !self.overload(*own).variadic) {
            let is_sure = |at: &usize| taking.at[*at].taken == Some(true) && taking.at[*at].by == By::Strict;
            let at: Vec<usize> = (0..taking.at.len()).filter(|at| !is_sure(at)).collect();
            let keys = self.declared_keys(*own, &at)?;
            match open.iter_mut().find(|open| open.at == at) {
                Some(open) if open.keys.contains(&keys) => {}
                Some(open) => open.keys.push(keys),
                None => open.push(Open { at, keys: vec![keys] }),
            }
        }
        let is_mixed = read.iter().any(|(_, taking)| !taking.boxes);
        let mut unboxed = Unboxed::all(Vec::new());
        for (own, taking) in &read {
            if taking.boxes && self.is_beaten(*own, taking, &open)? {
                continue;
            }
            unboxed.left.push(*own);
            if taking.boxes && is_mixed {
                unboxed.unsure.push((*own, (0..taking.at.len()).filter(|at| taking.at[*at].by == By::Boxing).collect()));
            }
        }
        Ok(unboxed)
    }

    /// Whether another overload takes every argument as it is, but for some at which the two declare the same.
    fn is_beaten(&self, overload: OverloadId, taking: &Taking, open: &[Open]) -> Res<bool> {
        for Open { at, keys } in open {
            let own = self.declared_keys(overload, at)?;
            if keys.contains(&own) && own.iter().all(Option::is_some) && at.iter().all(|at| taking.at[*at].by != By::Boxing) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The keys of the parameters at the places. None for one without a type.
    fn declared_keys(&self, overload: OverloadId, at: &[usize]) -> Res<Vec<Option<Text>>> {
        let own = self.overload(overload);
        let key = |at: &usize| {
            let written = own.params.get(*at).and_then(|param| param.typed());
            let (Some(language), Some(written)) = (own.type_key, written) else { return Ok(None) };
            Ok(self.groups.type_key(self.cx, language, written)?.said())
        };
        at.iter().map(key).collect()
    }
}
