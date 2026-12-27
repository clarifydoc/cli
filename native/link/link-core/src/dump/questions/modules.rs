//! Questions about members of modules, namespaces, names that are read or passed.

use super::Question;
use crate::calls::{calls_of, NamespaceCall};
use crate::imports::Defined;
use crate::rules::modules::MembersOf;
use model::FileId;

fn parts(found: &[Defined]) -> Vec<(FileId, crate::SymbolDef)> {
    found.iter().map(|found| (found.file, found.def)).collect()
}

pub(super) fn question(name: &str) -> Option<Question> {
    let question: Question = match name {
        "aliasedQualifier" => |cx, asked, answer| {
            // Of the call only the line is read, and it is all that the question has.
            let call = NamespaceCall { line: asked.number(1), arg_count: None, approximate: false };
            let found = cx.aliased_qualifier(asked.file(0), call, asked.text(2), asked.text_or_none(3))?;
            answer.told(found, |answer, found| {
                answer.record(Some(found), |record, (path, depth)| match depth {
                    u32::MAX => record.with("depth", |line| line.null()).text("path", path),
                    depth => record.number("depth", depth).text("path", path),
                })
            })
        },
        "callsWritten" => |cx, asked, answer| {
            let found = {
                let caller = asked.caller(0);
                let calls = calls_of(cx.run, &cx.run.files()[caller.file as usize], caller.of).expect("a caller of the file");
                cx.calls_written(calls, asked.text(1))?
            };
            answer.calls(asked, 0, found.iter().map(|call| call.of(cx.run.model())))
        },
        "exportedClassName" => |cx, asked, answer| answer.text(cx.exported_class_name(asked.file(0), asked.text(1))?),
        "moduleMembers" => |cx, asked, answer| {
            let of = MembersOf { file: asked.file(0), from: asked.file(2), module: asked.text(1), name: asked.text(3) };
            let found = cx.members_of_module(of)?;
            answer.definitions_in(&parts(found.as_deref().unwrap_or_default()))
        },
        "passedNameLink" => |cx, asked, answer| {
            let site = asked.site(2, asked.file(0), asked.text(1));
            answer.link(cx.passed_name_link(site, asked.number_or_none(4).unwrap_or(0))?)
        },
        "resolveReadName" => |cx, asked, answer| answer.link(cx.resolve_read_name(asked.site(2, asked.file(0), asked.text(1)))?),
        _ => return None,
    };
    Some(question)
}
