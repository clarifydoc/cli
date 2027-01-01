//! Names that a file binds at its top, and the lines that belong to each.

use file_tree::Node;
use lookup::LookupSet;

use crate::index::Index;
use crate::records::ModuleName;
use crate::syntax::{fields, kinds, Steps};

/// The names of `const`, `let` and `var` at the top. The comments right above a statement are its own, and so are the lines
/// behind it, up to the comments of the next one.
///
// port: src/extractors/plugins/javascript/module-names.ts#extractJsModuleNames@a98303dc0e08
// port: src/extractors/shared/module-name-spans.ts#moduleNameSpans@f7cc16da87d2
pub fn extract_js_module_names<'t>(index: &Index<'t>) -> Vec<ModuleName<'t>> {
    let tops: Vec<Node> = index.tree.root().named_children().collect();
    let statements: Vec<usize> = (0..tops.len()).filter(|at| !tops[*at].is(kinds().comment)).collect();
    let mut found = Vec::new();
    for (n, at) in statements.iter().enumerate() {
        let names = declared_names(tops[*at]);
        if names.is_empty() {
            continue;
        }
        let last = index.end_line(tops[*at]);
        // What follows the last statement can be another part of the file, which the tree has as blank lines.
        let next = statements.get(n + 1).map_or(last, |next| first_line(index, &tops, *next) - 1);
        let (line, end_line) = (first_line(index, &tops, *at), last.max(next));
        let mut known = LookupSet::default();
        found.extend(names.into_iter().filter(|name| known.insert(*name)).map(|name| ModuleName { name: name.into(), line, end_line }));
    }
    found
}

/// The line on which a statement begins with the comments above it. One behind another statement is that one's.
fn first_line(index: &Index, tops: &[Node], at: usize) -> u32 {
    let mut line = index.line(tops[at]);
    for before in (0..at).rev() {
        let comment = tops[before];
        let is_behind = before > 0 && index.end_line(tops[before - 1]) == index.line(comment);
        if !comment.is(kinds().comment) || index.end_line(comment) + 1 < line || is_behind {
            break;
        }
        line = index.line(comment);
    }
    line
}

/// The names that a statement declares, exported or not.
///
// port: src/extractors/plugins/javascript/module-names.ts#declaredNames@c53a46b3e91f
fn declared_names(top: Node<'_>) -> Vec<&str> {
    let (k, f) = (kinds(), fields());
    let declaration = if top.is(k.export_statement) { top.child(f.declaration) } else { Some(top) };
    let declarators = declaration.filter(|node| node.is_one_of(&[k.lexical_declaration, k.variable_declaration])).into_iter().flat_map(Node::named_children);
    let mut names = Vec::new();
    declarators.filter(|node| node.is(k.variable_declarator)).filter_map(|node| node.child(f.name)).for_each(|name| pattern_names(name, &mut names));
    names
}

/// The names that a pattern binds: `club`, `{ club, car: { bay } }`, `[first, ...rest]`.
///
// port: src/extractors/plugins/javascript/module-names.ts#patternNames@81d414a59e29
fn pattern_names<'t>(pattern: Node<'t>, names: &mut Vec<&'t str>) {
    let (k, f) = (kinds(), fields());
    let inner = match pattern.kind() {
        kind if [k.identifier, k.shorthand_property_identifier_pattern].contains(&kind) => return names.push(pattern.text()),
        kind if [k.object_pattern, k.array_pattern, k.rest_pattern].contains(&kind) => {
            return pattern.named_children().for_each(|part| pattern_names(part, names));
        }
        kind if kind == k.pair_pattern => pattern.child(f.value),
        kind if [k.assignment_pattern, k.object_assignment_pattern].contains(&kind) => pattern.child(f.left),
        _ => None,
    };
    if let Some(inner) = inner {
        pattern_names(inner, names);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn read(text: &str) -> Vec<String> {
        with_tree(text, |index| extract_js_module_names(index).iter().map(|name| format!("{} {}-{}", name.name, name.line, name.end_line)).collect())
    }

    #[test]
    fn a_name_has_the_lines_up_to_the_next_statement() {
        let text = "import a from 'a';\n\n// The club\n// of the league\nconst club = 1; // as it is\n\n/* The car */\nexport let car = {\n};\nfunction goal() {}\nvar last = 1;\n\n// End\n";
        assert_eq!(read(text), ["club 3-6", "car 7-9", "last 11-11"]);
        assert_eq!(read("const a = 1; const b = 2;\n// c\n\nconst c = 3;"), ["a 1-1", "b 1-3", "c 4-4"]);
        assert_eq!(read("goal(); // one\n// two\nconst a = 1;"), ["a 2-3"]);
    }

    #[test]
    fn a_pattern_binds_each_name_in_it() {
        assert_eq!(
            read("const { a, b: c, d = 1, e: { f = 2 }, ...g } = x, [h, , i = 3, ...[j]] = y, a = 1"),
            ["a", "c", "d", "f", "g", "h", "i", "j"].map(|name| format!("{name} 1-1"))
        );
        assert_eq!(read("function goal() { const club = 1; } class Car {} export default 1; export { goal }; club = 1;"), [""; 0]);
    }
}
