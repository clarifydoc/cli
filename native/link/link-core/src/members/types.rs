//! `memberTypes`: for each class its members and the class each of them is typed with.

use crate::tables::{MemberTypes, OwnNested, Points};
use crate::{Cx, Res};
use link_api::Text;
use model::{ClassInfo, Id, ImportInfo, List};

/// What `buildMemberTypes` makes: the points of the run, who holds them, and the members whose type is a class of their own
/// object, which `typeOwnNestedMembers` finds once every base is known.
#[derive(Default)]
pub struct Members {
    pub points: Points,
    pub types: MemberTypes,
    pub own_nested: Vec<OwnNested>,
}

/// `buildMemberTypes`. It looks classes up in an index of its own (`classToFiles`, `declAt`) and not in the tables, which are
/// made later: see [`ClassIndex`](crate::context::ClassIndex).
pub(crate) fn member_types(_cx: Cx) -> Res<Members> {
    outside!(10417)
}

/// The line of the innermost of the classes whose lines hold this one, 0 for none (`enclosingClassLine`).
#[expect(dead_code, reason = "asked by the builders that are not ported")]
pub(crate) fn enclosing_class_line(_cx: Cx, _classes: List<ClassInfo>, _class: Id<ClassInfo>) -> Res<u32> {
    outside!(6617)
}

#[cfg_attr(not(test), expect(dead_code, reason = "asked by the builders that are not ported"))]
impl Cx<'_, '_> {
    /// Whether the import binds `local` in an attempt that may fail, so that another import of the name is only its fallback.
    // port: src/core/symbol-linker.ts#guardsName@925b2b70d7f0
    pub(crate) fn guards_name(self, import: &ImportInfo, local: Text) -> bool {
        let model = self.run.model();
        let guarded = import.load_safe(model).is_some() && import.scope(model).is_none() && !import.is_type;
        guarded && self.run.specifiers(import).has(local) && self.own_value(import.aliases(model), local).is_none()
    }
}

#[cfg(test)]
mod tests {

    use crate::tests::{with_run, Given};

    #[test]
    fn an_import_in_an_attempt_guards_the_name_it_lists() {
        let imports = r#""imports":[{"source":"kit","specifiers":["Boot"],"loadSafe":true},{"source":"spare","specifiers":["Boot"]},
            {"source":"kit","specifiers":["Boot"],"loadSafe":true,"isType":true},{"source":"spare","specifiers":["Boot"],"loadSafe":true,"aliases":{"Boot":"Kit"}}]"#;
        with_run(Given { files: &[("club.go", imports)], ..Given::default() }, |cx| {
            let guards = |name: &str| -> Vec<bool> {
                let imports = cx.run.files()[0].imports.of(cx.run.model());
                imports.iter().map(|import| cx.guards_name(import, cx.name(name))).collect()
            };
            assert_eq!(guards("Boot"), [true, false, false, false]);
            assert_eq!(guards("Kit"), [false; 4]);
        });
    }
}
