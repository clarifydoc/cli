//! What the declaration of a member says of its type before any class is looked up.

use crate::basics::names::{after_last, before_last};
use crate::classes::declaration::is_constructor;
use crate::Cx;
use js_regex::js_regex;
use link_api::Text;
use link_shared::written::{is_capitalized, is_one_word};
use model::{ClassInfo, FileId, FunctionInfo, ImportInfo, Str};

/// The member that a type names of the object itself (`self.Kit`: `Kit`), read off one of the words that the object has.
// port: src/core/symbol-linker.ts#ownMemberType@7338cd5ec8aa
pub(super) fn own_member_type(written: &str, is_head: impl Fn(&str) -> bool) -> Option<&str> {
    let (head, name) = written.split_once('.')?;
    (is_one_word(name) && is_head(head)).then_some(name)
}

/// The path of the class around the one at `path` (`Club::Kit`: `Club`), empty for one at the top.
// port: src/core/symbol-linker.ts#ownerOf@4e846fb202f7
pub(crate) fn owner_of(path: &str) -> &str {
    before_last(path, "::")
}

/// The type behind its package (`squad.Lineup`) that the last alias on the way to `followed` is written as; `None` where it is
/// written in another way.
// port: src/core/symbol-linker.ts#packageWrittenAlias@750205534bc3
pub(crate) fn package_written_alias<'w>(written: &'w str, followed: &str) -> Option<&'w str> {
    let found = js_regex!(r"^\*?([a-z_]\w*\.([A-Za-z_]\w*))(?:\[.*\])?$").exec(written, 0)?;
    let span = found.span(1).filter(|_| found.get(2) == Some(followed))?;
    Some(&written[span])
}

impl<'m> Cx<'_, 'm> {
    /// `name` in the class at the path `owner` (`X::Y`) is `X::Y::name` or `X::name` where such a nested class is declared: in
    /// another file than `file`, or in that one too where the plugin leaves the bare name as it is written (`bare`).
    /// `declaring` gives the files of a class.
    // port: src/core/symbol-linker.ts#nestedMemberType@726f2b976222
    pub(super) fn nested_member_type(self, owner: Text, name: Text, file: FileId, declaring: impl Fn(Text) -> Vec<FileId>, bare: bool) -> Option<Text> {
        let texts = &self.run.texts;
        let written = texts.get(name);
        if written.contains("::") || !is_capitalized(written) {
            return None;
        }
        let mut scope = texts.get(owner);
        while !scope.is_empty() {
            if let Some(nested) = texts.find(&[scope, "::", written].concat()) {
                let files = declaring(nested);
                if !files.is_empty() {
                    return (bare || !files.contains(&file)).then_some(nested);
                }
            }
            scope = owner_of(scope);
        }
        None
    }

    /// The type that a subclass hands its base for a field that the base sets from its constructor: `BaseHandler(Repo<T>
    /// repository) { _repository = repository; }` and `MatchHandler(MatchRepo matches) : base(matches)` make the `_repository`
    /// of the subclass a `MatchRepo`. `None` where a step is not stated.
    // port: src/core/symbol-linker.ts#handedType@86696fe79f6a
    pub(crate) fn handed_type(self, child: &ClassInfo, base: &ClassInfo, field: Text) -> Option<&'m str> {
        let (run, model) = (self.run, self.run.model());
        let handed = child.super_args(model)?.of(model);
        let given = self.own_value(base.field_values(model), field)?;
        let param = hole(run.texts.get(given))?;
        // The constructor of the class with a parameter of the name, and the place of that.
        let taking = |class: &ClassInfo, name: &str| -> Option<(&'m FunctionInfo, usize)> {
            let constructors = class.methods.of(model).iter().filter(|method| is_constructor(run, method, class));
            constructors.filter_map(|method| Some((method, method.params.of(model).iter().position(|param| run.text(param.name) == name)?))).next()
        };
        let (_, place) = taking(base, param)?;
        let passed = hole(run.text(*handed.get(place)?))?;
        let (constructor, place) = taking(child, passed)?;
        constructor.params.of(model)[place].r#type.map(|written: Str| run.text(written))
    }

    /// The type that an import of an alias names (`using LocalClubs = League.Interfaces.ClubRepo;`): the last name of its source.
    // port: src/core/symbol-linker.ts#aliasedType@fcf3dff241e7
    pub(super) fn aliased_type(self, file: FileId, name: Text) -> Text {
        self.run.imports_of(file).iter().find_map(|import| self.named_by_path(import, name)).unwrap_or(name)
    }

    /// The type that the import gives the name to by its path, where it binds the name alone and its source ends in a type.
    // port: src/core/symbol-linker.ts#namedByPath@d5b5a2c570a0
    pub(crate) fn named_by_path(self, import: &ImportInfo, local: Text) -> Option<Text> {
        let (run, specifiers) = (self.run, self.run.specifiers(import));
        let source = run.text(import.source);
        let alone = !import.is_namespace && specifiers.len() == 1 && specifiers.first() == Some(local);
        (alone && js_regex!(r"^[\w.]+\.[A-Z]\w*$").test(source)).then(|| run.texts.keep(after_last(source, ".")))
    }
}

