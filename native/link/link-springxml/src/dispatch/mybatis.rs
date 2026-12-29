//! MyBatis runs the statement of an XML mapper for a method of an interface: `<mapper namespace="com.league.ClubMapper">` says
//! which interface, and `<select id="findClub">` which method. The link goes from the method to the statement, so that a call
//! of the method leads on to the table. Both ends are written, so nothing of it is guessed.

use js_regex::js_regex;
use link_api::{Res, Run};
use link_shared::dispatch::{ClassAt, Classes, DispatchCx, DispatchLink, Spot};
use link_shared::written::after_last;
use link_shared::{cut, only};
use model::{ClassInfoKind, Confidence, FileAnalysis, FunctionInfo, Language};

/// The links of `mybatis`.
// port: src/extractors/plugins/springxml/mybatis-dispatch.ts#MyBatisMapperResolver.resolve@e1b08536c903
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model) = (cx.run, cx.run.model());
    let is_mapper =
        |file: &&FileAnalysis| file.functions.of(model).iter().any(|statement| markers(run, statement).any(|marker| marker.contains("namespace = \"")));
    let mut mappers = cx.files_of(Language::Springxml).filter(is_mapper).peekable();
    if mappers.peek().is_none() {
        return Ok(Vec::new());
    }
    let interfaces = Classes::by(cx, |file, class| {
        let is_interface = matches!(file.language, Language::Java | Language::Kotlin) && class.kind == Some(ClassInfoKind::Interface);
        is_interface.then(|| run.class_name(class))
    });
    let mut links = Vec::new();
    for file in mappers {
        for statement in file.functions.of(model) {
            let Some(namespace) = markers(run, statement).find_map(|marker| js_regex!(r#"namespace = "([^"]+)""#).first_group(marker)) else { continue };
            let Some(at) = interface_of(run, namespace, interfaces.written(run, after_last(namespace, "."))) else { continue };
            let interface = at.class(run);
            let Some(method) = interface.methods.of(model).iter().find(|method| method.name == statement.name) else { continue };
            let source = Spot::of_method(run, at.file, Some(interface), method);
            let target = Spot::of(file.file_path, statement);
            links.push(DispatchLink::between(source, method.name.into(), target, Confidence::Extracted).by_text());
        }
    }
    Ok(links)
}

fn markers<'r, 'm>(run: &'r Run<'m>, statement: &FunctionInfo) -> impl Iterator<Item = &'m str> + use<'r, 'm> {
    let markers = statement.markers(run.model()).unwrap_or_default().of(run.model());
    markers.iter().map(|marker| run.text(*marker))
}

/// The one interface at the path that the full name says, and where none is there, the only one of that name.
fn interface_of(run: &Run, namespace: &str, named: &[ClassAt]) -> Option<ClassAt> {
    let (path, ending) = (namespace.replace('.', "/"), js_regex!(r"\.(java|kt)$"));
    let is_stated = |at: &&ClassAt| ending.test(run.path(at.file)) && cut(run.path(at.file), ending).ends_with(&path);
    let mut stated = named.iter().filter(is_stated).peekable();
    match stated.peek() {
        Some(_) => only(stated).copied(),
        None => only(named.iter()).copied(),
    }
}
