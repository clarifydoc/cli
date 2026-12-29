//! Louvain's communities of the files, and the level above them.
//!
//! What decides between two equal moves is the order in which JavaScript lists the neighbors of a node: the order of the
//! links. So the lists here are in that order, and nothing is looked up in a hash map.

use crate::{rounded, File, FileLink, Names};

/// The part of all files that a community may have before it is taken apart, in the denominator.
// port: src/core/community-detector.ts#MAX_COMMUNITY_FRACTION@e18882dc87a3
const MAX_COMMUNITY_FRACTION: f64 = 0.25;
// port: src/core/community-detector.ts#MIN_SPLIT_SIZE@36260cf1a6c9
const MIN_SPLIT_SIZE: usize = 10;
// port: src/core/community-detector.ts#MAX_NODES@b4daa65ed31d
const MAX_NODES: usize = 5000;
/// The passes over all nodes, where they do not come to rest before.
const MAX_PASSES: usize = 30;

/// No node, or no community.
const NONE: u32 = u32::MAX;

/// The communities by number, the largest first. Both lists are empty where there are no files, or too many.
#[derive(Debug, Default, PartialEq)]
pub struct Communities {
    /// The files of each, sorted by path.
    pub files: Vec<Vec<File>>,
    /// The part of the possible links inside each that are there.
    pub cohesion: Vec<f64>,
}

impl Communities {
    /// The community of every file of `names`, where it has one.
    // port: src/core/topology-analyzer.ts#invertCommunities@3acbc20aeeda
    pub(crate) fn of_files(&self, names: &Names) -> Vec<Option<u32>> {
        let mut of = vec![None; names.len()];
        for (community, files) in (0..).zip(&self.files) {
            for file in files {
                of[file.at()] = Some(community);
            }
        }
        of
    }
}

/// Nodes by number and the weights between them, each pair on both sides.
struct Weights {
    /// The neighbors of each node, in the order in which they were first met.
    edges: Vec<Vec<(u32, f64)>>,
    degree: Vec<f64>,
    /// The sum of all weights, twice.
    m2: f64,
}

/// What a link weighs: the nearer the more.
// port: src/core/community-detector.ts#proximityWeight@b428c753135e
fn weight(link: &FileLink) -> f64 {
    f64::from(4u32.saturating_sub(link.proximity).max(1))
}

impl Weights {
    /// The pairs of nodes, those between the same two summed.
    // port: src/core/community-detector.ts#buildUndirectedAdj@82bf95de8e97
    // port: src/core/community-detector.ts#addUndirectedEdge@775a5d5d2e0b
    fn of(count: usize, pairs: impl Iterator<Item = (u32, u32, f64)>) -> Self {
        let mut weights = Weights { edges: vec![Vec::new(); count], degree: vec![0.0; count], m2: 0.0 };
        for (a, b, weight) in pairs {
            for (from, to) in [(a, b), (b, a)] {
                weights.edges[from as usize].push((to, weight));
                weights.degree[from as usize] += weight;
            }
            weights.m2 += 2.0 * weight;
        }
        let mut place = vec![NONE; count];
        for edges in &mut weights.edges {
            let mut kept = 0;
            for at in 0..edges.len() {
                let (to, weight) = edges[at];
                // What stands there is of this node only where it leads back to `to`.
                match place[to as usize] {
                    known if (known as usize) < kept && edges[known as usize].0 == to => edges[known as usize].1 += weight,
                    _ => {
                        place[to as usize] = kept as u32;
                        edges[kept] = (to, weight);
                        kept += 1;
                    }
                }
            }
            edges.truncate(kept);
        }
        weights
    }

    /// The weights between some of the nodes alone.
    fn among(&self, nodes: &[u32]) -> Weights {
        let mut inside = vec![false; self.edges.len()];
        nodes.iter().for_each(|node| inside[*node as usize] = true);
        let mut own = Weights { edges: vec![Vec::new(); self.edges.len()], degree: vec![0.0; self.edges.len()], m2: 0.0 };
        for node in nodes {
            let edges: Vec<_> = self.edges[*node as usize].iter().copied().filter(|(to, _)| inside[*to as usize]).collect();
            let degree = edges.iter().map(|(_, weight)| weight).sum();
            own.degree[*node as usize] = degree;
            own.m2 += degree;
            own.edges[*node as usize] = edges;
        }
        own
    }

    /// Moves each node to the community that gains most by it, until none moves. The communities come in the order of
    /// their first nodes, and their nodes in the order of `nodes`.
    // port: src/core/community-detector.ts#runLouvain@83cda073d99b
    // port: src/core/community-detector.ts#bucketByCommunity@4b8d8aaa8ffe
    fn louvain(&self, nodes: &[u32]) -> Vec<Vec<u32>> {
        let mut community = vec![NONE; self.edges.len()];
        let mut total = Vec::with_capacity(nodes.len());
        for (own, node) in (0..).zip(nodes) {
            community[*node as usize] = own;
            total.push(self.degree[*node as usize]);
        }
        let m2 = if self.m2 == 0.0 { 1.0 } else { self.m2 };
        // The weights from a node to the communities around it, in the order in which its neighbors meet them.
        let mut around: Vec<(u32, f64)> = Vec::new();
        let mut place = vec![NONE; nodes.len()];
        for _ in 0..MAX_PASSES {
            let mut moved = false;
            for node in nodes {
                let current = community[*node as usize];
                let k = self.degree[*node as usize];
                around.clear();
                for (neighbor, weight) in &self.edges[*node as usize] {
                    let to = community[*neighbor as usize];
                    match place[to as usize] {
                        NONE => {
                            place[to as usize] = around.len() as u32;
                            around.push((to, *weight));
                        }
                        known => around[known as usize].1 += weight,
                    }
                }
                let inside = match place[current as usize] {
                    NONE => 0.0,
                    known => around[known as usize].1,
                };
                around.iter().for_each(|(to, _)| place[*to as usize] = NONE);

                let (mut best, mut best_gain) = (current, inside - k * (total[current as usize] - k) / m2);
                for (to, weight) in &around {
                    let gain = weight - k * total[*to as usize] / m2;
                    if *to != current && gain > best_gain + 1e-9 {
                        (best, best_gain) = (*to, gain);
                    }
                }
                if best != current {
                    total[current as usize] -= k;
                    total[best as usize] += k;
                    community[*node as usize] = best;
                    moved = true;
                }
            }
            if !moved {
                break;
            }
        }
        in_groups(nodes, |node| community[node as usize], nodes.len())
    }

