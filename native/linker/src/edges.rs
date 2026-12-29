//! The pass that turns the links into edges ([`pass_edges`]): its input as it comes in, its output as it goes out.

use crate::pass::lines;
use crate::run::why;
use crate::{Done, Left, Output, Pass, Session};
use link_core::written::{two, Fields};
use link_core::Link;
use model::{read, Kind, Problem, Reader, Writer};
use pass_edges::{edges_from_links, Edges, Input, Node};

/// The parts of the input. A path is a number in all of them: that of a file of the linker's input, or behind those the
/// place in `Paths`. One that is empty may be left out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EdgesPart {
    /// The paths of the graphs that are no files of the linker's input.
    Paths,
    /// `[path, [path, …]]`, a row of the graph of the components, as the object lists them.
    ComponentGraph,
    /// `[source, target]`, a pair of the graph of the links.
    LinkGraph,
    /// `[file, embedded]`, a file that is built into another one.
    Embedded,
    /// A `ForeignBindingRule`.
    Rules,
}

/// What was read so far.
#[derive(Default)]
pub struct EdgesInput {
    input: Input,
    /// How many paths the numbers so far ask for.
    nodes: u32,
}

impl Pass for EdgesInput {
    type Part = EdgesPart;
    const PARTS: &'static [EdgesPart] = &[EdgesPart::Paths, EdgesPart::ComponentGraph, EdgesPart::LinkGraph, EdgesPart::Embedded, EdgesPart::Rules];

    fn take(&mut self, part: EdgesPart, piece: &[u8]) -> Done<()> {
        lines(part, piece)?.try_for_each(|line| self.line(part, line).map_err(|why| format!("{part:?} cannot be read: {why}")))
    }

    fn run(self, left: &mut Left) -> Done<Output> {
        edges(left.session.ok_or("nothing is linked yet")?, self)
    }
}

impl EdgesInput {
    fn line(&mut self, part: EdgesPart, line: &str) -> Result<(), Problem> {
        let mut r = Reader::new(line);
        match part {
            EdgesPart::Paths => self.input.paths.push(r.text()?.into()),
            EdgesPart::ComponentGraph => {
                r.open(Kind::List)?;
                let source = self.item(&mut r)?;
                next(&mut r)?;
                r.open(Kind::List)?;
                let mut targets = Vec::new();
                while r.more(Kind::List)? {
                    targets.push(self.node(&mut r)?);
                }
                last(&mut r)?;
                self.input.component_graph.push((source, targets));
            }
            EdgesPart::LinkGraph => {
                let pair = self.pair(&mut r)?;
                self.input.link_graph.push(pair);
            }
            EdgesPart::Embedded => {
                let pair = self.pair(&mut r)?;
                self.input.embedded.push(pair);
            }
            EdgesPart::Rules => {
                let rule = read(&mut self.input.rules.model, line)?;
                self.input.rules.of.push(rule);
            }
        }
        Ok(())
    }

    fn node(&mut self, r: &mut Reader) -> Result<Node, Problem> {
        let number = r.whole(0, i32::MAX.into())? as u32;
        self.nodes = self.nodes.max(number + 1);
        Ok(Node(number))
    }

    fn item(&mut self, r: &mut Reader) -> Result<Node, Problem> {
        next(r)?;
        self.node(r)
    }

    fn pair(&mut self, r: &mut Reader) -> Result<(Node, Node), Problem> {
        r.open(Kind::List)?;
        let pair = (self.item(r)?, self.item(r)?);
        last(r)?;
        Ok(pair)
    }
}

/// The list has one more item.
fn next(r: &mut Reader) -> Result<(), Problem> {
    r.more(Kind::List)?.then_some(()).ok_or_else(|| r.problem("a pair of one"))
}

/// The list has no further item.
fn last(r: &mut Reader) -> Result<(), Problem> {
    (!r.more(Kind::List)?).then_some(()).ok_or_else(|| r.problem("a pair of more than two"))
}

/// The lists of the output:
///
/// - `gone`: the places of the links that go, in the list that the linker gave;
/// - `bridge`: the links that come behind those that stay;
/// - `edges`: `[source, [target, …]]`, what is new in the graph of the components;
/// - `linkPairs`: `[source, target]`, what is new in the graph of the links;
/// - `launches`: as `ComponentLaunch` has them.
fn edges(session: Session, input: EdgesInput) -> Done<Output> {
    let (cx, EdgesInput { input, nodes }) = (session.cx, input);
    let known = cx.run.files().len() + input.paths.len();
    if nodes as usize > known {
        return Err(format!("the graphs name the path {} of {known}", nodes - 1));
    }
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
