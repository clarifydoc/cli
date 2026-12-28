//! What a function runs through one of its parameters, where the text of a call says what it hands over.

mod clients;
mod dispatch;
mod handed;

pub(super) use clients::handed_client_links;
pub(super) use dispatch::parameter_dispatch_links;
pub(super) use handed::handed_parameter_links;

#[cfg(test)]
mod tests {
    use crate::tail::{Links, Tail};
    use crate::tests::link_shown;
    use crate::Made;
    use crate::{Cx, Link, Res};

    /// A link of the file and the symbol, its line and the name of its call, to the file and the symbol.
    pub(super) fn from_to(cx: Cx, (file, symbol, line, name): (&str, &str, u32, &str), (to, target): (&str, &str)) -> Link {
        Link {
            source_symbol: cx.name(symbol),
            source_line: line,
            call_name: cx.name(name),
            target_file: cx.file_of(to),
            target_symbol: cx.name(target),
            ..Link::blank(cx.file_of(file))
        }
    }

    /// What the list holds after the step: `club.ts play:5 match.save > cup.ts Cup.save:3`.
    pub(super) fn after<'r, 'm>(cx: Cx<'r, 'm>, links: &[Link], step: fn(&mut Tail<'r, 'm>) -> Res<()>) -> Vec<String> {
        let mut tail = Tail::new(cx, Links::from_made(links.iter().map(|link| Made { link: *link, call: None }).collect()));
        step(&mut tail).unwrap();
        let from = |link: &Link| format!("{} {}:{}", cx.run.path(link.source_file), cx.run.texts.get(link.source_symbol), link.source_line);
        tail.links.iter().map(|(_, link)| format!("{} {} > {}", from(link), cx.run.texts.get(link.call_name), link_shown(cx.run, link))).collect()
    }
}
