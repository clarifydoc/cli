//! A method of a value that is made over several lines: `Report { … }` and `.list(pool)` on the line below it.

use std::borrow::Cow;

use file_program::{Forms, Function};
use js_regex::js_regex;
use model::{trim, trim_start};

/// Names such a call by the type of the value, which its own line does not have.
///
// port: src/extractors/plugins/rust/index.ts#structLiteralReceivers@2b57280098b3
pub fn name_receivers<'t>(forms: &'t Forms<'t>, functions: &mut [Function<'t>]) {
    for call in functions.iter_mut().flat_map(|function| function.calls.iter_mut()) {
        let row = (call.line as usize).saturating_sub(1);
        if call.name.contains('.') || !forms.raw.get(row).is_some_and(|line| begins_with_member(line.text, &call.name)) {
            continue;
        }
        let Some(end) = forms.raw[..row].iter().rposition(|line| !line.is_blank()).filter(|end| trim(forms.raw[*end].text) == "}") else { continue };
        let Some(of) = made_type(forms, end) else { continue };
        call.name = Cow::Owned([of, ".", &*call.name].concat());
        call.facts_mut().receiver_type = Some(of.into());
    }
}

fn begins_with_member(line: &str, name: &str) -> bool {
    let rest = trim_start(line).strip_prefix('.').and_then(|line| line.strip_prefix(name));
    rest.is_some_and(|rest| trim_start(rest).starts_with(['(', '<']))
}

/// The type of the literal that ends on a line, if its first line ends with the brace.
fn made_type<'t>(forms: &'t Forms<'t>, end: usize) -> Option<&'t str> {
    let mut depth = 0;
    let first = (0..=end).rev().find(|row| {
        let bytes = forms.raw[*row].text.bytes();
        depth += bytes.map(|byte| i32::from(byte == b'}') - i32::from(byte == b'{')).sum::<i32>();
        depth <= 0
    })?;
    let head = forms.raw[first].text;
    // port: src/extractors/plugins/rust/index.ts#BLOCK_HEAD_RE@2ec9adf38516
    if js_regex!(r"\b(?:match|if|while|in)\b(?:(?!=>)[^{(])*\{\s*$").test(head) {
        return None;
    }
    js_regex!(r"\b([A-Z]\w*)\s*\{\s*$").first_group(head)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;
    use file_program::Call;

    #[test]
    fn a_member_below_a_literal_is_one_of_its_type() {
        with_forms("league::Report {\n  of: Kit { a },\n}\n\n  .list (pool)\n{\n}\n.play()\n  .stop", |forms| {
            let mut function = Function::new("go", 1, 8);
            function.calls = vec![Call::new("list", 5, 2), Call::new("play", 8, 0), Call::new("stop", 9, 2)].into();
            let mut functions = [function];
            name_receivers(forms, &mut functions);
            assert_eq!(functions[0].calls.iter().map(|call| &*call.name).collect::<Vec<_>>(), ["Report.list", "play", "stop"]);
        });
    }

    #[test]
    fn a_block_is_no_literal_of_the_name_before_it() {
        for (head, name) in [
            ("match KIND", "wash"),
            ("if club == HOME", "wash"),
            ("for player in SQUAD", "wash"),
            ("Kind::Home if open => Kit", "Kit.wash"),
            ("match clean(Kit", "Kit.wash"),
            ("let kit = Kit", "Kit.wash"),
        ] {
            with_forms(&format!("{head} {{\n  a,\n}}\n.wash()"), |forms| {
                let mut function = Function::new("go", 1, 4);
                function.calls = vec![Call::new("wash", 4, 0)].into();
                let mut functions = [function];
                name_receivers(forms, &mut functions);
                assert_eq!(functions[0].calls.iter().next().map(|call| &*call.name), Some(name), "{head}");
            });
        }
    }
}
