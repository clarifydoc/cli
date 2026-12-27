use link_api::{ValueHop, ValueTaken};

/// The steps that take a value out of what a declaration of the language writes, by name.
pub struct ValueOutTables {
    /// Calls that take the value out of a wrapper.
    pub calls: &'static [&'static str],
    /// Members that hold the value inside a wrapper.
    pub members: &'static [&'static str],
    /// Calls that take one element out of a list or a map.
    pub element_calls: &'static [&'static str],
    /// An index step takes an element.
    pub indexed: bool,
}

impl ValueOutTables {
    // port: src/extractors/shared/value-out.ts#valueOut@1fba53709c3b
    /// `takes` of the hook. What `at` reads out of a declared type is not here yet.
    pub fn takes(&self, hop: ValueHop) -> Option<ValueTaken> {
        if hop.index {
            return self.indexed.then_some(ValueTaken { wrapper: false, element: true });
        }
        let wrapper = if hop.call { self.calls } else { self.members }.contains(&hop.name);
        let element = hop.call && self.element_calls.contains(&hop.name);
        (wrapper || element).then_some(ValueTaken { wrapper, element })
    }
}
