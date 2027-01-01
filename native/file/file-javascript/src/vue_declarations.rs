//! What a component of Vue says of itself: the props it takes, the events it emits, its mixins and its name.

use js_regex::{dynamic, js_regex};
use model::{outside, trim, Hidden};

use crate::svelte_sfc::each_once;
use crate::template_scopes::is_plain_name;

/// What a script declares. One that declares nothing of a kind has None there, and not an empty list.
#[derive(Default)]
pub struct VueDeclarations<'s> {
    pub props: Option<Vec<&'s str>>,
    pub emits: Option<Vec<&'s str>>,
    /// The names of `mixins: [clubActions]`.
    pub mixins: Vec<&'s str>,
    /// The `name` of the exported options.
    pub name: Option<&'s str>,
}

/// How a list of names is written.
#[derive(Clone, Copy, PartialEq)]
enum Form {
    Array,
    Object,
    Type,
}

type Written<'s> = (Form, &'s str);

const STRINGS: Hidden = Hidden::strings("'\"`", "'\"`");

/// The sign that closes a bracket. Of `<` and `>` too.
fn closer(open: u8) -> Option<u8> {
    Some(match open {
        b'(' => b')',
        b'[' => b']',
        b'{' => b'}',
        b'<' => b'>',
        _ => return None,
    })
}

/// Behind the bracket that closes the one at `open`. A closing bracket of another kind than the one that is open counts for
/// nothing, and so does the `>` of `=>`.
// port: src/extractors/plugins/javascript/vue-declarations.ts#closeOf@8dea69bede24
fn close_of(text: &str, open: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut expected: Vec<u8> = Vec::new();
    for (at, byte) in outside(text, open, STRINGS) {
        if byte == b'>' && at > 0 && bytes[at - 1] == b'=' {
            continue;
        }
        if let Some(close) = closer(byte) {
            expected.push(close);
        } else if expected.last() == Some(&byte) {
            expected.pop();
            if expected.is_empty() {
                return Some(at + 1);
            }
        }
    }
    None
}

