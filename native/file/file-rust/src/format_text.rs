//! The text that `format!` makes.

use js_regex::js_regex;
use model::{is_space, trim, trim_start};

use crate::syntax::arguments;

/// The text of a template with its arguments in their places: a text that is written there as it is, all else as `${…}`.
/// `{name}` stands for the variable of that name. None: nothing of it is written out, or there is no telling what stands in a
/// place (`{club}` of an argument `club = …`, `{3}` of two arguments).
///
// port: src/extractors/plugins/rust/data-sources.ts#renderFormat@4214f9298b27
pub fn render_format(template: &str, list: &str) -> Option<String> {
    let arguments = arguments(list);
    let mut arguments_left = arguments.iter();
    let (mut has_text, mut is_whole) = (false, true);
    let out = js_regex!(r"\{\{|\}\}|\{([^{}]*)\}|[^{}]+", "g").replace_with(template, |found| {
        let Some(written) = found.get(1) else {
            has_text = true;
            return match found.as_str() {
                "{{" => "{".to_string(),
                "}}" => "}".to_string(),
                text => text.to_string(),
            };
        };
        let name = trim(written.split(':').next().unwrap_or_default());
        let argument = if name.is_empty() {
            arguments_left.next().copied().unwrap_or_default()
        } else if name.bytes().all(|byte| byte.is_ascii_digit()) {
            let Some(argument) = name.parse().ok().and_then(|index: usize| arguments.get(index)) else {
                is_whole = false;
                return found.as_str().to_string();
            };
            argument
        } else if arguments.iter().any(|argument| is_named(argument, name)) {
            is_whole = false;
            return found.as_str().to_string();
        } else {
            return ["${", name, "}"].concat();
        };
        let argument = trim(argument);
        match js_regex!(r#"^"([^"]*)"$"#).first_group(argument) {
            Some(text) => {
                has_text = true;
                text.to_string()
            }
            None => ["${", &argument.replace(is_space, ""), "}"].concat(),
        }
    });
    (is_whole && has_text).then_some(out)
}

/// `name = …`, and not `name == …`.
fn is_named(argument: &str, name: &str) -> bool {
    let value = trim_start(argument).strip_prefix(name).and_then(|rest| trim_start(rest).strip_prefix('='));
    value.is_some_and(|value| !value.starts_with('='))
}

#[cfg(test)]
mod tests {
    use super::render_format;

    #[test]
    fn an_argument_stands_in_its_place() {
        let told = |template, list| render_format(template, list).unwrap_or_default();
        assert_eq!(told("/clubs/{}/{:?}", " club.id( 1 ), \"home\""), "/clubs/${club.id(1)}/home");
        assert_eq!(told("{{{1}}}/{base}/{}", "\"a\", b == c"), "{${b==c}}/${base}/a");
        assert_eq!(told("/{}", ""), "/${}");
    }

    #[test]
    fn a_template_that_does_not_say_enough_is_none() {
        assert_eq!(render_format("{}{base}", "club"), None);
        assert_eq!(render_format("/{club}", "club = 1"), None);
        assert_eq!(render_format("/{2}", "club"), None);
    }
}
