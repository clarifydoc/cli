/// `(Club) -> Void`, also where it is optional, escaping or a function that waits.
// port: src/extractors/plugins/swift/arg-kinds.ts#swiftFunctionType@20b2a2191817
pub(crate) fn is_function_type(written: &str) -> bool {
    written.contains("->")
}
