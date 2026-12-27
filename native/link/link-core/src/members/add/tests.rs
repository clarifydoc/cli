use crate::members::types::{member_types, tests::rows};
use crate::tests::{class, fields, function, list, with_run, Given};
use link_api::{Hooks, ImportedFile};

/// An import names the file of its path.
static HOOKS: Hooks = Hooks { imported_file: Some(|_, source, cx| cx.file(source).map_or(ImportedFile::Unknown, ImportedFile::At)), ..Hooks::NONE };

/// The rows of the table over files of a language that states this.
fn members(stated: &str, files: &[(&str, &str)]) -> Vec<String> {
    let stated = fields(&[r#""has":{"importedFile":true}"#, stated]);
    with_run(Given { language: "typescript", hooks: &HOOKS, stated: &stated, files, ..Given::default() }, rows)
}

fn property(name: &str, written: &str, more: &str) -> String {
    let own = format!(r#""name":"{name}","type":"{written}","visibility":null,"isStatic":false,"isReadonly":false"#);
    format!("{{{}}}", fields(&[&own, more]))
}

/// A class whose properties are these names with their types.
fn typed(name: &str, lines: [u32; 2], properties: &[(&str, &str)], more: &str) -> String {
    let properties: Vec<String> = properties.iter().map(|(name, written)| property(name, written, "")).collect();
    class(name, lines, &[], &fields(&[&list("properties", &properties), more]))
}

fn classes(rows: &[String]) -> String {
    list("classes", rows)
}

fn bare(name: &str) -> String {
    classes(&[class(name, [1, 9], &[], "")])
}

fn import(source: &str, more: &str) -> String {
    format!("{{{}}}", fields(&[&format!(r#""source":"{source}""#), more]))
}

#[test]
fn a_member_has_the_class_that_its_type_names() {
    let club = classes(&[typed("Club", [1, 9], &[("kit", "Kit"), ("boot", "Boot"), ("same", "Kit")], "")]);
    let rows = members("", &[("club.ts", &club), ("kit.ts", &bare("Kit"))]);
    assert_eq!(rows, ["club.ts Club: kit:Kit@kit.ts boot:Boot same:Kit@kit.ts"]);
}

#[test]
fn a_type_with_arguments_is_kept_as_it_is_written_and_where() {
    let club = classes(&[typed("Club", [1, 9], &[("kits", "Shelf<Kit>"), ("kit", "Kit")], "")]);
    with_run(Given { language: "typescript", files: &[("club.ts", &club)], ..Given::default() }, |cx| {
        let made = member_types(cx).unwrap();
        let members = made.types.of(cx.file_of("club.ts"), cx.name("Club")).unwrap();
        let written = ["kits", "kit"].map(|name| made.points.of(*members.get(cx.name(name)).unwrap()));
        let written = written.map(|point| (point.written.map(|written| cx.run.texts.get(written)), point.written_in));
        assert_eq!(written, [(Some("Shelf<Kit>"), Some(cx.file_of("club.ts"))), (None, None)]);
    });
}

#[test]
fn a_type_behind_its_owner_is_never_a_namesake_of_another_file() {
    const PATHS: &str = r#""ownerPathTypes":true"#;
    let held = |owner: &str| classes(&[class(owner, [1, 9], &[], ""), class("Entry", [2, 3], &[], "")]);
    let club = classes(&[typed("Club", [1, 9], &[("home", "Home.Entry"), ("none", "Hall.Entry")], "")]);
    let files = [("club.ts", &*club), ("home.ts", &*held("Home")), ("away.ts", &*held("Away"))];
    assert_eq!(members(PATHS, &files), ["club.ts Club: home:Entry@home.ts none:Hall.Entry"]);
    // Where namespaces may stand in front, a path that no class bears out is read by its last name.
    let spaces = fields(&[PATHS, r#""ownerPathNamespaces":true"#]);
    let club = classes(&[typed("Club", [1, 9], &[("home", "League.Home.Entry"), ("kit", "League.Kit")], "")]);
    let files = [("club.ts", &*club), files[1], files[2], ("kit.ts", &fields(&[r#""declaredNamespace":"League""#, &bare("Kit")]))];
    assert_eq!(members(&spaces, &files), ["club.ts Club: home:Entry@home.ts kit:Kit@kit.ts"]);
}

#[test]
fn the_namespace_path_of_a_type_says_which_class_it_is() {
    const EVIDENCE: &str = r#""classNamesByEvidence":{"separator":"\\"}"#;
    let club = |path: &str| {
        let kit = property("kit", "Kit", &format!(r#""typePath":"{path}""#));
        classes(&[class("Club", [1, 9], &[], &list("properties", &[kit]))])
    };
    let kit = |space: &str| fields(&[&format!(r#""declaredNamespace":"{space}""#), &bare("Kit")]);
    let (league, away) = (kit("League"), kit("Away"));
    let of = |stated: &str, path: &str, second: &str| members(stated, &[("a/club.ts", &club(path)), ("a/kit.ts", &league), ("b/kit.ts", second)]);
    assert_eq!(of(EVIDENCE, r"\\Away\\Kit", &away), ["a/club.ts Club: kit:Kit@b/kit.ts"]);
    assert_eq!(of(EVIDENCE, r"\\Cup\\Kit", &away), ["a/club.ts Club: kit:Kit"], "no class of the project has that path");
    assert_eq!(of(EVIDENCE, r"\\League\\Kit", &league), ["a/club.ts Club: kit:Kit@a/kit.ts"], "two at the path leave the closest one");
    assert_eq!(of("", r"\\Away\\Kit", &away), ["a/club.ts Club: kit:Kit@a/kit.ts"]);
}

#[test]
fn a_class_has_the_members_of_its_bases() {
    let club = classes(&[typed("Club", [1, 9], &[("own", "Kit")], r#""extends":"Team""#)]);
    let team = classes(&[typed("Team", [1, 9], &[("own", "Boot"), ("boot", "Boot")], r#""extends":"Side""#)]);
    // A base that leads back to the class ends the way.
    let side = classes(&[typed("Side", [1, 9], &[("boot", "Kit"), ("kit", "Kit")], r#""extends":"Club""#)]);
    let rows = members("", &[("club.ts", &club), ("team.ts", &team), ("side.ts", &side), ("kit.ts", &bare("Kit")), ("boot.ts", &bare("Boot"))]);
    assert_eq!(
        rows,
        [
            "club.ts Club: own:Kit@kit.ts boot:Boot@boot.ts kit:Kit@kit.ts",
            "team.ts Team: own:Boot@boot.ts boot:Boot@boot.ts kit:Kit@kit.ts",
            "side.ts Side: boot:Kit@kit.ts kit:Kit@kit.ts own:Kit@kit.ts"
        ]
    );
}

#[test]
fn the_type_of_an_inherited_member_is_read_in_the_file_of_the_base() {
    let club = classes(&[typed("Club", [1, 9], &[], r#""extends":"Team""#)]);
    let imports = list("imports", &[import("far/kit.ts", r#""specifiers":["Kit"]"#)]);
    let team = fields(&[&imports, &classes(&[typed("Team", [1, 9], &[("kit", "Kit")], "")])]);
    let files = [("a/club.ts", &*club), ("b/team.ts", &*team), ("a/kit.ts", &bare("Kit")), ("far/kit.ts", &bare("Kit"))];
    assert_eq!(members("", &files), ["a/club.ts Club: kit:Kit@far/kit.ts", "b/team.ts Team: kit:Kit@far/kit.ts"]);
}

#[test]
fn a_type_that_its_file_extends_hands_down_what_its_parts_declare() {
    let club = classes(&[typed("Club", [1, 9], &[], r#""extends":"Team""#)]);
    let team = classes(&[typed("Team", [1, 9], &[("kit", "Kit")], ""), typed("Team", [11, 19], &[("boot", "Boot")], r#""extension":true"#)]);
    let rows = members("", &[("club.ts", &club), ("team.ts", &team)]);
    assert_eq!(rows[0], "club.ts Club: kit:Kit boot:Boot");
}

#[test]
fn a_field_of_the_base_has_the_type_that_the_class_hands_it() {
    let made = |class: &str, name: &str, written: &str| {
        let params = format!(r#""isConstructor":true,"params":[{{"name":"{name}","type":"{written}","defaultValue":null}}]"#);
        function(class, [2, 3], &params)
    };
    let repo = list("properties", &[property("_repo", "Repo", "")]);
    let base = class("Base", [1, 9], &[made("Base", "repo", "Repo")], &fields(&[&repo, r#""fieldValues":{"_repo":"${repo}"}"#]));
    let kits = class("Kits", [11, 19], &[made("Kits", "kits", "KitRepo")], r#""extends":"Base","superArgs":["${kits}"]"#);
    let boots = class("Boots", [21, 29], &[], r#""extends":"Kits""#);
    let rows = members("", &[("club.ts", &classes(&[base, kits, boots]))]);
    assert_eq!(rows, ["club.ts Base: repo:Repo _repo:Repo", "club.ts Kits: kits:KitRepo _repo:KitRepo", "club.ts Boots: _repo:Repo"]);
}

#[test]
fn a_part_that_extends_a_class_has_the_fields_of_its_declaration() {
    const SPANS: &str = r#""typesSpanFiles":true"#;
    let part = classes(&[class("Club", [1, 9], &[], r#""extension":true"#)]);
    let club = |name: &str| classes(&[typed("Club", [1, 9], &[(name, "Kit")], "")]);
    let (near, far) = (club("near"), club("far"));
    let first = |stated: &str, files: &[(&str, &str)]| members(stated, files).into_iter().find(|row| row.starts_with("src/club.ts"));
    let files = [("src/club.ts", &*part), ("src/head/club.ts", &*near), ("lib/head/club.ts", &*far)];
    assert_eq!(first(SPANS, &files).as_deref(), Some("src/club.ts Club: near:Kit"));
    assert_eq!(first(SPANS, &[files[0], files[2]]).as_deref(), Some("src/club.ts Club: far:Kit"));
    assert_eq!(first("", &files), None);
    let other = fields(&[r#""projectId":"away""#, &far]);
    assert_eq!(first(SPANS, &[files[0], ("lib/head/club.ts", &other)]), None, "a declaration of another sub-project is not its own");
}

#[test]
fn a_type_that_the_object_holds_is_noted_for_later() {
    let club = classes(&[typed("Club", [1, 9], &[("kit", "self.Kit"), ("boot", "that.Boot")], "")]);
    let stated = r#""nestedClassesAreMembers":{"ownHeads":["self"]}"#;
    with_run(Given { language: "python", stated, files: &[("club.py", &club)], ..Given::default() }, |cx| {
        let noted = member_types(cx).unwrap().own_nested;
        let noted: Vec<_> = noted.iter().map(|own| (cx.run.path(own.file), cx.run.texts.get(own.owner), cx.run.texts.get(own.name))).collect();
        assert_eq!(noted, [("club.py", "Club", "Kit")]);
    });
}

#[test]
fn a_computed_member_starts_at_a_function_or_a_parameter_and_is_handed_down() {
    let from = |name: &str, chain: &str| format!(r#"{{"name":"{name}","type":null,"visibility":null,"isStatic":false,"isReadonly":false,"from":"{chain}"}}"#);
    let params = r#""isConstructor":true,"params":[{"name":"side","type":"Side","defaultValue":null}]"#;
    let made = [function("Team", [2, 3], params)];
    let chains = [from("made", "make().kit"), from("whole", "make()"), from("given", "side.kit"), from("twice", "both().kit"), from("lost", "lose().kit")];
    let team = class("Team", [1, 9], &made, &list("properties", &chains));
    let club = class("Club", [11, 19], &[], r#""extends":"Team""#);
    let returns = |name: &str, line| function(name, [line, line], r#""returnType":"Side""#);
    let functions = list("functions", &[returns("make", 21), returns("both", 22), returns("both", 23), function("lose", [24, 24], "")]);
    let side = classes(&[typed("Side", [1, 9], &[("kit", "Kit")], "")]);
    let club = fields(&[&classes(&[team, club]), &functions]);
    let rows = members("", &[("club.ts", &club), ("side.ts", &side), ("kit.ts", &bare("Kit"))]);
    let computed = "made:Kit@kit.ts whole:Side@side.ts given:Kit@kit.ts";
    assert_eq!(rows[0], format!("club.ts Team: side:Side@side.ts {computed}"));
    assert_eq!(rows[2], format!("club.ts Club: side:Side@side.ts {computed}"), "what a base is given is read there too");
}
