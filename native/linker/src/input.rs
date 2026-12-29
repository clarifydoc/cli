//! The input as it comes in: JSON texts, a line each, the parts one behind the other.

use crate::pass::lines;
use crate::{link, Done, Left, Output, Pass};
use model::{read, FileAnalysis, LinkerInput, Model, PluginFactsTable, Reader, Stored, SymbolLink};

/// The parts of the input, in the order in which they are handed over. A part of several lines may come in pieces, each of
/// which ends with a line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Part {
    /// The path of each analysis, in the order of the paths. A path in any other part that is none of these is no file.
    Paths,
    /// The analyses, in the same order.
    Analyses,
    /// The table of `pluginFactsTable` for the languages of the analyses.
    PluginFacts,
    /// The rest of `ChainInput`: its `analyses` are empty, its `pendingLinks` are left out.
    Rest,
    /// `ChainInput.pendingLinks`.
    PendingLinks,
}

/// What was read so far.
#[derive(Default)]
pub struct Input {
    model: Model,
    analyses: Vec<FileAnalysis>,
    plugins: Option<PluginFactsTable>,
    rest: Option<LinkerInput>,
    pending: Vec<SymbolLink>,
}

/// The whole input. It is never given back: the run borrows from it.
pub(crate) struct Facts {
    pub model: &'static Model,
    pub plugins: &'static PluginFactsTable,
    pub input: LinkerInput,
    pub pending: Vec<SymbolLink>,
}

impl Pass for Input {
    type Part = Part;
    const PARTS: &'static [Part] = &[Part::Paths, Part::Analyses, Part::PluginFacts, Part::Rest, Part::PendingLinks];

    fn take(&mut self, part: Part, piece: &[u8]) -> Done<()> {
        let model = &mut self.model;
        for line in lines(part, piece)? {
            match part {
                Part::Paths => Reader::new(line).text().map(|path| model.list_files([path.as_ref()])),
                Part::Analyses => read(model, line).map(|analysis| self.analyses.push(analysis)),
                Part::PluginFacts => read(model, line).map(|table| self.plugins = Some(table)),
                Part::Rest => read(model, line).map(|rest| self.rest = Some(rest)),
                Part::PendingLinks => read(model, line).map(|link| self.pending.push(link)),
            }
            .map_err(|why| match (part, self.analyses.len()) {
                (Part::Analyses, read) => format!("the analysis number {read} cannot be read: {why}"),
                _ => format!("{part:?} cannot be read: {why}"),
            })?;
        }
        Ok(())
    }

    fn run(self, left: &mut Left) -> Done<Output> {
        let (session, output) = link(self)?;
        left.session = Some(session);
        Ok(output)
    }
}

impl Input {
    /// Nothing more comes.
    pub(crate) fn whole(self) -> Done<Facts> {
        let Input { mut model, analyses, plugins, rest, pending } = self;
        if analyses.len() != model.files.len() {
            return Err(format!("{} analyses came for {} paths", analyses.len(), model.files.len()));
        }
        if let Some(at) = analyses.iter().zip(0..).position(|(analysis, at)| analysis.file_path.index() != at) {
            return Err(format!("the analysis number {at} does not have the path number {at}"));
        }
        let mut input = rest.ok_or("the input has no rest")?;
        let plugins = plugins.ok_or("the input has no facts of the plugins")?;
        input.analyses = FileAnalysis::arena_mut(&mut model).add(analyses);
        model.shrink();
        Ok(Facts { model: Box::leak(Box::new(model)), plugins: Box::leak(Box::new(plugins)), input, pending })
    }
}
