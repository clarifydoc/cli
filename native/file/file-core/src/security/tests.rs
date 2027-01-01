use std::time::{Duration, Instant};

use super::*;
use crate::marks::Word;

/// The findings of a text that is not a test's.
fn findings(text: &str) -> Vec<Finding> {
    findings_with(Search::shared(), "kit", text, false)
}

fn findings_with(search: &Search, path: &str, text: &str, in_test: bool) -> Vec<Finding> {
    let (source, marks) = (Source::new(text), Marks::of(text, &search.words));
    scan(&source, &marks, &crate::flags::of(&source, &marks), search, path, in_test)
}

/// The findings of a text: the rule and the line of each.
fn found(text: &str) -> Vec<(SecurityCategory, usize)> {
    findings(text).iter().map(|finding| (finding.category, finding.line)).collect()
}

const SECRET: SecurityCategory = SecurityCategory::HardcodedSecret;
const SQL: SecurityCategory = SecurityCategory::SqlInjection;
const EVAL: SecurityCategory = SecurityCategory::EvalExec;
const NOTE: SecurityCategory = SecurityCategory::TodoFixme;

/// `count` characters that look like a key. A whole key is put together only here: a scan of this file finds none.
fn key(count: usize) -> String {
    "Q7ZK9WM3XV5T2BR8".chars().cycle().take(count).collect()
}

