//! The pass that turns the links into edges ([`pass_edges`]): its input as it comes in, its output as it goes out.

use crate::numbers::{numbers_in, Numbers};
use crate::pass::lines;
use crate::run::why;
use crate::{Done, Left, Output, Pass, Session};
use link_core::written::{two, Fields};
use link_core::Link;
use model::{read, Reader, Writer};
use pass_edges::{edges_from_links, Edges, Node, Rules};

/// The parts of the input. A path is a number in them: that of a file of the linker's input, or behind those the place in
/// `Paths`. One that is empty may be left out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EdgesPart {
    /// The graph of the components, its rows as the object lists them: a file, how many it depends on, and those.
    ComponentGraph,
    /// The pairs of the graph of the links: source and target.
    LinkGraph,
    /// Each file with one that is built into it.
    Embedded,
    /// The paths of the graphs that are no files of the linker's input, a JSON text in a line each.
    Paths,
    /// A `ForeignBindingRule` in a line each.
    Rules,
}

/// What was read so far.
#[derive(Default)]
pub struct EdgesInput {
    paths: Vec<String>,
    rules: Rules,
    numbers: [Vec<i32>; EdgesInput::PARTS.len()],
}

impl Pass for EdgesInput {
    type Part = EdgesPart;
    const PARTS: &'static [EdgesPart] = &[EdgesPart::ComponentGraph, EdgesPart::LinkGraph, EdgesPart::Embedded, EdgesPart::Paths, EdgesPart::Rules];

    fn take(&mut self, part: EdgesPart, piece: &[u8]) -> Done<()> {
        if !matches!(part, EdgesPart::Paths | EdgesPart::Rules) {
            self.numbers[part as usize].extend(numbers_in(piece));
            return Ok(());
        }
        for line in lines(part, piece)? {
            match part {
                EdgesPart::Paths => Reader::new(line).text().map(|path| self.paths.push(path.into())),
                _ => read(&mut self.rules.model, line).map(|rule| self.rules.of.push(rule)),
            }
            .map_err(|why| format!("{part:?} cannot be read: {why}"))?;
        }
        Ok(())
    }

    fn run(self, left: &mut Left) -> Done<Output> {
        let session = left.session.ok_or("nothing is linked yet")?;
        edges(session, self.whole(session.cx.run.files().len())?)
    }
}

impl EdgesInput {
    /// Nothing more comes. The linker's input has so many files.
    fn whole(self, files: usize) -> Done<pass_edges::Input> {
        let EdgesInput { paths, rules, numbers } = self;
        let read = |part: EdgesPart| Numbers::of(part, &numbers[part as usize]);
        let node = |row: &mut Numbers| row.below(files + paths.len()).map(Node);
        Ok(pass_edges::Input {
            component_graph: read(EdgesPart::ComponentGraph).rows(|row| Ok((node(row)?, row.list(node)?)))?,
            link_graph: read(EdgesPart::LinkGraph).rows(|row| Ok((node(row)?, node(row)?)))?,
            embedded: read(EdgesPart::Embedded).rows(|row| Ok((node(row)?, node(row)?)))?,
            paths,
            rules,
        })
    }
}

/// The lists of the output:
///
/// - `gone`: the places of the links that go, in the list that the linker gave;
/// - `bridge`: the links that come behind those that stay;
/// - `edges`: `[source, [target, …]]`, what is new in the graph of the components;
/// - `linkPairs`: `[source, target]`, what is new in the graph of the links;
/// - `launches`: as `ComponentLaunch` has them.
fn edges(session: Session, input: pass_edges::Input) -> Done<Output> {
    let cx = session.cx;
    let links: Vec<&Link> = session.links.order().iter().map(|link| session.links.get(*link)).collect();
    let Edges { gone, bridge, added, link_pairs, launches } =
        edges_from_links(cx, &links, input, link_plugins::LAUNCHES).map_err(|stop| why("the edges of the links", stop))?;

    let number = |w: &mut Writer, Node(number): Node| w.whole(number.into());
    let mut output = Output::default();
    output.list("gone", gone, |w, at| w.whole((*at).into()));
    output.list("bridge", bridge, move |w, link| link.write(w, cx));
    output.list("edges", added, move |w, (source, targets)| two(w, |w| number(w, *source), |w| w.list(targets, |w, target| number(w, *target))));
    output.list("linkPairs", link_pairs, move |w, (source, target)| two(w, |w| number(w, *source), |w| number(w, *target)));
    output.list("launches", launches, move |w, launch| {
        let mut of = Fields::of(w, cx);
        of.file("sourceFile", launch.source_file);
        of.text("sourceSymbol", launch.source_symbol);
        of.file("targetFile", launch.target_file);
        of.text("launcher", launch.launcher);
        of.number("line", launch.line);
        of.end();
    });
    Ok(output)
}
