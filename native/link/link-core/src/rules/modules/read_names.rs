//! A name that is read without being called, in a language where the read may run what it names.

use crate::basics::callers::Routine;
use crate::basics::names::{after_last, before_last_point};
use crate::calls::Dropped;
use crate::{Cx, Link, Res, Site};
use model::{says, CallInfoRead, FunctionInfo, SymbolLinkRelation};

impl<'m> Cx<'_, 'm> {
    /// The routine that a read of the name runs: a function, a method, or the accessor of a property. One that returns something
    /// and needs no argument is called; any other one is handed on (`OnClick := btnKickOffClick`), and a construction is one. A
    /// field, a variable and a class are only read.
    // port: src/core/symbol-linker.ts#resolveReadName@1c4cfeba881f
    pub(crate) fn resolve_read_name(self, site: Site<'m>) -> Res<Option<Link>> {
        let (model, texts) = (self.run.model(), &self.run.texts);
        let name = texts.get(site.name);
        let getter = site.read() == Some(CallInfoRead::Getter);
        if getter {
            let getters = self.getter_names();
            if !texts.find(after_last(name, ".")).is_some_and(|name| getters.contains(name)) {
                return Ok(None);
            }
        }
        let link = self.resolve_call_to_definition(site.without(Dropped::READ))?;
        let Some(link) = link.filter(|link| !link.is_guess()) else { return Ok(None) };
        let declared = self.routines_at(link.target_file, link.target_symbol);
        let of = |routine: &Routine| routine.function.of(model);
        if link.relation == SymbolLinkRelation::Instantiates && !getter {
            // The constructor that needs no argument runs. A class whose own ones all need some runs an inherited one, or is only
            // named.
            if declared.is_empty() {
                return Ok(Some(link));
            }
            let built = declared.iter().map(of).find(|routine| !self.needs_arguments(routine));
            return Ok(Some(built.map_or_else(|| self.on_built_class(link), |built| Link { target_line: built.line, ..link })));
        }
        if link.relation != SymbolLinkRelation::Calls {
            return Ok(None);
        }
        // `club.label` of a value means the class's own member, `Club.label` that of the companion object.
        let target = texts.get(link.target_symbol);
        let head = name.rfind('.').map(|dot| after_last(&name[..dot], "."));
        let on_object = head.is_some_and(|head| head == before_last_point(target));
        let on_side = |routine: &Routine| routine.of_companion == on_object;
        let any_side = head.is_none() || !declared.iter().any(on_side);
        // Of several overloads the read runs the one that needs no argument, whichever of them the name stands for.
        let answers = |routine: &FunctionInfo| if getter { routine.getter(model).is_some() } else { says(routine.return_type) };
        let runs =
            || declared.iter().filter(|routine| any_side || on_side(routine)).map(of).filter(|routine| !self.needs_arguments(routine) && answers(routine));
        let run_by_it = runs().find(|routine| routine.line == link.target_line).or_else(|| runs().next());
        // An accessor runs when its property is read; a method, a field or a class of that name is a value.
        let Some(routine) = run_by_it.or_else(|| declared.first().map(of)) else { return Ok(None) };
        if getter && routine.getter(model).is_none() {
            return Ok(None);
        }
        let link = Link { target_line: run_by_it.map_or(link.target_line, |routine| routine.line), ..link };
        // The accessor of an indexed property has the index as its argument, so what it needs says nothing.
        let of_property = after_last(name, ".").to_lowercase() != after_last(target, ".").to_lowercase();
        Ok(Some(if getter || of_property || run_by_it.is_some() { link } else { Link { relation: SymbolLinkRelation::Passes, ..link } }))
    }

    fn needs_arguments(self, routine: &FunctionInfo) -> bool {
        let model = self.run.model();
        let states = |flag: Option<bool>| flag == Some(true);
        let params = routine.params.of(model).iter();
        params
            .into_iter()
            .any(|param| param.default_value.is_none() && !states(param.optional(model)) && !states(param.variadic(model)) && !states(param.is_receiver(model)))
    }
}
