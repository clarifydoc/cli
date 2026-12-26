//! The names that extraction gives to functions (`call-graph.ts`).

use js_regex::js_regex;

/// Whether a function's name is that of one written in place and handed on: a held callback (`<toast.action@17>`,
/// `<items[].run@3#2>`) or a template's (`<ClubCard:onPick@9>`), named for where it is written.
// port: src/extractors/shared/call-graph.ts#isHandedOnName@af70cc19caa8
pub fn is_handed_on_name(name: &str) -> bool {
    name.starts_with('<') && js_regex!(r"^<.+@\d+(?:#\d+)?>$").test(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_function_written_in_place_is_named_for_where_it_is() {
        for name in ["<ClubCard:onPick@9>", "<a@1#22>"] {
            assert!(is_handed_on_name(name), "{name}");
        }
        for name in ["<@9>", "<pick@>", "<pick@9> ", "pick@9>", "<pick@9#>"] {
            assert!(!is_handed_on_name(name), "{name}");
        }
    }
}
