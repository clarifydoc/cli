//! What the shape of the graphs says: the files that most hangs on, the links nobody expects, and the questions they raise.

use crate::betweenness::top_betweenness;
use crate::{Communities, File, FileLink, Names, Row};
use model::{number, Confidence};
use std::collections::BTreeSet;

/// Betweenness is worked out for as many files at the most; behind that the degree stands for it.
// port: src/core/topology-analyzer.ts#BETWEENNESS_NODE_CAP@dbc40c366cdd
const BETWEENNESS_NODE_CAP: usize = 1000;

/// The edges of each file in the import graph, both ways.
// port: src/core/topology-analyzer.ts#degreeMap@137ce135ae44
fn degrees(names: &Names, imports: &[Row]) -> Vec<u32> {
    let mut degrees = vec![0; names.len()];
    for (source, targets) in imports {
        degrees[source.at()] += targets.len() as u32;
        targets.iter().for_each(|target| degrees[target.at()] += 1);
    }
    degrees
}

/// The files with the most edges, those of one degree by path. One without an edge is none.
// port: src/core/topology-analyzer.ts#findGodNodes@d1c3e109b9ac
// port: src/core/topology-analyzer.ts#topDegree@cdd0e6007a0e
pub fn god_nodes(names: &Names, files: &[File], imports: &[Row], top: usize) -> Vec<(File, u32)> {
    let degrees = degrees(names, imports);
    let mut nodes: Vec<_> = files.iter().map(|file| (*file, degrees[file.at()])).filter(|(_, degree)| *degree > 0).collect();
    nodes.sort_unstable_by_key(|(file, degree)| (std::cmp::Reverse(*degree), names.rank(*file)));
    nodes.truncate(top);
    nodes
}

/// A link that the graph did not lead one to expect.
#[derive(Debug, PartialEq)]
pub struct Surprise {
    /// Its place in the links.
    pub link: usize,
    pub score: u32,
    pub reason: String,
}

/// How much a link is worth a look by what is known of it: the less certain, the more.
// port: src/extractors/shared/confidence.ts#SURPRISE_RANK@38c14aad3b4a
fn surprise_rank(confidence: Option<Confidence>) -> u32 {
    match confidence {
        None | Some(Confidence::Extracted) => 1,
        Some(Confidence::Inferred) => 2,
        Some(Confidence::Ambiguous) => 3,
    }
}

/// The links with the highest scores, those of one score in the order of the links.
// port: src/core/topology-analyzer.ts#findSurprisingConnections@8b0be1834fa5
pub fn surprising_connections(names: &Names, links: &[FileLink], communities: &Communities, imports: &[Row], top: usize) -> Vec<Surprise> {
    let community = communities.of_files(names);
    let degrees = degrees(names, imports);
    let mut scored = Vec::new();
    for (at, link) in links.iter().enumerate().filter(|(_, link)| link.source != link.target) {
        let mut score = surprise_rank(link.confidence);
        let mut reasons = Vec::new();
        match link.confidence {
            Some(Confidence::Ambiguous) => reasons.push("ambiguous connection — not explicit in source"),
            Some(Confidence::Inferred) => reasons.push("inferred connection — not explicit in source"),
            _ => {}
        }
        let (source, target) = (community[link.source.at()], community[link.target.at()]);
        if source.is_some() && target.is_some() && source != target {
            score += 2;
            reasons.push("bridges separate communities");
        }
        let (source, target) = (degrees[link.source.at()], degrees[link.target.at()]);
        if source.min(target) <= 2 && source.max(target) >= 5 {
            score += 1;
            reasons.push("peripheral file unexpectedly reaches a hub");
        }
        if score >= 4 {
            scored.push((at, score, reasons));
        }
    }
    scored.sort_by_key(|(_, score, _)| std::cmp::Reverse(*score));
    scored.truncate(top);
    scored.into_iter().map(|(link, score, reasons)| Surprise { link, score, reason: reasons.join("; ") }).collect()
}

/// What a question is prompted by.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QuestionKind {
    AmbiguousEdge,
    BridgeNode,
    IsolatedNode,
    LowCohesion,
}

