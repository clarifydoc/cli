//! Other names that a file gives to types.

use file_program::Named;
use js_regex::js_regex;
use model::{is_space, trim};

use crate::once::Once;
use crate::state_wrappers::wrapped;

/// `type Repo = Arc<dyn ClubStore>;`. One that is indented belongs to an `impl`, unless it is public. One that
/// stands for a framework's wrapper of shared state is a name of what is in it.
///
// port: src/extractors/plugins/rust/type-aliases.ts#extractRustTypeAliases@5f1cf0d98831
// port: src/extractors/plugins/rust/type-aliases.ts#ALIAS@2b5c966f0875
pub fn aliases<'t>(once: &Once<'t>) -> Vec<Named<'t>> {
    let may_be = |line: &str| line.contains("type") && (!line.starts_with(is_space) || model::trim_start(line).starts_with("pub"));
    let lines = once.forms.raw.iter().enumerate().filter(|(_, line)| may_be(line.text));
    let read = |(row, line): (usize, &file_core::Line<'t>)| {
        let found = js_regex!(r"^\s*(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_]\w*)(?:<[^=]*>)?\s*=\s*([^;]+);").exec(line.text, 0)?;
        Some(Named { name: found.get(1)?, of: trim(found.get(2)?), line: row as u32 + 1 })
    };
    let mut out: Vec<Named> = lines.filter_map(read).collect();
    if let Some(used) = out.iter().any(|alias| alias.of.ends_with('>')).then(|| once.used()).flatten() {
        for alias in &mut out {
            alias.of = wrapped(alias.of, used).unwrap_or(alias.of);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    #[test]
    fn a_name_of_a_type_is_one_of_the_module() {
        let text = "type Repo<T> = Arc<dyn Store<T>> ;\n    type Output = Club;\n    pub(super) type Kits = Vec<Kit>;\ntype Open;\nlet type_a = 1;";
        with_forms(text, |forms| {
            let read: Vec<_> = aliases(&Once::new(forms)).iter().map(|alias| (alias.name, alias.of, alias.line)).collect();
            assert_eq!(read, [("Repo", "Arc<dyn Store<T>>", 1), ("Kits", "Vec<Kit>", 3)]);
        });
        with_forms("type Clubs<'a> = &'a rocket::State<Arc<ClubStore>>;\ntype Pitch = crate::State<Grass>;", |forms| {
            assert_eq!(aliases(&Once::new(forms)).iter().map(|alias| alias.of).collect::<Vec<_>>(), ["Arc<ClubStore>", "crate::State<Grass>"]);
        });
    }
}
