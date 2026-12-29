//! The output as it goes out: JSON texts of a bounded length, written when they are asked for.

use crate::{written, Session};
use link_core::written::{also_at, library_types, two};
use link_core::LinkId;
use model::{Kind, Writer};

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

/// What a pass gives, in lists. Each piece is `{"part": <name>, "items": […]}`, and a list that is longer than one comes in
/// several. A list that nobody wants does not come at all, an empty one comes once. Those of the linker:
///
/// - `patches`: what the linker found out about records of the input;
/// - `droppedRoutes`: `[file, route]`, the places of a route that is gone, before any went;
/// - `pending`: `[link, alsoAt]`, what stands in a pending link now;
/// - `links`: a link, or the number of the pending link that stands there itself;
/// - `needs`, `attributeWrites`, `libraryTypes`: as `ChainOutput` has them;
/// - `dispatchLinks`: one number.
#[derive(Default)]
pub struct Output {
    parts: Vec<Part>,
    /// The next item: its part, and its place there.
    part: usize,
    at: usize,
}

impl Output {
    pub(crate) fn of(tail: Session, dispatch_links: usize) -> Self {
        let (cx, pending) = (tail.cx, &tail.pending_ids);
        let mut output = Output::default();
        output.list("patches", &cx.tables.patches, move |w, patch| written::patch(w, cx, patch));
        output.list("droppedRoutes", &tail.dropped_routes, |w, (file, route)| two(w, |w| w.whole(file.index() as i64), |w| w.whole((*route).into())));
        let folded: Vec<_> = pending.iter().enumerate().filter_map(|(at, link)| Some((at, tail.links.get(*link).also_at?))).collect();
        output.list("pending", folded, move |w, (at, others)| two(w, |w| w.whole(*at as i64), |w| also_at(w, cx, *others)));
        let first = pending.first().map_or(0, |link| link.number());
        let place = move |link: &LinkId| link.number().checked_sub(first).filter(|at| (*at as usize) < pending.len());
        output.list("links", tail.links.order(), move |w, link| match place(link) {
            Some(at) => w.whole(at.into()),
            None => tail.links.get(*link).write(w, cx),
        });
        output.list("needs", &tail.needs, move |w, need| written::need(w, cx, need));
        if let Some(writes) = cx.caches.calls.attribute_writes.take() {
            output.list("attributeWrites", writes, move |w, write| written::attribute_write(w, cx, write));
        }
        if let Some(files) = &cx.tables.library_types {
            output.list("libraryTypes", files, move |w, of| library_types(w, cx, of));
        }
        output.list("dispatchLinks", [dispatch_links], |w, count| w.whole(*count as i64));
        output
    }

    /// One more list.
    pub(crate) fn list<T: 'static>(&mut self, name: &'static str, items: impl AsRef<[T]> + 'static, write: impl Fn(&mut Writer, &T) + 'static) {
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
