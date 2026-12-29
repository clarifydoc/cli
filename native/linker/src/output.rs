//! The output as it goes out: JSON texts of a bounded length, written when they are asked for.

use crate::written;
use link_core::written::{also_at, library_types};
use link_core::{LinkId, Tail};
use model::{Kind, Writer};
use std::collections::BTreeMap;

/// A piece ends with the item that makes it longer than this. One item is never cut.
const LENGTH: usize = 1 << 20;

/// Writes the item with this number.
type Item = Box<dyn Fn(&mut Writer, usize)>;

/// A list of the output.
struct Part {
    name: &'static str,
    count: usize,
    item: Item,
}

/// What a run leaves. Each piece is `{"part": <name>, "items": […]}`, and a list that is longer than one comes in several. A
/// list that nobody wants does not come at all, an empty one comes once.
///
/// - `patches`: what the linker found out about records of the input;
/// - `droppedRoutes`: `[file, route]`, the places of a route that is gone, before any went;
/// - `pending`: `[link, alsoAt]`, what stands in a pending link now;
/// - `links`: a link, or the number of the pending link that stands there itself;
/// - `needs`, `attributeWrites`, `libraryTypes`: as `ChainOutput` has them;
/// - `dispatchLinks`: one number.
pub struct Output {
    parts: Vec<Part>,
    /// The next item: its part, and its place there.
    part: usize,
    at: usize,
}

impl Output {
    /// `pending` are the pending links, as the run made them.
    pub(crate) fn of(tail: &'static Tail<'static, 'static>, pending: Vec<LinkId>) -> Self {
        let cx = tail.cx;
        let mut output = Output { parts: Vec::new(), part: 0, at: 0 };
        output.list("patches", &cx.tables.patches, move |w, patch| written::patch(w, cx, patch));
        output.list("droppedRoutes", &tail.dropped_routes, |w, (file, route)| pair(w, file.index(), |w| w.whole((*route).into())));
        let folded: Vec<_> = pending.iter().enumerate().filter_map(|(at, link)| Some((at, tail.links.get(*link).also_at?))).collect();
        output.list("pending", folded, move |w, (at, others)| pair(w, *at, |w| also_at(w, cx, *others)));
        let numbers: BTreeMap<u32, usize> = pending.iter().enumerate().map(|(at, link)| (link.number(), at)).collect();
        output.list("links", tail.links.order(), move |w, link| match numbers.get(&link.number()) {
            Some(at) => w.whole(*at as i64),
            None => tail.links.get(*link).write(w, cx),
        });
        output.list("needs", &tail.needs, move |w, need| written::need(w, cx, need));
        if let Some(writes) = cx.caches.calls.attribute_writes.take() {
            output.list("attributeWrites", writes, move |w, write| written::attribute_write(w, cx, write));
        }
        if let Some(files) = &cx.tables.library_types {
            output.list("libraryTypes", files, move |w, of| library_types(w, cx, of));
        }
        output.list("dispatchLinks", [tail.dispatch_links], |w, count| w.whole((*count).into()));
        output
    }

    fn list<T: 'static>(&mut self, name: &'static str, items: impl AsRef<[T]> + 'static, write: impl Fn(&mut Writer, &T) + 'static) {
        self.parts.push(Part { name, count: items.as_ref().len(), item: Box::new(move |w, at| write(w, &items.as_ref()[at])) });
    }

    /// The next piece, or None behind the last one.
    pub fn next_piece(&mut self) -> Option<String> {
        let part = self.parts.get(self.part)?;
        let mut w = Writer::default();
        w.open(Kind::Object);
        w.key("part");
        w.text(part.name);
        w.key("items");
        w.open(Kind::List);
        while self.at < part.count && w.len() < LENGTH {
            w.item();
            (part.item)(&mut w, self.at);
            self.at += 1;
        }
        w.close(Kind::List);
        w.close(Kind::Object);
        if self.at == part.count {
            (self.part, self.at) = (self.part + 1, 0);
        }
        Some(w.finish())
    }
}

fn pair(w: &mut Writer, first: usize, second: impl FnOnce(&mut Writer)) {
    w.open(Kind::List);
    w.item();
    w.whole(first as i64);
    w.item();
    second(w);
    w.close(Kind::List);
}
