//! Where the resolvers of the stores stop, as the TypeScript throws there.

use link_api::{no_plugin_facts, Res, Run, RunFacts, Stop, Text};
use link_javascript::dispatch::stores::{vuex_action, vuex_state_watch};
use link_shared::dispatch::{Declared, DispatchCx, DispatchLink, Members, SeenFiles};
use model::{FileId, FunctionInfo, Language, Model};
use std::rc::Rc;

const SCRIPTS: &[Language] = &[Language::Typescript, Language::Javascript];

struct NoLinker;

impl<'m> Members<'m> for NoLinker {
    fn declared(&self, _: Text, _: FileId, _: Text) -> Res<Vec<Declared<'m>>> {
        Ok(Vec::new())
    }

    fn fitting(&self, _: &[&'m FunctionInfo], _: u32) -> Vec<usize> {
        Vec::new()
    }
}

type Resolver = fn(&DispatchCx) -> Res<Vec<DispatchLink>>;

/// What the resolver says to files with these fields.
fn asked(resolver: Resolver, files: &[(&str, &str)]) -> Result<usize, Stop> {
    let mut model = Model::default();
    let table = no_plugin_facts(&mut model);
    model.list_files(files.iter().map(|(path, _)| *path));
    let file = |(path, fields): &(&str, &str)| format!(r#"{{"filePath":"{path}","language":"javascript",{fields}}}"#);
    let files: Vec<_> = files.iter().map(|held| model::read(&mut model, &file(held)).unwrap()).collect();
    let run = Run::new(RunFacts::over(&model, &files, &table), &[]);
    let seen = Rc::new(SeenFiles::new(&run, SCRIPTS));
    let cx = DispatchCx { run: &run, seen, members: Rc::new(NoLinker), dropped_routes: Rc::default() };
    resolver(&cx).map(|links| links.len())
}

/// A page that says a mutation of a module whose value is `values`, and the name under which its file exports it.
fn module(exported: &str, values: &str, functions: &str) -> Result<usize, Stop> {
    let store =
        format!(r#""imports":[{{"source":"./club.js","specifiers":["{exported}"],"line":1}}],"storeModules":[{{"name":"club","ref":"{exported}","line":2}}]"#);
    let club = format!(r#""functions":[],"storeShapes":{{"values":{values},"functions":{functions}}}"#);
    let page = r#""functions":[{"name":"save","line":1,"endLine":9,"calls":[{"name":"store.dispatch","kind":"internal","line":3,"key":"club/load"}]}]"#;
    asked(vuex_action::resolve, &[("store.js", &store), ("club.js", &club), ("page.js", page)])
}

#[test]
fn a_module_with_the_name_of_a_method_of_every_object() {
    let stop = Err(Stop::Outside(("extractors/plugins/javascript/vuex", 509)));
    assert_eq!(module("club", "{}", "{}"), Ok(0));
    assert_eq!(module("toString", "{}", "{}"), stop);
    assert_eq!(module("toString", r#"{"toString":{"object":[]}}"#, "{}"), Ok(0), "a value of its own");
    assert_eq!(module("club", r#"{"club":{"ref":"valueOf"}}"#, "{}"), stop);
    assert_eq!(module("__proto__", "{}", "{}"), Ok(0), "an object of nothing");
    assert_eq!(module("club", r#"{"club":{"ref":"__proto__"}}"#, "{}"), Ok(0));
}

#[test]
fn a_value_that_is_made_of_itself() {
    let returning = |home: &str| {
        format!(
            r#"{{"create":{{"params":[],"locals":{{"kit":{{"object":[{{"key":"home","value":{home}}}]}}}},"returns":[{{"member":{{"ref":"kit"}},"key":"home"}}]}}}}"#
        )
    };
    let created = r#"{"club":{"call":{"ref":"create"},"args":[]}}"#;
    assert_eq!(
        module("club", created, &returning(r#"{"member":{"ref":"kit"},"key":"home"}"#)),
        Err(Stop::Outside(("extractors/plugins/javascript/vuex-factories", 378)))
    );
    assert_eq!(module("club", created, &returning(r#"{"ref":"kit"}"#)), Ok(0), "it is worked out only where it is asked for");
}

/// The mutations that a module makes elsewhere are read from its value too.
#[test]
fn a_watched_module_with_the_name_of_a_method_of_every_object() {
    let watched = |exported: &str| {
        let store = format!(
            r#""functions":[],"imports":[{{"source":"./club.js","specifiers":["{exported}"],"line":1}}],"storeModules":[{{"name":"club","ref":"{exported}","line":2}}]"#
        );
        let club = r#""functions":[],"imports":[{"source":"./add.js","specifiers":["add"],"line":1}],"storeShapes":{"values":{}}"#;
        let add = r#""functions":[],"storeWatch":{"stateWrites":[{"path":"open","function":"add","line":4,"spelling":""}]}"#;
        let page = r#""functions":[{"name":"see","line":1,"endLine":9,"calls":[]}],
            "storeWatch":{"watchers":[{"reads":[{"factory":"$vuex","path":"club.open"}],"function":"see","line":3}]}"#;
        asked(vuex_state_watch::resolve, &[("store.js", &store), ("club.js", club), ("add.js", add), ("page.js", page)])
    };
    assert_eq!(watched("club"), Ok(0));
    assert_eq!(watched("toString"), Err(Stop::Outside(("extractors/plugins/javascript/vuex", 285))));
}

/// Every module that a mutation may belong to is asked, also after one has given the link.
#[test]
fn a_module_that_is_asked_after_the_link_is_found() {
    let watched = |exported: &str| {
        let store = format!(
            r#""functions":[],"imports":[{{"source":"./club.js","specifiers":["club"],"line":1}},{{"source":"./garage.js","specifiers":["{exported}"],"line":2}}],
            "storeModules":[{{"name":"club","ref":"club","line":3}},{{"name":"garage","ref":"{exported}","line":4}}]"#
        );
        let shared = r#""functions":[],"imports":[{"source":"./add.js","specifiers":["add"],"line":1}],"storeShapes":{"values":{}"#;
        let club = format!(r#"{shared},"spreads":{{"mutations":["add"]}}}}"#);
        let garage = format!("{shared}}}");
        let add = r#""functions":[],"storeWatch":{"stateWrites":[{"path":"open","function":"add.open","line":4,"spelling":""}]}"#;
        let page = r#""functions":[{"name":"see","line":1,"endLine":9,"calls":[]}],
            "storeWatch":{"watchers":[{"reads":[{"factory":"$vuex","path":"club.open"}],"function":"see","line":3}]}"#;
        asked(vuex_state_watch::resolve, &[("store.js", &store), ("club.js", &club), ("garage.js", &garage), ("add.js", add), ("page.js", page)])
    };
    assert_eq!(watched("garage"), Ok(1));
    assert_eq!(watched("toString"), Err(Stop::Outside(("extractors/plugins/javascript/vuex", 285))));
}
