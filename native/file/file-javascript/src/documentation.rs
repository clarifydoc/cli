//! The comments above what is declared.

use file_core::docs::{Docs, C_STYLE_DOCS};

use crate::index::Index;
use crate::records::{Analysis, Text};

/// Gives each function, class and method the first sentence of the comment above it. The comments are those of the file as it is
/// written, where a part of it is parsed.
///
// port: src/core/doc-comments.ts#attachDocComments@b6167f18c268
pub fn attach_doc_comments<'t>(index: &Index<'t>, analysis: &mut Analysis<'t>) {
    let docs = Docs::new(index.file.text, &C_STYLE_DOCS);
    let above = |line: u32| docs.above(line).map(Text::Owned);
    for function in analysis.functions.iter_mut().filter(|function| !function.name.starts_with('<')) {
        function.doc = above(function.line);
    }
    for class in &mut analysis.classes {
        class.doc = above(class.line);
        class.methods.iter_mut().for_each(|method| method.doc = above(method.line));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::functions_classes::reader::{extract_classes, extract_functions};
    use crate::testkit::with_tree;

    #[test]
    fn a_comment_says_what_the_declaration_below_it_is_for() {
        let text = "/** Kicks the ball off. Then more. */\nexport function kick() {}\nfunction stop() {}
// All the clubs of a league.\n@Entity()\nclass League {\n  /**\n   * Draws a match of two clubs.\n   * @param one a club\n   */\n  draw() {}\n  // !\n\n  end() {}\n}";
        with_tree(text, |index| {
            let mut analysis = Analysis { functions: extract_functions(index), classes: extract_classes(index), ..Analysis::default() };
            analysis.functions.push(crate::records::Function { name: "<setup>".into(), line: 2, end_line: 2, ..Default::default() });
            attach_doc_comments(index, &mut analysis);
            let of_functions = analysis.functions.iter().map(|function| (&*function.name, function.doc.as_deref())).collect::<Vec<_>>();
            assert_eq!(of_functions, [("kick", Some("Kicks the ball off.")), ("stop", None), ("<setup>", None)]);
            let league = &analysis.classes[0];
            assert_eq!(league.doc.as_deref(), Some("All the clubs of a league."));
            let of_methods = league.methods.iter().map(|method| (&*method.name, method.doc.as_deref())).collect::<Vec<_>>();
            assert_eq!(of_methods, [("draw", Some("Draws a match of two clubs.")), ("end", None)]);
        });
    }
}