    /// A community that is too large, taken apart as if nothing else were there.
    // port: src/core/community-detector.ts#splitCommunity@ea59283d1b92
    fn split(&self, nodes: Vec<u32>) -> Vec<Vec<u32>> {
        let parts = self.among(&nodes).louvain(&nodes);
        if parts.len() > 1 {
            parts
        } else {
            vec![nodes]
        }
    }

    /// The pairs inside a community that are linked, of those that could be.
    // port: src/core/community-detector.ts#cohesionScore@3887d0b69935
    fn cohesion(&self, nodes: &[u32], inside: &mut [bool]) -> f64 {
        let n = nodes.len() as f64;
        if nodes.len() <= 1 {
            return 1.0;
        }
        nodes.iter().for_each(|node| inside[*node as usize] = true);
        let ends = nodes.iter().flat_map(|node| &self.edges[*node as usize]).filter(|(to, _)| inside[*to as usize]).count();
        nodes.iter().for_each(|node| inside[*node as usize] = false);
        rounded((ends as f64 / 2.0) / ((n * (n - 1.0)) / 2.0), 100.0)
    }
}

/// The nodes by a number of each, which is below `count`: the groups in the order of their first nodes.
fn in_groups(nodes: &[u32], group_of: impl Fn(u32) -> u32, count: usize) -> Vec<Vec<u32>> {
    let mut place = vec![NONE; count];
    let mut groups: Vec<Vec<u32>> = Vec::new();
    for node in nodes {
        let group = &mut place[group_of(*node) as usize];
        if *group == NONE {
            *group = groups.len() as u32;
            groups.push(Vec::new());
        }
        groups[*group as usize].push(*node);
    }
    groups
}

/// The communities of `files`, each of which is there once. The direction of a link counts for nothing, and one to a file
/// that is none of them is left out.
// port: src/core/community-detector.ts#detectCommunities@5c861c6c8b53
pub fn communities(names: &Names, files: &[File], links: &[FileLink]) -> Communities {
    if files.is_empty() || files.len() > MAX_NODES {
        return Communities::default();
    }
    let mut node_of = vec![NONE; names.len()];
    for (node, file) in (0..).zip(files) {
        node_of[file.at()] = node;
    }
    let pairs = links.iter().filter(|link| link.source != link.target).filter_map(|link| {
        let (a, b) = (node_of[link.source.at()], node_of[link.target.at()]);
        (a != NONE && b != NONE).then(|| (a, b, weight(link)))
    });
    let weights = Weights::of(files.len(), pairs);

    let (connected, alone): (Vec<u32>, Vec<u32>) = (0..).take(files.len()).partition(|node| weights.degree[*node as usize] != 0.0);
    let mut parts = weights.louvain(&connected);
    parts.extend(alone.into_iter().map(|node| vec![node]));

    let most = MIN_SPLIT_SIZE.max((files.len() as f64 * MAX_COMMUNITY_FRACTION).floor() as usize);
    let mut last = Vec::with_capacity(parts.len());
    for part in parts {
        if part.len() > most {
            last.extend(weights.split(part));
        } else {
            last.push(part);
        }
    }
    last.sort_by_key(|part| std::cmp::Reverse(part.len()));

    let mut inside = vec![false; files.len()];
    let cohesion = last.iter().map(|part| weights.cohesion(part, &mut inside)).collect();
    let files_of = |part: Vec<u32>| names.sorted(&part.iter().map(|node| files[*node as usize]).collect::<Vec<_>>());
    Communities { files: last.into_iter().map(files_of).collect(), cohesion }
}

/// The group of each community: the communities of the communities, numbered by how many files they hold. Empty where there
/// are three or fewer, which need no level above them.
// port: src/core/community-detector.ts#groupCommunities@4fe7ecbad0c5
pub fn community_groups(names: &Names, links: &[FileLink], communities: &Communities) -> Vec<u32> {
    let count = communities.files.len();
    if count <= 3 {
        return Vec::new();
    }
    let of = communities.of_files(names);
    let pairs = links.iter().filter_map(|link| match (of[link.source.at()], of[link.target.at()]) {
        (Some(a), Some(b)) if a != b => Some((a, b, weight(link))),
        _ => None,
    });
    let weights = Weights::of(count, pairs);
    let (connected, alone): (Vec<u32>, Vec<u32>) = (0..).take(count).partition(|id| weights.degree[*id as usize] > 0.0);
    let mut groups = weights.louvain(&connected);
    groups.extend(alone.into_iter().map(|id| vec![id]));
    let size = |group: &[u32]| group.iter().map(|id| communities.files[*id as usize].len()).sum::<usize>();
    groups.sort_by_key(|group| (std::cmp::Reverse(size(group)), group.iter().copied().min()));
    let mut group_of = vec![0; count];
    for (number, group) in (0..).zip(&groups) {
        group.iter().for_each(|id| group_of[*id as usize] = number);
    }
    group_of
}
