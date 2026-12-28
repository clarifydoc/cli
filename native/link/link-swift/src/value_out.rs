use crate::collection_element::{dictionary_value, element_type};
use link_api::{ValueHeld, ValueHop, ValueTaken};

// port: src/extractors/plugins/swift/collection-types.ts#swiftValueOut.takes@570ab97f6335
/// The language has no wrapper of one value: a step takes an element or nothing.
pub fn takes(hop: ValueHop) -> Option<ValueTaken> {
    let element = match hop.name {
        _ if hop.index => true,
        "randomElement" | "popLast" | "removeFirst" | "removeLast" => hop.call,
        "first" | "last" => !hop.call,
        _ => false,
    };
    element.then_some(ValueTaken { wrapper: false, element })
}

/// The element of an array or a set for any step, and the value of a dictionary for an index: its `first` is an entry.
// port: src/extractors/plugins/swift/collection-types.ts#swiftValueOut.at@3cdfceb8ce4c
pub fn at<'t>(declared: &'t str, hop: ValueHop) -> Option<ValueHeld<'t>> {
    let written = element_type(declared).or_else(|| dictionary_value(declared).filter(|_| hop.index))?;
    Some(ValueHeld { written, wrapper: "", element: true })
}
