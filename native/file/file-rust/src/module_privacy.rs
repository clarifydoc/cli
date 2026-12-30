//! Which part of the project an item is kept to: `fn` without a `pub` to its module, `pub(crate)`, `pub(in crate::league)`.

use std::ops::Range;

use file_program::Forms;
use js_regex::js_regex;
use model::trim;

/// What declares an item.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Item {
    Function,
    Type,
}

/// The items of a file and who can name them.
pub struct Privacy<'t> {
    forms: &'t Forms<'t>,
    /// The lines that stand in the braces of macros, from 0. A macro can write an item out with another `pub`.
    in_macros: Vec<Range<usize>>,
}

impl<'t> Privacy<'t> {
    // port: src/extractors/plugins/rust/module-privacy.ts#itemsInMacros@4e8d4261c427
    // port: src/extractors/plugins/rust/module-privacy.ts#MACRO_BLOCK@17edc84ffd5e
    pub fn new(forms: &'t Forms<'t>) -> Self {
        let mut in_macros = Vec::new();
        let mut row = 0;
        while let Some(line) = forms.raw.get(row) {
            let mut next = row + 1;
            if line.text.contains('!') && js_regex!(r"^\s*(?:\w+::)*\w+!\s*(?:\w+\s*)?\{").test(line.text) {
                next = next.max(forms.block_end(row));
                in_macros.push(row..next);
            }
            row = next;
        }
        Privacy { forms, in_macros }
    }

    /// The module that the item `name` is kept to that a line declares, from 1. None: another place can say it, or all can
    /// name it.
    pub fn scope_of(&self, line: u32, name: &str, item: Item) -> Option<String> {
        let row = line as usize - 1;
        if self.in_macros.iter().any(|rows| rows.contains(&row)) {
            return None;
        }
        scope(self.forms, row, name, item)
    }
}

// port: src/extractors/plugins/rust/module-privacy.ts#restrictedScope@abb9b5549d55
// port: src/extractors/plugins/rust/module-privacy.ts#ITEM@a7a3797561f9
fn scope(forms: &Forms, row: usize, name: &str, item: Item) -> Option<String> {
    let line = forms.raw.get(row)?.text;
    let declares = match item {
        Item::Function => js_regex!(r"\bfn\s+(?:r#)?([A-Za-z_]\w*)", "g"),
        Item::Type => js_regex!(r"\b(?:struct|enum|union|trait)\s+(?:r#)?([A-Za-z_]\w*)", "g"),
    };
    let at = declares.match_all(line).find(|found| found.get(1) == Some(name))?.start();
    let from = line[..at].rfind(['{', '}', ';', ']']).map_or(0, |end| end + 1);
    // A `pub` can stand alone on the line above.
    let above = if from == 0 && row > 0 { trim(forms.raw[row - 1].text) } else { "" };
    let above = if above.starts_with("pub") && js_regex!(r"^pub(?:\s*\([^)]*\))?$").test(above) { above } else { "" };
    let head = [above, " ", &line[from..at]].concat();
    let head = js_regex!(r"\s+", "g").replace(&*head, " ");
    let written = js_regex!(r#"^(pub(?: ?\(([^)]*)\))?)?(?: ?(?:default|const|async|unsafe|safe|gen|auto|extern(?: ?"[^"]*")?))*$"#).exec(trim(&head), 0)?;
    if written.get(1).is_none() {
        return Some("self".to_owned());
    }
    let path = trim(written.get(2)?);
    let path = path.strip_prefix("in ").unwrap_or(path).replace(' ', "");
    (!path.is_empty()).then_some(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    #[test]
    fn a_function_is_kept_to_what_its_pub_says() {
        for (text, scope) in [
            ("fn kick() {}", Some("self")),
            ("    const unsafe extern \"C\" fn kick() {}", Some("self")),
            ("pub fn kick() {}", None),
            ("pub(crate) async fn kick() {}", Some("crate")),
            ("pub ( in crate :: league ) fn kick() {}", Some("crate::league")),
            ("impl Ball { fn roll() {} pub(super) fn kick() {} }", Some("super")),
            ("$vis fn kick() {}", None),
            ("open! { fn kick() {}\n}", None),
            ("fn roll() {}", None),
        ] {
            with_forms(text, |forms| assert_eq!(Privacy::new(forms).scope_of(1, "kick", Item::Function).as_deref(), scope, "{text}"));
        }
        with_forms("pub(crate)\nstruct Ball;\npub\nstruct Kit;", |forms| {
            let privacy = Privacy::new(forms);
            assert_eq!(privacy.scope_of(2, "Ball", Item::Type).as_deref(), Some("crate"));
            assert_eq!(privacy.scope_of(4, "Kit", Item::Type), None);
        });
    }
}
