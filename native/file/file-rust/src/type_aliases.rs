//! Other names that a file gives to types.

use file_program::{Forms, Named};
use js_regex::js_regex;
use model::{is_space, trim};

/// `type Repo = Arc<dyn ClubStore>;`. One that is indented belongs to an `impl`, unless it is public.
///
// port: src/extractors/plugins/rust/type-aliases.ts#extractRustTypeAliases@9f3830108b65
// port: src/extractors/plugins/rust/type-aliases.ts#ALIAS@2b5c966f0875
pub fn aliases<'t>(forms: &'t Forms<'t>) -> Vec<Named<'t>> {
    let may_be = |line: &str| line.contains("type") && (!line.starts_with(is_space) || model::trim_start(line).starts_with("pub"));
    let lines = forms.raw.iter().enumerate().filter(|(_, line)| may_be(line.text));
    let read = |(row, line): (usize, &file_core::Line<'t>)| {
        let found = js_regex!(r"^\s*(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_]\w*)(?:<[^=]*>)?\s*=\s*([^;]+);").exec(line.text, 0)?;
        Some(Named { name: found.get(1)?, of: trim(found.get(2)?), line: row as u32 + 1 })
    };
    lines.filter_map(read).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    #[test]
    fn a_name_of_a_type_is_one_of_the_module() {
        let text = "type Repo<T> = Arc<dyn Store<T>> ;\n    type Output = Club;\n    pub(super) type Kits = Vec<Kit>;\ntype Open;\nlet type_a = 1;";
        with_forms(text, |forms| {
            let read: Vec<_> = aliases(forms).iter().map(|alias| (alias.name, alias.of, alias.line)).collect();
            assert_eq!(read, [("Repo", "Arc<dyn Store<T>>", 1), ("Kits", "Vec<Kit>", 3)]);
        });
    }
}
