//! Questions about a member through a declared type, library and extension members.

use super::Question;
use crate::Place;

pub(super) fn question(name: &str) -> Option<Question> {
    let question: Question = match name {
        "linkThroughPoint" => |cx, asked, answer| {
            let link = cx.link_through_point(*asked.link(4), *asked.point(2), asked.text(3), asked.fit_or_none(5))?;
            answer.link(link)
        },
        "extensionMethodFor" => |cx, asked, answer| {
            let by_owner = asked.flag_or_none(5).unwrap_or(false);
            let hit = cx.extension_method_for(asked.file(1), asked.text(2), asked.file_or_none(3), asked.text(4), by_owner)?;
            answer.place(hit.map(|hit| (hit.file, hit.symbol, hit.line)))
        },
        "libraryReceiverTypeOf" => |cx, asked, answer| {
            let place = Place { file: asked.file(0), symbol: asked.text(2), consumer: asked.text(3) };
            answer.text(cx.library_receiver_type_of(place, asked.chain(4), asked.text_or_none(5))?)
        },
        "collectionExtensionLink" => |cx, asked, answer| {
            let place = Place { file: asked.file(0), symbol: asked.text(2), consumer: asked.text(3) };
            let link = cx.collection_extension_link(*asked.link(6), place, asked.chain(4), asked.text(5), asked.text_or_none(7))?;
            answer.link(link)
        },
        "resolveThroughDeclaredType" => |cx, asked, answer| {
            let site = asked.site(2, asked.file(0), asked.text(1));
            answer.link(cx.resolve_through_declared_type(site, asked.texts(4), asked.text(5))?)
        },
        _ => return None,
    };
    Some(question)
}
