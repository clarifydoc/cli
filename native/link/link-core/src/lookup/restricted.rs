//! Which types a file keeps to a part of the modules (`hiddenTypeLookup` of `src/core/symbol-linker.ts`).

use super::evidence::said;
use crate::tables::type_leaf;
use crate::{Cx, Res};
use link_api::{Cached, NumberTable, PerFile, Text};
use model::{FileId, ManifestFactsHas};
use std::rc::Rc;

/// How a file declares the types of one name.
struct TypeScope {
    /// The modules that its declarations are restricted to.
    kept: Vec<Text>,
    /// Whether one of them is restricted to none.
    open: bool,
    /// Whether the file only adds to a type that another one declares.
    part: bool,
}

pub(super) struct Known {
    scopes: PerFile<NumberTable<Text, TypeScope>>,
    /// The files that declare the type which a part of it in the file adds to.
    owners: Cached<(FileId, Text), Rc<[FileId]>>,
    /// By the file, the name of the type and the file that asks.
    hidden: Cached<(FileId, Text, FileId), bool>,
}

impl Known {
    pub(super) fn new(files: usize) -> Self {
        Known { scopes: PerFile::new(files), owners: Cached::default(), hidden: Cached::default() }
    }
}

impl<'r> Cx<'r, '_> {
    /// Whether the type of the file is kept from `from` by the module it is restricted to (`hiddenTypeLookup`): every
    /// declaration of the name in the file is, and no alias of the file hands it on under another name. A part that only
    /// adds to a type is hidden where every declaration of it is that its own file can name; where the project declares
    /// none, it adds to a type of a library and is open.
    // port: src/core/symbol-linker.ts#hiddenTypeLookup@60e6266def5d
    pub(crate) fn hidden_type(self, file: FileId, name: Text, from: FileId) -> Res<bool> {
        let run = self.run;
        let language = run.language_of(file);
        let restricts = || run.facts_for(language).is_some_and(|stated| stated.has.get(run.model(), ManifestFactsHas::SeesRestrictedMember).is_some());
        if file == from || language != run.language_of(from) || !restricts() {
            return Ok(false);
        }
        let Some(scope) = self.type_scopes(file).get(name).filter(|scope| !scope.open || scope.part) else { return Ok(false) };
        self.caches.lookup.restricted.hidden.get_or_try((file, name, from), || {
            if scope.part {
                let owners = self.owners_of_part(file, name)?;
                let mut hidden = !owners.is_empty();
                for owner in owners.iter() {
                    hidden = hidden && self.hidden_type(*owner, name, from)?;
                }
                return Ok(hidden);
            }
            let Some(sees) = run.ask(language).sees_restricted_member()? else { return Ok(false) };
            Ok(!scope.kept.iter().any(|module| sees(file, run.texts.get(*module), from, run.imports())))
        })
    }

    fn type_scopes(self, file: FileId) -> &'r NumberTable<Text, TypeScope> {
        let run = self.run;
        self.caches.lookup.restricted.scopes.of(file, || {
            let (model, file) = (run.model(), run.analysis(file));
            let aliases = file.type_aliases(model).unwrap_or_default().of(model);
            let aliased: Vec<&str> = aliases.iter().map(|alias| type_leaf(run.text(alias.r#type))).collect();
            let mut scopes: NumberTable<Text, TypeScope> = NumberTable::default();
            for class in file.classes.of(model) {
                let (name, extension) = (run.class_name(class), class.extension.is_some());
                let known = scopes.get(name);
                if known.is_some() && extension {
                    continue;
                }
                if known.is_none_or(|known| known.part) {
                    scopes.set(name, TypeScope { kept: Vec::new(), open: false, part: extension });
                }
                let scope = scopes.get_mut(name).expect("just set");
                match said(class.restricted_to.map(Text::from)).filter(|_| !aliased.contains(&run.texts.get(name))) {
                    Some(module) => scope.kept.push(module),
                    None => scope.open = true,
                }
            }
            scopes
        })
    }

    fn owners_of_part(self, file: FileId, name: Text) -> Res<Rc<[FileId]>> {
        let run = self.run;
        self.caches.lookup.restricted.owners.get_or_try((file, name), || {
            let mut owners = Vec::new();
            for other in run.imports().declared_by(run.texts.get(name)) {
                let same = *other != file && run.language_of(*other) == run.language_of(file);
                if same && self.type_scopes(*other).get(name).is_some_and(|scope| !scope.part) && !self.hidden_type(*other, name, file)? {
                    owners.push(*other);
                }
            }
            Ok(owners.into())
        })
    }
}

#[cfg(test)]
mod tests {
    use crate::tests::{with_run, Given};
    use link_api::Hooks;

    /// A module sees the files in the directory of its name.
    static HOOKS: Hooks = Hooks { sees_restricted_member: Some(|_, module, from, imports| imports.path(from).starts_with(module)), ..Hooks::NONE };

    #[test]
    fn a_type_is_hidden_outside_the_module_it_is_kept_to() {
        let files = [
            (
                "kit.rs",
                r#""classes":[{"name":"Ticket","restrictedTo":"home/"},{"name":"Pass","restrictedTo":"home/"},{"name":"Open"},
                {"name":"Twice","restrictedTo":"home/"},{"name":"Twice","restrictedTo":"away/"},{"name":"Half","restrictedTo":"home/"},{"name":"Half"}],
                "typeAliases":[{"name":"Entry","type":"kit::Pass"}]"#,
            ),
            ("away/a.rs", ""),
            ("home/part.rs", r#""classes":[{"name":"Ticket","extension":true},{"name":"Foreign","extension":true},{"name":"Open","extension":true}]"#),
            ("cup/part.rs", r#""classes":[{"name":"Ticket","extension":true}]"#),
        ];
        let stated = r#""has":{"seesRestrictedMember":true}"#;
        with_run(Given { language: "rust", hooks: &HOOKS, stated, files: &files, ..Given::default() }, |cx| {
            let hidden = |file: &str, name: &str, from: &str| cx.hidden_type(cx.file_of(file), cx.name(name), cx.file_of(from)).unwrap();
            assert_eq!(
                ["Ticket", "Pass", "Open", "Twice", "Half", "None"].map(|name| hidden("kit.rs", name, "away/a.rs")),
                [true, false, false, false, false, false]
            );
            assert_eq!([hidden("kit.rs", "Ticket", "home/part.rs"), hidden("kit.rs", "Ticket", "kit.rs")], [false; 2]);
            // A part is hidden as the declaration is that its own file can name.
            assert_eq!(["away/a.rs", "kit.rs"].map(|from| hidden("home/part.rs", "Ticket", from)), [true, false]);
            assert_eq!([hidden("home/part.rs", "Foreign", "away/a.rs"), hidden("home/part.rs", "Open", "away/a.rs")], [false; 2]);
            assert!(!hidden("cup/part.rs", "Ticket", "away/a.rs"), "its own file cannot name the declaration");
        });
        with_run(Given { language: "rust", files: &files, ..Given::default() }, |cx| {
            assert_eq!(cx.hidden_type(cx.file_of("kit.rs"), cx.name("Ticket"), cx.file_of("away/a.rs")), Ok(false), "the language has no such rule");
        });
    }
}
