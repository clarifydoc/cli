//! How many of the shortest ways between two files lead through a third one.

use crate::{File, Names, Row};

const NONE: u32 = u32::MAX;

/// Brandes' betweenness of every file that is analyzed or in the graph, whose edges are taken to lead both ways: those
/// above zero, the highest first. The sums depend on the order of the nodes and of their neighbors, which is that of the
/// TypeScript: the files, then the others as the graph names them.
// port: src/core/topology-analyzer.ts#topBetweenness@c6f85a72ab93
pub(crate) fn top_betweenness(names: &Names, files: &[File], imports: &[Row], top: usize) -> Vec<(File, f64)> {
    let mut nodes: Vec<File> = Vec::new();
    let mut node_of = vec![NONE; names.len()];
    let mut node = |file: File| {
        let known = &mut node_of[file.at()];
        if *known == NONE {
            *known = nodes.len() as u32;
            nodes.push(file);
        }
        *known
    };
    files.iter().for_each(|file| {
        node(*file);
    });
    let mut edges: Vec<(u32, u32)> = Vec::new();
    for (source, targets) in imports {
        let source = node(*source);
        for target in targets {
            let target = node(*target);
            edges.extend([(source, target), (target, source)]);
        }
    }
    let count = nodes.len();
    let mut around: Vec<Vec<u32>> = vec![Vec::new(); count];
    edges.iter().for_each(|(from, to)| around[*from as usize].push(*to));
    let mut last = vec![NONE; count];
    for (own, neighbors) in (0..).zip(&mut around) {
        neighbors.retain(|to| std::mem::replace(&mut last[*to as usize], own) != own);
    }

    let mut score = vec![0.0; count];
    let (mut ways, mut far, mut share) = (vec![0.0; count], vec![NONE; count], vec![0.0; count]);
    let mut before: Vec<Vec<u32>> = vec![Vec::new(); count];
    let mut met: Vec<u32> = Vec::with_capacity(count);
    for start in 0..count as u32 {
        (ways[start as usize], far[start as usize]) = (1.0, 0);
        met.push(start);
        let mut next = 0;
        while let Some(&at) = met.get(next) {
            next += 1;
            let (own_ways, beyond) = (ways[at as usize], far[at as usize] + 1);
            for &to in &around[at as usize] {
                if far[to as usize] == NONE {
                    far[to as usize] = beyond;
                    met.push(to);
                }
                if far[to as usize] == beyond {
                    ways[to as usize] += own_ways;
                    before[to as usize].push(at);
                }
            }
        }
        // The farthest first; what was met is as it was before when this is through.
        while let Some(at) = met.pop() {
            let own = at as usize;
            for from in before[own].drain(..) {
                share[from as usize] += (ways[from as usize] / ways[own]) * (1.0 + share[own]);
            }
            if at != start {
                score[own] += share[own];
            }
            (ways[own], far[own], share[own]) = (0.0, NONE, 0.0);
        }
    }

    let n = count as f64;
    let norm = if count > 2 { 1.0 / ((n - 1.0) * (n - 2.0)) } else { 1.0 };
    let scored = nodes.iter().zip(score).map(|(file, score)| (*file, score * norm)).filter(|(_, score)| *score > 0.0);
    let mut scored: Vec<_> = scored.collect();
    scored.sort_unstable_by(|(a, x), (b, y)| y.total_cmp(x).then_with(|| names.rank(*a).cmp(&names.rank(*b))));
    scored.truncate(top);
    scored
}
