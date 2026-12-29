//! MyBatis runs the statement of an XML mapper for a method of an interface: `<mapper namespace="com.league.ClubMapper">` says
//! which interface, and `<select id="findClub">` which method. The link goes from the method to the statement, so that a call
//! of the method leads on to the table. Both ends are written, so nothing of it is guessed.

use js_regex::js_regex;
use link_api::{NumberMap, Res, Run, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::written::after_last;
use link_shared::{cut, only};
use model::{ClassInfo, ClassInfoKind, Confidence, FileAnalysis, FileId, FunctionInfo, Language, SymbolLinkRelation};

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
    let mut interfaces: NumberMap<Text, Vec<(FileId, &ClassInfo)>> = NumberMap::default();
    for file in cx.files().filter(|file| matches!(file.language, Language::Java | Language::Kotlin)) {
        for class in file.classes.of(model).iter().filter(|class| class.kind == Some(ClassInfoKind::Interface)) {
            interfaces.entry(run.class_name(class)).or_default().push((file.file_path, class));
        }
    }
    let mut links = Vec::new();
    for file in mappers {
        for statement in file.functions.of(model) {
            let Some(namespace) = markers(run, statement).find_map(|marker| js_regex!(r#"namespace = "([^"]+)""#).first_group(marker)) else { continue };
            let named = run.texts.find(after_last(namespace, ".")).and_then(|name| interfaces.get(&name)).map_or(&[][..], |named| named);
            let Some((interface_file, interface)) = interface_of(run, namespace, named) else { continue };
            let Some(method) = interface.methods.of(model).iter().find(|method| method.name == statement.name) else { continue };
            let source = Spot { file: interface_file, symbol: run.texts.member(run.class_name(interface), method.name), line: method.line };
            let target = Spot { file: file.file_path, symbol: statement.name.into(), line: statement.line };
            let link = DispatchLink::between(source, method.name.into(), target, Confidence::Extracted);
            links.push(DispatchLink { by_text: true, relation: Some(SymbolLinkRelation::Dispatch), ..link });
        }
    }
    Ok(links)
}

fn markers<'r, 'm>(run: &'r Run<'m>, statement: &FunctionInfo) -> impl Iterator<Item = &'m str> + use<'r, 'm> {
    let markers = statement.markers(run.model()).unwrap_or_default().of(run.model());
    markers.iter().map(|marker| run.text(*marker))
}

/// The one interface at the path that the full name says, and where none is there, the only one of that name.
fn interface_of<'m>(run: &Run, namespace: &str, named: &[(FileId, &'m ClassInfo)]) -> Option<(FileId, &'m ClassInfo)> {
    let (path, ending) = (namespace.replace('.', "/"), js_regex!(r"\.(java|kt)$"));
    let is_stated = |(file, _): &&(FileId, &ClassInfo)| ending.test(run.path(*file)) && cut(run.path(*file), ending).ends_with(&path);
    let mut stated = named.iter().filter(is_stated).peekable();
    match stated.peek() {
        Some(_) => only(stated).copied(),
        None => only(named.iter()).copied(),
    }
}
