//! How hard each function is to follow.

use std::sync::LazyLock;

use file_syntax::{is_measured, Complexity, Decisions};

use crate::family;
use crate::index::Index;
use crate::records::{Analysis, Function, FunctionComplexity, Text};

// port: src/extractors/shared/complexity-defaults.ts#DEFAULT_COMPLEXITY@9e4b5678e9c2
const DECISIONS: Decisions = Decisions {
    branches: &["if_statement", "while_statement", "for_statement", "for_in_statement", "switch_case", "catch_clause", "ternary_expression"],
    operators: &["&&", "||", "??"],
    chains: &[],
    nested: &["arrow_function", "function_expression", "function_declaration", "generator_function", "generator_function_declaration", "method_definition"],
    parameters: &["formal_parameters"],
};

/// The measures of the functions and then of the methods. A group of tests has none: each of its cases has. Nor has a function
/// that another one hands on and that is counted there.
///
// port: src/core/complexity-analyzer.ts#computeComplexity@32a54c12e44f
// port: src/core/complexity-analyzer.ts#rowFor@e7c0da727c15
pub fn complexities_of<'t>(index: &Index<'t>, analysis: &Analysis<'t>) -> Vec<FunctionComplexity<'t>> {
    static COMPLEXITY: LazyLock<Complexity> = LazyLock::new(|| Complexity::new(&family().names(), &DECISIONS));
    let row = |name: Text<'t>, function: &Function<'t>| {
        let measured = COMPLEXITY.of(index.tree, function.line, function.end_line);
        FunctionComplexity {
            function_name: name,
            complexity: 1 + measured.branches as u32,
            line: function.line,
            end_line: function.end_line,
            cognitive: measured.cognitive as u32,
            nesting_depth: measured.depth as u32,
            param_count: function.params.len() as u32,
        }
    };
    let is_suite = |function: &Function| function.test_case.as_ref().is_some_and(|case| case.kind == "suite");
    let functions = analysis.functions.iter().filter(|function| is_measured(&function.name) && !is_suite(function));
    let of_methods = analysis.classes.iter().flat_map(|class| class.methods.iter().map(move |method| (class, method)));
    let functions = functions.map(|function| row(function.name.clone(), function));
    functions.chain(of_methods.map(|(class, method)| row(format!("{}.{}", class.name, method.name).into(), method))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::functions_classes::reader::{extract_classes, extract_functions};
    use crate::testkit::with_tree;

    /// Of each function its name, its ways, how hard it is, how deep it goes and how many parameters it has.
    fn measured(text: &str) -> Vec<(String, u32, u32, u32, u32)> {
        with_tree(text, |index| {
            let analysis = Analysis { functions: extract_functions(index), classes: extract_classes(index), ..Analysis::default() };
            let rows = complexities_of(index, &analysis).into_iter();
            rows.map(|row| (row.function_name.into(), row.complexity, row.cognitive, row.nesting_depth, row.param_count)).collect()
        })
    }

    #[test]
    fn each_way_that_divides_counts_and_counts_more_the_deeper_it_lies() {
        let text = "function rank(clubs, away) {
  for (const club of clubs) { if (club.a && club.b || club.c) { kick(); } else if (away) { stop(); } else { end(); } }
  try { return away ?? clubs ? 1 : 2; } catch { while (away) {} }
}
class League {
  draw() { clubs.map((club) => { if (club) { kick(); } }); switch (this.a) { case 1: case 2: break; default: } }
}";
        // for 1, if 2, && and || 2, else if 1; ?? 1, a ? b : c 1; catch 1, while 2. In the class: if 2, two cases 2.
        assert_eq!(measured(text), [("rank".to_string(), 10, 11, 2, 2), ("League.draw".to_string(), 4, 4, 2, 0)]);
    }

    #[test]
    fn a_function_that_is_a_default_of_a_parameter_is_none_of_its_owner() {
        let text = "function kick(ball,\n  read = (p) => { if (p) { stop(); } },\n  far = 1 || 2) {\n  if (ball) { read(); }\n}";
        assert_eq!(measured(text), [("kick".to_string(), 3, 2, 1, 3)]);
    }

    #[test]
    fn a_group_of_tests_and_what_is_handed_on_have_no_measures() {
        let text = "describe('league', () => { if (a) {} it('kicks', () => { if (a) {} }); });\nconst f = () => { toast.action = () => { if (a) {} }; };";
        let names = measured(text).into_iter().map(|row| row.0).collect::<Vec<_>>();
        assert_eq!(names, ["f", "league \u{203a} kicks"]);
    }
}
