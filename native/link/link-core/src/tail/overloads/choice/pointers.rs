//! Pointers among the arguments, in a language that tells a parameter for one (`calls.pointeeConst`).

use super::super::{CallSite, LinkId, OverloadId, Param, Picking};
use crate::basics::arg_fit::{arg_fit, TypeFacts, NEVER};
use crate::basics::names::pointer_parts;
use crate::Res;
use js_regex::js_regex;
use link_api::{is_said, Text};
use model::{says, CallFactsHas, Id, Language};

/// An argument that is a pointer, and whether what it points at is only read.
#[derive(Clone, Copy)]
struct Pointer {
    at: usize,
    is_readonly: bool,
}

impl<'r, 'm> Picking<'_, 'r, 'm> {
    /// Whether the argument is a variable that is declared as a pointer to a class of the project: one of the function, or a
    /// field that no parameter and no local hides (`isPointerVariable`, symbol-linker.ts:3377).
    fn is_pointer_variable(&self, site: &CallSite<'m>, at: usize, kind: Text) -> Res<bool> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let call = site.call.of(model);
        if call.arg_pointee(model).is_some_and(|marks| run.text(marks).as_bytes().get(at).is_some_and(|mark| *mark != b'-')) {
            return Ok(true);
        }
        let name = js_regex!(r"^@(\w+)$").exec(run.texts.get(kind), 0).and_then(|found| run.texts.find(found.get(1)?));
        let (Some(name), Some(class)) = (name, site.class) else { return Ok(false) };
        let is_rebound = call.rebound_args(model).is_some_and(|rebound| rebound.of(model).contains(&(at as u32)));
        if is_rebound || self.is_own_name(site, name) {
            return Ok(false);
        }
        let field = cx.declared_field((site.file, Id::of_record(model, class)), name)?;
        Ok(field.is_some_and(|field| field.pointer(model).is_some()))
    }

    /// Whether the name is one of the parameters or of the locals of the caller.
    pub(super) fn is_own_name(&self, site: &CallSite<'m>, name: Text) -> bool {
        let model = self.cx.run.model();
        let is_param = site.function.of(model).params.of(model).iter().any(|param| Text::from(param.name) == name);
        is_param || site.locals.iter().any(|seen| Text::from(seen.local.name) == name)
    }

    /// What the language of the overload says of the parameter at the place: whether what it points at is only read. None for
    /// one that is no pointer.
    fn pointee_const(&self, overload: OverloadId, at: usize) -> Res<Option<bool>> {
        let own = self.overload(overload);
        let hook = self.hooks_of(own.file).map_or(Ok(None), |calls| calls.pointee_const())?;
        let written = own.params.get(at).and_then(|param| param.whole()).map_or("", |written| self.cx.run.texts.get(written));
        Ok(hook.and_then(|is_const| is_const(written)))
    }

    /// Whether the parameter is a pointer that the argument fits, or has the type of a template parameter (`takesPointer`,
    /// symbol-linker.ts:3385).
    fn takes_pointer(&self, overload: OverloadId, at: usize, site: &CallSite<'m>, link: LinkId) -> Res<bool> {
        let (cx, texts, own) = (self.cx, &self.cx.run.texts, self.overload(overload));
        let Some(param) = own.params.get(at) else { return Ok(false) };
        let (Some(language), Some(written)) = (own.type_key, param.typed()) else { return Ok(true) };
        let is_starred = || Res::Ok(pointer_parts(texts.get(self.groups.type_key(cx, language, param.whole().unwrap_or(written))?)).is_some());
        if self.pointee_const(overload, at)?.is_none() && !is_starred()? {
            return Ok(false);
        }
        let read = self.arguments_of(site, link, overload)?;
        let kind = read.kinds.get(at).map_or("?", |kind| texts.get(*kind));
        let key = self.key_in(language, own.file, written, own.ranked, None)?;
        Ok(arg_fit(kind, texts.get(key), &TypeFacts::of(cx.run, cx.type_hierarchy()?), own.ranked) > NEVER)
    }

    /// Whether the overload takes what the argument points at, and no pointer to it: the parameter names the class of the
    /// argument or one above it, and no alias, which may stand for a pointer.
    fn takes_pointee(&self, overload: OverloadId, at: usize, language: Language, kind: Text) -> Res<bool> {
        let (cx, run) = (self.cx, self.cx.run);
        let Some((param, written)) = self.closed_param(overload, at) else { return Ok(false) };
        // The key of a pointer to a class of a template may have no star (`Fleet<Car>*`).
        if self.pointee_const(overload, at)?.is_some() {
            return Ok(false);
        }
        let key = self.groups.type_key(cx, language, param.whole().unwrap_or(written))?;
        let (spelled, types) = (run.texts.get(key), cx.type_hierarchy()?);
        let is_above = || types.ancestors(run, run.texts.get(kind)).is_some_and(|above| TypeFacts::of(run, types).names(&above, spelled));
        Ok((key == kind || is_above()) && types.ancestors(run, spelled).is_some() && !self.is_alias(spelled)?)
    }

    /// The overloads without those that take what a pointer points at, where the call passes the pointer: the key of a class
    /// drops the star, so `park(const Car&)` reads as an exact match of a `Car*` and would come before
    /// `template <typename T> park(T*)`. Only where one is left that takes such a pointer or any type (`withoutPointees`,
    /// symbol-linker.ts:3398). The list is not empty.
    pub(super) fn without_pointees(&self, fits: Vec<OverloadId>, site: &CallSite<'m>, link: LinkId) -> Res<Vec<OverloadId>> {
        let first = self.overload(fits[0]);
        let written = site.arg_kinds(self.cx.run.model()).filter(|_| self.has_hook(first.file, CallFactsHas::PointeeConst));
        let (Some(language), Some(written)) = (first.type_key, written) else { return Ok(fits) };
        let mut pointers = Vec::new();
        for (at, kind) in written.iter().enumerate() {
            if self.is_pointer_variable(site, at, *kind)? {
                pointers.push(at);
            }
        }
        if pointers.is_empty() {
            return Ok(fits);
        }
        let read = self.arguments_of(site, link, fits[0])?;
        let mut refused = Vec::new();
        let mut left = fits.clone();
        for at in pointers {
            let mut takers = Vec::new();
            for own in &fits {
                if self.takes_pointee(*own, at, language, read.kinds[at])? {
                    takers.push(*own);
                }
            }
            if !takers.is_empty() {
                refused.push(at);
                left.retain(|own| !takers.contains(own));
            }
        }
        Ok(if left.len() < fits.len() && self.one_takes_pointers(&left, &refused, site, link)? { left } else { fits })
    }

    /// Whether one of the overloads takes a pointer at every one of the places.
    fn one_takes_pointers(&self, list: &[OverloadId], places: &[usize], site: &CallSite<'m>, link: LinkId) -> Res<bool> {
        for own in list {
            let mut takes = true;
            for at in places {
                takes = takes && self.takes_pointer(*own, *at, site, link)?;
            }
            if takes {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Of `check(const Car*)` beside `check(Car*)` the one whose pointer is as the variable of the call is declared (in
    /// `chooseIn`, symbol-linker.ts:3859). The list is not empty.
    pub(super) fn with_same_pointers(&self, fits: Vec<OverloadId>, site: &CallSite<'m>, link: LinkId) -> Res<Vec<OverloadId>> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let marks =
            site.call.of(model).arg_pointee(model).filter(|marks| says(*marks) && self.has_hook(self.overload(fits[0]).file, CallFactsHas::PointeeConst));
        let Some(marks) = marks else { return Ok(fits) };
        let marked = run.text(marks).bytes().enumerate().filter(|(_, mark)| matches!(mark, b'c' | b'm'));
        let stated: Vec<Pointer> = marked.map(|(at, mark)| Pointer { at, is_readonly: mark == b'c' }).collect();
        let (mut same, mut left) = (Vec::new(), Vec::new());
        for own in &fits {
            let (mut is_same, mut is_left) = (true, true);
            for pointer in &stated {
                let declared = self.pointee_const(*own, pointer.at)?;
                is_same &= declared.is_none_or(|is_readonly| is_readonly == pointer.is_readonly);
                is_left &= !(pointer.is_readonly && declared == Some(false) && self.changes_stated_type(*own, pointer.at, fits[0])?);
            }
            if is_same {
                same.push(*own);
            }
            if is_left {
                left.push(*own);
            }
        }
        // Where parameters are left that are no pointers (`park(const Car&)`) while one that is out takes this one
        // (`park(T*)`, whose `T` may be constant), the pointers said nothing.
        if !same.is_empty()
            && same.len() < fits.len()
            && (self.has_pointer_taker(&same, &stated, site, link)? || !self.has_pointer_taker(&fits, &stated, site, link)?)
        {
            return Ok(same);
        }
        // It still never goes to a pointer to a value of a stated type that may be changed: `pull(Car*)` beside `pull(T*)`.
        let places: Vec<usize> = stated.iter().map(|pointer| pointer.at).collect();
        Ok(if left.len() < fits.len() && self.one_takes_pointers(&left, &places, site, link)? { left } else { fits })
    }

    /// Whether one of them takes one of the pointers by a parameter that is a pointer.
    fn has_pointer_taker(&self, list: &[OverloadId], stated: &[Pointer], site: &CallSite<'m>, link: LinkId) -> Res<bool> {
        for own in list {
            for Pointer { at, .. } in stated {
                if self.pointee_const(*own, *at)?.is_some() && self.takes_pointer(*own, *at, site, link)? {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    /// Whether the type of the parameter is written out: no name that the signature leaves open, and no alias. `first`: the
    /// overload whose language spells the key.
    fn changes_stated_type(&self, overload: OverloadId, at: usize, first: OverloadId) -> Res<bool> {
        let written = self.overload(overload).params.get(at).and_then(|param: &Param| param.typed());
        let Some(written) = written.filter(|written| is_said(Some(*written)) && !self.is_open_type(overload, *written)) else { return Ok(false) };
        let key = match self.overload(first).type_key {
            Some(language) => self.groups.type_key(self.cx, language, written)?,
            None => written,
        };
        Ok(!self.is_alias(self.cx.run.texts.get(key))?)
    }
}
