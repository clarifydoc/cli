use link_api::{ValueHop, ValueTaken};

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
