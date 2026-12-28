//! The lists that the loop leaves, in the order of the paths.

use super::{Links, Tail};
use crate::calls::{link_files_by, CallRef, FileStart, Looped};
use crate::{Cx, Stop};
use model::FileId;

impl<'r, 'm> Tail<'r, 'm> {
    /// Links the calls of these files, in this order, and takes what that leaves in the order of the paths: the loop goes over
    /// the files in the order in which one needs what another left, which nobody behind it should see. The second value is
    /// [`Looped::stopped`].
    pub fn after_loop(cx: Cx<'r, 'm>, order: &[FileId]) -> (Self, Vec<(FileId, Option<CallRef>, Stop)>) {
        let (Looped { links, extra, stopped }, starts) = link_files_by(cx, order, &|site| cx.resolve_call_to_definition(site));
        let mut links = Links::from_made(links);
        let list = in_path_order(links.order(), &starts, |start| start.links);
        links.replace(list);
        if let Some(writes) = &mut *cx.caches.calls.attribute_writes.borrow_mut() {
            *writes = in_path_order(writes, &starts, |start| start.attribute_writes);
        }
        (Tail { extra: in_path_order(&extra, &starts, |start| start.extra), ..Tail::new(cx, links) }, stopped)
    }
}

/// What each file added to the list, with the files in the order of their paths. `starts` are in the order of the loop.
// port: src/core/symbol-linker.ts#inPathOrder@5e2a05eb4b35
fn in_path_order<T: Copy>(list: &[T], starts: &[FileStart], of: impl Fn(&FileStart) -> usize) -> Vec<T> {
    let ends = starts.iter().skip(1).map(&of).chain([list.len()]);
    let mut turns: Vec<_> = starts.iter().zip(ends).map(|(start, end)| (start.file, of(start)..end)).collect();
    turns.sort_by_key(|(file, _)| file.index());
    turns.into_iter().flat_map(|(_, added)| &list[added]).copied().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};

    #[test]
    fn what_a_file_added_stands_where_its_path_does() {
        with_run(Given { files: &[("src/club.ts", ""), ("src/garage.ts", ""), ("src/kit.ts", "")], ..Given::default() }, |cx| {
            let start = |path, links| FileStart { file: cx.file_of(path), links, extra: 0, attribute_writes: 0 };
            let starts = [start("src/kit.ts", 0), start("src/club.ts", 2), start("src/garage.ts", 2)];
            assert_eq!(in_path_order(&[1, 2, 3, 4], &starts, |start| start.links), [3, 4, 1, 2]);
            assert!(in_path_order::<u32>(&[], &[], |start| start.links).is_empty());
        });
    }
}
