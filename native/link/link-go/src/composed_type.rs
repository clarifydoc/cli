use link_api::ComposedType;

/// `/^\[(?:\d+|\.\.\.)?\]/`
fn behind_slice(written: &str) -> Option<&str> {
    let inner = written.strip_prefix('[')?;
    let digits = inner.trim_start_matches(|c: char| c.is_ascii_digit());
    digits.strip_prefix(']').or_else(|| inner.strip_prefix("...]"))
}

/// `/^(?:<-)?chan(?:<-)?/`
fn behind_channel(written: &str) -> Option<&str> {
    let rest = written.strip_prefix("<-").unwrap_or(written).strip_prefix("chan")?;
    Some(rest.strip_prefix("<-").unwrap_or(rest))
}

/// The key and the value of `map[K]V`.
fn map_parts(written: &str) -> Option<[&str; 2]> {
    let inner = written.strip_prefix("map[")?;
    let mut depth = 1;
    for (at, byte) in inner.bytes().enumerate() {
        match byte {
            b'[' => depth += 1,
            b']' => {
                depth -= 1;
                if depth == 0 {
                    return Some([&inner[..at], &inner[at + 1..]]).filter(|parts| parts.iter().all(|part| !part.is_empty()));
                }
            }
            _ => {}
        }
    }
    None
}

/// The element of a slice or an array, what a pointer points at, what a channel of any direction carries, the key and the value
/// of a map.
// port: src/extractors/plugins/go/composed-type.ts#goComposedType@741e4e513e69
pub(crate) fn composed_type(written: &str) -> Option<ComposedType<'_>> {
    let one = |wrapper, part| Some(ComposedType { wrapper, parts: vec![part] });
    if let Some(element) = behind_slice(written) {
        return one("slice", element);
    }
    if let Some(target) = written.strip_prefix('*') {
        return one("pointer", target);
    }
    if let Some(carried) = behind_channel(written) {
        return one("channel", carried);
    }
    map_parts(written).map(|parts| ComposedType { wrapper: "map", parts: parts.into() })
}
