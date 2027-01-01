//! The names that a pattern binds, for a parameter that has its pattern for a name.

use crate::records::Text;

/// The names of a pattern with the key of each, in its order.
///
// port: src/extractors/shared/destructuring.ts#destructuredProps@26587980f213
pub fn destructured_props<'t>(pattern: &str) -> Vec<(Text<'t>, Option<Text<'t>>)> {
    let props = model::destructuring::destructured_props(pattern).into_iter();
    props.map(|(key, bound)| (kept(key), bound.map(kept))).collect()
}

// port: src/extractors/shared/destructuring.ts#patternBindings@d6b082bee54f
pub fn pattern_bindings<'t>(pattern: &str) -> Option<Vec<Text<'t>>> {
    Some(model::destructuring::pattern_bindings(pattern)?.into_iter().map(kept).collect())
}

/// A part of a pattern that the row of its parameter holds, for longer than that row.
fn kept<'t>(part: &str) -> Text<'t> {
    part.to_string().into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pattern_binds_names() {
        let pattern = "{ club, squad: players = [], coach: { name } }";
        assert_eq!(pattern_bindings(pattern).unwrap(), ["club", "players", "name"]);
        let props = [("club".into(), Some("club".into())), ("squad".into(), Some("players".into())), ("coach".into(), None)];
        assert_eq!((destructured_props(pattern), pattern_bindings("club")), (props.to_vec(), None));
    }
}
