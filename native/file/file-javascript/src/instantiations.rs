//! Objects that a file makes of a class.

use crate::index::Index;
use crate::records::Instantiation;
use crate::syntax::{fields, kinds, Steps};
use crate::url_expr::render_url_expr;

/// The objects that are made with a text among their arguments: `const squads = new SquadService("squads")`. A client that is
/// told its address in this way does what one does that hands it to the constructor of its class.
///
// port: src/extractors/plugins/javascript/instantiations.ts#extractInstantiations@d55e3c8140d0
pub fn extract_instantiations<'t>(index: &Index<'t>) -> Vec<Instantiation<'t>> {
    let (k, f) = (kinds(), fields());
    let mut made = Vec::new();
    if !index.text.contains("new ") {
        return made;
    }
    for new in index.of(k.new_expression) {
        let Some(class) = new.child_of(f.constructor, k.identifier).filter(|class| class.text().starts_with(|first: char| first.is_ascii_uppercase())) else {
            continue;
        };
        let arguments: Vec<_> =
            new.child(f.arguments).into_iter().flat_map(|arguments| arguments.named_children()).filter(|child| !child.is(k.comment)).collect();
        if !arguments.iter().any(|argument| argument.is_one_of(&[k.string, k.template_string])) {
            continue;
        }
        let render = |argument| render_url_expr(index, Some(argument)).unwrap_or_else(|| ["${", argument.text(), "}"].concat().into());
        made.push(Instantiation {
            class_name: class.text().into(),
            args: arguments.into_iter().map(render).collect(),
            line: index.line(new),
            name: new
                .parent()
                .filter(|around| around.is(k.variable_declarator))
                .and_then(|around| around.child_of(f.name, k.identifier))
                .map(|name| name.text().into()),
        });
    }
    made
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    #[test]
    fn an_object_is_made_with_a_text() {
        let text = "const squads = new SquadService('squads', /* home */ season, 4);\nnew Car(`/cars/${id}`);\nnew Car(id); new car('a'); new kit.Shirt('b');\nconst { a } = new Car(\"c\")";
        with_tree(text, |index| {
            let made: Vec<_> = extract_instantiations(index).into_iter().map(|made| (made.class_name, made.args.join("|"), made.line, made.name)).collect();
            let expected = [("SquadService", "squads|${season}|${4}", 1, Some("squads")), ("Car", "/cars/${id}", 2, None), ("Car", "c", 4, None)];
            assert_eq!(made, expected.map(|(class, args, line, name)| (class.into(), args.to_string(), line, name.map(Into::into))));
        });
        for blank in ["\n", "\t", "... "] {
            with_tree(&format!("const squads = new{blank}SquadService('squads');"), |index| assert!(extract_instantiations(index).is_empty()));
        }
    }
}
