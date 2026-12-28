//! What the declaration of a class says of itself, without a table.

use crate::shape::begins_at;
use crate::tables::bare_supertype_name;
use link_api::{Run, Text};
use model::{said, ClassInfo, FileAnalysis, FunctionInfo, Num};

/// The names of a method that makes an instance of its class.
pub(crate) const CTOR_NAMES: [&str; 7] = ["constructor", "__init__", "__construct", "New", "new", "init", "initialize"];

/// Whether the method makes an instance of the class: by one of the shared names, or by the name of the class. A nested class
/// that bears its path (`Paddock::Iterator`) is made by its own name.
// port: src/core/typed-receivers.ts#isConstructor@7527513c5654
pub(crate) fn is_constructor(run: &Run, method: &FunctionInfo, class: &ClassInfo) -> bool {
    names_constructor(run.text(method.name), run.texts.get(run.class_name(class)))
}

/// The same by the two names alone.
pub(crate) fn names_constructor(name: &str, class: &str) -> bool {
    // Where there is no `::`, the cut of the TypeScript begins at -1 + 2.
    let own = class.rfind("::").map_or_else(|| class.char_indices().nth(1).map_or("", |(at, _)| &class[at..]), |at| &class[at + 2..]);
    CTOR_NAMES.contains(&name) || name == class || name == own
}

/// Whether the record only adds to a type that is declared elsewhere: a part of it, or a block of methods.
// port: src/core/symbol-linker.ts#isTypePart@062495a44416
pub(crate) fn is_type_part(run: &Run, class: &ClassInfo) -> bool {
    class.extension.is_some() || class.adds_methods(run.model()).is_some()
}

/// The supertypes that the class declares, as they are written. The facts list among its interfaces what an entity is related
/// to, which is none.
// port: src/core/typed-receivers.ts#declaredSupertypes@d3cc01fbd56d
pub(crate) fn declared_supertypes(run: &Run, class: &ClassInfo, file: &FileAnalysis) -> Vec<Text> {
    let (model, name) = (run.model(), run.class_name(class));
    let relations = file.entity_relations(model).unwrap_or_default().of(model);
    let of_class = relations.iter().filter(|relation| relation.from_entity == name && relation.from_line.is_none_or(|line| Num::get(line) == class.line));
    let related: Vec<&str> = of_class.map(|relation| run.text(relation.to_entity)).collect();
    let declared = class.implements.of(model).iter().filter(|written| !related.contains(&bare_supertype_name(run.text(**written))));
    said(class.extends).into_iter().chain(declared.copied()).map(Text::from).collect()
}

/// Whether the namespace of a part can be that of the class it adds to: the same one or one around it. A namespace that the
/// facts do not have excludes nothing.
// port: src/core/symbol-linker.ts#namespaceHolds@40865dff23fe
pub(crate) fn namespace_holds(run: &Run, part: &ClassInfo, class: &ClassInfo) -> bool {
    let [part, class] = [part, class].map(|of| namespace_text(run, Some(of)));
    may_hold(part, class)
}

/// The namespace of the class, empty where the facts say none.
pub(crate) fn namespace_text<'r>(run: &'r Run, class: Option<&ClassInfo>) -> &'r str {
    class.and_then(|class| run.class_namespace(class)).map_or("", |name| run.texts.get(name))
}

/// Whether the one namespace is the other or around it, where both are known.
pub(crate) fn may_hold(outer: &str, inner: &str) -> bool {
    outer.is_empty() || inner.is_empty() || begins_at(inner, outer, "::")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_facts, NO_FACTS};

    #[test]
    fn a_class_says_what_makes_it_and_what_it_descends_from() {
        let files = r#"[{"filePath":"kit.cc","language":"cpp","classes":[
            {"name":"Paddock::Iterator","line":1,"methods":[{"name":"Iterator"},{"name":"initialize"},{"name":"next"}]},
            {"name":"XKit","line":5,"methods":[{"name":"Kit"},{"name":"XKit"},{"name":"it"}]},
            {"name":"Club","line":9,"extends":"Base<T>","implements":["League.Owner","IRepo<Kit>","Coach"],"namespace":"cup::home","addsMethods":true},
            {"name":"Club","line":20,"implements":["Coach"],"namespace":"cup","extension":true},{"name":"Away","line":30,"namespace":"cu"}],
            "entityRelations":[{"fromEntity":"Club","toEntity":"Owner","cardinality":"many-to-one"},{"fromEntity":"Club","fromLine":20,"toEntity":"Coach","cardinality":"many-to-one"},{"fromEntity":"Kit","toEntity":"IRepo","cardinality":"many-to-one"}]}]"#;
        with_facts(files, NO_FACTS, |run| {
            let file = &run.files()[0];
            let [iterator, kit, club, part, away] = file.classes.of(run.model()) else { panic!("five classes") };
            let made_by = |class: &ClassInfo| class.methods.of(run.model()).iter().map(|method| is_constructor(run, method, class)).collect::<Vec<_>>();
            assert_eq!([made_by(iterator), made_by(kit)], [[true, true, false], [true, true, false]]);
            assert_eq!([iterator, club, part].map(|class| is_type_part(run, class)), [false, true, true]);
            let supertypes = |class| declared_supertypes(run, class, file).into_iter().map(|name| run.texts.get(name)).collect::<Vec<_>>();
            assert_eq!(supertypes(club), ["Base<T>", "IRepo<Kit>", "Coach"]);
            assert!(supertypes(part).is_empty());
            assert!(namespace_holds(run, part, club) && namespace_holds(run, part, part) && namespace_holds(run, kit, club));
            assert!(!namespace_holds(run, club, part) && !namespace_holds(run, away, part));
        });
    }
}
