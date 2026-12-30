//! All that is read of one file, and its JSON.

use lookup::LookupSet;
use model::{Kind, Writer};

use crate::code::Blanked;
use crate::frameworks::FrameworkHints;
use crate::functions::{functions, setup};
use crate::lines::Texts;
use crate::measures::{complexities, type_references};
use crate::of_text::{is_test, OfText};
use crate::records::{write_export, write_record, Facts};
use crate::source::Source;
use crate::spec::{imports, Claim, Reading, Spec};

/// A file and what the project says of it.
#[derive(Clone, Copy, Default)]
pub struct File<'a> {
    pub text: &'a str,
    pub path: &'a str,
    pub language: &'a str,
    /// The part of the project the file lies in.
    pub project: &'a str,
    /// The folders that the project has declared test code.
    pub test_directories: &'a [&'a str],
    /// The files that the reading has asked for.
    pub other_files: &'a [OtherFile<'a>],
    /// The language whose file it is, where that one has handed it on to the one that reads it (`Claim::ReadAs`).
    pub owner: Option<&'a Spec>,
    /// Whether nothing is searched for that its text should not hold: the language whose file it is says so.
    pub unsearched: bool,
    /// The names of types that are none of the project, by the same language.
    pub builtin_types: &'a [&'a str],
    /// What the project calls a module besides what the file does: each as the file writes it, and that name.
    pub renamed: &'a [(&'a str, &'a str)],
}

/// Another file of the project, by the path it was asked for with.
#[derive(Debug, PartialEq)]
pub struct OtherFile<'a> {
    pub path: &'a str,
    /// Nothing where there is no such file.
    pub text: Option<&'a str>,
}

impl<'a> File<'a> {
    /// What the project holds at a path: nothing is known yet, there is no such file, or its text.
    pub fn other(&self, path: &str) -> Option<Option<&'a str>> {
        self.other_files.iter().find(|other| other.path == path).map(|other| other.text)
    }
}

/// What a reading comes to.
#[derive(Debug, PartialEq)]
pub enum Answer {
    /// The analysis.
    Json(String),
    /// These files are needed first: the same file is to be read again with them.
    Asks(Vec<String>),
    /// The file is none of its language, and why.
    Refused(String),
    /// It is to be read by this language, with its own as the `owner`.
    ReadAs(String),
    /// It is one of its language that this module leaves to TypeScript, which is no failure: its text is not one the grammar
    /// can read.
    Unclaimed,
    /// It cannot be read here, and why: it is to be read as if this module were not there.
    Failed(String),
}

/// A reading that breaks off with a text has failed for that reason.
impl From<String> for Answer {
    fn from(why: String) -> Self {
        Answer::Failed(why)
    }
}

/// Reads a file of a language: its analysis as JSON, or what is to be done first. A language to which another
/// has handed the file is not asked whether it is one of its own.
pub fn read(file: &File, spec: &Spec, hints: &FrameworkHints) -> Answer {
    if let (Some(claim), None) = (spec.claim, file.owner) {
        match claim(file) {
            Claim::Read => {}
            Claim::Refused(why) => return Answer::Refused(why),
            // Its own language is one it need not be handed to.
            Claim::ReadAs(language) if language == file.language => {}
            Claim::ReadAs(language) => return Answer::ReadAs(language),
        }
    }
    match spec.read.unwrap_or(analysis)(file, spec, hints) {
        Ok(json) => Answer::Json(json),
        Err(Answer::Asks(mut paths)) => {
            // Each once, however often the file names it: its whole text comes back.
            let mut known: LookupSet<String> = file.other_files.iter().map(|other| other.path.to_string()).collect();
            paths.retain(|path| known.insert(path.clone()));
            if paths.is_empty() {
                return Answer::Failed("it asks for nothing but what it was given".to_string());
            }
            Answer::Asks(paths)
        }
        Err(answer) => answer,
    }
}

