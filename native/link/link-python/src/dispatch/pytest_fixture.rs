//! What a test calls on a fixture. pytest hands the parameters of a test to it by their names: `def test_save(club): club.save()`
//! calls `Club.save` where the fixture `club` returns a `Club`. Nothing in the file of the test says so.

use crate::fixtures::is_fixture;
use crate::imports::is_name;
use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, Res, Run, Text};
use link_shared::ancestor_dirs;
use link_shared::dispatch::{functions_of, symbol_of, DispatchCx, DispatchLink, Spot};
use link_shared::written::{after_last, without_spaces};
use model::{said, Confidence, FileAnalysis, FileId, FunctionInfo};

type Fixtures<'m> = NumberMap<FileId, NumberMap<Text, &'m FunctionInfo>>;
/// The files that declare a class, one of them twice for two classes of the name.
type ClassFiles<'m> = NumberMap<Text, Vec<&'m FileAnalysis>>;

/// The links of `pytest-fixture`.
// port: src/extractors/plugins/python/pytest-fixtures.ts#PytestFixtureResolver.resolve@876b2b9b5dee
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let model = run.model();
    let mut links = Vec::new();
    let mut fixtures = Fixtures::default();
    for file in cx.files() {
        for function in file.functions.of(model) {
            let Some(decorator) = function.decorators.of(model).iter().map(|decorator| run.text(*decorator)).find(|decorator| is_fixture(decorator)) else {
                continue;
            };
            let stated = js_regex!(r#"\bname\s*=\s*["']([^"']+)["']"#).first_group(decorator);
            let name = stated.map_or(function.name.into(), |name| run.texts.keep(name));
            fixtures.entry(file.file_path).or_default().insert(name, function);
        }
    }
    if fixtures.is_empty() {
        return Ok(links);
    }
    let mut class_files = ClassFiles::default();
    for file in cx.files() {
        for class in file.classes.of(model) {
            class_files.entry(run.class_name(class)).or_default().push(file);
        }
    }
    for file in cx.files() {
        for (class, test) in functions_of(run, file) {
            let is_in_test_class = class.is_none_or(|class| run.texts.get(run.class_name(class)).starts_with("Test"));
            if !is_in_test_class || !run.text(test.name).starts_with("test") {
                continue;
            }
            for param in test.params.of(model) {
                let name = run.text(param.name);
                if said(param.r#type).is_some() || name == "self" {
                    continue;
                }
                let fixture = fixture_for(run, &fixtures, file.file_path, param.name.into());
                let Some(held) = fixture.and_then(|fixture| said(fixture.return_type)).and_then(|written| yielded_type(run, run.text(written))) else {
                    continue;
                };
                for call in test.calls.of(model) {
                    let member = run.text(call.name).split_once('.').filter(|(head, member)| *head == name && !member.is_empty() && !member.contains('.'));
                    let Some(target) = member.and_then(|(_, member)| method_of(run, &class_files, held, member)) else { continue };
                    let source = Spot { file: file.file_path, symbol: symbol_of(run, class, test), line: call.line };
                    links.push(DispatchLink::between(source, call.name.into(), target, Confidence::Inferred));
                }
            }
        }
    }
    Ok(links)
}

/// The fixture of a name that a test sees: the one of its own file, else that of the nearest `conftest.py` above it. Above a test at
/// the root it asks first in a folder of its name without the last letter, `test_club.p/`: `slice(0, -1)`, where no slash is found.
fn fixture_for<'m>(run: &Run<'m>, fixtures: &Fixtures<'m>, test: FileId, name: Text) -> Option<&'m FunctionInfo> {
    let of_file = |file| fixtures.get(&file)?.get(&name).copied();
    let of_dir = |dir: &str| of_file(run.file(&if dir.is_empty() { "conftest.py".to_string() } else { format!("{dir}/conftest.py") })?);
    let path = run.path(test);
    let cut = path.char_indices().next_back().filter(|_| !path.contains('/')).map(|(last, _)| &path[..last]);
    of_file(test).or_else(|| cut.into_iter().chain(ancestor_dirs(path)).find_map(of_dir))
}

/// The class that a fixture of a return type hands to a test: `Club` for `Club`, `models.Club` and `Iterator[Club]`.
// port: src/extractors/plugins/python/pytest-fixtures.ts#yieldedType@3ee517c8f3cd
fn yielded_type(run: &Run, written: &str) -> Option<Text> {
    let written = without_spaces(written);
    let yielded = js_regex!(r"^(?:typing\.|collections\.abc\.)?(?:Iterator|Generator|AsyncIterator|AsyncGenerator|Iterable)\[([^,\]]+)").first_group(&*written);
    let inner = yielded.unwrap_or(&written);
    let inner = inner.strip_prefix(['"', '\'']).unwrap_or(inner);
    let name = after_last(inner.strip_suffix(['"', '\'']).unwrap_or(inner), ".");
    if is_name(name) {
        run.texts.find(name)
    } else {
        None
    }
}

/// A member of the one class of a name, or of the nearest class above it that has it. A class is above another where it is its
/// first base and the only one of its name.
// port: src/extractors/plugins/python/pytest-fixtures.ts#methodOf@dd8a8c0d9366
fn method_of(run: &Run, class_files: &ClassFiles, class: Text, member: &str) -> Option<Spot> {
    let model = run.model();
    let member = run.texts.find(member)?;
    let mut seen = NumberSet::default();
    let mut next = class.said();
    for _ in 0..6 {
        let name = next.filter(|name| seen.insert(*name))?;
        let [file] = class_files.get(&name)?.as_slice() else { return None };
        let class = file.classes.of(model).iter().find(|class| run.class_name(class) == name)?;
        if let Some(method) = class.methods.of(model).iter().find(|method| method.name == member) {
            return Some(Spot { file: file.file_path, symbol: run.texts.member(name, method.name), line: method.line });
        }
        let base = js_regex!(r"\[.*$").replace(after_last(run.text(class.extends?), "."), "");
        next = run.texts.find(&base).and_then(Text::said);
    }
    None
}
