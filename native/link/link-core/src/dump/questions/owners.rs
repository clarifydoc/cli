//! Questions about members of the class itself, inherited, mixed in and embedded ones.

use super::{Answer, Params, Question};
use crate::classes::ancestors::Seen;
use crate::classes::Hit;
use crate::{Cx, Point, Res, Told, TypeRef};
use link_api::{NumberMap, Text};

pub(super) fn question(name: &str) -> Option<Question> {
    let question: Question = match name {
        "methodBesideClass" => |cx, asked, answer| {
            let hit = cx.method_beside_class(class(asked), asked.text(2), asked.file_or_none(3))?;
            answer.place(hit.map(place))
        },
        "calledMember" => |cx, asked, answer| {
            let hit = cx.called_member(class(asked), asked.text(2), asked.text_or_none(3).is_some())?;
            answer.place(hit.map(place))
        },
        "nearestEmbedded" => nearest_embedded,
        "directoryFunction" => |cx, asked, answer| {
            let found = cx.directory_function(asked.file(1), asked.text(2))?;
            answer.definition_in(found.map(|found| (found.file, found.def)))
        },
        "projectGlobalMember" => |cx, asked, answer| {
            let hit = cx.project_global_member(asked.file(0), asked.text(1), asked.text_or_none(2), asked.text(3), asked.number(4))?;
            answer.place(hit.map(place))
        },
        _ => return None,
    };
    Some(question)
}

fn class(asked: Params) -> TypeRef {
    TypeRef { name: asked.text(0), file: asked.file(1) }
}

fn place(hit: Hit) -> (model::FileId, Text, u32) {
    (hit.file, hit.symbol, hit.line)
}

/// Who asks says what one type answers with: the point of a member, the type of a field, or a method.
fn nearest_embedded<'r, 'm>(cx: Cx<'r, 'm>, asked: Params<'r, 'm>, answer: &mut Answer<'r, 'm>) -> Res<()> {
    let (class, name) = (class(asked), asked.text(2));
    match cx.run.texts.get(asked.text(4)) {
        "method" => {
            let mut seen = Seen::default();
            asked.seen(3).iter().for_each(|(file, name)| seen.set(TypeRef { name: *name, file: *file }, ()));
            answer.told(cx.promoted_method(class, name, &mut seen)?, |answer, hit| answer.place(Some(place(hit))))
        }
        "field" => {
            let found = cx.promoted_field_type(class, name)?;
            answer.told(found, |answer, found| answer.record(Some(found), |record, found| record.text("type", found.text).file("file", found.file)))
        }
        _ => {
            let key = cx.name_key(cx.run.language_of(class.file), name);
            let member = |at: TypeRef| {
                let point = cx.tables.member_types.of(at.file, at.name).and_then(|members| members.get(key));
                Ok(point.map_or(Told::Unsaid, |point| Told::Is(*cx.tables.points.of(*point))))
            };
            let found = cx.nearest_embedded(class, name, &mut NumberMap::default(), &member, &|point: &Point| (point.type_file, point.type_name))?;
            answer.told(found, |answer, point| answer.point(Some(&point)))
        }
    }
}
