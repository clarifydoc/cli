//! The steps behind the linker that turn its links into edges: the calls through generated bindings, the links that only a
//! shared name makes, the graph of the components with what the links, the supertypes and the embedded files add, the pairs
//! that the graph of the links lacks, and what opens a component or a form.
//!
//! `src/core/edges-from-links.ts` is the TypeScript of it.

mod bindings;
mod collisions;
mod graph;
mod inheritance;
mod rules;

pub use graph::Node;
pub use rules::Rules;

use graph::Graph;
use link_api::{NumberSet, Res};
use link_core::{folded_links, Cx, Link};
use link_shared::launch::{Called, Launch, LaunchCx, LaunchRule};

/// What the steps read beside the facts and the links.
#[derive(Default)]
pub struct Input {
    /// The paths of the graphs that are no files of the run.
    pub paths: Vec<String>,
    /// The graph of the components, its rows as the object lists them.
    pub component_graph: Vec<(Node, Vec<Node>)>,
    /// The pairs of the graph of the links.
    pub link_graph: Vec<(Node, Node)>,
    /// Each file with one that is built into it.
    pub embedded: Vec<(Node, Node)>,
    pub rules: Rules,
}

/// What the steps find out.
pub struct Edges {
    /// The places of the links that go.
    pub gone: Vec<u32>,
    /// The links behind those that stay.
    pub bridge: Vec<Link>,
    /// The new edges of the graph of the components, by their source.
    pub added: Vec<(Node, Vec<Node>)>,
    /// The new pairs of the graph of the links.
    pub link_pairs: Vec<(Node, Node)>,
    pub launches: Vec<Launch>,
}

pub fn edges_from_links(cx: Cx, links: &[&Link], input: Input, launch_rules: &[LaunchRule]) -> Res<Edges> {
    let Input { paths, component_graph, link_graph, embedded, rules } = input;
    let bridge = bindings::foreign_binding_links(cx, &rules);
    let bridged: NumberSet<_> = bridge.iter().map(call_of).collect();
    let (unsaid, mut kept): (Vec<_>, Vec<_>) = (0..).zip(links.iter().copied()).partition(|(_, link)| bridged.contains(&call_of(link)));
    let mut gone: Vec<u32> = unsaid.into_iter().map(|(at, _)| at).collect();
    let collisions = collisions::collisions(cx, &kept);
    kept.retain(|(at, _)| collisions.binary_search(at).is_err());
    gone.extend(collisions);
    gone.sort_unstable();
    // Every call was asked for what it stands instead of, so two of them may be one link now.
    let bridge = folded_links(cx, bridge.into_iter());

    let links: Vec<&Link> = kept.into_iter().map(|(_, link)| link).chain(&bridge).collect();
    let mut graph = Graph::new(component_graph);
    graph.add_links(cx, &links);
    inheritance::add_inheritance(&mut graph, cx)?;
    embedded.into_iter().for_each(|(file, target)| graph.add(file, target));
    let added = graph.added();
    let path_of = |Node(at): Node| match cx.run.files().get(at as usize) {
        Some(file) => cx.run.path(file.file_path),
        None => &paths[at as usize - cx.run.files().len()],
    };
    let link_pairs = graph.missing_in(link_graph.into_iter().collect(), path_of);

    let called: Vec<Called> = links.iter().map(|link| called(cx, link)).collect();
    let launches = launch_rules.iter().flat_map(|rule| rule(&LaunchCx { run: cx.run, links: &called })).collect();
    Ok(Edges { gone, bridge, added, link_pairs, launches })
}

/// The call that a link stands for: a generated module states what it runs, so what the linker guessed for it goes.
// port: src/core/foreign-bindings.ts#withForeignBindingLinks@9a94b654a6ff
fn call_of(link: &Link) -> (model::FileId, u32, link_api::Text) {
    (link.source_file, link.source_line, link.call_name)
}

fn called(cx: Cx, link: &Link) -> Called {
    Called {
        source_file: link.source_file,
        source_symbol: link.source_symbol,
        source_line: link.source_line,
        call_name: link.call_name,
        target_file: link.target_file,
        target_symbol: link.target_symbol,
        is_from_usage: graph::is_from_usage(cx, link),
    }
}
