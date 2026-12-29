//! The graph insights of `src/core/graph-insights.ts`: their input as it comes in, and their three steps, a pass each. They
//! read no session. The first one takes the whole input and leaves it for the other two.
//!
//! `src/core/graph-module.ts` is the other side. A file and a text go over once each, and after that as the place they have
//! in their list; what is a list of numbers goes over as such, four bytes each, the lowest first.

use crate::numbers::{numbers_in, Numbers};
use crate::pass::lines;
use crate::{Done, Left, Output, Pass};

use model::{Confidence, Kind, Reader, Writer};
use pass_graph::{blast_radius, communities, community_groups, god_nodes, suggest_questions, surprising_connections, with_reference_edges};
use pass_graph::{Affected, Communities, File, FileLink, Level, Names, QuestionKind, Reference, Risk, Row, SymbolUse};

/// The parts of the input. They may come in any order, and each in pieces.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GraphPart {
    /// The number of lines of each analyzed file, or -1 where it is not known.
    Lines,
    /// The links between files: source, target, proximity, confidence (its place in [`CONFIDENCE`]) and reason.
    FileLinks,
    /// The import graph: a file, how many it imports, and those.
    Imports,
    /// What files that are no code refer to: a file, how many references it has, and for each what it names and the sum of 1
    /// where that is there and 2 where it is a prerequisite.
    References,
    /// The links between symbols of two files: source, line, target, symbol, and 1 where the link is navigational.
    SymbolUses,
    /// The path of every file that anything names, a JSON text in a line each: the analyzed files first.
    Names,
    /// Every other text, in the same way: the reasons of the links between files, and the symbols.
    Texts,
}

const CONFIDENCE: [Option<Confidence>; 4] = [None, Some(Confidence::Extracted), Some(Confidence::Inferred), Some(Confidence::Ambiguous)];

/// How many god nodes, surprising connections and questions there are at most.
// port: src/core/graph-insights.ts#INSIGHT_LIMITS@afac0a825517
const LIMITS: [usize; 3] = [10, 5, 7];

/// What came in so far.
#[derive(Default)]
pub struct GraphInput {
    names: Vec<String>,
    texts: Vec<String>,
    numbers: [Vec<i32>; GraphInput::PARTS.len()],
}

impl Pass for GraphInput {
    type Part = GraphPart;
    const PARTS: &'static [GraphPart] = {
        use GraphPart::*;
        &[Lines, FileLinks, Imports, References, SymbolUses, Names, Texts]
    };

    fn take(&mut self, part: GraphPart, piece: &[u8]) -> Done<()> {
        let list = match part {
            GraphPart::Names => &mut self.names,
            GraphPart::Texts => &mut self.texts,
            _ => {
                self.numbers[part as usize].extend(numbers_in(piece));
                return Ok(());
            }
        };
        for line in lines(part, piece)? {
            list.push(Reader::new(line).text().map_err(|why| format!("{part:?} cannot be read: {why}"))?.into_owned());
        }
        Ok(())
    }

    fn run(self, left: &mut Left) -> Done<Output> {
        Ok(left.graph.insert(self.whole()?).communities())
    }
}

impl GraphInput {
    /// Nothing more comes.
    fn whole(self) -> Done<Graph> {
        // It is never given back: the names and the links borrow from it.
        let own: &'static Self = Box::leak(Box::new(self));
        let read = |part: GraphPart| Numbers::of(part, &own.numbers[part as usize]);
        let texts: Vec<&'static str> = own.texts.iter().map(String::as_str).collect();
        let file = |row: &mut Numbers| row.below(own.names.len()).map(File);

        let files = (0..).map(File).zip(&own.numbers[GraphPart::Lines as usize]).map(|(file, lines)| (file, u32::try_from(*lines).ok())).collect::<Vec<_>>();
        if files.len() > own.names.len() {
            return Err(format!("{} files came for {} names", files.len(), own.names.len()));
        }
        let links = read(GraphPart::FileLinks).rows(|row| {
            Ok(FileLink {
                source: file(row)?,
                target: file(row)?,
                proximity: row.next()?,
                confidence: CONFIDENCE[row.below(CONFIDENCE.len())? as usize],
                reason: texts[row.below(texts.len())? as usize],
            })
        })?;
        let imports = read(GraphPart::Imports).rows(|row| Ok((file(row)?, row.list(file)?)))?;
        let reference = |row: &mut Numbers| {
            let (to, flags) = (file(row)?, row.next()?);
            Ok(Reference { to, resolved: flags & 1 != 0, prerequisite: flags & 2 != 0 })
        };
        let references = read(GraphPart::References).rows(|row| Ok((file(row)?, row.list(reference)?)))?;
        let uses = read(GraphPart::SymbolUses).rows(|row| {
            Ok(SymbolUse { source: file(row)?, line: row.next()?, target: file(row)?, symbol: row.below(texts.len())?, navigational: row.next()? != 0 })
        })?;
        let names = Names::new(own.names.iter().map(String::as_str).collect());
        let communities = communities(&names, &analyzed(&files), &links);
        Ok(Graph { names, texts, files, links, imports, references, uses, communities })
    }
}

fn analyzed(files: &[(File, Option<u32>)]) -> Vec<File> {
    files.iter().map(|(file, _)| *file).collect()
}