/// The parts of what stands in brackets, between its `,`, `;` and ends of lines. A `<` opens only behind a name, and only what
/// it has opened is closed by a `>`.
// port: src/extractors/plugins/javascript/vue-declarations.ts#topLevel@fe56c1005212
fn top_level(body: &str) -> Vec<&str> {
    let bytes = body.as_bytes();
    let before = |at: usize| at.checked_sub(1).map(|at| bytes[at]);
    let mut parts = Vec::new();
    let mut expected: Vec<u8> = Vec::new();
    let mut start = 0;
    for (at, byte) in outside(body, 0, STRINGS) {
        match byte {
            b'<' if !before(at).is_some_and(|byte| model::is_word_byte(byte) || byte == b'$') => {}
            b'>' if before(at) == Some(b'=') => {}
            b'<' | b'(' | b'[' | b'{' => expected.extend(closer(byte)),
            _ if expected.last() == Some(&byte) => {
                expected.pop();
            }
            b',' | b';' | b'\n' if expected.is_empty() => {
                parts.push(&body[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    parts.push(&body[start..]);
    parts.into_iter().map(trim).filter(|part| !part.is_empty()).collect()
}

/// The keys of an object or of a type.
// port: src/extractors/plugins/javascript/vue-declarations.ts#keysOf@8b8fb86bcbaf
fn keys_of(body: &str) -> Vec<&str> {
    let key = js_regex!(r#"^(?:readonly\s+)?(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$-]*))\s*\??\s*(?:[:(<]|$)"#);
    top_level(body).into_iter().filter_map(|part| key.exec(part, 0)?.first_of(1..=3)).collect()
}

/// The texts in an array.
// port: src/extractors/plugins/javascript/vue-declarations.ts#stringsOf@853f348a7646
fn strings_of(body: &str) -> Vec<&str> {
    let texts = js_regex!(r#"'([^']*)'|"([^"]*)""#, "g").match_all(body);
    texts.filter_map(|text| text.first_of(1..=2)).filter(|text| !text.is_empty()).collect()
}

/// What stands between the first sign of a text and the last `closing` in it.
fn inside(text: &str, closing: char) -> &str {
    &text[1..text.rfind(closing).filter(|end| *end > 0).unwrap_or(text.len())]
}

/// What a macro is given, as its argument or as the type of it. A type that only has a name stands elsewhere.
// port: src/extractors/plugins/javascript/vue-declarations.ts#callBody@afd9adf652d7
fn call_body<'s>(script: &'s str, name: &str) -> Option<Written<'s>> {
    // `\bname\s*(<|\()`
    let calls = dynamic(&[r"\b", name, r"\s*(<|\()"].concat(), "g").ok()?;
    let found = calls.match_all(script).find_map(|call| {
        let open = call.end() - 1;
        let argument = trim(&script[open + 1..close_of(script, open)? - 1]);
        let is_type = call.get(1) == Some("<");
        match argument.as_bytes().first()? {
            b'{' => Some((if is_type { Form::Type } else { Form::Object }, inside(argument, '}'))),
            b'[' if !is_type => Some((Form::Array, inside(argument, ']'))),
            _ => None,
        }
    });
    found
}

// port: src/extractors/plugins/javascript/vue-declarations.ts#names@a948652d6973
fn names((form, body): Written<'_>, are_events: bool) -> Vec<&str> {
    match form {
        Form::Array => strings_of(body),
        Form::Type if are_events => top_level(body).into_iter().flat_map(events_of).collect(),
        Form::Object | Form::Type => keys_of(body),
    }
}

/// The events of a member of a type: `(e: "save" | "sell", id: number): void`, or `save: [id: number]`.
fn events_of(member: &str) -> Vec<&str> {
    if !member.starts_with('(') {
        return keys_of(member);
    }
    let event = close_of(member, 0).and_then(|end| {
        let first = *top_level(&member[1..end - 1]).first()?;
        js_regex!(r"^\w+\s*:\s*([^]*)$").first_group(first)
    });
    event.map(strings_of).unwrap_or_default()
}

/// The value of an option of a component: `props: [..]`, `emits: {..}`.
// port: src/extractors/plugins/javascript/vue-declarations.ts#optionsKey@7a5b781fc96a
fn options_key<'s>(script: &'s str, key: &str) -> Option<Written<'s>> {
    // `(?:^|[{,;\s])key\s*:\s*([\[{])`
    let option = dynamic(&[r"(?:^|[{,;\s])", key, r"\s*:\s*([\[{])"].concat(), "").ok()?.exec(script, 0)?;
    let open = option.end() - 1;
    let form = if option.get(1) == Some("[") { Form::Array } else { Form::Object };
    Some((form, &script[open + 1..close_of(script, open)? - 1]))
}

// port: src/extractors/plugins/javascript/vue-declarations.ts#readVueDeclarations@5933fbe16203
pub fn read_vue_declarations(script: &str) -> VueDeclarations<'_> {
    let declared = |call: &str, key: &str, are_events: bool| {
        let written = call_body(script, call).or_else(|| options_key(script, key))?;
        Some(each_once(names(written, are_events)))
    };
    let mixins = options_key(script, "mixins").filter(|(form, _)| *form == Form::Array);
    VueDeclarations {
        props: declared("defineProps", "props", false),
        emits: declared("defineEmits", "emits", true),
        mixins: each_once(mixins.map(|(_, body)| top_level(body)).unwrap_or_default().into_iter().filter(|name| is_plain_name(name))),
        name: options_name(script),
    }
}

/// A text without the space and the comments that it begins with.
// port: src/extractors/plugins/javascript/vue-declarations.ts#afterTrivia@458b7f286f38
fn after_trivia(mut text: &str) -> &str {
    loop {
        text = text.trim_start_matches(|first| first <= ' ');
        let end = if text.starts_with("//") {
            text.find('\n').map(|end| end + 1)
        } else if let Some(comment) = text.strip_prefix("/*") {
            comment.find("*/").map(|end| end + 4)
        } else {
            return text;
        };
        text = &text[end.unwrap_or(text.len())..];
    }
}

/// `export default { name: "ClubBadge" }`, of the options themselves and not of what is in them.
// port: src/extractors/plugins/javascript/vue-declarations.ts#optionsName@8e94448d5b38
fn options_name(script: &str) -> Option<&str> {
    let options = js_regex!(r"export\s+default\s+(?:(?:defineComponent|Vue\.extend)\s*\(\s*)?\{").exec(script, 0)?;
    let open = options.end() - 1;
    let members = top_level(&script[open + 1..close_of(script, open)? - 1]);
    let name = js_regex!(r#"^name\s*:\s*(['"])([\w-]+)\1\s*$"#);
    members.into_iter().find_map(|member| name.exec(after_trivia(member), 0)?.get(2))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(script: &str) -> String {
        let list = |names: Option<Vec<&str>>| names.map_or("-".to_string(), |names| names.join(","));
        let VueDeclarations { props, emits, mixins, name } = read_vue_declarations(script);
        format!("{} {} {} {}", list(props), list(emits), mixins.join(","), name.unwrap_or_default())
    }

    #[test]
    fn macros_declare_in_every_form() {
        assert_eq!(said("defineProps(['club', \"score\", '']); defineEmits(['save','save'])"), "club,score save  ");
        assert_eq!(said("withDefaults(defineProps<{ club: Club; score?: number\n 'home-team': Map<A, B> }>(), {})"), "club,score,home-team -  ");
        assert_eq!(said("defineProps({ club: { type: Object, default: () => ({}) }, score: Number })"), "club,score -  ");
        assert_eq!(said("defineEmits<{ (e: 'save' | 'sell', id: number): void; move: [id: number] }>()"), "- save,sell,move  ");
        // A type that has a name is read where it stands, and an empty list is one.
        assert_eq!(said("defineProps<ClubProps>(); defineEmits([])"), "-   ");
    }

    #[test]
    fn options_declare() {
        let script =
            "export default { /* club */ // badge\n name: 'ClubBadge', props: ['club'], emits: { save: null }, mixins: [clubActions, a.b, squadActions] }";
        assert_eq!(said(script), "club save clubActions,squadActions ClubBadge");
        assert_eq!(said("export default { data() { return { name: 'Club' } } }"), "- -  ");
        assert_eq!(said("export default defineComponent({ name: \"club-badge\" })"), "- -  club-badge");
    }

    #[test]
    fn brackets_close_by_their_kind() {
        assert_eq!(close_of("(a => ')' ]) b", 0), Some(12));
        assert_eq!(close_of("(a", 0), None);
        assert_eq!(top_level("a < b, c => d; e<f, g>\nh"), ["a < b", "c => d", "e<f, g>", "h"]);
    }
}
