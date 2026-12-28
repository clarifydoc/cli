use crate::classes::{plain_symbol, Hit};
use crate::shape::names_twin;
use crate::{Cx, Link, LinkForm, Res, Site};
use model::{Confidence, SymbolLinkStrategy};

impl<'m> Cx<'_, 'm> {
    /// The link of the call to a definition, as every rule makes it (`callLink`).
    // port: src/core/symbol-linker.ts#callLink@0c2d787decc5
    pub(crate) fn call_link(self, site: Site<'m>, target: impl Into<Hit>, confidence: Confidence, strategy: SymbolLinkStrategy) -> Link {
        Link { confidence: Some(confidence), form: LinkForm::Made, ..Link::direct(site, target.into()).by(strategy) }
    }

    /// `mkLink` of `resolveCallToDefinitionBody`: the same with the call's column, and led on to the constructor where the call
    /// builds the class it names. Where the TypeScript hands `mkLink` to a function, that function is given `site` and asks this.
    pub(crate) fn make_link(self, site: Site<'m>, target: impl Into<Hit>, confidence: Confidence, strategy: SymbolLinkStrategy) -> Res<Link> {
        self.finished(site, Link { source_column: site.column, ..self.call_link(site, target, confidence, strategy) })
    }

    fn finished(self, site: Site<'m>, link: Link) -> Res<Link> {
        // A name that a route refers to is the class, not a construction.
        let made = if site.reference { link } else { self.construction_link(link, site)? };
        // The construction reads the target as the key of its class; the link spells the class, and its line says which of two.
        let spelled = self.run.texts.get(made.target_symbol);
        if site.of_route || !names_twin(spelled) {
            return Ok(made);
        }
        Ok(Link { target_symbol: self.run.texts.keep(&plain_symbol(spelled)), ..made })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{calls, function, list, with_run, Given};
    use model::SymbolLinkRelation;

    #[test]
    fn a_link_spells_the_class_and_has_the_column_of_the_call() {
        let play = list("functions", &[function("play", [1, 9], &calls("Garage.park", 5, r#""column":3"#))]);
        with_run(Given { files: &[("src/club.ts", &play)], ..Given::default() }, |cx| {
            let site = cx.site("src/club.ts", "play", 5);
            let target = |symbol: &str| (site.file, cx.name(symbol), 12);
            let make = |symbol: &str| cx.make_link(site, target(symbol), Confidence::Inferred, SymbolLinkStrategy::ClassName).unwrap();
            let link = make("Garage@L12.park");
            assert_eq!((link.target_symbol, link.target_line, link.source_column), (cx.name("Garage.park"), 12, model::Num::new(3)));
            assert_eq!((link.confidence, link.relation, link.form), (Some(Confidence::Inferred), SymbolLinkRelation::Calls, LinkForm::Made));
            assert_eq!(make("Garage.park"), link);
            let of_route =
                cx.make_link(Site { of_route: true, ..site }, target("Garage@L12.park"), Confidence::Inferred, SymbolLinkStrategy::ClassName).unwrap();
            assert_eq!(of_route.target_symbol, cx.name("Garage@L12.park"), "a route's own search has the key as it is");
            let bare = cx.call_link(site, target("Garage.park"), Confidence::Inferred, SymbolLinkStrategy::ClassName);
            assert_eq!(bare, Link { source_column: None, ..link });
        });
    }
}
