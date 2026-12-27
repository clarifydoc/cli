//! Questions about a class by its name, package paths and construction.

use super::Question;
use crate::Site;

pub(super) fn question(name: &str) -> Option<Question> {
    let question: Question = match name {
        "classNameMember" => |cx, asked, answer| {
            let (site, file) = (*asked.link(3), asked.file(1));
            // The call that has to be in scope is one that the caller may have given another receiver.
            let path_call = asked.call_or_none(5).is_some();
            let receiver_type = if path_call { asked.site(5, file, site.symbol).receiver_type } else { site.receiver_type };
            let site = Site { file, line: asked.number(4), receiver_type, ..site };
            let mut missed = false;
            let link = cx.class_name_member(site, asked.texts(2), path_call, Some(&mut missed), asked.files_or_none(7), asked.flag_or_none(8) == Some(true))?;
            answer.link(link)?;
            answer.miss(asked, 6, missed)
        },
        "isConstructorCall" => |cx, asked, answer| answer.flag(cx.is_constructor_call(asked.language_or_none(0), asked.text(1))?),
        "localHidesClassHead" => |cx, asked, answer| answer.flag(cx.local_hides_class_head(asked.file(0), asked.text(1), asked.text(2))?),
        "packagePathOwner" => |cx, asked, answer| {
            let owner = cx.package_path_owner(asked.file(0), asked.texts(1))?;
            answer.record(owner, |record, owner| record.number("k", owner.k as u32).file("file", owner.file).said("relative", owner.relative))
        },
        "pointsAtTest" => |cx, asked, answer| answer.flag(cx.points_at_test(asked.file(0), asked.number(1), asked.text(2), asked.text(3), asked.file(4))?),
        "withoutStrayTests" => {
            |cx, asked, answer| answer.files(&cx.without_stray_tests(asked.file(0), asked.number(1), asked.text(2), asked.text(3), asked.files(4).to_vec())?)
        }
        _ => return None,
    };
    Some(question)
}
