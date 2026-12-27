//! Classes that stand in others, and their members that another file defines outside of both bodies.

use crate::classes::Hit;
use crate::languages::{imports_share_scope, types_span_files};
use crate::name_set::NameSet;
use crate::{Cx, Res, TypeRef};
use link_api::Text;
use model::{ClassInfo, ClassInfoKind, FileId, Language};

impl<'r, 'm> Cx<'r, 'm> {
    /// The last names of the classes that the project nests in others.
    // port: src/core/symbol-linker.ts#nestedTypeLeaves@c789e15bd3cc
    pub(crate) fn nested_type_leaves(self) -> Res<&'r NameSet> {
        let texts = &self.run.texts;
        Ok(self.caches.rules.classes.nested_type_leaves.get_or_init(|| {
            let nested = self.tables.class_files.0.rows().iter().filter_map(|(name, _)| texts.get(*name).rsplit_once("::"));
            nested.map(|(_, leaf)| texts.keep(leaf)).collect()
        }))
    }

    /// Whether a member of a class of the language can stand outside of its body in another file, which includes the one with
    /// the class.
    fn defines_members_outside(self, language: Language) -> bool {
        types_span_files(self.run, language) && imports_share_scope(self.run, language)
    }

    /// A member that is defined outside of the body of its class and whose qualifier was read as a namespace
    /// (`void garage::park(int) {…}`).
    // port: src/core/symbol-linker.ts#outOfLineNamespaceMember@790caf122ae9
    pub(crate) fn out_of_line_namespace_member(self, class: TypeRef, _method: Text) -> Res<Option<Hit>> {
        let language = self.run.language_of(class.file);
        if !self.defines_members_outside(language) || !self.has_function_namespaces(language) {
            return Ok(None);
        }
        let declared = self.class_info(class).filter(|declared| declared.extension.is_none() && declared.kind != Some(ClassInfoKind::Enum));
        never!(declared.is_some() && !self.run.texts.get(class.name).contains("::"), 27650);
        Ok(None)
    }

    /// A member of a class nested in another (`match_engine::Whistle`) that is defined outside of both bodies. The outer class
    /// in the qualifier was read as a namespace, so the definition is on a part of a class `Whistle` in the namespace
    /// `league::match_engine`. It is this class's where one such part alone, in a file that includes the one with the class,
    /// defines it.
    // port: src/core/symbol-linker.ts#nestedOutOfLineMember@03827fb30e40
    pub(crate) fn nested_out_of_line_member(self, class: TypeRef, method: Text) -> Res<Option<Hit>> {
        let (run, texts) = (self.run, &self.run.texts);
        let Some((outer, leaf)) = texts.get(class.name).rsplit_once("::").filter(|(outer, _)| !outer.is_empty()) else { return Ok(None) };
        if !self.defines_members_outside(run.language_of(class.file)) {
            return Ok(None);
        }
        let Some(declared) = self.class_info(class).filter(|declared| declared.extension.is_none()) else { return Ok(None) };
        let Some(name) = texts.find(leaf) else { return Ok(None) };
        let namespace = |of: &ClassInfo| run.class_namespace(of).and_then(Text::said).map(|name| texts.get(name));
        let around = namespace(declared).map_or_else(|| outer.to_string(), |namespace| format!("{namespace}::{outer}"));
        let mut parts: Vec<FileId> = Vec::new();
        for file in self.tables.class_files.of(name).iter().copied().filter(|file| *file != class.file) {
            let part = self.class_info(TypeRef { name, file }).filter(|part| part.extension.is_some() && namespace(part) == Some(&*around));
            if part.is_some() && self.include_closure(file)?.get(class.file).is_some() {
                parts.push(file);
            }
        }
        let [file] = parts[..] else { return Ok(None) };
        let member = texts.keep(&format!("{leaf}.{}", texts.get(method)));
        Ok(self.symbol_in(file, member)?.map(|def| Hit { file, symbol: def.name, line: def.line }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, classes, fields, function, importing, stop, with_run, Given, BY_PATH, PATH_HOOKS};

    fn asked<T>(more: &str, files: &[(&str, &str)], test: impl FnOnce(Cx) -> T) -> T {
        let stated = fields(&[BY_PATH, more]);
        with_run(Given { language: "cpp", hooks: &PATH_HOOKS, stated: &stated, files, ..Given::default() }, test)
    }

    const OUTSIDE: &str = r#""typesSpanFiles":true,"importsShareScope":true"#;

    fn type_ref(cx: Cx, name: &str, file: &str) -> TypeRef {
        TypeRef { name: cx.name(name), file: cx.file_of(file) }
    }

    #[test]
    fn a_nested_class_is_known_by_its_last_name() {
        let held = classes(&[class("Club", [1, 9], &[], ""), class("Club::Kit::Badge", [2, 3], &[], "")]);
        asked("", &[("club.h", &held)], |cx| {
            let leaves = cx.nested_type_leaves().unwrap();
            assert_eq!(["Badge", "Club", "Kit"].map(|name| leaves.contains(cx.name(name))), [true, false, false]);
        });
    }

    #[test]
    fn a_member_outside_of_both_bodies_is_that_of_the_nested_class() {
        let header = classes(&[class("Engine::Whistle", [2, 5], &[], r#""namespace":"league""#), class("Engine::Bell", [6, 7], &[], "")]);
        let part = |namespace: &str| {
            let blow = [function("blow", [4, 6], "")];
            fields(&[&importing(&["engine.h"]), &classes(&[class("Whistle", [4, 6], &blow, &format!(r#""namespace":"{namespace}","extension":true"#))])])
        };
        let ask = |more: &str, sources: &[(&str, &str)], class: &str, method: &str| {
            let files: Vec<(&str, &str)> = [("engine.h", &*header)].into_iter().chain(sources.iter().copied()).collect();
            asked(more, &files, |cx| {
                let found = cx.nested_out_of_line_member(type_ref(cx, class, "engine.h"), cx.name(method)).unwrap();
                found.map(|hit| (cx.run.path(hit.file).to_string(), cx.run.texts.get(hit.symbol).to_string(), hit.line))
            })
        };
        let (own, other) = (part("league::Engine"), part("Engine"));
        let blow = Some(("engine.cc".to_string(), "Whistle.blow".to_string(), 4));
        assert_eq!(ask(OUTSIDE, &[("engine.cc", &own)], "Engine::Whistle", "blow"), blow);
        assert_eq!(ask(OUTSIDE, &[("bell.cc", &other), ("engine.cc", &own)], "Engine::Whistle", "blow"), blow);
        assert_eq!(ask(OUTSIDE, &[("engine.cc", &own)], "Engine::Whistle", "ring"), None);
        assert_eq!(ask(OUTSIDE, &[("engine.cc", &own)], "Engine::Bell", "blow"), None, "no part has its name");
        assert_eq!(ask(OUTSIDE, &[("engine.cc", &own)], "Whistle", "blow"), None, "it is nested in no class");
        assert_eq!(ask(OUTSIDE, &[("engine.cc", &own), ("twin.cc", &own)], "Engine::Whistle", "blow"), None, "two parts define it");
        assert_eq!(ask(OUTSIDE, &[("engine.cc", &own.replace("engine.h", "bell.h"))], "Engine::Whistle", "blow"), None, "the part does not include the class");
        assert_eq!(ask(r#""typesSpanFiles":true"#, &[("engine.cc", &own)], "Engine::Whistle", "blow"), None);
    }

    #[test]
    fn a_member_behind_a_namespace_is_looked_for_where_functions_have_namespaces() {
        let held = classes(&[
            class("Garage", [1, 9], &[], ""),
            class("Garage::Lift", [2, 3], &[], ""),
            class("Color", [10, 11], &[], r#""kind":"enum""#),
            class("Gate", [12, 13], &[], r#""extension":true"#),
        ]);
        let source = crate::tests::list("functions", &[function("park", [3, 5], r#""namespace":"garage""#)]);
        let ask = |more: &str, source: &str| {
            asked(more, &[("garage.h", &held), ("garage.cc", source)], |cx| {
                ["Garage", "Garage::Lift", "Color", "Gate", "Tram"].map(|name| cx.out_of_line_namespace_member(type_ref(cx, name, "garage.h"), cx.name("park")))
            })
        };
        assert_eq!(ask(OUTSIDE, &source), [stop(27650), Ok(None), Ok(None), Ok(None), Ok(None)]);
        assert_eq!(ask(OUTSIDE, "")[0], Ok(None));
        assert_eq!(ask("", &source)[0], Ok(None));
    }
}
