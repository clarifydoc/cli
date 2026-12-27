//! Questions about the type of a receiver chain and of results.

use super::super::lines::texts;
use super::super::symbols::definition_with;
use super::Question;

pub(super) fn question(name: &str) -> Option<Question> {
    let question: Question = match name {
        "callReceiver" => |cx, asked, answer| {
            // The answer is read off the call alone: any file will do.
            let site = asked.site(0, cx.run.files()[0].file_path, link_api::Text::EMPTY);
            answer.chain(cx.call_receiver(site, asked.language(1))?.as_deref())
        },
        "receiverChainOf" => |cx, asked, answer| answer.chain(cx.receiver_chain_of(cx.run.texts.get(asked.text(0)), asked.language_or_none(1))?.as_deref()),
        "chainPoint" => |cx, asked, answer| {
            let mut branches = Vec::new();
            let (depth, awaited, literals) = (asked.number(5), asked.flag(6), asked.literals_or_none(8));
            let point = cx.chain_point(asked.place(0), asked.chain(4), depth, awaited, Some(&mut branches), literals)?;
            answer.point(point.as_ref())?;
            answer.points(asked, 7, &branches)
        },
        "walkChain" => |cx, asked, answer| {
            let (awaited, literals) = (asked.flag(2), asked.literals_or_none(3));
            let point = cx.walk_chain(asked.point_or_none(0).copied(), asked.chain(1), awaited, literals, asked.language_or_none(4))?;
            answer.point(point.as_ref())
        },
        "chainDeclaredType" => |cx, asked, answer| {
            let declared = cx.chain_declared_type(asked.place(0), asked.chain(4), asked.number(5))?;
            let run = cx.run;
            answer.record(declared, |record, declared| {
                let record = record.text("type", declared.written).file("file", declared.file);
                let record = match &declared.type_parameters {
                    Some(names) if !names.is_empty() => record.with("typeParameters", |line| texts(run, line, names.iter().copied())),
                    _ => record,
                };
                match declared.by {
                    Some(by) => record.with("by", |line| definition_with(run, line, &by, cx.rest_of(by))),
                    None => record,
                }
            })
        },
        "pathCallInScope" => |cx, asked, answer| {
            let class = crate::TypeRef { name: asked.text(3), file: asked.file(4) };
            answer.flag(cx.path_call_in_scope(asked.file(0), asked.text_or_none(2), class)?)
        },
        "qualifiedFunctionLink" => |cx, asked, answer| answer.link(cx.qualified_function_link(asked.file(0), asked.text(1), asked.text(2))?),
        _ => return None,
    };
    Some(question)
}
