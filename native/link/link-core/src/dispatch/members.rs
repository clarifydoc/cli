use crate::calls::FitDef;
use crate::classes::ancestors::{MemberWalk, Seen};
use crate::{Cx, Fit, MemberSide, Res, TypeRef};
use link_api::Text;
use link_shared::dispatch::{Declared, Members};
use link_shared::written::{after_last, before_last};
use model::{FileId, FunctionInfo};

/// The member lookup of the linker, with its tables. A resolver asks it when no call is being linked, so no guard of a call
/// is open.
pub(super) struct LinkerMembers<'r, 'm>(pub Cx<'r, 'm>);

impl<'m> Members<'m> for LinkerMembers<'_, 'm> {
    // port: src/core/symbol-linker.ts#memberLookupOf@d49f9e63be87
    fn declared(&self, class: Text, class_file: FileId, name: Text) -> Res<Vec<Declared<'m>>> {
        let LinkerMembers(cx) = *self;
        let walk = MemberWalk { through_implements: true, ..MemberWalk::of(name, None, MemberSide::Instance, false) };
        let Some(hit) = cx.method_along_ancestors(TypeRef { file: class_file, name: class }, walk, &mut Seen::default())? else {
            return Ok(Vec::new());
        };
        let (texts, model, symbol) = (&cx.run.texts, cx.run.model(), cx.run.texts.get(hit.symbol));
        let (owner, member) = (texts.find(before_last(symbol, ".")), after_last(symbol, "."));
        let Some(class) = owner.and_then(|owner| cx.class_info(TypeRef { file: hit.file, name: owner })) else {
            return Ok(Vec::new());
        };
        let overloads = class.methods.of(model).iter().filter(|method| cx.run.text(method.name) == member);
        Ok(overloads.map(|method| Declared { file: hit.file, class, method }).collect())
    }

    // port: src/core/member-lookup.ts#fittingByCount@dc4c26c05dda
    fn fitting(&self, group: &[&'m FunctionInfo], arguments: u32) -> Vec<usize> {
        let LinkerMembers(cx) = *self;
        let definition = |function: &&'m FunctionInfo| FitDef {
            line: function.line,
            params: function.params.of(cx.run.model()).iter().collect(),
            variadic: false,
            min: None,
            max: None,
        };
        let group: Vec<_> = group.iter().map(definition).collect();
        let fitting = cx.overloads_fitting(&group, &Fit { count: Some(arguments), ..Fit::default() }, &[]);
        if fitting.is_empty() {
            (0..group.len()).collect()
        } else {
            fitting
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given, BY_PATH, PATH_HOOKS};
    use link_shared::dispatch::Declared;

    #[test]
    fn a_member_is_that_of_the_class_or_of_the_nearest_above_it() {
        let method = |line: u32, params: &str| format!(r#"{{"name":"play","line":{line},"params":[{params}]}}"#);
        let (one, two) = (r#"{"name":"match"}"#, r#"{"name":"match"},{"name":"kit"}"#);
        let base = format!(r#"{{"name":"Team","line":1,"methods":[{},{}]}}"#, method(2, one), method(5, two));
        let classes = format!(r#""classes":[{base},{{"name":"Club","line":9,"extends":"Team","methods":[{{"name":"rest","line":10}}]}}]"#);
        with_run(Given { language: "typescript", hooks: &PATH_HOOKS, files: &[("club.ts", &classes)], ..Given::default() }, |cx| {
            let (members, keep) = (LinkerMembers(cx), |text: &str| cx.run.texts.keep(text));
            let file = cx.run.file("club.ts").unwrap();
            let lines =
                |class: &str, name: &str| members.declared(keep(class), file, keep(name)).unwrap().iter().map(|own| own.method.line).collect::<Vec<_>>();
            assert_eq!([lines("Club", "play"), lines("Club", "rest"), lines("Club", "win"), lines("Garage", "play")], [vec![2, 5], vec![10], vec![], vec![]]);

            let play = members.declared(keep("Club"), file, keep("play")).unwrap();
            assert_eq!(play.iter().map(|own: &Declared| cx.run.text(own.class.name)).collect::<Vec<_>>(), ["Team"; 2]);
            let group: Vec<_> = play.iter().map(|own| own.method).collect();
            assert_eq!([1, 2, 7].map(|count| members.fitting(&group, count)), [vec![0], vec![1], vec![0, 1]], "all of them where none fits");
        });
    }

    #[test]
    fn a_member_comes_from_an_imported_base_and_from_every_interface() {
        let class = |name: &str, more: &str, methods: &[(&str, u32)]| {
            let methods: Vec<_> = methods.iter().map(|(name, line)| format!(r#"{{"name":"{name}","line":{line}}}"#)).collect();
            format!(r#"{{"name":"{name}","line":1{more},"methods":[{}]}}"#, methods.join(","))
        };
        let holds = |classes: &[String]| format!(r#""classes":[{}]"#, classes.join(","));
        let import = |path: &str, names: &str| format!(r#"{{"source":"{path}","line":1,"specifiers":[{names}]}}"#);
        let team = holds(&[class("Team", "", &[("play", 2), ("rest", 4), ("play", 5)])]);
        let rules = holds(&[class("Paid", "", &[("pay", 2)]), class("Fair", r#","extends":"Paid""#, &[("whistle", 5)])]);
        let imports = [import("b/team.ts", r#""Team""#), import("rules.ts", r#""Paid","Fair""#)].join(",");
        let classes = holds(&[
            class("Club", r#","extends":"Team","implements":["Seen","Fair"]"#, &[("win", 2)]),
            class("Reserve", r#","extends":"Club""#, &[("play", 5)]),
            class("Seen", "", &[("watch", 8)]),
            class("Odd", r#","extends":"Even""#, &[]),
            class("Even", r#","extends":"Odd""#, &[("turn", 13)]),
            class("Lone", r#","extends":"Missing","implements":["Paid"]"#, &[]),
        ]);
        let (decoy, club) = (holds(&[class("Team", "", &[("play", 9)])]), format!(r#""imports":[{imports}],{classes}"#));
        let files = [("a/team.ts", decoy.as_str()), ("b/team.ts", &team), ("rules.ts", &rules), ("club.ts", &club)];
        with_run(Given::of(&PATH_HOOKS, BY_PATH, &files), |cx| {
            let found = |class: &str, name: &str| {
                let own = LinkerMembers(cx).declared(cx.run.texts.keep(class), cx.run.file("club.ts").unwrap(), cx.run.texts.keep(name)).unwrap();
                own.iter().map(|own| format!("{} {}:{}", cx.run.path(own.file), cx.run.text(own.class.name), own.method.line)).collect::<Vec<_>>().join(", ")
            };
            assert_eq!(found("Club", "play"), "b/team.ts Team:2, b/team.ts Team:5", "every overload, of the imported class");
            assert_eq!(["watch", "whistle", "pay"].map(|name| found("Club", name)), ["club.ts Seen:8", "rules.ts Fair:5", "rules.ts Paid:2"]);
            assert_eq!(["play", "rest", "pay"].map(|name| found("Reserve", name)), ["club.ts Reserve:5", "b/team.ts Team:4", "rules.ts Paid:2"]);
            assert_eq!([found("Odd", "turn"), found("Odd", "lose")], ["club.ts Even:13", ""], "two classes that extend each other");
            assert_eq!([found("Lone", "pay"), found("Lone", "lose")], ["rules.ts Paid:2", ""], "a base that no file declares");
        });
    }
}
