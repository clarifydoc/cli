//! What builds an object, and which class it is of.

use crate::basics::names::last_step;
use crate::catalogs::class_catalog::own_constructor;
use crate::classes::plain_symbol;
use crate::link::relation_for_strategy;
use crate::{Cx, Link, Res, Site, TypeRef};
use link_api::Text;
use model::{is_space, CallInfoConstruction, ClassInfo, Language, Str, SymbolLinkStrategy};

impl<'m> Cx<'_, 'm> {
    /// The names of the calls on a class that build one.
    // port: src/core/symbol-linker.ts#constructorCallsOf@8ad59415fd58
    pub(super) fn constructor_calls_of(self, language: Option<Language>) -> &'m [Str] {
        let facts = language.and_then(|language| self.run.facts_for(language));
        facts.and_then(|facts| facts.constructor_calls).unwrap_or_default().of(self.run.model())
    }

    /// Whether the name is one that builds an object, compared as the language compares names.
    // port: src/core/symbol-linker.ts#isConstructorCall@1c4d96c7d397
    pub(crate) fn is_constructor_call(self, language: Option<Language>, name: Text) -> Res<bool> {
        let calls = self.constructor_calls_of(language);
        Ok(language.is_some_and(|language| calls.iter().any(|call| self.same_name(language, Text::from(*call), name))))
    }

    /// A link that a call which names a class (`Player("Nine", 9)`, `new Player(…)`) has to the class itself, moved to the
    /// constructor that the class declares. A class without one keeps it, and so does what names a class without calling it: no
    /// arguments are read there. A literal of a struct (`Club{…}`) builds the struct itself.
    // port: src/core/symbol-linker.ts#constructionLink@ccfcfef780bb
    pub(crate) fn construction_link(self, link: Link, site: Site<'m>) -> Res<Link> {
        self.construction_of(link, site, self.class_info(TypeRef { name: link.target_symbol, file: link.target_file }))
    }

    /// The same, where who asks knows which record of the class the link stands on.
    pub(crate) fn construction_of(self, link: Link, site: Site<'m>, class: Option<&ClassInfo>) -> Res<Link> {
        let (run, call) = (self.run, site.call);
        let written = run.texts.get(site.name);
        let spelled_new = behind_new(written);
        let is_literal = call.construction(run.model()) == Some(CallInfoConstruction::Literal);
        let counted = call.arg_count.is_some() && call.arg_count_approximate.is_none();
        if !is_literal && !counted && spelled_new.is_none() {
            return Ok(link);
        }
        let Some(class) = class else { return Ok(link) };
        let target = plain_symbol(run.texts.get(link.target_symbol));
        let class_leaf = leaf_of(&target, false);
        if is_literal {
            let strategy = SymbolLinkStrategy::Constructor;
            let is_built = leaf_of(written, false) == class_leaf;
            return Ok(if is_built { Link { strategy, relation: relation_for_strategy(strategy), ..link } } else { link });
        }
        let name = spelled_new.unwrap_or(written);
        let leaf = leaf_of(name.split('<').next().unwrap_or_default(), true);
        if leaf.is_empty() || leaf != class_leaf {
            return Ok(link);
        }
        let Some(constructor) = own_constructor(run, class, run.language_of(link.target_file), spelled_new.is_some()) else { return Ok(link) };
        self.on_constructor(link, run.class_name(class), (constructor.name.into(), constructor.line))
    }
}

/// What a call that is spelled `new Player` builds: `/^new\s+/i` is taken off. `None` for any other call.
pub(crate) fn behind_new(name: &str) -> Option<&str> {
    let (word, rest) = name.split_at_checked(3)?;
    let is_new = word.eq_ignore_ascii_case("new") && rest.starts_with(is_space);
    is_new.then(|| rest.trim_start_matches(is_space))
}

/// The last name of a path that `.` or `::` parts, and a `\` where the language has one.
fn leaf_of(path: &str, or_backslash: bool) -> &str {
    let leaf = last_step(path);
    if or_backslash {
        leaf.rsplit('\\').next().unwrap_or_default()
    } else {
        leaf
    }
}

#[cfg(test)]
mod tests {
    use crate::tests::{calls, class, classes, function, list, with_run, Given};
    use model::{Confidence, Language, SymbolLinkStrategy};

    #[test]
    fn a_link_to_a_class_moves_to_its_constructor() {
        let club = |methods: &[String]| classes(&[class("Club", [20, 28], methods, "")]);
        let (built, bare) = (club(&[function("constructor", [21; 2], "")]), club(&[]));
        let of = |name: &str, more: &str, club: &str| {
            let own = list("functions", &[function("play", [1, 9], &calls(name, 5, more))]);
            with_run(Given { files: &[("a.go", &own), ("b.go", club)], ..Given::default() }, |cx| {
                let site = cx.site("a.go", "play", 5);
                let link = cx.make_link(site, (cx.file_of("b.go"), cx.name("Club"), 20), Confidence::Inferred, SymbolLinkStrategy::ImportFile).unwrap();
                let link = cx.construction_link(link, site).unwrap();
                format!("{}:{} {:?}", cx.run.texts.get(link.target_symbol), link.target_line, link.strategy)
            })
        };
        let (moved, stays) = ("Club.constructor:21 Constructor", "Club:20 ImportFile");
        let counted = r#""argCount":0"#;
        assert_eq!([of("Club", counted, &built), of("home.Club", counted, &built), of("Club<Kit>", counted, &built)], [moved; 3]);
        assert_eq!(of("new Club", "", &built), moved, "`new` says it without its arguments");
        assert_eq!([of("Club", "", &built), of("Club", counted, &bare), of("Kit", counted, &built)], [stays; 3]);
        assert_eq!(of("Club", r#""argCount":0,"argCountApproximate":true"#, &built), stays, "no arguments are read there");
        let literal = r#""argCount":0,"construction":"literal""#;
        assert_eq!([of("Club", literal, &built), of("Kit", literal, &built)], ["Club:20 Constructor", stays], "a literal builds the struct itself");
    }

    #[test]
    fn a_name_builds_an_object_where_the_language_says_so() {
        let ask = |stated: &str, name: &str| {
            with_run(Given { language: "ruby", stated, files: &[("club.rb", "")], ..Given::default() }, |cx| {
                assert_eq!(cx.is_constructor_call(None, cx.name(name)), Ok(false));
                assert_eq!(cx.is_constructor_call(Some(Language::Go), cx.name(name)), Ok(false));
                cx.is_constructor_call(Some(Language::Ruby), cx.name(name)).unwrap()
            })
        };
        let new = r#""constructorCalls":["build","new"]"#;
        assert_eq!([ask(new, "new"), ask(new, "New"), ask("", "new")], [true, false, false]);
        assert!(ask(&format!(r#"{new},"caseInsensitiveNames":true"#), "New"));
    }
}
