//! Whether a call speaks of the class whose member it would reach by its name alone. A member that overrides the one of a
//! base is one of many: any value of the base answers the call.

use crate::basics::names::receiver_segment;
use crate::tables::{last_name_of, written_type_leaf};
use crate::{Cx, Res, Site};
use link_api::Text;
use link_shared::written::is_word;
use model::{said, trim, FileId};

/// Whether the name stands in the text with nothing of a longer name beside it.
fn names_whole(text: &str, name: &str) -> bool {
    let is_part = |c: char| is_word(c) || c == '$';
    text.match_indices(name).any(|(at, _)| !text[..at].ends_with(is_part) && !text[at + name.len()..].starts_with(is_part))
}

impl<'m> Cx<'_, 'm> {
    /// Whether the call speaks of the class that declares the overriding member `symbol`. Its receiver is named for the class;
    /// or it is `super` in a class that may stand below it; or its function hands a closure to one that calls it with the class
    /// (`eachCard { item in item.reload() }`).
    // port: src/core/symbol-linker.ts#overrideInSight@33fd922dd689
    pub(crate) fn override_in_sight(self, site: Site<'m>, parts: &[Text], symbol: Text) -> Res<bool> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let owner = texts.get(symbol).rsplit_once('.').map_or("", |(owner, _)| last_name_of(owner));
        let [.., receiver, _] = parts else { return Ok(false) };
        if owner.is_empty() {
            return Ok(false);
        }
        let receiver = texts.get(*receiver);
        let named = receiver_segment(receiver.split('(').next().unwrap_or(receiver));
        if self.names_class(texts.keep(owner), texts.keep(&named))? {
            return Ok(true);
        }
        if parts.len() != 2 {
            return Ok(false);
        }
        if trim(receiver) == "super" {
            let own = self.caller_class(site)?.and_then(Text::said);
            return own.map_or(Ok(true), |own| self.super_may_reach(site.file, own, owner));
        }
        let language = run.language_of(site.file);
        let Some(is_function_type) = run.ask(language).calls().map_or(Ok(None), |calls| calls.is_function_type())? else { return Ok(false) };
        let Some(caller) = self.find_enclosing_callable(site, site.symbol)? else { return Ok(false) };
        for handing in caller.of(model).calls.of(model) {
            if handing.line > site.line || handing.trailing_closure(model).is_none() {
                continue;
            }
            let written = run.text(handing.name);
            let Some(leaf) = texts.find(written.rsplit('.').next().unwrap_or(written)) else { continue };
            let Some(entry) = self.leaf_entry_for(self.tables.leaf_catalog.get(leaf), site.file, Some(language))? else { continue };
            let Some(taker) = self.enclosing_callable(entry.file, self.tables.symbols.numbered(entry.def).name)? else { continue };
            let takes_class = |written: &str| is_function_type(written) && names_whole(written, owner);
            if taker.of(model).params.of(model).iter().any(|param| said(param.r#type).is_some_and(|written| takes_class(run.text(written)))) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Whether `super` in the class may reach the class `owner`: the chain of its bases comes to it, or to a class whose own
    /// bases nobody knows. Refused only where the chain is known to end in the library without it.
    // port: src/core/symbol-linker.ts#superMayReach@22bc337c51fa
    fn super_may_reach(self, file: FileId, class: Text, owner: &str) -> Res<bool> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        let library = run.ask(run.language_of(file)).library_supertypes()?;
        let mut chain = vec![class];
        let mut next = 0;
        while let Some(at) = chain.get(next).copied() {
            next += 1;
            let declared = self.tables.class_files.of(at).iter().flat_map(|file| run.analysis(*file).classes.of(model));
            let extended = declared.filter(|class| run.class_name(class) == at).filter_map(|class| said(class.extends));
            let bases: Vec<&str> = extended.map(|base| written_type_leaf(run.text(base))).collect();
            if bases.contains(&owner) || (bases.is_empty() && library.is_none_or(|of| of(texts.get(at)).is_none())) {
                return Ok(true);
            }
            for base in bases {
                let base = texts.keep(base);
                if !chain.contains(&base) {
                    chain.push(base);
                }
            }
        }
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{borrowed, call, class, classes, fields, function, list, method, typed, with_run, Given};
    use link_api::{CallHooks, Hooks};

    static HOOKS: Hooks = Hooks {
        calls: &CallHooks { is_function_type: Some(|written| written.contains("->")), ..CallHooks::NONE },
        library_supertypes: Some(|name| match name {
            "Panel" => Some(vec!["Shape"]),
            "Shape" => Some(Vec::new()),
            _ => None,
        }),
        ..Hooks::NONE
    };

    /// Whether the call of this name in `ClubPage.play` speaks of `ClubCard`; `ClubPage` extends `base`.
    fn speaks(name: &str, base: &str, handing: &str, takes: &str) -> bool {
        let made = [call(name, 5, ""), handing.to_owned()];
        let play = function("play", [2, 9], &list("calls", &made.iter().filter(|call| !call.is_empty()).collect::<Vec<_>>()));
        let extends = |base: &str| if base.is_empty() { String::new() } else { format!(r#""extends":"{base}""#) };
        let page = classes(&[class("ClubPage", [1, 10], &[play], &extends(base)), class("Stand", [20, 22], &[], &extends("kit.ClubCard<Kit>"))]);
        let card = fields(&[
            &classes(&[class("ClubCard", [1, 9], &[method("reload", 3)], "")]),
            &list("functions", &[function("eachCard", [20, 21], &list("params", &[typed("visit", takes)]))]),
        ]);
        let files = [("page.go", page), ("card.go", card)];
        let loaded = r#""hasLoaded":{"librarySupertypes":true},"calls":{"has":{"isFunctionType":true}}"#;
        with_run(Given { hooks: &HOOKS, loaded, files: &borrowed(&files), ..Given::default() }, |cx| {
            let site = cx.site("page.go", "ClubPage.play", 5);
            let parts: Vec<Text> = name.split('.').map(|part| cx.name(part)).collect();
            cx.override_in_sight(site, &parts, cx.name("ClubCard.reload")).unwrap()
        })
    }

    #[test]
    fn a_receiver_that_is_named_for_the_class_speaks_of_it() {
        assert!(speaks("clubCard.reload", "", "", "Club"));
        assert!(speaks("page.clubCard(at: 0)?.reload", "", "", "Club"), "the last step, without its arguments");
        assert!(!speaks("page.reload", "", "", "Club"));
        with_run(Given { files: &[("page.go", "")], ..Given::default() }, |cx| {
            let site = Site::unwritten(cx.file_of("page.go"), Text::EMPTY, cx.name("clubCard.reload"), 1);
            let parts = ["clubCard", "reload"].map(|part| cx.name(part));
            assert!(!cx.override_in_sight(site, &parts, cx.name("reload")).unwrap(), "a function of no class");
        });
    }

    #[test]
    fn super_speaks_of_a_class_that_may_stand_above() {
        assert!(speaks("super.reload", "ClubCard", "", "Club"));
        assert!(speaks("super.reload", "Stand", "", "Club"), "above the base");
        assert!(speaks("super.reload", "", "", "Club"), "nobody knows what the class extends");
        assert!(speaks("super.reload", "Ground", "", "Club"), "nobody knows the base");
        assert!(!speaks("super.reload", "Panel", "", "Club"), "the chain ends in the library");
        assert!(!speaks("super.reload", "Shape", "", "Club"), "the library knows that the class has no base");
        assert!(!speaks("super.kit.reload", "ClubCard", "", "Club"), "a field of the base");
    }

    #[test]
    fn a_closure_that_is_called_with_the_class_speaks_of_it() {
        let handing = |line: u32, more: &str| call("page.eachCard", line, more);
        let closure = r#""trailingClosure":true"#;
        assert!(speaks("item.reload", "", &handing(4, closure), "(ClubCard) -> Void"));
        assert!(!speaks("item.reload", "", &handing(4, ""), "(ClubCard) -> Void"), "it hands no closure over");
        assert!(!speaks("item.reload", "", &handing(6, closure), "(ClubCard) -> Void"), "only after the call");
        assert!(!speaks("item.reload", "", &handing(4, closure), "ClubCard"), "the parameter is no function");
        assert!(!speaks("item.reload", "", &handing(4, closure), "(ClubCards) -> $ClubCard"), "a longer name");
    }
}