/// What the insights are read from, and the communities that the last two steps ask for.
pub struct Graph {
    names: Names<'static>,
    texts: Vec<&'static str>,
    files: Vec<(File, Option<u32>)>,
    links: Vec<FileLink<'static>>,
    imports: Vec<Row>,
    references: Vec<(File, Vec<Reference>)>,
    uses: Vec<SymbolUse>,
    communities: Communities,
}

/// The second step.
#[derive(Default)]
pub struct Topology;

/// The third step.
#[derive(Default)]
pub struct BlastRadius;

impl Pass for Topology {
    type Part = ();
    const PARTS: &'static [()] = &[];

    fn run(self, left: &mut Left) -> Done<Output> {
        Ok(Graph::of(left)?.topology())
    }
}

impl Pass for BlastRadius {
    type Part = ();
    const PARTS: &'static [()] = &[];

    fn run(self, left: &mut Left) -> Done<Output> {
        Ok(Graph::of(left)?.blast_radius())
    }
}

// port: src/core/graph-insights.ts#insightSteps@089582083894
impl Graph {
    fn of(left: &Left) -> Done<&Self> {
        left.graph.as_ref().ok_or_else(|| "no graph is there yet".into())
    }

    /// `communities`: `[[file, …], cohesion]`, and `groups`: the group of each community.
    fn communities(&self) -> Output {
        let found = &self.communities;
        let mut output = Output::default();
        output.list("groups", community_groups(&self.names, &self.links, found), |w, group| w.whole((*group).into()));
        let rows: Vec<_> = found.files.iter().cloned().zip(found.cohesion.iter().copied()).collect();
        output.list("communities", rows, |w, (files, cohesion)| {
            w.open(Kind::List);
            file_list(w, files);
            w.item();
            w.fraction(*cohesion);
            w.close(Kind::List);
        });
        output
    }

    /// `godNodes`: `[file, degree]`, `surprises`: `[link, score, reason]`, and `questions`: `[kind, question, why]`.
    fn topology(&self) -> Output {
        let Graph { names, links, imports, communities: known, .. } = self;
        let [most_nodes, most_surprises, most_questions] = LIMITS;
        let files = analyzed(&self.files);
        let mut output = Output::default();
        output.list("godNodes", god_nodes(names, &files, imports, most_nodes), |w, (file, degree)| whole_list(w, [file.0, *degree]));
        output.list("surprises", surprising_connections(names, links, known, imports, most_surprises), |w, surprise| {
            w.open(Kind::List);
            [surprise.link as i64, surprise.score.into()].into_iter().for_each(|number| {
                w.item();
                w.whole(number);
            });
            w.item();
            w.text(&surprise.reason);
            w.close(Kind::List);
        });
        output.list("questions", suggest_questions(names, &files, links, known, imports, most_questions), |w, question| {
            w.open(Kind::List);
            for text in [kind_name(question.kind), &question.question, &question.why] {
                w.item();
                w.text(text);
            }
            w.close(Kind::List);
        });
        output
    }

    /// `blastRadius`: the fields of [`Affected`] in their order, those of a symbol and of the burden as lists of their own.
    fn blast_radius(&self) -> Output {
        let graph = with_reference_edges(&self.names, &self.imports, &self.references);
        let mut output = Output::default();
        output.list("blastRadius", blast_radius(&self.names, &graph, &self.files, &self.uses, &self.texts), affected);
        output
    }
}

fn kind_name(kind: QuestionKind) -> &'static str {
    match kind {
        QuestionKind::AmbiguousEdge => "ambiguous-edge",
        QuestionKind::BridgeNode => "bridge-node",
        QuestionKind::IsolatedNode => "isolated-node",
        QuestionKind::LowCohesion => "low-cohesion",
    }
}

fn whole_list(w: &mut Writer, numbers: impl IntoIterator<Item = u32>) {
    w.open(Kind::List);
    for number in numbers {
        w.item();
        w.whole(number.into());
    }
    w.close(Kind::List);
}

/// The next item of a list: files.
fn file_list(w: &mut Writer, files: &[File]) {
    w.item();
    whole_list(w, files.iter().map(|file| file.0));
}

fn affected(w: &mut Writer, row: &Affected) {
    let whole = |w: &mut Writer, number: usize| {
        w.item();
        w.whole(number as i64);
    };
    w.open(Kind::List);
    [row.file.at(), row.direct, row.transitive].into_iter().for_each(|number| whole(w, number));
    w.item();
    w.fraction(row.impact);
    whole(w, row.centrality);
    w.item();
    w.text(match row.level {
        Level::Low => "low",
        Level::Medium => "medium",
        Level::High => "high",
        Level::Critical => "critical",
    });
    [&row.affected, &row.further, &row.depends_on].into_iter().for_each(|files| file_list(w, files));
    w.item();
    w.open(Kind::List);
    for usage in &row.symbols {
        w.item();
        whole_list(w, [usage.symbol, usage.used_by as u32].into_iter().chain(usage.callers.iter().flat_map(|(file, line)| [file.0, *line])));
    }
    w.close(Kind::List);
    w.item();
    w.text(match row.risk {
        Risk::Safe => "safe",
        Risk::Moderate => "moderate",
        Risk::Dangerous => "dangerous",
    });
    whole(w, row.depth);
    w.item();
    w.boolean(row.infra);
    whole(w, row.burden.files);
    for number in [row.burden.lines, row.burden.tokens()] {
        w.item();
        match number {
            Some(number) => w.whole(number as i64),
            None => w.null(),
        }
    }
    w.close(Kind::List);
}
