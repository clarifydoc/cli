//! What a change of a file reaches, over its imports and the links to its symbols.

use crate::{rounded, File, Names, Row};
use lookup::LookupMap;
use model::compare;

// port: src/core/blast-radius.ts#AFFECTED_LIST_CAP@dbe0fe823d2d
const AFFECTED_LIST_CAP: usize = 500;
// port: src/core/blast-radius.ts#TRANSITIVE_LIST_CAP@9750693e08b7
const TRANSITIVE_LIST_CAP: usize = 50;
// port: src/core/blast-radius.ts#CALLERS_LIST_CAP@f8a33d17cf52
const CALLERS_LIST_CAP: usize = 10;
// port: src/core/blast-radius.ts#CONTEXT_HOPS@e4fa86325a06
const CONTEXT_HOPS: usize = 2;
// port: src/core/blast-radius.ts#TOKENS_PER_LINE@5bba690902e1
const TOKENS_PER_LINE: u64 = 10;
/// How far a change is followed.
const MAX_DEPTH: usize = 8;

/// The use of a symbol of one file in another, or in the same one (`SymbolLink`).
#[derive(Clone, Copy, Debug)]
pub struct SymbolUse {
    pub source: File,
    pub line: u32,
    pub target: File,
    /// The number of the symbol's name in the table of the caller.
    pub symbol: u32,
    /// It leads a reader from a declaration to a definition, and nothing depends on it.
    pub navigational: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Level {
    Low,
    Medium,
    High,
    Critical,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Risk {
    Safe,
    Moderate,
    Dangerous,
}

/// Who uses a symbol: how many places, and the first of them.
#[derive(Clone, Debug, PartialEq)]
pub struct SymbolUsage {
    pub symbol: u32,
    pub used_by: usize,
    pub callers: Vec<(File, u32)>,
}

/// What an editor has to know to change a file: the files two steps around it, and their lines, where any are known.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Burden {
    pub files: usize,
    pub lines: Option<u64>,
}

impl Burden {
    pub fn tokens(self) -> Option<u64> {
        self.lines.map(|lines| lines * TOKENS_PER_LINE)
    }
}

/// What a change of a file reaches (`BlastRadiusInfo`). The counts are whole, the lists are cut.
#[derive(Clone, Debug, PartialEq)]
pub struct Affected {
    pub file: File,
    pub direct: usize,
    pub transitive: usize,
    pub impact: f64,
    pub centrality: usize,
    pub level: Level,
    pub affected: Vec<File>,
    pub further: Vec<File>,
    pub depends_on: Vec<File>,
    pub symbols: Vec<SymbolUsage>,
    pub risk: Risk,
    pub depth: usize,
    /// It is not read as code, and is here only because something refers to it or it refers to something.
    pub infra: bool,
    pub burden: Burden,
}

/// The import graph from both ends. Only its own files are nodes.
struct Edges {
    /// Every file of the graph, in the order in which it comes first.
    files: Vec<File>,
    forward: Vec<Vec<File>>,
    reverse: Vec<Vec<File>>,
}

impl Edges {
    // port: src/core/blast-radius.ts#indexGraph@fb15da5460dc
    fn of(names: &Names, graph: &[Row]) -> Self {
        let mut edges = Edges { files: Vec::new(), forward: vec![Vec::new(); names.len()], reverse: vec![Vec::new(); names.len()] };
        let mut known = vec![false; names.len()];
        for (source, targets) in graph {
            for file in std::iter::once(source).chain(targets) {
                if !std::mem::replace(&mut known[file.at()], true) {
                    edges.files.push(*file);
                }
            }
            edges.forward[source.at()].clone_from(targets);
            for target in targets {
                // A target that a row names again has this source at the end already.
                let back = &mut edges.reverse[target.at()];
                if back.last() != Some(source) {
                    back.push(*source);
                }
            }
        }
        edges
    }
}

/// Which files a walk has met: those that carry its number, so that the next walk begins without a mark.
struct Met {
    walk: u32,
    of: Vec<u32>,
}

impl Met {
    fn over(count: usize) -> Self {
        Met { walk: 0, of: vec![0; count] }
    }

