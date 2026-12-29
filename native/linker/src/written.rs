//! What a run gives beside its links, as JSON: the keys in the order of the literals that make them in the TypeScript.

use link_core::written::Fields;
use link_core::{AttributeWrite, Cx, HandedNeed, Hit, NeedSite};
use model::Writer;

pub(crate) fn need(w: &mut Writer, cx: Cx, need: &HandedNeed) {
    let mut of = Fields::of(w, cx);
    of.number("id", need.id);
    of.number("inSolve", need.in_solve);
    let Hit { file, symbol, line } = need.owner;
    let mut owner = Fields::of(of.value("owner"), cx);
    owner.file("file", file);
    owner.text("symbol", symbol);
    owner.number("line", line);
    owner.end();
    let mut sites = Fields::of(of.value("sites"), cx);
    for (at, hands) in &need.sites {
        let value = sites.value(&format!("{}\0{}\0{}", cx.run.path(at.file), at.line, cx.run.texts.get(at.call)));
        match hands {
            NeedSite::Hands => value.text("hands"),
            NeedSite::Other => value.text("other"),
            NeedSite::Need(of) => value.whole((*of).into()),
        }
    }
    sites.end();
    of.flag("unknown", need.unknown);
    of.end();
}

/// What an attribute assignment writes, one that no method serves.
pub(crate) fn attribute_write(w: &mut Writer, cx: Cx, write: &AttributeWrite) {
    let mut of = Fields::of(w, cx);
    of.text("function", write.function);
    of.file("file", write.file);
    of.number("line", write.line);
    of.text("member", write.member);
    of.text("typeName", write.type_name);
    of.file("typeFile", write.type_file);
    of.end();
}

pub(crate) fn patch(w: &mut Writer, cx: Cx, patch: &link_api::Patch) {
    let mut of = Fields::of(w, cx);
    match patch {
        link_api::Patch::Import { file, import, specifiers } => {
            of.file("file", *file);
            of.number("import", *import);
            of.list("specifiers", specifiers, |w, name| w.text(cx.run.texts.get(*name)));
        }
        link_api::Patch::Class { file, class, name, namespace } => {
            of.file("file", *file);
            of.number("class", *class);
            of.text("name", *name);
            of.text("namespace", *namespace);
        }
    }
    of.end();
}