/// Something to ask of a project, and what of the graph raises it.
#[derive(Debug, PartialEq)]
pub struct Question {
    pub kind: QuestionKind,
    pub question: String,
    pub why: String,
}

/// `toFixed(3)`. Halfway between two texts JavaScript takes the larger and Rust the even one. Only a multiple of 1/16 can lie
/// there, and one that is raised by a little is nearer to the larger.
fn three_decimals(value: f64) -> String {
    let halfway = (value * 16.0).fract() == 0.0;
    format!("{:.3}", if halfway { value + 1e-6 } else { value })
}

/// The first `top` questions: of the ambiguous links, the bridges, the files that hardly hang on anything, and the
/// communities that hardly hold together.
// port: src/core/topology-analyzer.ts#suggestQuestions@87869512904b
pub fn suggest_questions(names: &Names, files: &[File], links: &[FileLink], communities: &Communities, imports: &[Row], top: usize) -> Vec<Question> {
    let mut questions = Vec::new();
    let mut ask = |kind, question, why| questions.push(Question { kind, question, why });

    for link in links.iter().filter(|link| link.confidence == Some(Confidence::Ambiguous)).take(3) {
        let (source, target) = (names.path(link.source), names.path(link.target));
        ask(
            QuestionKind::AmbiguousEdge,
            format!("Is the link between `{source}` and `{target}` real, or did the resolver guess?"),
            format!("Edge tagged AMBIGUOUS ({}) — confidence is low.", link.reason),
        );
    }

    let degrees = degrees(names, imports);
    let bridges = if files.len() <= BETWEENNESS_NODE_CAP {
        top_betweenness(names, files, imports, 3)
    } else {
        god_nodes(names, files, imports, 3).into_iter().map(|(file, degree)| (file, f64::from(degree))).collect()
    };
    let community = communities.of_files(names);
    for (file, score) in bridges {
        let own = community[file.at()];
        let targets = imports.iter().find(|(source, _)| *source == file).map_or(&[][..], |(_, targets)| targets);
        let others: BTreeSet<_> = targets.iter().filter_map(|target| community[target.at()]).filter(|other| Some(*other) != own).collect();
        if !others.is_empty() {
            ask(
                QuestionKind::BridgeNode,
                format!("Why does `{}` connect {} otherwise-separate communities?", names.path(file), others.len()),
                format!("High centrality ({}) — this file is a cross-community bridge.", three_decimals(score)),
            );
        }
    }

    let isolated: Vec<_> = files.iter().filter(|file| degrees[file.at()] <= 1).collect();
    if !isolated.is_empty() {
        let sample: Vec<_> = isolated.iter().take(3).map(|file| format!("`{}`", names.path(**file))).collect();
        ask(
            QuestionKind::IsolatedNode,
            format!("What connects {} to the rest of the system?", sample.join(", ")),
            format!("{} weakly-connected file(s) — possible missing edges or undocumented components.", isolated.len()),
        );
    }

    for (id, (files, score)) in communities.files.iter().zip(&communities.cohesion).enumerate() {
        if *score < 0.15 && files.len() >= 5 {
            ask(
                QuestionKind::LowCohesion,
                format!("Should community {id} ({} files) be split into smaller, more focused modules?", files.len()),
                format!("Cohesion score {} — nodes in this community are weakly interconnected.", number(*score)),
            );
        }
    }
    questions.truncate(top);
    questions
}

#[cfg(test)]
mod tests {
    use super::three_decimals;

    #[test]
    fn three_decimals_are_those_of_to_fixed() {
        // What `toFixed(3)` gives in Node.
        for (value, text) in [
            (12.0, "12.000"),
            (0.0625, "0.063"),
            (0.1875, "0.188"),
            (0.125, "0.125"),
            (0.0005, "0.001"),
            (0.0015, "0.002"),
            (1.0005, "1.000"),
            (0.9995, "1.000"),
            (1.0 / 3.0, "0.333"),
            (2.0625, "2.063"),
        ] {
            assert_eq!(three_decimals(value), text, "{value}");
        }
    }
}