/// A credential of each form, with the name that its message gives it.
fn credentials() -> [(&'static str, String); 11] {
    [
        ("AWS access key", format!("AKIA{}", key(16))),
        ("AWS access key", format!("ASIA{}", key(16))),
        ("GitHub token", format!("ghp_{}", key(36))),
        ("GitHub token", format!("github_pat_{}", key(60))),
        ("GitLab token", format!("glpat-{}", key(20))),
        ("Stripe live key", format!("sk_live_{}", key(20))),
        ("Slack token", format!("xoxb-{}", key(10))),
        ("Google API key", format!("AIza{}", key(35))),
        ("private key", format!("-----BEGIN RSA {} KEY-----{}", "PRIVATE", key(40))),
        ("database password in a connection URL", format!("mongodb+srv://coach:{}@garage/cars", key(9))),
        ("database password in a connection URL", format!("postgres://coach:{}@garage", key(3))),
    ]
}

#[test]
fn a_credential_is_found_by_its_form() {
    for (name, text) in credentials() {
        // In a comment too: it is leaked there just the same.
        let all = findings(&format!("// club\n// {text}"));
        let [finding] = &all[..] else { panic!("{name}: {all:?}") };
        assert_eq!((finding.category, finding.severity, finding.line, finding.cwe), (SECRET, SecuritySeverity::High, 2, Some("CWE-798")));
        assert_eq!(finding.message, format!("Hardcoded {name}. Revoke it, and load it from the environment or a secrets manager."));
        assert!(!finding.snippet.contains(&key(3)) || name == "private key", "{}", finding.snippet);
    }
}

#[test]
fn a_quoted_value_with_the_name_of_a_credential_is_found() {
    let own = |line: &str| found(line) == [(SECRET, 1)];
    for line in [
        "password = 'Hattrick9!'",
        "$club-TOKEN: \"Hattrick9!\";",
        "api_key='Hattrick9!'",
        "config.pwd = 'Hattrick9!'",
        "x // y",
        "password = 'Hattrick9!' // home",
    ] {
        assert_eq!(own(line), line != "x // y", "{line}");
    }
    let none = [
        // A path, or the text between two others.
        "password = '/goal/reset'",
        "password: ' + goal + '",
        "password = 'abc'",
        // A comment, before the match or all of the line.
        "// password = 'Hattrick9!'",
        "  * password = 'Hattrick9!'",
        "<!-- password = 'Hattrick9!' -->",
        "club # password = 'Hattrick9!'",
        // Read from a configuration, or a key of a store.
        "password = 'Hattrick9!' + config.goal",
        "password = 'Hattrick9!' + settings.goal",
        "password = 'Hattrick9!' || process.env.GOAL",
        "password = 'Hattrick9!' or os.environ",
        "KEY_PASSWORD = 'Hattrick9!'",
        // Words, and names with parts.
        "password = 'the goal keeper'",
        "token = 'club.match-token'",
        "token: 'club/match'",
    ];
    for line in none {
        assert_eq!(found(line), [], "{line}");
    }
    assert_eq!(findings("password: 'Hattrick9!'")[0].message, "Hardcoded secret detected. Use environment variables or a secrets manager.");
}

#[test]
fn the_length_of_a_credential_is_counted_in_utf16() {
    // `🏆` counts twice: four units for the value of a name, three for the password of a connection.
    for (value, count) in [("🏆🏆", 1), ("a🏆b", 1), ("🏆ab", 1), ("🏆a", 0), ("éab", 0), ("éabc", 1)] {
        assert_eq!(found(&format!("$token: '{value}';")).len(), count, "{value}");
    }
    for (pass, count) in [("🏆a", 1), ("a🏆", 1), ("🏆", 0), ("éa", 0), ("éab", 1)] {
        assert_eq!(found(&format!("redis://coach:{pass}@garage")).len(), count, "{pass}");
    }
}

#[test]
fn a_placeholder_is_no_credential() {
    let values = [
        "${CLUB}",
        "$(gate)",
        "{{club}}",
        "#{club}",
        "<%=club",
        "%(club)",
        "%s",
        "<club>",
        "****",
        "XXXX",
        "....",
        "----",
        "____",
        "0000",
        "12345678",
        "k0123456789",
        "x1234567890",
        "Xabcdefghij",
        "9ABCDEFGHIJ",
        "club-example",
        "PlaceHolder",
        "changeme",
        "change-me",
        "your-club",
        "dummy1",
        "Sample1",
        "redacted",
        "replace_me",
        "password",
        "pass",
        "secret",
        "api-key",
        "token",
        "test",
        "todo",
        "undefined",
        "goes-here",
    ];
    for value in values {
        assert!(placeholder::is_placeholder(&format!("club = '{value}'")), "{value}");
    }
    for value in ["Hattrick9!", "%sx", "a > b < c", "0001", "passwords", "tests", "herein", ""] {
        assert!(!placeholder::is_placeholder(&format!("club = '{value}'")), "{value}");
    }
}

#[test]
fn a_value_that_is_its_own_name_is_no_credential() {
    for text in ["API_KEY = \"apiKey\"", "'club_goal' : 'ClubGoal' ", "clubGoal=`club-goal`"] {
        assert!(placeholder::is_placeholder(text), "{text}");
    }
    for text in ["= 'goal'", "'goal'", "club 'club'", "clubs = 'club'", "goal"] {
        assert!(!placeholder::is_placeholder(text), "{text}");
    }
}

#[test]
fn of_an_address_the_password_is_judged() {
    let judged = |text: &str| placeholder::is_placeholder(text);
    assert!(judged("redis://coach:changeme@garage"));
    assert!(!judged("redis://example:Hattrick9@garage"));
    // No password: the text itself is judged.
    for text in ["redis://example", "redis://:example@garage", "redis://example:@garage", "redis://example@garage", "redis://example garage:x@y"] {
        assert!(judged(text), "{text}");
    }
    // The next address of a text, in the first one or behind it.
    assert!(!judged("example redis://a b://coach:Hattrick9@garage"));
    assert!(!judged("example redis://a@b://coach:Hattrick9@garage"));
    assert!(placeholder::is_key_shaped("x = 'the club'") && !placeholder::is_key_shaped("the club"));
    assert!(!placeholder::is_key_shaped("x = 'the redis://coach:goal@garage'"));
    assert!(!placeholder::is_key_shaped(&format!("x = 'the {}'", credentials()[0].1)));
}

#[test]
fn a_private_key_has_a_body_behind_its_header() {
    let header = format!("-----BEGIN {} KEY-----", "PRIVATE");
    let half = key(20);
    for body in [
        key(40),
        format!("\n{}", key(40)),
        format!("\\n{half}\\r\\n{half}"),
        format!("\" +\n  \"{half}\" +\n  '{half}'"),
        format!("\nProc-Type: 4,ENCRYPTED\n\n{half}\n{half}"),
    ] {
        assert_eq!(found(&format!("{header}{body}")), [(SECRET, 1)], "{body}");
    }
    for body in [String::new(), half.clone(), format!("\n\n\n\n\n{}", key(40)), format!("\nClub: {}", key(40)), format!("{half}-{half}")] {
        assert_eq!(found(&format!("{header}{body}")), [], "{body}");
    }
}

#[test]
fn a_query_put_together_from_text_is_found() {
    for text in ["db.query('SELECT x' + id)", "Execute ( \"goal WHERE id=\" + id", "run\n rawQuery(\n  `select \\` x`\n  + id)"] {
        let all = findings(text);
        assert_eq!(all.len(), 1, "{text}");
        assert_eq!((all[0].category, all[0].line, all[0].cwe), (SQL, 1 + usize::from(text.starts_with("run")), Some("CWE-89")));
        assert_eq!(all[0].message, "Possible SQL injection via string concatenation. Use parameterized queries.");
    }
    for text in ["query('SELECT x', id)", "query('goal' + id)", "query('SETTER' + id)", "subquery('SELECT x' + id)", "// query('SELECT x' + id)"] {
        assert_eq!(found(text), [], "{text}");
    }
    // Every match of a text, each on its line.
    assert_eq!(found("query('SET a' + b) query('SET a' + b)\n\nquery('SET a' + b)"), [(SQL, 1), (SQL, 1), (SQL, 3)]);
}

#[test]
fn a_match_over_lines_is_judged_on_its_line_whatever_ends_the_lines() {
    for end in ["\r", "\n", "\r\n"] {
        let all = findings(&format!("// club{end}{end}  query({end}'SET a' + b)"));
        assert_eq!(all.len(), 1, "{end:?}");
        assert_eq!((all[0].line, all[0].snippet.as_str()), (3, "query("), "{end:?}");
        assert_eq!(found(&format!("club{end}// query('SET a' + b)")), [], "{end:?}");
    }
}

#[test]
fn a_statement_with_a_hole_is_found() {
    for text in [
        "`SELECT a, b.c FROM club WHERE x = ${id}`".replace("b.c", "c"),
        "`insert into club values (${id})`".into(),
        "`UPDATE club SET x = ${id}`".into(),
        "`${verb} x DELETE FROM club`".into(),
    ] {
        let all = findings(&text);
        assert_eq!(all.len(), 1, "{text}");
        assert_eq!((all[0].category, all[0].message.as_ref()), (SQL, "Possible SQL injection via template literal. Use parameterized queries."));
    }
    for text in ["`select ${club}`", "`DELETE FROM club`", "`DELETE FROM club` ${id}", "`UPDATE ${club} SET`", "`DELETE FROM club\n${id}`"] {
        assert_eq!(found(text), [], "{text}");
    }
}

#[test]
fn a_call_of_eval_is_found() {
    for text in ["eval(goal)", "x = eval (goal)", "window.eval(goal)", "builtins.eval(goal)"] {
        let all = findings(text);
        assert_eq!(all.len(), 1, "{text}");
        assert_eq!((all[0].category, all[0].severity, all[0].cwe), (EVAL, SecuritySeverity::Medium, Some("CWE-95")));
        assert_eq!(all[0].message, "eval() executes arbitrary code. Avoid or validate input strictly.");
    }
    for text in ["model.eval(goal)", "def eval(goal)", "private static  eval(goal)", "retrieval(goal)", "Club::eval(goal)", "$eval(goal)"] {
        assert_eq!(found(text), [], "{text}");
    }
    // The word of a declaration can stand on the line above.
    for text in ["function\n eval(goal)", "function \n\n eval(goal)", "club()\n\rprivate static\r\neval(goal)"] {
        assert_eq!(found(text), [], "{text}");
    }
    assert_eq!(found("function\n eval(goal)\neval(goal)"), [(EVAL, 3)]);
    assert_eq!(found("function\n eval(goal) { eval(goal) }"), [(EVAL, 2)]);
    assert_eq!(found("function eval(goal) { eval(goal) }"), [(EVAL, 1)]);
    // Another word or a comment above is none, and neither is a word above another line.
    for text in ["return\neval(goal)", "// the function\neval(goal)", "x // a function\neval(goal)", "function\nx = eval(goal)", "myfunction\neval(goal)"] {
        assert_eq!(found(text), [(EVAL, 2)], "{text}");
    }
}

#[test]
fn a_line_can_say_that_it_is_no_finding() {
    let secret = "password = 'Hattrick9!'";
    let silenced = [
        "nosec",
        "NOSONAR",
        "# noqa: E501, S105",
        "clarifydoc-ignore",
        "clarifydoc-ignore because the club said so",
        "clarifydoc-ignore hardcoded-secret",
        "clarifydoc-ignore: eval-exec,clarifydoc/hardcoded-secret.",
        "clarifydoc-ignore external",
    ];
    for words in silenced {
        assert_eq!(found(&format!("{secret} // {words}")), [], "{words}");
    }
    for words in ["nosecs", "# noqa: S108", "clarifydoc-ignore eval-exec", "clarifydoc-ignore-next-line", "clarifydoc-ignored"] {
        assert_eq!(found(&format!("{secret} // {words}")), [(SECRET, 1)], "{words}");
    }
    for (above, count) in
        [("clarifydoc-ignore-next-line", 0), ("clarifydoc-ignore-next-line hardcoded-secret", 0), ("clarifydoc-ignore-next-line xss", 1), ("nosec", 1)]
    {
        assert_eq!(found(&format!("// {above}\n{secret}")).len(), count, "{above}");
    }
    // A code of another tool names the rule of credentials alone.
    assert_eq!(found("eval(goal) # noqa: S105"), [(EVAL, 1)]);
}

#[test]
fn the_notes_are_one_finding() {
    let text = "$club: 'TODO';\n  // TODO: score é a goal\n/* FIXME */ x\n# HACK\n * XXX\nTODO\n-- HACKED";
    let all = findings(text);
    let [note] = &all[..] else { panic!("{all:?}") };
    assert_eq!((note.category, note.severity, note.line, note.cwe), (NOTE, SecuritySeverity::Low, 2, None));
    assert_eq!((note.message.as_ref(), note.snippet.as_str()), ("4 TODO/FIXME comments found.", "// TODO: score é a goal"));
}

#[test]
fn a_test_has_notes_alone_and_a_minified_text_nothing() {
    let text = "eval(goal) // TODO";
    let (source, search) = (Source::new(text), Search::shared());
    let marks = Marks::of(text, &search.words);
    let of = |minified, in_test| {
        scan(&source, &marks, &Flags { minified, ..Flags::default() }, search, "kit", in_test).iter().map(|f| f.category).collect::<Vec<_>>()
    };
    assert_eq!(of(false, false), [EVAL, NOTE]);
    assert_eq!(of(false, true), [NOTE]);
    assert_eq!(of(true, false), []);
}

#[test]
fn a_finding_quotes_its_line_without_a_credential() {
    let aws = &credentials()[0].1;
    assert_eq!(snippet::of(&format!("  use {aws} at \"garage\" \t"), true), "use ******** at \"********\"");
    assert_eq!(snippet::of("ftp://coach:goal@garage 'a\\'b' \"\" `it's`", true), "ftp://coach:********@garage '********' \"\" `********`");
    assert_eq!(snippet::of("  goal 'club'  ", false), "goal 'club'");
    // Cut in UTF-16, never through a character.
    assert_eq!(snippet::of(&format!("{}🏆", "x".repeat(99)), false), "x".repeat(99));
    assert_eq!(snippet::of(&format!("{}🏆y", "x".repeat(98)), true), format!("{}🏆", "x".repeat(98)));
}

#[test]
fn a_large_text_takes_no_longer_than_its_length() {
    // Read again from every word on, most of these take minutes. Those of one line are called minified, and are not
    // scanned: their marks are looked for all the same.
    let blank = "\n".repeat(3000);
    let texts = [
        "query".into(),
        "executeQuery".into(),
        "token".into(),
        format!("password{blank}="),
        format!("query({blank}"),
        "query(\"SELECT goal\n".into(),
        "query(\"it's a goal`\n".into(),
        "select goal,\n".into(),
        format!("select{blank}"),
        format!("select {}${{\n", "goal, ".repeat(20)),
        format!("select{}${{\n", " ".repeat(3000)),
        format!("select{blank}${{\n"),
        format!("function{blank}eval(\n"),
    ];
    for text in texts {
        let large = format!("goal('a' + b)\n{}", text.repeat(400_000 / text.len()));
        let begin = Instant::now();
        assert_eq!(findings(&large), [], "{}", text.trim_end());
        assert!(begin.elapsed() < Duration::from_secs(20), "{}", text.trim_end());
    }
}

/// A finding of a kind on a line, from 1.
fn on(line: usize, category: SecurityCategory, message: &'static str) -> Finding {
    Finding { category, severity: SecuritySeverity::High, message: message.into(), line, snippet: String::new(), cwe: None, flow: Vec::new() }
}

#[test]
fn a_followed_value_replaces_the_finding_of_a_pattern() {
    use SecurityCategory::{SqlInjection, Ssrf};
    let lines = ["db.Query(club)", "db.Query(club) // nosec", "db.Query(club)", "// clarifydoc-ignore-next-line", "http.Get(club)"];
    let mut found: Vec<_> = (1..=3).map(|line| on(line, SqlInjection, "pattern")).collect();
    found.push(on(1, Ssrf, "pattern"));
    let followed = vec![on(1, SqlInjection, "flow"), on(2, SqlInjection, "flow"), on(5, Ssrf, "flow")];
    merge(&mut found, Tainted { findings: followed, cleared: vec![(3, SqlInjection)] }, &lines);
    // The second is silenced by its line and the last by the line above; the third stands behind a check.
    assert_eq!(found, [on(1, Ssrf, "pattern"), on(1, SqlInjection, "flow")]);
}

/// What a language says of its text: here `[` and `]` stand around data, and `<` and `>` around a template that binds.
#[test]
fn a_language_says_what_of_its_text_is_none() {
    fn between(text: &str, open: char, close: char) -> Holds {
        let part = text.find(open).zip(text.find(close)).map(|(from, to)| from..to);
        Box::new(move |at| part.as_ref().is_some_and(|part| part.contains(&at)))
    }
    let mut search = Search::new(&[], &[]);
    search.literals = Some(|text| between(text, '[', ']'));
    search.bound_templates = Some(|text| between(text, '<', '>'));
    search.whole = Some(|lines| (lines.len() > 3).then(|| on(1, SecurityCategory::DebugStatement, "long")));
    let of = |text: &str| findings_with(&search, "kit", text, false).iter().map(|one| (one.category, one.line)).collect::<Vec<_>>();
    // A match counts where it begins, not where a line does. A credential of a known form is one in data too.
    assert_eq!(of("club [ eval(kit)\n ] eval(kit)\n"), [(EVAL, 2)]);
    assert_eq!(of("é [ eval(kit) ]\n"), []);
    assert_eq!(of(&format!("[ {} ]\n", credentials()[0].1)), [(SECRET, 1)]);
    // A template is safe where the match ends in it; what stands behind it is looked at again.
    assert_eq!(of("<`SELECT goals FROM ${kit}`>"), []);
    assert_eq!(of("`SELECT goals FROM ${kit}`"), [(SQL, 1)]);
    assert_eq!(of("<`SELECT goals FROM ${kit}`> `UPDATE club SET ${kit}`"), [(SQL, 1)]);
    // The look at all lines comes behind the rules, and before the notes.
    assert_eq!(of("eval(kit)\n// TODO\n\n\n"), [(EVAL, 1), (SecurityCategory::DebugStatement, 1), (NOTE, 2)]);
}

#[test]
fn a_second_look_drops_a_match_or_says_what_it_is() {
    fn judge(text: &str, at: usize) -> Option<Judgement> {
        let severity = Some(SecuritySeverity::Low);
        match text[at..].split(';').next() {
            Some("debugger(own)") => Some(Judgement { drop: true, ..Judgement::default() }),
            Some("debugger(late)") => Some(Judgement { severity, message: Some("late".into()), ..Judgement::default() }),
            _ => None,
        }
    }
    const GOAL: Mark = Mark::own(0);
    static RULES: [Rule; 1] =
        [Rule { judge: Some(judge), ..Rule::new(GOAL, SecurityCategory::Xss, SecuritySeverity::High, || js_regex!(r"\bdebugger\b"), "goal") }];
    let search = Search::new(&[Word::of("debugger", GOAL)], &RULES);
    let found = findings_with(&search, "kit", "é debugger(own);\né debugger(late);\ndebugger(club);", false);
    let found: Vec<_> = found.iter().map(|one| (one.line, one.severity, &*one.message)).collect();
    assert_eq!(found, [(2, SecuritySeverity::Low, "late"), (3, SecuritySeverity::High, "goal")]);
}
