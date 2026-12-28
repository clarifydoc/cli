//! From a class to the supertype that takes the call.

use super::super::{Fits, Line, LinkId, OverloadId, Param, Picking, Sites, Taking};
use super::{no_longer_sure, LibraryKey};
use crate::basics::fit::passed_params;
use crate::basics::names::{after_last, before_last_point};
use crate::basics::overloads::arity_of;
use crate::calls::FitDef;
use crate::classes::{
    ancestors::{MemberWalk, Seen},
    Hit,
};
use crate::rules::BY_RECEIVER_TYPE;
use crate::tables::TypeRef;
use crate::{Fit, MemberSide, Res, Stop};
use link_api::{is_said, NumberMap, Text, ValueForm};
use model::{CallFactsHas, FileId, FunctionInfo, SymbolLinkRelation, SymbolLinkStrategy};
use std::cell::{Cell, RefCell};
use std::rc::Rc;

/// What a method of a supertype has to take (`counts`, `fitsKinds`, `labels`, `pastOwn`).
#[derive(Clone, Copy, Default)]
pub(super) struct Taken<'f> {
    pub counts: &'f [u32],
    pub fits_kinds: Option<Fits<'f>>,
    pub labels: Option<&'f [Fit]>,
    /// No method of the class's own group is in reach of the call: the walk starts at its supertypes.
    pub past_own: bool,
}

/// What an overload is written with: the keys of its parameters, and whether each is a primitive or the box of one.
type Written = (Vec<Text>, Vec<Option<ValueForm>>);

/// Whether a link of the rule may climb (`CLIMBING_STRATEGIES`): the type of the receiver is known.
fn climbs(strategy: SymbolLinkStrategy) -> bool {
    BY_RECEIVER_TYPE.contains(&strategy) || matches!(strategy, SymbolLinkStrategy::Direct | SymbolLinkStrategy::ClassName | SymbolLinkStrategy::Inheritance)
}

impl<'m> Picking<'_, '_, 'm> {
    /// Whether a part of the class in the file states a base or an interface.
    fn states_supertype(&self, file: FileId, class: Text) -> bool {
        let model = self.cx.run.model();
        let parts = self.cx.type_parts_here(file, class);
        parts.iter().map(|part| part.of(model)).any(|part| is_said(part.extends.map(Text::from)) || !part.implements.of(model).is_empty())
    }