/// The parameter that a text consists of (`${matches}`).
fn hole(text: &str) -> Option<&str> {
    let name = text.strip_prefix("${")?.strip_suffix('}')?;
    is_one_word(name).then_some(name)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, fields, function, list, params, with_run, Given};

    #[test]
    fn a_type_of_the_object_itself_names_its_member() {
        let own = |written| own_member_type(written, |head| head == "self" || head == "cls");
        assert_eq!(
            ["self.Kit", "cls.kit_2", "club.Kit", "self.Kit.Boot", "self.", "Kit", "self.Kit[]"].map(own),
            [Some("Kit"), Some("kit_2"), None, None, None, None, None]
        );
    }

    #[test]
    fn the_owner_of_a_path_is_what_stands_before_its_last_name() {
        assert_eq!(["Club::Kit::Boot", "Club::Kit", "Club", ""].map(owner_of), ["Club::Kit", "Club", "", ""]);
    }

    #[test]
    fn an_alias_is_read_behind_its_package_where_it_leads_to_the_name() {
        let named = |written| package_written_alias(written, "Lineup");
        assert_eq!(["squad.Lineup[Kind]", "*squad.Lineup", "squad.Lineup"].map(named), ["squad.Lineup", "squad.Lineup", "squad.Lineup"].map(Some));
        assert_eq!(["Lineup", "squad.Side", "Squad.Lineup", "[]squad.Lineup", "squad.Lineup[a\nb]", "a.squad.Lineup"].map(named), [None; 6]);
    }

    #[test]
    fn a_nested_class_is_found_from_the_innermost_owner_on() {
        with_run(Given { files: &[("kit.go", ""), ("club.go", "")], ..Given::default() }, |cx| {
            let [here, other] = ["club.go", "kit.go"].map(|path| cx.file_of(path));
            let declared = [("Garage::Bay::Crew", other), ("Garage::Crew", other), ("Garage::Lift", here)].map(|(name, file)| (cx.name(name), file));
            let declaring = |name| declared.iter().filter(|(known, _)| *known == name).map(|(_, file)| *file).collect::<Vec<_>>();
            let nested =
                |owner, name, bare| cx.nested_member_type(cx.name(owner), cx.name(name), here, declaring, bare).map(|name| cx.run.texts.get(name).to_string());
            assert_eq!(nested("Garage::Bay", "Crew", false).as_deref(), Some("Garage::Bay::Crew"));
            assert_eq!(nested("Garage::Bay::Door", "Crew", false).as_deref(), Some("Garage::Bay::Crew"));
            assert_eq!(nested("Garage", "Crew", false).as_deref(), Some("Garage::Crew"));
            // The file itself declares it: its own name is what the plugin wrote, where that is not the bare one.
            assert_eq!([nested("Garage", "Lift", false), nested("Garage", "Lift", true)], [None, Some("Garage::Lift".to_string())]);
            assert_eq!([nested("Garage", "crew", true), nested("Garage", "Bay::Crew", true), nested("Hall", "Crew", true)], [None, None, None]);
        });
    }

    #[test]
    fn a_subclass_hands_its_base_the_type_of_a_field() {
        let params = |rows: &[(&str, &str)]| {
            params(&rows.iter().map(|(name, r#type)| format!(r#"{{"name":"{name}","type":{type},"defaultValue":null}}"#)).collect::<Vec<_>>())
        };
        let made_by = |class: &str, rows: &[(&str, &str)]| function(class, [2, 3], &fields(&[r#""isConstructor":true"#, &params(rows)]));
        let base = class(
            "Base",
            [1, 9],
            &[made_by("Base", &[("log", r#""Log""#), ("repo", r#""Repo<T>""#)])],
            r#""fieldValues":{"_repo":"${repo}","_log":"log","_kit":"${kit}"}"#,
        );
        let child = class("Kits", [11, 19], &[made_by("Kits", &[("kits", r#""KitRepo""#)])], r#""superArgs":["${log}","${kits}"]"#);
        let short = class("Boots", [21, 29], &[made_by("Boots", &[("boots", "null")])], r#""superArgs":["${boots}"]"#);
        with_run(Given { files: &[("club.go", &list("classes", &[base, child, short]))], ..Given::default() }, |cx| {
            let [base, kits, boots] = cx.run.files()[0].classes.of(cx.run.model()) else { panic!("three classes") };
            let handed = |child, field| cx.handed_type(child, base, cx.name(field));
            assert_eq!(["_repo", "_log", "_kit", "_none"].map(|field| handed(kits, field)), [Some("KitRepo"), None, None, None]);
            assert_eq!([handed(boots, "_repo"), handed(base, "_repo")], [None, None]);
        });
    }

    #[test]
    fn an_import_of_an_alias_names_the_type_it_stands_for() {
        let imports = r#""imports":[{"source":"League.Interfaces.ClubRepo","specifiers":["LocalClubs"]},{"source":"League.Kits","specifiers":["Kits"],"isNamespace":true},
            {"source":"League.Interfaces.Both","specifiers":["One","Two"]},{"source":"league.kits","specifiers":["Boots"]}]"#;
        with_run(Given { files: &[("club.go", imports)], ..Given::default() }, |cx| {
            let named = ["LocalClubs", "Kits", "One", "Boots", "Car"].map(|name| cx.run.texts.get(cx.aliased_type(cx.file_of("club.go"), cx.name(name))));
            assert_eq!(named, ["ClubRepo", "Kits", "One", "Boots", "Car"]);
        });
    }
}