    /// Whether this walk meets the file for the first time.
    fn first(&mut self, file: File) -> bool {
        std::mem::replace(&mut self.of[file.at()], self.walk) != self.walk
    }
}

/// How dangerous a change is, by those who depend on the file and those it depends on.
// port: src/core/blast-radius.ts#importGraphRisk@1837bc21beb3
fn import_graph_risk(direct: usize, transitive: usize, depends_on: usize) -> Risk {
    let score = (direct as f64 + transitive as f64 * 0.3) * 2.0 + depends_on as f64;
    if score >= 15.0 || (direct >= 6 && depends_on >= 3) {
        Risk::Dangerous
    } else if score >= 5.0 || direct >= 3 {
        Risk::Moderate
    } else {
        Risk::Safe
    }
}

/// What lies two steps around a file, in both directions.
// port: src/core/blast-radius.ts#contextBurdenFor@b5b87570d98a
fn context_burden(start: File, edges: &Edges, lines: &[Option<u32>], met: &mut Met, visited: &mut Vec<File>) -> Burden {
    met.walk += 1;
    met.first(start);
    visited.clear();
    visited.push(start);
    let mut from = 0;
    for _ in 0..CONTEXT_HOPS {
        let to = visited.len();
        for at in from..to {
            let file = visited[at].at();
            visited.extend(edges.forward[file].iter().chain(&edges.reverse[file]).copied().filter(|next| met.first(*next)));
        }
        from = to;
    }
    let known = visited.iter().filter_map(|file| lines[file.at()]).map(u64::from);
    Burden { files: visited.len() - 1, lines: known.reduce(|sum, lines| sum + lines) }
}

/// Who uses the symbols of each file, by its number: the most used symbol first. A place that uses one twice is one place.
fn usage(names: &Names, uses: &[SymbolUse], symbols: &[&str]) -> Vec<Vec<SymbolUsage>> {
    let uses: Vec<_> = uses.iter().filter(|link| link.source != link.target && !link.navigational).collect();
    let mut places: Vec<_> = uses.iter().map(|link| (link.target, link.symbol, false, names.rank(link.source), link.line)).collect();
    // TypeScript keeps the places it has seen under `file::symbol`, so two symbols whose texts come to the same share them,
    // and the place counts for the first: `goal` in `club::home` and `home::goal` in `club`. That takes a path with `::`,
    // or one that ends in `:`.
    if uses.iter().map(|link| names.path(link.target)).any(|path| path.contains("::") || path.ends_with(':')) {
        let mut seen: LookupMap<(String, File, u32), (File, u32)> = LookupMap::new();
        for (link, place) in uses.iter().zip(&mut places) {
            let own = (link.target, link.symbol);
            let key = format!("{}::{}", names.path(link.target), symbols[link.symbol as usize]);
            place.2 = *seen.entry((key, link.source, link.line)).or_insert(own) != own;
        }
    }
    places.sort_unstable();
    places.dedup();

    let mut by_file: Vec<Vec<SymbolUsage>> = vec![Vec::new(); names.len()];
    for of_symbol in places.chunk_by(|a, b| (a.0, a.1) == (b.0, b.1)) {
        let (target, symbol, ..) = of_symbol[0];
        let callers = || of_symbol.iter().filter(|(_, _, taken, ..)| !taken).map(|(.., rank, line)| (names.ranked(*rank), *line));
        by_file[target.at()].push(SymbolUsage { symbol, used_by: callers().count(), callers: callers().take(CALLERS_LIST_CAP).collect() });
    }
    for usages in &mut by_file {
        usages.sort_unstable_by(|a, b| b.used_by.cmp(&a.used_by).then_with(|| compare(symbols[a.symbol as usize], symbols[b.symbol as usize])));
    }
    by_file
}

/// What a change of each file of the graph reaches, the widest first. `files` are those that are read as code, with their
/// lines; `symbols` are the names that a use gives by number, each there once.
// port: src/core/blast-radius.ts#analyzeBlastRadius@72849d0c9402
pub fn blast_radius(names: &Names, graph: &[Row], files: &[(File, Option<u32>)], uses: &[SymbolUse], symbols: &[&str]) -> Vec<Affected> {
    let edges = Edges::of(names, graph);
    let mut usage = usage(names, uses, symbols);
    let (mut lines, mut code) = (vec![None; names.len()], vec![false; names.len()]);
    for (file, count) in files {
        (lines[file.at()], code[file.at()]) = (*count, true);
    }
    let (mut met, mut near) = (Met::over(names.len()), Met::over(names.len()));
    let (mut queue, mut around): (Vec<File>, Vec<File>) = (Vec::new(), Vec::new());

    let of_file = |file: &File| {
        let direct = &edges.reverse[file.at()];
        met.walk += 1;
        met.first(*file);
        queue.clear();
        queue.extend(direct);
        direct.iter().for_each(|dependent| {
            met.first(*dependent);
        });
        let mut impact = direct.len() as f64;
        let mut depth = usize::from(!direct.is_empty());
        // The queue holds one depth behind the other.
        let mut from = 0;
        while depth > 0 && depth < MAX_DEPTH {
            let to = queue.len();
            for at in from..to {
                for next in &edges.reverse[queue[at].at()] {
                    if met.first(*next) {
                        impact += 1.0 / (depth as f64 + 1.0);
                        queue.push(*next);
                    }
                }
            }
            if queue.len() == to {
                break;
            }
            (from, depth) = (to, depth + 1);
        }
        let further = &queue[direct.len()..];

        let depends_on = names.sorted(&edges.forward[file.at()]);
        let symbols = std::mem::take(&mut usage[file.at()]);
        let (direct_count, exported) = (direct.len(), symbols.len());
        let level = match () {
            _ if direct_count >= 8 || exported >= 5 => Level::Critical,
            _ if direct_count >= 4 || exported >= 3 => Level::High,
            _ if direct_count >= 2 || exported >= 1 => Level::Medium,
            _ => Level::Low,
        };
        let infra = !code[file.at()];
        let mut affected = names.sorted(direct);
        affected.truncate(AFFECTED_LIST_CAP);
        Affected {
            file: *file,
            direct: direct_count,
            transitive: further.len(),
            impact: rounded(impact, 10.0),
            centrality: direct_count + depends_on.len() + symbols.iter().map(|usage| usage.used_by).sum::<usize>(),
            level: if infra { Level::Low } else { level },
            affected,
            further: names.sorted(&further[..further.len().min(TRANSITIVE_LIST_CAP)]),
            risk: if infra { Risk::Safe } else { import_graph_risk(direct_count, further.len(), depends_on.len()) },
            depends_on,
            symbols,
            depth,
            infra,
            burden: context_burden(*file, &edges, &lines, &mut near, &mut around),
        }
    };
    let mut all: Vec<Affected> = edges.files.iter().map(of_file).collect();
    all.sort_unstable_by(|a, b| b.impact.total_cmp(&a.impact).then_with(|| names.rank(a.file).cmp(&names.rank(b.file))));
    all
}
