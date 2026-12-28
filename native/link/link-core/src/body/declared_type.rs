//! The type that the receiver is declared with (strategy 2).

use super::{Asked, Found, Step};
use crate::rules::Declarer;
use crate::{Cx, Link, Res, Site};
use model::{Confidence, FileId, SymbolLinkStrategy};
use std::ops::ControlFlow;

impl<'m> Cx<'_, 'm> {
    /// The member of the type that a field, a parameter or a local on the way to it is declared with.
    pub(super) fn by_the_declared_type(self, site: Site<'m>, asked: &Asked<'m>, found: Found) -> Res<Step<Found>> {
        Ok(match self.through_declared_type(site, asked)? {
            Some(link) => ControlFlow::Break(Some(self.confirmed_by_the_path(site, asked, asked.cross_file.then_some(found.file), link)?)),
            None => ControlFlow::Continue(found),
        })
    }

    /// The link of a chain that is typed step by step (`Club.builder().name(x).city(y)`), sure where it leads to the member that
    /// the written name alone states: the chain only confirms it. A target that only the chain finds stays inferred. `imported` is
    /// the file that the call's import leads to.
    pub(super) fn confirmed_by_the_path(self, site: Site<'m>, asked: &Asked<'m>, imported: Option<FileId>, link: Link) -> Res<Link> {
        let texts = &self.run.texts;
        let is_guess = link.confidence == Some(Confidence::Inferred) && link.strategy == SymbolLinkStrategy::Injection;
        if !is_guess || !texts.get(site.name).contains(')') {
            return Ok(link);
        }
        let parts = asked.parts(self);
        let leaf = *parts.last().expect("a name has a part");
        // A chain that begins with a whole package path names its class as it is written: the file of that class stands in for
        // the one of an import.
        let file = match imported {
            Some(file) => Some(file),
            None => self.package_path_chain_file(site.file, parts, self.shadowed_locally(site.file, site.symbol, parts[0])?)?,
        };
        let Some(file) = file else { return Ok(link) };
        let symbols = &self.tables.symbols;
        let mut path = texts.get(site.name);
        for behind in 1..parts.len() {
            path = path.split_once('.').map_or("", |(_, rest)| rest);
            let stated = texts.find(path).and_then(|path| symbols.get(file, path)).or_else(|| symbols.get(file, leaf));
            // Two classes of the file declare the leaf: the path that is written names the one it is of.
            let is_open = stated.is_none() && behind == parts.len() - 1 && parts.len() > 2 && symbols.several_declared(file, leaf);
            let declarer = || is_open.then(|| self.declarer_under_written_path(file, parts, leaf, Declarer::OwnOrInside)).flatten();
            let Some(stated) = stated.copied().or_else(declarer) else { continue };
            if file == link.target_file && stated.name == link.target_symbol && !self.receiver_type_refuses(site, leaf, (file, stated.name))? {
                return Ok(Link { confidence: Some(Confidence::Extracted), ..link.by(SymbolLinkStrategy::DeepQualified) });
            }
            break;
        }
        Ok(link)
    }
}
