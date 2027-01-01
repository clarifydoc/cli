//! What an assignment exports from a CommonJS module.

use file_tree::Node;
use model::without_space;

use crate::block_scope::exported_member;
use crate::index::Index;
use crate::records::Text;
use crate::syntax::{fields, kinds, Steps};

/// An export that an assignment states.
#[derive(Clone)]
pub struct CommonJsExport<'t> {
    /// The member. The module itself has none (`module.exports = …`).
    pub name: Option<Text<'t>>,
    pub value: Node<'t>,
}

/// The export of an assignment: `module.exports = value`, also in a row of them (`exports = module.exports = value`), and
/// `exports.kickOff = value`, `module.exports.kickOff = value`. Only at the top of a module: inside the wrapper of a bundle
/// `exports` is another module's.
///
// port: src/extractors/plugins/javascript/commonjs-exports.ts#commonJsExport@24bc87695f6d
pub fn common_js_export<'t>(_: &Index<'t>, assignment: Option<Node<'t>>) -> Option<CommonJsExport<'t>> {
    let mut node = assignment?;
    let mut targets = 0;
    let mut first = "";
    let mut is_module = false;
    while node.is(kinds().assignment_expression) {
        let target = node.text_of(fields().left).unwrap_or_default();
        is_module |= without_space(target) == "module.exports";
        targets += 1;
        if targets == 1 {
            first = target;
        }
        node = node.child(fields().right)?;
    }
    if targets == 0 {
        return None;
    }
    if is_module {
        return Some(CommonJsExport { name: None, value: node });
    }
    let path = without_space(first);
    let name = exported_member(&path).filter(|_| targets == 1)?;
    // White space in a name, which only broken code has, is not part of it.
    let name = if first.ends_with(name) { Text::from(&first[first.len() - name.len()..]) } else { name.to_owned().into() };
    Some(CommonJsExport { name: Some(name), value: node })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{first, with_tree};

    #[test]
    fn an_assignment_exports_a_member_or_the_module() {
        let read = |text: &str| {
            with_tree(text, |index| {
                let export = common_js_export(index, first(index, kinds().expression_statement).named_child(0))?;
                Some(format!("{}={}", export.name.as_deref().unwrap_or("*"), export.value.text()))
            })
        };
        for (text, answer) in [
            ("module.exports = club", Some("*=club")),
            ("exports = module.exports = club", Some("*=club")),
            ("module . exports\n.kickOff = 1", Some("kickOff=1")),
            ("exports.$a = b", Some("$a=b")),
            ("exports.await kickOff = c", Some("awaitkickOff=c")),
            ("exports.a = exports.b = c", None),
            ("exports.a.b = c", None),
            ("window.exports.a = c", None),
            ("exports", None),
        ] {
            assert_eq!(read(text).as_deref(), answer, "{text}");
        }
    }
}
