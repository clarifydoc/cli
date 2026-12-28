use crate::written::{awaited_type, is_dotted_name, last_step};
use link_api::{ValueHeld, ValueHop, ValueTaken};
use model::trim;

/// Steps by name, each with the wrappers (by simple name) that it takes the value out of.
pub type Unwrapping = &'static [(&'static str, &'static [&'static str])];

/// What an index step (`x[i]`) takes out.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum IndexStep {
    /// Nothing: the linker does not read the step.
    Nothing,
    /// An element of a list or a map, as a call of the member that the step stands for does.
    Element,
    /// An element of a declared array (`Club[]`), and nothing of any other type.
    OfArray,
}

/// The steps that take a value out of what a declaration of the language writes, by name.
pub struct ValueOutTables {
    /// Calls that take the value out of a wrapper.
    pub calls: Unwrapping,
    /// Members that hold the value inside a wrapper.
    pub members: Unwrapping,
    /// Calls that take one element out of a list or a map.
    pub element_calls: &'static [&'static str],
    /// The element of a list or the value of a map as the type is written; nothing for any other type.
    pub element_of: for<'t> fn(&'t str, ValueHop) -> Option<&'t str>,
    pub index: IndexStep,
}

// port: src/extractors/shared/value-out.ts#valueOut@1fba53709c3b
impl ValueOutTables {
    /// For a language to change what it has.
    pub const NONE: Self = ValueOutTables { calls: &[], members: &[], element_calls: &[], element_of: |_, _| None, index: IndexStep::Nothing };

    fn wrappers_of(&self, hop: ValueHop) -> Option<&'static [&'static str]> {
        let table = if hop.call { self.calls } else { self.members };
        table.iter().find(|(name, _)| !hop.index && *name == hop.name).map(|(_, wrappers)| *wrappers)
    }

    /// `takes` of the hook.
    pub fn takes(&self, hop: ValueHop) -> Option<ValueTaken> {
        let element = if hop.index { self.index != IndexStep::Nothing } else { hop.call && self.element_calls.contains(&hop.name) };
        let wrapper = self.wrappers_of(hop).is_some();
        (wrapper || element).then_some(ValueTaken { wrapper, element })
    }

    /// `at` of the hook: the first argument of a wrapper that the step takes the value out of, or else the element of a
    /// collection for a step that takes one.
    pub fn at<'t>(&self, declared: &'t str, hop: ValueHop) -> Option<ValueHeld<'t>> {
        let takes = self.takes(hop)?;
        let written = trim(declared);
        if hop.index && self.index == IndexStep::OfArray {
            return written.strip_suffix("[]").filter(|element| is_dotted_name(element)).map(|element| ValueHeld {
                written: element,
                wrapper: "",
                element: true,
            });
        }
        let open = written.find('<').filter(|_| written.ends_with('>'))?;
        let wrapper = last_step(trim(&written[..open]));
        if let Some(wrappers) = self.wrappers_of(hop).filter(|wrappers| wrappers.contains(&wrapper)) {
            return Some(ValueHeld { written: awaited_type(written, wrappers.iter().copied()), wrapper, element: false });
        }
        let element = (self.element_of)(written, hop).filter(|element| takes.element && !element.is_empty())?;
        Some(ValueHeld { written: element, wrapper, element: true })
    }
}
