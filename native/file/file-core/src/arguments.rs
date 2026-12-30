//! The arguments of a call, in a text whose strings hold no brackets.

/// The arguments of the call whose bracket opens at a place, each as it stands between the commas, and its place. Nothing
/// where the bracket does not close.
///
// port: src/extractors/plugins/shared/text-scan.ts#callArgsAt@c2bd01c9528b
pub fn arguments_at(text: &str, open: usize) -> Vec<(&str, usize)> {
    let (mut all, mut depth, mut start) = (Vec::new(), 0, open + 1);
    for (at, byte) in text.bytes().enumerate().skip(open) {
        match byte {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => {
                depth -= 1;
                if depth == 0 {
                    all.push((&text[start..at], start));
                    return all;
                }
            }
            b',' if depth == 1 => {
                all.push((&text[start..at], start));
                start = at + 1;
            }
            _ => {}
        }
    }
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::arguments_at;

    #[test]
    fn a_call_has_arguments() {
        assert_eq!(arguments_at("a(b, c(d, e)) f", 1), [("b", 2), (" c(d, e)", 4)]);
        assert_eq!((arguments_at("a()", 1), arguments_at("a(b, c", 1)), (vec![("", 2)], vec![]));
    }
}