// port: src/core/regex-extractor.ts#extractWithRegex@75acc6731223
fn analysis(file: &File, spec: &Spec, hints: &FrameworkHints) -> Result<String, Answer> {
    let source = Source::new(file.text);
    let of_text = OfText::new(&source, None, file, spec);
    let texts = Texts::of(&source);
    let lines = texts.lines();
    let mut blanked = Blanked::default();
    let mut functions = functions(&lines, spec, &mut blanked);
    let imports = imports(&lines, spec);
    let mut facts = Facts::new(file.path, is_test(file, spec), file.builtin_types);
    if let Some(read) = spec.facts {
        read(&Reading::new(file.path, file.text, &lines, &functions), &mut facts);
        if let Some(why) = facts.failed.take() {
            return Err(why.into());
        }
    }
    let setup = spec.top_level_calls.then(|| setup(&lines, &functions, spec, &mut blanked)).flatten();
    let complexities = complexities(&lines, &functions, &mut blanked);
    let exported = usize::from(setup.is_some());
    if let Some(setup) = setup {
        functions.insert(0, setup);
    }

    // The keys stand as the TypeScript writes them, so that the two give the same bytes.
    // port: src/types/analysis.ts#createEmptyAnalysis@5cfc02d7eac7
    // port: src/core/output-writer.ts#serializeFileAnalysis@94c93c3b5578
    let mut out = Writer::default();
    out.open(Kind::Object);
    out.key("filePath").text(file.path);
    out.key("language").text(file.language);
    out.key("frameworks").list(hints.of(imports.iter().map(|import| &*import.source)), |out, framework| out.text(framework));
    out.key("projectId").text(file.project);
    out.key("imports").list(&imports, write_record);
    out.key("exports").open(Kind::List);
    functions[exported..].iter().for_each(|function| write_export(&mut out, function.name, "function", function.line));
    write_items(&mut out, &std::mem::take(&mut facts.exports).finish());
    out.close(Kind::List);
    out.key("functions").list(&functions, write_record);
    let of_classes = std::mem::take(&mut facts.type_references).finish();
    facts.write_lists(&mut out);
    of_text.write_lines(&mut out);
    of_text.write_flags(&mut out);
    of_text.write_issues(&mut out, file.path);
    let references =
        type_references(functions.iter().map(|function| (function.name, function.calls.iter().map(|call| (&*call.name, call.line)))), file.builtin_types);
    if !(references.is_empty() && of_classes.is_empty()) {
        out.key("typeReferences").open(Kind::List);
        write_items(&mut out, &of_classes);
        references.iter().for_each(|reference| reference.write(&mut out, file.path));
        out.close(Kind::List);
    }
    let measured: Vec<_> = functions[exported..].iter().zip(complexities).collect();
    out.some_list("complexities", &measured, |out, (function, complexity)| {
        out.open(Kind::Object);
        out.key("functionName").text(function.name);
        out.key("complexity").whole((*complexity).into());
        out.key("line").whole(function.line.into());
        out.key("endLine").whole(function.end_line.into());
        out.key("paramCount").whole(function.params.len() as i64);
        out.key("approximate").boolean(true);
        out.close(Kind::Object);
    });
    out.close(Kind::Object);
    Ok(out.finish())
}

/// Goes on in a list with items that are JSON already.
pub(crate) fn write_items(out: &mut Writer, items: &str) {
    if !items.is_empty() {
        out.item();
        out.json(items);
    }
}

#[cfg(test)]
mod tests {
    use std::sync::LazyLock;

    use js_regex::{js_regex, JsRegex};
    use model::{SecurityCategory, SecuritySeverity};

    use super::*;
    use crate::marks::{Mark, Word};
    use crate::pieces::file;
    use crate::records::{Class, Field, Record, Relation, SaidBy};
    use crate::security::{Rule, Search};

    /// A language whose files name others, `needs <path>` on a line of its own, and those others again.
    const LEAGUE: Spec = Spec { read: Some(league), ..Spec::NONE };