    /// The methods of the symbol that the parts of its class in the file declare. The function that was read for a member of a
    /// class (`void league::vehicle::start()`) has no class before its name: what stands before the last character is taken for
    /// one, which as a rule names no class.
    fn methods_here(&self, file: FileId, symbol: Text) -> Vec<&'m FunctionInfo> {
        let (model, texts) = (self.cx.run.model(), &self.cx.run.texts);
        let written = texts.get(symbol);
        let (class, name) = (texts.keep(before_last_point(written)), texts.keep(after_last(written, ".")));
        let parts = self.cx.type_parts_here(file, class);
        let methods = parts.iter().flat_map(|part| part.of(model).methods.of(model));
        methods.filter(|method| Text::from(method.name) == name).collect()
    }

    /// The method of the nearest supertype (the superclasses first, then the interfaces) that takes all of it, where the link
    /// may climb: the type of the receiver is known, and the language goes on to a supertype where the class has the name.
    pub(super) fn supertype_taking(&self, link: LinkId, taken: Taken) -> Res<Option<Hit>> {
        let (cx, run) = (self.cx, self.cx.run);
        let of = self.link(link);
        let may_climb = climbs(of.strategy) && !self.picks.climbed.borrow().contains(&link);
        let Some((owner, method)) = cx.cut_at_last_dot(of.target_symbol).filter(|_| may_climb) else { return Ok(None) };
        // A direct call climbs only from the current object. A parameter or a local may bear that name too (`Club self = this`):
        // its declared type then has to reach the method as well.
        let mut declared = Vec::new();
        if let Some((word, _)) = run.texts.get(of.call_name).split_once('.').filter(|_| of.strategy == SymbolLinkStrategy::Direct) {
            if !matches!(word, "this" | "self") && !self.is_self_receiver(of.source_file, word) {
                return Ok(None);
            }
            for site in self.sites_of_link(link)?.iter() {
                declared.extend(self.bound_type(&of, site, run.texts.keep(word))?);
            }
        }
        let hides = run.call_facts(run.language_of(of.target_file)).is_some_and(|calls| calls.hides_inherited_overloads == Some(true));
        if hides || !self.states_supertype(of.target_file, owner) {
            return Ok(None);
        }
        let own = (of.target_file, of.target_symbol);
        let climb_from = |class: TypeRef| -> Res<Option<Hit>> {
            let stopped: Cell<Option<Stop>> = Cell::new(None);
            let unusable = |file: FileId, symbol: Text| {
                taken.past_own && (file, symbol) == own
                    || match self.takes_all(file, symbol, taken) {
                        Ok(takes) => !takes,
                        Err(stop) => {
                            stopped.set(Some(stop));
                            false
                        }
                    }
            };
            let walk =
                MemberWalk { through_implements: true, unusable: Some(&unusable), ..MemberWalk::of(method, Some(of.source_file), MemberSide::Instance, false) };
            let hit = cx.method_along_ancestors(class, walk, &mut Seen::default())?;
            stopped.take().map_or(Ok(hit), Err)
        };
        let Some(hit) = climb_from(TypeRef { name: owner, file: of.target_file })? else { return Ok(None) };
        if (hit.file, hit.symbol) == own || !self.takes_all(hit.file, hit.symbol, taken)? {
            return Ok(None);
        }
        // A receiver that is declared as another class calls a method of that one, unless the owner is one of it.
        for class in declared {
            let Some(file) = class.file else { return Ok(None) };
            let class = TypeRef { name: class.name, file };
            let reached = climb_from(class)?;
            let is_same = reached.is_some_and(|reached| (reached.file, reached.symbol) == (hit.file, hit.symbol));
            if !is_same && !cx.closed_ancestors(run.texts.get(owner), of.target_file)?.iter().any(|(above, _)| *above == class) {
                return Ok(None);
            }
        }
        Ok(Some(hit))
    }

    /// Whether a method of the symbol takes every count and every call's labels. With `fits_kinds` one whose parameters the
    /// arguments misfit does not take them.
    fn takes_all(&self, file: FileId, symbol: Text, taken: Taken) -> Res<bool> {
        let (cx, model) = (self.cx, self.cx.run.model());
        for method in self.methods_here(file, symbol) {
            let params = || method.params.of(model).iter().filter(|param| param.is_receiver(model) != Some(true));
            let (min, max) = arity_of(model, params(), method.variadic(model) == Some(true));
            if !taken.counts.iter().all(|count| (min..=max).contains(count)) {
                continue;
            }
            let takes_labels = |call: &Fit| {
                let of_method = FitDef { line: method.line, params: params().collect(), variadic: false, min: None, max: None };
                !cx.overloads_fitting(&[of_method], &Fit { count: None, ..call.clone() }, &[]).is_empty()
            };
            if !taken.labels.is_none_or(|labels| labels.iter().all(takes_labels)) {
                continue;
            }
            let Some(fits_kinds) = taken.fits_kinds else { return Ok(true) };
            let overload = self.group(file, symbol).and_then(|group| self.on_line(&group, Line::of(method.line)));
            if overload.map_or(Ok(true), fits_kinds)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether the word is one by which the language of the file names the current object, beside `this` and `self`.
    pub(super) fn is_self_receiver(&self, file: FileId, word: &str) -> bool {
        let run = self.cx.run;
        let words = run.facts_for(run.language_of(file)).and_then(|stated| stated.self_receivers);
        words.is_some_and(|words| words.of(run.model()).iter().any(|own| run.text(*own) == word))
    }

    /// The parameters of the overload as they are compared, an `Integer` one apart from an `int` one.
    fn written(&self, overload: OverloadId) -> Res<Written> {
        let run = self.cx.run;
        let of = self.overload(overload);
        let form_of = run.ask(run.language_of(of.file)).calls().map_or(Ok(None), |calls| calls.value_form())?;
        let form = |param: &Param| {
            let written = match param {
                Param::Declared(param) => run.text(param.r#type?),
                Param::Instance(class) => run.texts.get(*class),
            };
            form_of.filter(|_| !written.is_empty()).and_then(|form_of| form_of(written))
        };
        Ok((self.signature_of(of.file, &of.params, of.type_key, of.ranked)?, of.params.iter().map(form).collect()))
    }

    /// The one overload of the list that is written with the parameters of the method of a supertype.
    pub(super) fn implementation_of(&self, list: &[OverloadId], declared: Option<(FileId, Text)>, counts: &[u32]) -> Res<Option<OverloadId>> {
        let model = self.cx.run.model();
        let Some((file, symbol)) = declared else { return Ok(None) };
        let first = self.overload(list[0]);
        let mut written: Vec<Vec<Text>> = Vec::new();
        for method in self.methods_here(file, symbol) {
            let (min, max) = arity_of(model, passed_params(model, method.params), method.variadic(model) == Some(true));
            if counts.iter().all(|count| (min..=max).contains(count)) {
                let params: Vec<Param> = passed_params(model, method.params).map(Param::Declared).collect();
                written.push(self.signature_of(file, &params, first.type_key, first.ranked)?);
            }
        }
        let mut same = Vec::new();
        for overload in list {
            let of = self.overload(*overload);
            if written.contains(&self.signature_of(of.file, &of.params, of.type_key, of.ranked)?) {
                same.push(*overload);
            }
        }
        Ok(if let [only] = same[..] { Some(only) } else { None })
    }

    /// Moves the link to the method of the supertype, whose overloads then choose the body. Says whether it did.
    pub(super) fn climb_to_supertype(&self, link: LinkId, taken: Taken) -> Res<bool> {
        let Some(hit) = self.supertype_taking(link, taken)? else { return Ok(false) };
        let cx = self.cx;
        let of = self.link(link);
        let owner = cx.cut_at_last_dot(of.target_symbol).map(|(owner, _)| owner);
        self.picks.climbed.borrow_mut().insert(link);
        // A part of the class in another file is no supertype, so the link keeps its rule. A supertype may bear the name of the
        // class too (`Club.Builder extends Coach.Builder`): the name alone says nothing.
        let is_extension = |file: FileId, name: Text| cx.class_info(TypeRef { name, file }).is_some_and(|class| class.extension.is_some());
        let above = before_last_point(cx.run.texts.get(hit.symbol));
        let is_own = |owner: &Text| cx.run.texts.get(*owner) == above;
        let is_own_part = owner.filter(is_own).is_some_and(|owner| [hit.file, of.target_file].iter().any(|file| is_extension(*file, owner)));
        self.change(link, |link| {
            link.chosen = false;
            link.target_file = hit.file;
            link.target_symbol = hit.symbol;
            if !is_own_part {
                *link = link.by(SymbolLinkStrategy::Inheritance);
            }
            no_longer_sure(link);
        });
        self.rest_at(link, Line::of(hit.line));
        Ok(true)
    }

    /// The names under which a type of a library may declare what the link reached, one for each count of its calls. None where a
    /// count is not known, and for a link to no class of the project.
    pub(super) fn library_keys(&self, link: LinkId) -> Res<Option<Vec<LibraryKey>>> {
        let (cx, run) = (self.cx, self.cx.run);
        let Some((owner, method)) = cx.cut_at_last_dot(self.link(link).target_symbol) else { return Ok(None) };
        let types = cx.type_hierarchy()?;
        let Some(above) = types.ancestors(run, run.texts.get(owner)) else { return Ok(None) };
        let Some(counts) = self.exact_counts(&self.sites_of_link(link)?).filter(|counts| !counts.is_empty()) else { return Ok(None) };
        let mut foreign: Vec<Text> = above.names.iter().copied().filter(|name| types.is_of_library(*name)).collect();
        foreign.sort_by(|a, b| model::compare(run.texts.get(*a), run.texts.get(*b)));
        let foreign: Box<[Text]> = foreign.into();
        let mut keys: Vec<LibraryKey> = Vec::new();
        for count in counts {
            if keys.iter().all(|key| key.count != count) {
                keys.push(LibraryKey { method, count, foreign: foreign.clone() });
            }
        }
        Ok(Some(keys))
    }

    /// How many arguments each of the calls passes. None where that is not known of one.
    pub(super) fn exact_counts(&self, sites: &Sites<'m>) -> Option<Vec<u32>> {
        let model = self.cx.run.model();
        sites.iter().map(|site| site.arg_count(model).filter(|_| site.call.of(model).arg_count_approximate.is_none())).collect()
    }

    /// Whether no two groups have a method of the name.
    pub(super) fn is_only_group(&self, method: Text) -> bool {
        let named = self.picks.groups_named.get_or_init(|| {
            let mut named: NumberMap<Text, u32> = NumberMap::default();
            let texts = &self.cx.run.texts;
            for ((_, symbol), _) in self.groups.overloads.rows() {
                let written = texts.get(*symbol);
                *named.entry(texts.keep(written.rsplit_once('.').map_or(written, |(_, method)| method))).or_default() += 1;
            }
            named
        });
        named.get(&method).is_none_or(|groups| *groups <= 1)
    }

    /// Whether a supertype declares an overload of the name with other parameters than all of those of the class. It is kept by
    /// the group, whichever overloads of it the first link was left with.
    pub(super) fn inherits_overload(&self, link: LinkId, own: &[OverloadId]) -> Res<bool> {
        let of = self.link(link);
        let key = (of.target_file, of.target_symbol);
        self.picks.inherits.get_or_try(key, || {
            let cx = self.cx;
            let Some((owner, method)) = cx.cut_at_last_dot(of.target_symbol) else { outside!(4279) };
            // Most groups need no walk.
            if self.is_only_group(method) || !self.states_supertype(of.target_file, owner) {
                return Ok(false);
            }
            let own = own.iter().map(|overload| self.written(*overload)).collect::<Res<Vec<Written>>>()?;
            let adds = |file: FileId, symbol: Text| -> Res<bool> {
                let Some(group) = self.group(file, symbol).filter(|_| (file, symbol) != key) else { return Ok(false) };
                for overload in group.iter() {
                    if !own.contains(&self.written(*overload)?) {
                        return Ok(true);
                    }
                }
                Ok(false)
            };
            let stopped: Cell<Option<Stop>> = Cell::new(None);
            let unusable = |file: FileId, symbol: Text| match adds(file, symbol) {
                Ok(adds) => !adds,
                Err(stop) => {
                    stopped.set(Some(stop));
                    false
                }
            };
            let walk = MemberWalk { through_implements: true, unusable: Some(&unusable), ..MemberWalk::of(method, None, MemberSide::Instance, false) };
            let hit = cx.method_along_ancestors(TypeRef { name: owner, file: of.target_file }, walk, &mut Seen::default())?;
            if let Some(stop) = stopped.take() {
                return Err(stop);
            }
            hit.map_or(Ok(false), |hit| adds(hit.file, hit.symbol))
        })
    }

    /// Moves the link to an overload of a supertype that beats every one of the class (`own`), where the language chooses among
    /// all of them together and boxes an argument last: one that is declared with the arguments' own types where none of the class
    /// is, one that takes them as they are where each of the class boxes one or misfits, any that takes them where each of the
    /// class misfits.
    pub(super) fn climb_to_better_overload(&self, link: LinkId, own: &[OverloadId]) -> Res<bool> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let of = self.link(link);
        let boxes_last = |file: FileId| run.gives_for_calls(run.language_of(file), CallFactsHas::ValueForm);
        if self.picks.climbed.borrow().contains(&link) || !boxes_last(of.target_file) || !boxes_last(of.source_file) {
            return Ok(false);
        }
        let is_redirect = matches!(of.strategy, SymbolLinkStrategy::InterfaceRedirect | SymbolLinkStrategy::DiBinding);
        if of.relation == SymbolLinkRelation::Reference || is_redirect {
            return Ok(false);
        }
        let Some((owner, _)) = cx.cut_at_last_dot(of.target_symbol) else { return Ok(false) };
        if self.constructors_of(of.target_file, owner) == Some(of.target_symbol) || !self.inherits_overload(link, own)? {
            return Ok(false);
        }
        if !self.references_at(link)?.is_empty() {
            return Ok(false);
        }
        let sites = self.sites_of_link(link)?.iter().map(|site| self.route_site(site, link)).collect::<Res<Sites>>()?;
        let is_read = sites.iter().all(|site| site.arg_kinds(model).is_some());
        let Some(counts) = self.exact_counts(&sites).filter(|counts| is_read && !counts.is_empty()) else { return Ok(false) };
        let read: RefCell<NumberMap<OverloadId, Rc<[Option<Taking>]>>> = RefCell::default();
        let taking = |overload: OverloadId| -> Res<Rc<[Option<Taking>]>> {
            if let Some(read) = read.borrow().get(&overload) {
                return Ok(read.clone());
            }
            let of = self.overload(overload);
            let each = sites.iter().zip(&counts).map(|(site, count)| match (of.min..=of.max).contains(count) {
                true => self.taking_of(overload, site, link),
                false => Ok(None),
            });
            let each = each.collect::<Res<Rc<[Option<Taking>]>>>()?;
            read.borrow_mut().insert(overload, each.clone());
            Ok(each)
        };
        let of_own = own.iter().map(|overload| taking(*overload)).collect::<Res<Vec<_>>>()?;
        let own_each = |says: fn(&Taking) -> bool| of_own.iter().flat_map(|each| each.iter().flatten()).all(says);
        if !own_each(|taking| !taking.exact) {
            return Ok(false);
        }
        let package = |file: FileId| run.analysis(file).package_name(model);
        // Whether a climb met an overload that takes the arguments at all, as an exact and a strict one do.
        let met = Cell::new(false);
        let climb = |says: fn(&Taking) -> bool| {
            let fits = |overload: OverloadId| -> Res<bool> {
                let above = self.overload(overload);
                if above.private || above.of_interface_only || (above.package_only && package(above.file) != package(of.target_file)) {
                    return Ok(false);
                }
                let each = taking(overload)?;
                if !each.iter().all(|taking| taking.as_ref().is_some_and(|taking| taking.taken)) {
                    return Ok(false);
                }
                met.set(true);
                Ok(each.iter().flatten().all(says))
            };
            self.climb_to_supertype(link, Taken { counts: &counts, fits_kinds: Some(&fits), ..Taken::default() })
        };
        if climb(|taking| taking.exact)? {
            return Ok(true);
        }
        // The other climbs would refuse every overload that this one met.
        if !met.get() {
            return Ok(false);
        }
        Ok((own_each(|taking| taking.boxes || taking.misfits) && climb(|taking| taking.strict)?) || (own_each(|taking| taking.misfits) && climb(|_| true)?))
    }
}
