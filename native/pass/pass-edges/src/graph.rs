use link_api::{NumberSet, NumberTable};
use link_core::{Cx, Link};
use model::FileId;

/// A path of the graphs: the number of a file of the run, or behind the files the place in [`Input::paths`](crate::Input).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Node(pub u32);

impl From<FileId> for Node {
    fn from(file: FileId) -> Self {
        Node(file.index() as u32)
    }
}

/// A row of the graph: what its file depends on.
#[derive(Default)]
struct Row {
    /// How many of the targets it had before this pass.
    there: usize,
    targets: Vec<Node>,
}

/// The files with what each depends on, in the order in which they came in.
pub(crate) struct Graph {
    rows: NumberTable<Node, Row>,
    edges: NumberSet<(Node, Node)>,
}

impl Graph {
    pub fn new(rows: Vec<(Node, Vec<Node>)>) -> Self {
        let mut graph = Graph { rows: NumberTable::default(), edges: NumberSet::default() };
        for (source, targets) in rows {
            targets.iter().for_each(|target| {
                graph.edges.insert((source, *target));
            });
            graph.rows.set(source, Row { there: targets.len(), targets });
        }
        graph
    }

    /// One more edge, where it is none yet.
    pub fn add(&mut self, source: impl Into<Node>, target: impl Into<Node>) {
        let (source, target) = (source.into(), target.into());
        if self.edges.insert((source, target)) {
            self.rows.get_or_set(source, Row::default).targets.push(target);
        }
    }

    /// The edges of the calls that are linked. No dependency is a link that only helps to read a trace, nor one back to the user
    /// that bound what it reaches: there the target depends on the source.
    // port: src/core/graph-enrichment.ts#enrichGraphFromSymbolLinks@a1325f63856e
    pub fn add_links(&mut self, cx: Cx, links: &[&Link]) {
        for link in links {
            if link.source_file != link.target_file && !link.navigational && !is_from_usage(cx, link) {
                self.add(link.source_file, link.target_file);
            }
        }
    }

    /// What was added: each row that has more now, with that.
    pub fn added(&self) -> Vec<(Node, Vec<Node>)> {
        let more = self.rows.rows().iter().filter(|(_, row)| row.targets.len() > row.there);
        more.map(|(source, row)| (*source, row.targets[row.there..].to_vec())).collect()
    }

    /// The edges that the graph of the links does not have, in the order in which an object lists the paths of the rows.
    // port: src/core/graph-enrichment.ts#enrichLinkGraphFromComponentGraph@df116dab3a57
    pub fn missing_in<'a>(self, mut links: NumberSet<(Node, Node)>, path_of: impl Fn(Node) -> &'a str) -> Vec<(Node, Node)> {
        let rows = self.rows.into_object_rows(path_of);
        let edges = rows.iter().flat_map(|(source, row)| row.targets.iter().map(|target| (*source, *target)));
        edges.filter(|edge| links.insert(*edge)).collect()
    }
}

/// Whether the link leads back to the user that bound what it reaches (`viaUsage`).
pub(crate) fn is_from_usage(cx: Cx, link: &Link) -> bool {
    link.via_usage.is_some_and(|usages| !cx.caches.calls.usages_of(usages).is_empty())
}