    fn league(file: &File, spec: &Spec, hints: &FrameworkHints) -> Result<String, Answer> {
        let others = file.other_files.iter().filter_map(|other| other.text);
        let lines = std::iter::once(file.text).chain(others).flat_map(str::lines);
        let needed: Vec<&str> = lines.filter_map(|line| line.strip_prefix("needs ")).collect();
        if needed.iter().all(|path| file.other(path).is_some()) && !file.text.ends_with("again") {
            return analysis(file, spec, hints);
        }
        Err(Answer::Asks(needed.into_iter().map(str::to_string).collect()))
    }

    #[test]
    fn a_file_is_read_once_the_files_it_needs_are_there() {
        let ask = |text, other_files: &[OtherFile]| read(&File { other_files, ..file("league", "cup", text) }, &LEAGUE, &FrameworkHints::default());
        let text = "needs club\nneeds gone\nneeds club\n";
        let asks = |paths: &[&str]| Answer::Asks(paths.iter().map(|path| path.to_string()).collect());
        assert_eq!(ask(text, &[]), asks(&["club", "gone"]));
        let club = || OtherFile { path: "club", text: Some("needs player\nneeds club") };
        let gone = || OtherFile { path: "gone", text: None };
        assert_eq!(ask(text, &[club(), gone()]), asks(&["player"]));
        let player = OtherFile { path: "player", text: Some("") };
        assert!(matches!(ask(text, &[club(), gone(), player]), Answer::Json(json) if json.starts_with(r#"{"filePath":"cup""#)));
        assert!(matches!(ask("", &[]), Answer::Json(_)));
        assert!(matches!(ask("needs gone\nagain", &[gone()]), Answer::Failed(_)));
    }

    #[test]
    fn a_language_says_first_whether_a_file_is_its_own() {
        const CUP: Spec = Spec { claim: Some(claim), ..LEAGUE };
        fn claim(file: &File) -> Claim {
            match file.text.split_once(' ') {
                Some(("needs", _)) => Claim::Read,
                Some(("give", to)) => Claim::ReadAs(to.to_string()),
                _ => Claim::Refused(format!("{} is no cup", file.path)),
            }
        }
        let read = |text, spec, owner| read(&File { owner, ..file("cup", "a", text) }, spec, &FrameworkHints::default());
        // It is asked before other files are.
        assert_eq!(read("goal", &CUP, None), Answer::Refused("a is no cup".to_string()));
        assert_eq!(read("give club", &CUP, None), Answer::ReadAs("club".to_string()));
        assert_eq!(read("needs b", &CUP, None), Answer::Asks(vec!["b".to_string()]));
        assert!(matches!(read("goal", &LEAGUE, None), Answer::Json(_)));
        // One that names itself reads the file.
        assert_eq!(read("give cup", &CUP, None), read("give cup", &CUP, Some(&CUP)));

        // Who was handed a file is not asked.
        assert!(matches!(read("goal", &CUP, Some(&CLUB)), Answer::Json(_)));
    }

    #[test]
    fn a_file_is_searched_and_names_types_as_its_language_says() {
        let of = |unsearched, builtin_types: &[&str]| {
            let file = File { unsearched, builtin_types, ..file("club", "a", "squad First of of Text\n// TODO: tidy the pitch") };
            let Answer::Json(json) = read(&file, &CLUB, &FrameworkHints::default()) else { panic!("it is read") };
            (json.contains("securityIssues"), json.contains(r#""typeName":"Text""#))
        };
        assert_eq!((of(false, &["Text"]), of(true, &["Kit"])), ((true, false), (false, true)));
    }

    /// A language with words, rules and records of its own: a line is `squad <name>`, or `entity <name>`,
    /// with ` of <field> <type>; <field> <type>` behind it.
    const CLUB: Spec = Spec { search: club_search, facts: Some(squads), ..Spec::NONE };

    fn club_search() -> &'static Search {
        static SEARCH: LazyLock<Search> = LazyLock::new(|| Search::new(&WORDS, &RULES));
        const TREE: Mark = Mark::own(0);
        const CLOUD: fn() -> &'static JsRegex = || js_regex!(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b", "g");
        const WORDS: [Word; 1] = [Word { text: "asia", mark: TREE, counts: |_, _| true }];
        static RULES: [Rule; 3] = [
            Rule { cwe: Some("CWE-1"), in_tests: true, ..Rule::new(TREE, SecurityCategory::Xss, SecuritySeverity::Low, CLOUD, "in tests") },
            Rule { priority: 99.0, ..Rule::new(TREE, SecurityCategory::Xss, SecuritySeverity::Low, CLOUD, "last") },
            Rule { files: Some(|path| path.ends_with(".cup")), ..Rule::new(TREE, SecurityCategory::Xss, SecuritySeverity::Low, CLOUD, "cups") },
        ];
        &SEARCH
    }

    struct Name<'t>(&'t str);

    impl Record for Name<'_> {
        fn write(&self, out: &mut Writer) {
            out.key("name").text(self.0);
        }
    }

    fn squads(reading: &Reading, facts: &mut Facts) {
        let mut names = Vec::new();
        let mut squads = Vec::new();
        for (line, text) in (1..).zip(reading.lines.iter().map(|line| line.text)) {
            let (markers, squad): (&[&str], _) = match (text.strip_prefix("squad "), text.strip_prefix("entity ")) {
                (Some(squad), _) => (&[], squad),
                (_, Some(squad)) => (&["entity"], squad),
                _ => continue,
            };
            let (name, fields) = squad.split_once(" of ").unwrap_or((squad, ""));
            let fields = fields.split("; ").filter_map(|field| field.split_once(' ')).map(|(name, of)| Field { name, of: Some(of.into()), ..Field::default() });
            names.push(Name(name));
            squads.push(Class { name, markers, fields: fields.collect(), line, end_line: line, ..Class::default() });
        }
        if !squads.is_empty() {
            facts.classes(
                squads,
                &[Relation { from_entity: "First", from_field: "hidden", to_entity: "Coach", many: false, orm: "club", said_by: SaidBy::Schema }],
            );
        }
        facts.list("routes", &names);
        facts.list("testSuites", &names);
    }

    /// The analysis of a file of that language.
    fn club(path: &str, text: &str) -> String {
        let Answer::Json(json) = read(&File { builtin_types: &["Text"], ..file("club", path, text) }, &CLUB, &FrameworkHints::default()) else {
            panic!("it asks for no file")
        };
        json
    }

    #[test]
    fn the_records_of_a_language_stand_where_the_analysis_has_them() {
        let json = club("a.club", "squad First of of Map<Text, Player[]>\nsquad Second");
        let lists = r#""exports":[{"name":"First","kind":"class","line":1},{"name":"Second","kind":"class","line":2}],"functions":[],"classes":[{"name":"First","extends":null,"#;
        assert!(json.contains(lists), "{json}");
        let lists = r#""isExported":true,"line":2,"endLine":2}],"routes":[{"name":"First"},{"name":"Second"}],"dataSources":[],"#;
        assert!(json.contains(lists), "{json}");
        // The lists of every analysis, the others where there is something in one, then the measures of the text.
        assert!(json.contains(r#""screens":[],"testSuites":[{"name":"First"},{"name":"Second"}],"entityRelations":[{"fromEntity":"First","#), "{json}");
        assert!(json.contains(r#""confidence":"EXTRACTED"}],"lineCount":2,"typeReferences":["#), "{json}");
        let named: Vec<_> = json.split(r#""typeName":""#).skip(1).map(|rest| rest.split_once(r#"","sourceFile"#).unwrap().0).collect();
        assert_eq!(named, [r#"Coach","usageKind":"field"#, r#"Map","usageKind":"field"#, r#"Player","usageKind":"generic-arg"#]);
        let bare = club("a.club", "goal");
        assert!(bare.contains(r#""classes":[],"routes":[],"#) && bare.contains(r#""screens":[],"lineCount":1}"#), "{bare}");
    }

    #[test]
    fn a_test_has_no_routes() {
        let json = club("tests/a.club", "squad First");
        assert!(json.contains(r#""endLine":1}],"routes":[],"#), "{json}");
    }

    #[test]
    fn a_language_has_a_rule_of_its_own_for_the_paths_of_tests() {
        const CUP: Spec = Spec { names_test: |path| path.ends_with("_drill.cup"), test_folder_counts: |path| !path.starts_with("src/"), ..CLUB };
        // Whether the file has routes, which is for the language that reads it to say, and whether it is searched as a test.
        let found = |path, spec, owner| {
            let text = format!("squad First\ngoal = {}", ["ASIA", "Q7ZK9WM3", "XV5T2BR8"].concat());
            let file = File { owner, ..file("cup", path, &text) };
            let Answer::Json(json) = read(&file, spec, &FrameworkHints::default()) else { panic!("it is read") };
            (!json.contains(r#""routes":[]"#), !json.contains("Hardcode"))
        };
        assert_eq!(found("kit_drill.cup", &CUP, None), (false, true));
        assert_eq!(found("kit_drill.cup", &CLUB, None), (true, false));
        assert_eq!(found("test/kit.cup", &CUP, None), (false, true));
        assert_eq!(found("src/test/kit.cup", &CUP, None), (true, false));
        assert_eq!(found("src/test/kit.cup", &CLUB, None), (false, true));
        assert_eq!(found("kit_drill.cup", &CUP, Some(&CLUB)), (false, false));
        assert_eq!(found("kit_drill.cup", &CLUB, Some(&CUP)), (true, true));
    }

    #[test]
    fn a_language_says_that_it_cannot_read_a_file() {
        const CUP: Spec = Spec { facts: Some(|reading, facts| facts.fail(reading.text)), ..Spec::NONE };
        assert_eq!(read(&file("cup", "a.cup", "too deep"), &CUP, &FrameworkHints::default()), Answer::Failed("too deep".to_string()));
    }

    #[test]
    fn a_class_names_what_it_takes_over_from() {
        let squad = |name, fields: &[(&'static str, &'static str)]| Class {
            name,
            extends: Some("Side"),
            implements: vec!["League.Coach<Kit>", "Fan", "Club"],
            fields: fields.iter().map(|(name, of)| Field { name, of: Some((*of).into()), ..Field::default() }).collect(),
            line: 3,
            end_line: 3,
            ..Class::default()
        };
        let to = |from_field, to_entity| Relation { from_entity: "Home", from_field, to_entity, many: false, orm: "club", said_by: SaidBy::Schema };
        let names = |facts: &mut Facts| {
            let json = std::mem::take(&mut facts.type_references).finish();
            let of = |reference: &str| {
                ["typeName", "usageKind", "sourceSymbol"]
                    .map(|key| reference.split(&format!(r#""{key}":""#)).nth(1).unwrap().split('"').next().unwrap().to_string())
                    .join(" ")
            };
            json.split("},").map(of).collect::<Vec<_>>().join(", ")
        };
        let mut facts = Facts::new("a.club", false, &["Text"]);
        facts.classes(vec![squad("Home", &[("hidden", "Text"), ("kit", "Kit")])], &[to("coach", "Coach")]);
        assert_eq!(names(&mut facts), "Side extends Home, Fan implements Home, Club implements Home, Coach field Home.coach, Kit field Home.kit");
        // A reading that comes behind keeps the exports of the one before it and every field.
        let mut facts = Facts::new("a.club", false, &["Text"]);
        let entity = Class { markers: &["entity"], ..squad("Home", &[("hidden", "Kit")]) };
        facts.classes(vec![squad("Away", &[("kit", "Cup")])], &[]);
        facts.after();
        facts.classes(vec![entity], &[]);
        assert!(facts.of("classes").unwrap().contains(r#""name":"hidden""#));
        facts.classes(Vec::new(), &[]);
        assert!(facts.of("classes").is_none());
        assert!(facts.exports.finish().contains("Away"));
    }

    #[test]
    fn what_a_mapper_takes_for_another_entity_is_no_column() {
        let squad = |name, markers| {
            let fields = ["coach", "coachId", "kit", "rival", "goals"].map(|name| Field { name, of: Some("Text".into()), ..Field::default() });
            Class { name, markers, fields: fields.into(), line: 1, end_line: 1, ..Class::default() }
        };
        let to = |from_entity, from_field, said_by| Relation { from_entity, from_field, to_entity: "Coach", many: false, orm: "club", said_by };
        let mapper = |foreign_key| SaidBy::Mapper { foreign_key };
        let relations = [
            to("Home", "coach", mapper(Some("coachId"))),
            to("Home", "coachId", mapper(None)),
            to("Home", "kit", mapper(None)),
            to("Home", "rival", SaidBy::Schema),
            to("Away", "goals", mapper(None)),
            to("Bench", "goals", mapper(None)),
        ];
        let mut facts = Facts::new("a.club", false, &[]);
        facts.classes(vec![squad("Home", &["entity"]), squad("Away", &["entity"]), squad("Bench", &[])], &relations);
        let fields = |json: &str| ["coach", "coachId", "kit", "rival", "goals"].map(|name| json.contains(&format!(r#"{{"name":"{name}","type""#)));
        let classes: Vec<_> = facts.of("classes").unwrap().split(r#""markers""#).skip(1).map(fields).collect();
        assert_eq!(classes, [[false, true, false, true, true], [true, true, true, true, false], [true; 5]]);
        assert!(facts.of("entityRelations").unwrap().contains(r#""cardinality":"many-to-one","foreignKey":"coachId","orm":"club""#));
    }

    #[test]
    fn a_name_that_a_mapper_takes_for_a_setting_is_no_column_of_an_entity() {
        const FIELDS: &str = "of hidden Player; table Text; tables Cup";
        let json = club("a.club", &format!("entity First {FIELDS}\nsquad Second {FIELDS}"));
        let (entity, squad) = json.split_once(r#""classes":["#).unwrap().1.split_once(r#"{"name":"Second""#).unwrap();
        let fields = |class: &str| ["hidden", "table", "tables"].map(|name| class.contains(&format!(r#"{{"name":"{name}","type""#)));
        assert_eq!((fields(entity), fields(squad)), ([false, false, true], [true; 3]));
        // What an entity says of other entities stays, also from such a field.
        assert!(json.contains(r#""fromField":"hidden""#), "{json}");
        let symbols: Vec<_> = json.split(r#""sourceSymbol":""#).skip(1).map(|rest| rest.split_once('"').unwrap().0).collect();
        assert_eq!(symbols, ["First.hidden", "First.tables", "Second.hidden", "Second.tables"]);
    }

    #[test]
    fn the_rules_of_a_language_stand_among_those_of_every_text() {
        let text = format!("goal = {}", ["ASIA", "Q7ZK9WM3", "XV5T2BR8"].concat());
        let found = |path| {
            let json = club(path, &text);
            let messages: Vec<String> = json.split(r#""message":""#).skip(1).map(|rest| rest[..8].to_string()).collect();
            (messages, json.contains(r#""cwe":"CWE-1""#), json.contains(r#""cwe":"CWE-79""#))
        };
        let with = |messages: &[&str], own, of_category| (messages.iter().map(|text| text.to_string()).collect::<Vec<_>>(), own, of_category);
        assert_eq!(found("a.club"), with(&["in tests", "Hardcode", "last\",\"f"], true, true));
        assert_eq!(found("a.cup"), with(&["in tests", "cups\",\"f", "Hardcode", "last\",\"f"], true, true));
        assert_eq!(found("tests/a.club"), with(&["in tests"], true, false));
    }
}
