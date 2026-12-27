//! Which file a name means: the answers of `crate::type_files`, each asked with what the memo of its name has as its key.

use super::lines::{at, files, json, list};
use super::Asked;
use crate::tables::TypeRef;
use crate::type_files::Classes;
use crate::{Cx, Res};
use link_api::Run;
use model::FileId;

pub(super) fn answer(cx: Cx, question: &str, asked: Asked) -> Option<Res<String>> {
    let run = cx.run;
    let name = |at: usize| run.texts.keep(asked.text(at));
    Some(match question {
        "bareNameVisible" => cx.bare_name_visible(asked.file(0), asked.file(1), name(2), Some(name(3))).map(|visible| visible.to_string()),
        "companionClasses" => cx.companion_classes(asked.file(0), name(1)).map(|found| classes(run, asked.file(0), &found)),
        "declaresAtFileLevel" => Ok(cx.declares_at_file_level(asked.file(0), name(1)).to_string()),
        "hiddenNamesakes" => cx.has_hidden_namesake(name(1), asked.file(0)).map(|hidden| hidden.to_string()),
        "ownerPathType" => {
            let project = asked.text_or_none(1).filter(|project| !project.is_empty()).map(|project| run.texts.keep(project));
            cx.owner_path_type(asked.text(2), asked.file(0), project, None).map(|owned| match owned {
                Some(TypeRef { name, file }) => format!("{} in {}", run.texts.get(name), run.path(file)),
                None => "null".to_string(),
            })
        }
        "passedOn" => {
            let separator = separator(cx, asked.file(0))?;
            cx.passed_on(asked.file(0), name(1), name(2), separator).map(|found| json(|line| files(run, line, &found)))
        }
        "pathReaches" => {
            let separator = separator(cx, asked.file(0))?;
            let segments: Vec<&str> = asked.text(1).split(separator).collect();
            let leaf = run.texts.keep(segments[segments.len() - 1]);
            cx.path_reaches(asked.file(0), &segments, leaf, separator).map(|found| json(|line| files(run, line, &found)))
        }
        "typeFile" => {
            let written = asked.text_or_none(3).map_or(name(0), |written| run.texts.keep(written));
            cx.type_file_for(name(0), asked.file(1), name(2), written).map(|file| match file {
                Some(file) => json(|line| line.text(run.path(file))),
                None => "null".to_string(),
            })
        }
        _ => return None,
    })
}

/// What stands between the names of a path in the language of the file, where a path is read by scope.
fn separator<'m>(cx: Cx<'_, 'm>, file: FileId) -> Option<&'m str> {
    let rule = cx.run.facts_for(cx.run.language_of(file))?.path_call_types_need_scope?;
    Some(cx.run.text(rule.of(cx.run.model()).separator))
}

/// Classes of one file, each by its place in the input.
fn classes(run: &Run, file: FileId, found: &Classes) -> String {
    let all = run.analysis(file).classes;
    let place = |class| all.ids().position(|one| one == class).expect("a class of the file");
    json(|line| list(line, found.iter(), |line, class| at(line, &format!("{}.classes.{}", file.index(), place(*class)))))
}
