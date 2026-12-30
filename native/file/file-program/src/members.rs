//! The members of a body with the attributes that stand above each of them or before it on its line.

use model::{trim, trim_start};

use crate::statements::{matching_bracket, Statement};

/// A member and its attributes, each as it is written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Member<'s> {
    pub attributes: Vec<&'s str>,
    /// Empty where attributes stand above nothing.
    pub declaration: &'s str,
    /// Where it begins, with its attributes, in the lines that the statements were made of.
    pub row: usize,
}

/// The members that some statements make. An attribute begins with `opens` (`#[`, `[`) and ends with that bracket.
///
// port: src/extractors/entities/base.ts#EntityExtractor.decoratedMembers@bd648e0f3044
pub fn members<'s>(statements: &'s [Statement], opens: &str) -> Vec<Member<'s>> {
    let mut all = Vec::new();
    let mut waiting: Option<Member> = None;
    for statement in statements {
        let (attributes, declaration) = leading_attributes(trim(&statement.text), opens);
        let is_attributes_alone = !attributes.is_empty() && declaration.is_empty();
        let mut member = waiting.take().unwrap_or(Member { attributes: Vec::new(), declaration: "", row: statement.row });
        member.attributes.extend(attributes);
        if is_attributes_alone {
            waiting = Some(member);
        } else {
            all.push(Member { declaration, ..member });
        }
    }
    all.extend(waiting);
    all
}

/// The attributes that a text begins with, and what stands behind them.
///
// port: src/extractors/entities/base.ts#EntityExtractor.splitLeadingDecorators@67466525b97e
fn leading_attributes<'s>(text: &'s str, opens: &str) -> (Vec<&'s str>, &'s str) {
    let mut attributes = Vec::new();
    let mut rest = trim_start(text);
    while rest.starts_with(opens) {
        let Some(end) = matching_bracket(rest, opens.len() - 1) else { break };
        attributes.push(&rest[..=end]);
        rest = trim_start(&rest[end + 1..]);
    }
    (attributes, rest)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::statements::statements;

    fn told(text: &str, opens: &str) -> Vec<(usize, String, String)> {
        let statements = statements(text.split('\n'), &["//"]);
        members(&statements, opens).into_iter().map(|member| (member.row, member.attributes.join("+"), member.declaration.to_string())).collect()
    }

    fn row(row: usize, attributes: &str, declaration: &str) -> (usize, String, String) {
        (row, attributes.into(), declaration.into())
    }

    #[test]
    fn a_member_has_the_attributes_above_it() {
        let text = "\n#[key]\n#[column(\n  name = \"]\",\n)] // so\n\n#[a] #[b]  goals: i32,\nname: Text,\n#[last]";
        let column = "#[key]+#[column(\n  name = \"]\",\n)]+#[a]+#[b]";
        assert_eq!(told(text, "#["), [row(1, column, "goals: i32,"), row(7, "", "name: Text,"), row(8, "#[last]", "")]);
        assert_eq!(told("[Key] [Column(\"a\")] int Goals;", "["), [row(0, "[Key]+[Column(\"a\")]", "int Goals;")]);
    }

    #[test]
    fn an_attribute_that_nothing_closes_is_none() {
        assert_eq!(told("#[key] #[column(\"a\" goals", "#["), [row(0, "#[key]", "#[column(\"a\" goals")]);
        assert_eq!(told("#[key", "#["), [row(0, "", "#[key")]);
        assert_eq!(told("", "#["), []);
    }
}
