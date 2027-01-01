//! Calls whose name says nothing (`find`, `close`), told from those of the library by what they are called on.

use file_core::is_type_shaped;
use file_program::{is_receiver_known, names_constructor, SELF_HEADS};
use lookup::{LookupMap, LookupSet};
use model::receiver_type;

use crate::di::is_builtin_type;
use crate::index::Names;
use crate::records::{Class, Function, Import, Local, Text};
use crate::shared::call_graph::is_handed_on_name;

/// Whether a value of a written type is of one that can have methods of the project.
///
// port: src/extractors/shared/type-parser.ts#receiverTypeName@ef52398b6d7e
fn is_receiver_type(raw: &str) -> bool {
    let name = receiver_type::peeled(raw, |_| false).and_then(receiver_type::last_part);
    name.is_some_and(|name| receiver_type::is_name(name, true) && !receiver_type::is_absent(name) && !is_builtin_type(name))
}

fn is_typed(of: Option<&str>, qualifier: Option<&Text>) -> bool {
    of.is_some_and(is_receiver_type) || qualifier.is_some_and(|qualifier| !qualifier.is_empty())
}

/// What a class has, with those that it extends in the same file.
#[derive(Default)]
struct Members<'t> {
    /// The fields that have a type.
    fields: Names<'t>,
    methods: Names<'t>,
}

fn members_of<'t>(class: &Class<'t>, by_name: &LookupMap<&str, &Class<'t>>) -> Members<'t> {
    let (mut members, mut seen) = (Members::default(), LookupSet::new());
    let mut next = Some(class);
    while let Some(class) = next.filter(|class| seen.insert(&*class.name)) {
        let fields = class.properties.iter().filter(|field| is_typed(field.of.as_deref(), field.qualifier.as_ref())).map(|field| field.name.clone());
        for name in fields {
            members.fields.insert(name);
        }
        for method in &class.methods {
            if names_constructor(&method.name, &class.name) {
                let typed = method.params.iter().filter(|param| is_typed(param.of.as_deref(), param.qualifier.as_ref()));
                for param in typed {
                    members.fields.insert(param.name.clone());
                }
            } else {
                members.methods.insert(method.name.clone());
            }
        }
        next = class.extends.as_deref().filter(|name| !name.is_empty()).and_then(|name| by_name.get(name).copied());
    }
    members
}

/// Puts back the calls that were held where what they are called on has a type that is named, is made by a function of the
/// project, or is the instance itself.
///
// port: src/core/typed-receivers.ts#restoreTypedReceiverCalls@f7dee9934c32
pub fn restore_typed_receiver_calls<'t>(functions: &mut [Function<'t>], classes: &mut [Class<'t>], imports: &[Import<'t>], factory_heads: &Names<'t>) {
    let holds = |functions: &[Function]| functions.iter().any(|function| function.calls.held().next().is_some());
    if !holds(functions) && !classes.iter().any(|class| holds(&class.methods)) {
        return;
    }
    let specifiers = |import: &Import<'t>| import.specifiers.clone();
    let aliases = |import: &Import<'t>| import.aliases.rows().into_iter().map(|(name, _)| name.clone()).collect::<Vec<_>>();
    let file = InFile {
        classes: classes.iter().map(|class| class.name.clone()).collect(),
        imported: imports.iter().flat_map(|import| specifiers(import).into_iter().chain(aliases(import))).collect(),
        functions: imports.iter().filter(|import| !import.is_namespace && !import.executes).flat_map(specifiers).collect(),
        factory_heads,
    };
    let members: Vec<Members> = {
        let mut by_name: LookupMap<&str, &Class> = LookupMap::new();
        for class in classes.iter() {
            by_name.insert(&class.name, class);
        }
        classes.iter().map(|class| members_of(class, &by_name)).collect()
    };
    let none = Members::default();
    for function in functions {
        // One that is written in place in a method runs on its instance.
        let holds = |class: &Class| is_handed_on_name(&function.name) && function.line >= class.line && function.end_line <= class.end_line;
        let class = classes.iter().zip(&members).filter(|(class, _)| holds(class)).min_by_key(|(class, _)| class.end_line - class.line);
        file.restore(function, class.map_or(&none, |(_, members)| members));
    }
    for (class, members) in classes.iter_mut().zip(&members) {
        class.methods.iter_mut().for_each(|method| file.restore(method, members));
    }
}

/// What the file says of names.
struct InFile<'f, 't> {
    classes: Names<'t>,
    imported: Names<'t>,
    /// The names of imports that a call of the name alone is one of.
    functions: Names<'t>,
    factory_heads: &'f Names<'t>,
}

impl<'t> InFile<'_, 't> {
    fn restore(&self, function: &mut Function<'t>, members: &Members<'t>) {
        if function.calls.held().next().is_none() {
            return;
        }
        let is_known = |local: &&Local| {
            let is_made = local.from.as_ref().is_some_and(|from| !from.is_empty()) && !local.destructured || local.alias_of.is_some();
            is_typed(Some(&local.of), local.qualifier.as_ref()) || local.of.is_empty() && is_made
        };
        let params = function.params.iter().filter(|param| is_typed(param.of.as_deref(), param.qualifier.as_ref())).map(|param| &param.name);
        let typed: Names = params.chain(function.local_types.iter().filter(is_known).map(|local| &local.name)).cloned().collect();
        let in_scope = |name: &str| typed.contains(name) || members.fields.contains(name);
        let params: Names = function.params.iter().map(|param| param.name.clone()).collect();
        function.calls.restore(|call| {
            if call.receiver_untyped {
                return call.receiver_type.is_some() || call.receiver_from.is_some();
            }
            let parts: Vec<&str> = call.name.split('.').collect();
            match parts[..] {
                [name] => self.functions.contains(name) && !params.contains(name),
                [head, method] => {
                    self.factory_heads.contains(head) && !params.contains(head)
                        || is_receiver_known(&parts, in_scope, false)
                        || SELF_HEADS.contains(&head) && members.methods.contains(method)
                        || !in_scope(head) && self.names_class(head)
                }
                _ => is_receiver_known(&parts, in_scope, false),
            }
        });
    }

    /// Whether a name is the one of a class that the file can name.
    fn names_class(&self, head: &str) -> bool {
        is_type_shaped(head) && is_receiver_type(head) && (self.classes.contains(head) || self.imported.contains(head))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_type_of_the_language_is_none_of_the_project() {
        for (raw, expected) in [("Club", true), ("Club | null", true), ("string", false), ("Map<string, Club>", false), ("any", false)] {
            assert_eq!(is_receiver_type(raw), expected, "{raw}");
        }
    }
}
