//! What is found in a test of bats, and which files it needs for that.

use file_core::{pieces, read, Answer, File, FrameworkHints, OtherFile};

use crate::bats::prepare;
use crate::BASH;

fn file<'a>(path: &'a str, text: &'a str, other_files: &'a [OtherFile<'a>]) -> File<'a> {
    File { other_files, ..pieces::file("bash", path, text) }
}

/// The text that is parsed for a test whose helpers are not there.
fn prepared(text: &str) -> String {
    let gone = ["garage/kit.bash", "garage/kit.sh", "garage/a/away.sh"].map(|path| OtherFile { path, text: None });
    prepare(&file("garage/club.bats", text, &gone)).unwrap().unwrap().text
}

/// The analysis of a test, and what it has asked for, with these files in the project.
fn answer(path: &str, text: &str, project: &[(&str, &str)]) -> (String, Vec<String>) {
    let mut asked: Vec<String> = Vec::new();
    loop {
        let others: Vec<OtherFile> =
            asked.iter().map(|path| OtherFile { path, text: project.iter().find(|(known, _)| known == path).map(|(_, text)| *text) }).collect();
        match read(&file(path, text, &others), &BASH, &FrameworkHints::default()) {
            Answer::Asks(paths) => {
                drop(others);
                asked.extend(paths);
            }
            Answer::Json(json) => return (json, asked),
            other => panic!("{other:?}"),
        }
    }
}

/// What a test runs, each with its line.
fn runs(json: &str) -> Vec<String> {
    let of = |record: &str| {
        let (source, rest) = record.split_once('"')?;
        let line = rest.split_once("\"executes\":true,\"line\":")?.1;
        Some(format!("{source}@{}", line.split('}').next()?))
    };
    json.split("{\"source\":\"").skip(1).filter_map(|record| of(record.split("{\"name\":").next()?)).collect()
}

#[test]
fn a_test_is_a_function_with_a_title() {
    assert_eq!(
        prepared("@test \"parks\" {\n  pass\n}\n\t@test 'away' { pass; }\n@test broken {\r"),
        "__bats_test_1() {\n  pass\n}\n\t__bats_test_2() { pass; }\n@test broken {\r"
    );
    let (json, asked) = answer("garage/club.bats", "@test \"parks \\\"one\\\"   club \" {\n  pass\n}\nsetup() { warm_up; }\n@test \"\" { shoot; }\n", &[]);
    assert!(asked.is_empty());
    assert!(json.contains("{\"name\":\"parks \\\"one\\\" club\",\"params\":[]"), "{json}");
    assert!(json.contains("\"line\":1,\"endLine\":3,\"testCase\":{\"title\":\"parks \\\"one\\\" club\",\"path\":[],\"kind\":\"case\"}}"), "{json}");
    assert!(json.contains("\"testCase\":{\"title\":\"setup\",\"path\":[],\"kind\":\"hook\"}}"), "{json}");
    assert!(json.contains("{\"name\":\"__bats_test_2\",\"params\":[]"), "{json}");
    assert!(json.contains("{\"functionName\":\"parks \\\"one\\\" club\""), "{json}");
    assert!(prepare(&file("garage/club.sh", "@test \"a\" {", &[])).unwrap().is_none());
}

/// One that the grammar takes for no function is a command of the file.
#[test]
fn a_test_is_no_call() {
    assert!(!answer("club.bats", "__bats_test_1 a\nkickoff\n", &[]).0.contains("__bats_test"));
}

#[test]
fn what_a_test_runs_and_loads_stands_where_it_stood() {
    assert_eq!(
        prepared("  run kickoff a\n\tA=1 B=\"x y\" run -1 ! --keep pass\nrun\nrun | x\nrunner x"),
        "      kickoff a\n\tA=1 B=\"x y\"                 pass\nrun\nrun | x\nrunner x"
    );
    let loaded = "source \"${BATS_TEST_DIRNAME}/kit.bash\"\n  source \"${BATS_TEST_DIRNAME}/a/away.sh\"\nload \"$x\"\nload a b\nload c;";
    assert_eq!(prepared("load kit\n  load 'a/away.sh' # x\nload \"$x\"\nload a b\nload c;"), loaded);
    // A text that is handed to a command is none of the test.
    assert_eq!(
        prepared("cat <<-'EOF' x\nrun a\n@test \"a\" {\n  EOF\nrun b\ncat <<< y\nrun c"),
        "cat <<-'EOF' x\nrun a\n@test \"a\" {\n  EOF\n    b\ncat <<< y\n    c"
    );
    let (json, _) =
        answer("garage/club.bats", "run ./bin/table\nrun \"$BATS_TEST_DIRNAME/../bin/x\" a\nrun ${BATS_TEST_DIRNAME}/y/z\nrun ./../bin/w\nrun bin/v.sh\n", &[]);
    assert_eq!(runs(&json), ["bin/table@1", "../bin/x@2", "./y/z@3", "./../bin/w@4"]);
}

#[test]
fn a_command_can_be_a_script_on_the_path() {
    let kit = ("garage/kit.bash", "PATH=\"${BATS_TEST_DIRNAME}/../libexec:$PATH\"\nwash() { :; }\nalias fold=x\n");
    let tools = ("garage/tools.sh", "export PATH=$BATS_TEST_DIRNAME/bin:/usr/bin:$x/y:${PATH}\n");
    let project =
        [kit, tools, ("libexec/", "libexec/club-park\nlibexec/fold\nlibexec/pass\nlibexec/wash"), ("garage/bin/", "garage/bin/pass\ngarage/bin/shoot")];
    let test = "load kit\nload tools\n@test \"a\" {\n  PATH=$BATS_TEST_DIRNAME/own:$PATH\n  run club-park x\n  pass; wash\n  run shoot\n  fold\n}\n@test \"b\" { PATH=/x; }\nfunction shoot { :; }\n";
    let (json, asked) = answer("garage/club.bats", test, &project);
    assert_eq!(asked, ["garage/kit.bash", "garage/tools.bash", "garage/tools.sh", "garage/bin/", "libexec/"]);
    assert_eq!(runs(&json), ["libexec/club-park@5", "garage/bin/pass@6"]);
    // One that drops what was there begins again, and what is above the project is asked for and not there.
    let again = "load kit\nPATH=/usr/bin\nPATH=\"$BATS_TEST_DIRNAME/../..:$PATH\"\nPATH=\"${BATS_TEST_DIRNAME}:$PATH\"\nclub-park\n";
    let (json, asked) = answer("garage/club.bats", again, &[kit, ("garage/", "garage/club-park")]);
    assert_eq!(asked, ["garage/kit.bash", "garage/", "../"]);
    assert_eq!(runs(&json), ["garage/club-park@5"]);
    // A script at the root has a path that begins there.
    assert_eq!(runs(&answer("club.bats", "PATH=$BATS_TEST_DIRNAME:$PATH\nkickoff\n", &[("./", "/kickoff")]).0), ["/kickoff@2"]);
    // A folder can be said over the name that the project's own one has on the disk.
    let over = "PATH=$BATS_TEST_DIRNAME/../../league/bin:$PATH\nkickoff\n";
    assert_eq!(runs(&answer("garage/club.bats", over, &[("../league/bin/", "bin/kickoff")]).0), ["bin/kickoff@2"]);
}

#[test]
fn a_test_reads_no_more_than_eight_helpers() {
    let text: String = (0..10).map(|n| format!("load kit{n}.sh\n")).collect();
    let paths: Vec<String> = (0..10).map(|n| format!("kit{n}.sh")).collect();
    let texts: Vec<String> = (0..10).map(|n| format!("PATH=$BATS_TEST_DIRNAME/{n}:$PATH")).collect();
    let project: Vec<(&str, &str)> = paths.iter().zip(&texts).map(|(path, text)| (path.as_str(), text.as_str())).collect();
    let (_, asked) = answer("club.bats", &text, &project);
    assert_eq!(asked[..10], paths);
    assert_eq!(asked[10..], ["/7/", "/6/", "/5/", "/4/", "/3/", "/2/", "/1/", "/0/"]);
}
