//! What is found in a script.

use file_core::pieces::{json_of, values};
use file_syntax::Found;

use crate::{read, GRAMMAR, LANGUAGES};

fn found<T>(text: &str, look: impl FnOnce(&Found) -> T) -> T {
    let tree = file_tree::read(GRAMMAR, text).unwrap();
    look(&read(&tree))
}

/// Each function with the calls in it, the first those outside of every one.
fn calls(text: &str) -> Vec<(String, String)> {
    let joined = |calls: &file_core::Calls| calls.iter().map(|call| format!("{}@{}:{}", call.name, call.line, call.column)).collect::<Vec<_>>().join(" ");
    found(text, |found| {
        let functions = found.functions.iter().map(|function| (function.name.to_string(), joined(&function.calls)));
        [(String::new(), joined(&found.outside))].into_iter().chain(functions).collect()
    })
}

/// Each import with its line; `!` stands before one that is run.
fn imports(text: &str) -> Vec<String> {
    found(text, |found| {
        found.imports.iter().map(|import| format!("{}{}@{}", if import.runs.is_some() { "!" } else { "" }, import.source, import.line)).collect()
    })
}

/// Each source with its line, and the variable that a request has for its base.
fn sources(text: &str) -> Vec<String> {
    found(text, |found| {
        let of = |source: &file_core::DataSource| {
            let table = source.entity.as_deref().map(|table| format!(" {table}")).unwrap_or_default();
            format!("{}{table}@{}{}", source.name, source.line, source.base_env.map(|base| format!(" {base}")).unwrap_or_default())
        };
        found.sources.iter().map(of).collect()
    })
}

fn pairs(expected: &[(&str, &str)]) -> Vec<(String, String)> {
    expected.iter().map(|(name, calls)| (name.to_string(), calls.to_string())).collect()
}

#[test]
fn a_command_is_a_call_of_the_program_that_it_runs() {
    let of = |text: &str| calls(text).remove(0).1;
    assert_eq!(of("sudo -u coach docker ps\nenv CUP=1 make -s\ntimeout 5s pass far && pass near || shoot"), "coach@1:0 make@2:0 pass@3:0 shoot@3:36");
    assert_eq!(of("echo x; \"$cmd\" now; ./bin/warm-up.sh; bin/away; cd ..; [ -z \"$x\" ]; é; go-far.now"), "go-far.now@1:71");
    assert_eq!(of("A=\"🏆\" B=1 kickoff \"$(whistle)\" | tee log"), "kickoff@1:0 whistle@1:22 tee@1:34");
    assert_eq!(of("sudo; sudo -v; xargs \"$cmd\""), "");
}

#[test]
fn a_function_has_the_calls_of_its_body_without_those_of_another_in_it() {
    let text = "warm_up\nkickoff() {\n  pass\n  inner() { throw_in; }\n  shoot\n}\nfunction rest ( halftime )\nswap() { :; } > \"$(target)\"\nif club; then away() { travel; }; fi\n";
    let expected = [
        ("", "warm_up@1:0 club@9:3"),
        ("kickoff", "pass@3:2 shoot@5:2"),
        ("inner", "throw_in@4:12"),
        ("rest", "halftime@7:16"),
        ("swap", ""),
        ("away", "travel@9:23"),
    ];
    assert_eq!(calls(text), pairs(&expected));
    let lines = found(text, |found| found.functions.iter().map(|function| (function.line, function.end_line)).collect::<Vec<_>>());
    assert_eq!(lines, [(2, 6), (4, 4), (7, 7), (8, 8), (9, 9)]);
}

#[test]
fn a_file_is_loaded_or_run() {
    let own = "DIR=$(cd \"$(dirname \"$0\")\" && pwd)\nHERE=\"${BASH_SOURCE[0]%/*}\"\nOTHER=x\nsource \"$DIR/lib/kit.sh\"\n. \"${HERE}/../pitch.bash\"\n. $OTHER/kit.sh\n. \"$(dirname \"$0\")/../goal.sh\"\n. $BATS_TEST_DIRNAME/a";
    assert_eq!(imports(own), ["./lib/kit.sh@4", "../pitch.bash@5", "../goal.sh@7", "./a@8"]);
    // The folder that the script is run in is not said, nor is what lies outside of the project.
    assert_eq!(
        imports("source $DIR/kit.sh\nDIR=$(dirname $0)\n. ./lines.sh\n. ./../x\nsource ./\nsource /etc/profile\n. ~/x\n. \"a*\"\nsource \"'kit'\"\nsource"),
        ["lines.sh@3", "../x@4", "kit@9"]
    );
    assert_eq!(
        imports("bash tidy.sh\nsh go.txt\nzsh -x b.sh\n./run/away.sh a\n./run/away\nsudo run/home.bash\nbash \"$x.sh\"\n/bin/x.sh"),
        ["!tidy.sh@1", "!run/away.sh@4", "!run/home.bash@6"]
    );
}

/// JavaScript cuts it at a unit, and half a character is left.
#[test]
fn a_string_without_an_end_is_not_read_within_a_character() {
    let fails = |text: &str| found(text, |found| found.failed.is_some());
    assert!(fails("bash $\"./tidy.sh\u{1f3c6}"));
    assert!(!fails("bash $\"./tidy.sh\u{1f3c6}\"") && !fails("bash $\"./tidy.sh\u{e9}") && !fails("bash './\u{1f3c6}"));
    assert_eq!(imports("bash $\"./tidy.sh\u{e9}"), ["!tidy.sh@1"]);
}

#[test]
fn a_folder_is_known_from_that_of_the_script() {
    let of = |lines: &[&str]| imports(&lines.join("\n")).join(" ");
    assert_eq!(of(&["DIR=$(dirname \"$0\")", "$DIR/wash.sh", "\"${DIR}\"/dry.sh --all", "sudo $DIR/wax.sh"]), "!./wash.sh@2 !./dry.sh@3 !./wax.sh@4");
    assert_eq!(of(&["DIR=\"$(cd -- \"$(dirname -- \"$0\")/..\" >/dev/null 2>&1 && pwd)/\"", "KIT=$DIR/kit.sh", "source $KIT"]), "../kit.sh@3");
    // One that is made from itself stays known, one that is set to something else does not.
    assert_eq!(of(&["DIR=${0%/*}", "DIR=$(readlink -f ${DIR})", "$DIR/wash.sh", "DIR=/opt", "$DIR/dry.sh"]), "!./wash.sh@3");
    assert_eq!(of(&["DIR=${0%/*}", "DIR=/opt tidy", "$DIR/wash.sh", "KITS=$DIR/kits tidy", "$KITS/fold.sh"]), "!./wash.sh@3");
    assert_eq!(of(&["DIR=$(dirname \"$1\")", "$DIR/wash.sh", "$GARAGE/wash.sh", "LAP=${0%/*}/$1", "$LAP/wash.sh"]), "");
}

#[test]
fn a_folder_is_known_as_far_as_the_script_always_sets_it() {
    let of = |lines: &str| imports(&["DIR=${0%/*}\n", lines].concat()).join(" ");
    let kept = [
        "if [ ! -d $DIR ]; then DIR=$PWD; fi",
        "[ -d $DIR ] || DIR=/opt",
        "case $1 in a) DIR=/opt ;; esac",
        "( DIR=/tmp; wash )",
        "X=$(DIR=/tmp; wash)",
        "wash <(DIR=/tmp; wash)",
        "pack() { local DIR=/tmp; }",
        "pack() { local DIR; DIR=..; }",
        "while wash; do DIR=$(pwd); done",
        "export DIR",
    ];
    for set in kept {
        assert_eq!(of(&[set, "\n. $DIR/kit.sh"].concat()), "./kit.sh@3", "{set}");
    }
    let lost = [
        "DIR=/opt",
        "if wash; then DIR=/opt; else DIR=/srv; fi",
        "while wash; do DIR=$(dirname $DIR); done",
        "for DIR in /opt/*; do wash; done",
        "read -r DIR",
        "unset DIR",
        "DIR+=s",
        "DIR='$DIR'",
        "pack() { DIR=${DIR%/*}; }",
    ];
    for set in lost {
        assert_eq!(of(&[set, "\n. $DIR/kit.sh"].concat()), "", "{set}");
    }
    assert_eq!(of("if wash; then DIR=/opt; $DIR/a.sh; else $DIR/b.sh; fi"), "!./b.sh@2");
    assert_eq!(of("if wash; then UP=$DIR/a; elif dry; then UP=$DIR/a; else UP=$DIR/a; fi\n. $UP/kit.sh"), "./a/kit.sh@3");
}

#[test]
fn a_folder_can_be_written_in_several_ways() {
    let sames = [
        "KITS=$(realpath $KITS)",
        "KITS=$KITS/",
        "KITS=${KITS%/}",
        "KITS=`cd $KITS && pwd`",
        "KITS=$(cd \"$KITS\" || exit 1; pwd)",
        "KITS=$( cd $KITS || exit ; pwd -P )",
        "KITS=$(cd $KITS || return 1; pwd || exit 1)",
    ];
    for same in sames {
        for (before, behind) in [("", ""), ("if wash; then ", "; fi"), ("case $KITS in /*) ;; *) ", " ;; esac"), ("wash && ", "")] {
            let text = ["KITS=${0%/*}/kits\n", before, same, behind, "\n. $KITS/fold.sh"].concat();
            assert_eq!(imports(&text), ["./kits/fold.sh@3"], "{text}");
        }
    }
    let of = |lines: &[&str]| imports(&lines.join("\n")).join(" ");
    assert_eq!(of(&["DIR=${0%/*}/..", "if wash; then DIR=$(cd $DIR && pwd); fi", ". $DIR/kit.sh"]), "../kit.sh@3");
    assert_eq!(of(&["SELF=$0", "if wash; then SELF=$(readlink -f $0); fi", ". $(dirname $SELF)/kit.sh"]), "./kit.sh@3");
    assert_eq!(of(&["DIR=${0%/*}", "wash && DIR=$DIR/", ". ${DIR}kit.sh"]), "./kit.sh@3");
    assert_eq!(of(&["DIR=${0%/*}/..", "wash && DIR=${0%/*}/kits", ". $DIR/kit.sh", "wash && DIR=.", ". $DIR/kit.sh"]), "");
    assert_eq!(
        of(&[". $(dirname ${BASH_SOURCE[@]})/a.sh", ". `dirname ${BASH_SOURCE[*]}`/b.sh", "`dirname $0`/c.sh", ". `dirname $0)/d.sh"]),
        "./a.sh@1 ./b.sh@2 !./c.sh@3"
    );
}

#[test]
fn a_command_in_a_chain_runs_behind_all_before_it() {
    let of = |lines: &str| imports(&["DIR=${0%/*}\n", lines].concat()).join(" ");
    assert_eq!(of("wash && DIR=/opt && . $DIR/none.sh\n. $DIR/kit.sh"), "./kit.sh@3");
    assert_eq!(of("wash && dry && # shine\nDIR=/opt && dry && . $DIR/none.sh || . $DIR/kit.sh"), "./kit.sh@3");
    assert_eq!(of("wash || DIR=/opt && . $DIR/kit.sh"), "./kit.sh@2");
    assert_eq!(of("wash && DIR=$DIR/kits && . $DIR/kit.sh"), "./kits/kit.sh@2");
}

#[test]
fn a_case_can_be_for_all_the_rest() {
    let of = |cases: &str| imports(&["DIR=${0%/*}\ncase $1 in ", cases, " esac\n. $DIR/kit.sh"].concat()).join(" ");
    for all in ["a) DIR=/opt ;; *) DIR=/srv ;;", "*) DIR=/opt ;;", "a) DIR=/opt ;; b|*) DIR=/srv ;;", "(*) DIR=/opt ;;"] {
        assert_eq!(of(all), "", "{all}");
    }
    for some in ["a) DIR=/opt ;; b) DIR=/srv ;;", "a) DIR=/opt ;; *) wash ;;", "a) DIR=/opt ;; \"*\") DIR=/srv ;;"] {
        assert_eq!(of(some), "./kit.sh@3", "{some}");
    }
}

#[test]
fn a_shell_runs_the_file_that_a_variable_names() {
    let text = "SCRIPT=${0%/*}/wash.sh\nbash \"$SCRIPT\"\nsh $SCRIPT --fast\nbash $1\nbash $0\nbash tools/dry.sh";
    assert_eq!(imports(text), ["!./wash.sh@2", "!./wash.sh@3", "!tools/dry.sh@6"]);
}

#[test]
fn a_folder_is_told_by_its_level() {
    let of = |folder: &str| imports(&["DIR=", folder, "\n. $DIR/kit.sh"].concat()).join(" ");
    for own in
        ["$(dirname \"$BASH_SOURCE\")", "$(dirname $(readlink -f \"$0\"))", "${BASH_SOURCE[0]%/*}", "$(cd ${0%/*} >/dev/null; pwd -P)", "$BATS_TEST_DIRNAME"]
    {
        assert_eq!(of(own), "./kit.sh@2", "{own}");
    }
    assert_eq!(of("$(dirname \"${0%/*}\")"), "../kit.sh@2");
    assert_eq!(of("$(dirname $(cd ${0%/*}/../.. && pwd))"), "../../../kit.sh@2");
    assert_eq!(of("$(cd ${0%/*}/kits/.. && pwd)/home"), "./home/kit.sh@2");
    // What a folder ends with is a slash of its own.
    let slash = "DIR=$(dirname $0)/kits/\n. ${DIR}kit.sh\n. $DIR/kit.sh\n$(dirname $DIR)/dry.sh\n${DIR%/*}/wash.sh";
    assert_eq!(imports(slash), ["./kits/kit.sh@2", "./kits/kit.sh@3", "!./dry.sh@4", "!./kits/wash.sh@5"]);
    let unknown = [
        "$(cd $0/.. && pwd)",
        "$0/..",
        "$(dirname ${BASH_SOURCE[1]})",
        "$(dirname $0 | xargs dirname)",
        "${0%/x}",
        "${0##*/}",
        "$(cd ${0%/*})",
        "$(dirname $0 && pwd)",
        "$(dirname $PWD)",
    ];
    for other in unknown {
        assert_eq!(of(other), "", "{other}");
    }
    let deep = ["$(dirname ".repeat(9), "$0".to_string(), ")".repeat(9)].concat();
    assert_eq!(of(&deep), "");
    assert_eq!(imports("FILE=$0\nDIR=$(dirname $FILE)\nDIR+=/kits\n. $DIR/kit.sh\n. '$DIR/kit.sh'"), ["./kits/kit.sh@4"]);
}

#[test]
fn a_request_has_a_method_and_an_address() {
    assert_eq!(sources("curl \"$API_URL/clubs/$ID\"\ncurl \"${api:-http://x}/v1/${B}\"\nhttp $URL\nls /clubs"), ["GET /clubs/{ID}@1 API_URL", "GET /v1/{B}@2"]);
    let of = |text: &str| sources(text).join(", ");
    assert_eq!(of("curl -sS -X post -H 'x: https://a.b' -o /dev/null https://league.example/clubs"), "POST https://league.example/clubs@1");
    assert_eq!(
        of("curl -Xpatch /a; curl --request=put /b; curl /c -X; curl -X '' -d x /d; curl -I /e"),
        "PATCH /a@1, PUT /b@1, GET /c@1, POST /d@1, HEAD /e@1"
    );
    assert_eq!(
        of("curl -d /x /a; curl --data=x /b; curl -F x=1 /c; wget --post-data=a /d; wget --method=delete /e; wget --method= /f"),
        "POST /a@1, POST /b@1, POST /c@1, POST /d@1, DELETE /e@1,  /f@1"
    );
    assert_eq!(
        of("http PUT /a; https POST /b; curl PUT /c; wget -O /x /d; curl -O /e; curl /f /g"),
        "PUT /a@1, POST /b@1, GET /c@1, GET /d@1, GET /e@1, GET /f@1"
    );
}

#[test]
fn a_client_of_a_database_is_given_statements() {
    assert_eq!(
        sources("psql -c \"SELECT * FROM clubs JOIN players ON 1 = 1; DELETE FROM kits\"\necho \"SELECT * FROM echoes\"\nmysql -e update"),
        ["SELECT clubs@1", "SELECT players@1", "DELETE FROM kits@1"]
    );
    assert_eq!(sources("kubectl exec db -- mysql -e '\nSELECT 1\nFROM clubs;\n\nSELECT 2 FROM kits'"), ["SELECT clubs@2", "SELECT kits@5"]);
    assert_eq!(sources("psql -c \"DELETE FROM \\\"Laps\\\"\""), ["DELETE FROM Laps@1"]);
    // What is handed to a command comes before what it is given.
    let handed = "cat <<SQL | docker exec -i db mysql \"INSERT INTO shirts VALUES (1)\"\n\nUPDATE clubs\n  SET a = '\\n';\nSELECT 1 FROM kits;\nSQL\ncat <<EOF\nSELECT * FROM nothing\nEOF\n";
    assert_eq!(sources(handed), ["UPDATE clubs@3", "SELECT kits@5", "INSERT INTO shirts@1"]);
}

#[test]
fn a_script_is_an_analysis() {
    let json = json_of(
        &LANGUAGES,
        "bash",
        "# Kicks the match off. Then more.\nkickoff() {\n  if a && b; then\n    (while c; do d; done)\n  fi\n}\ncurl x\nClub.find\n",
    );
    assert_eq!(values(&json, "name"), ["<setup>", "curl", "Club.find", "kickoff", "a", "b", "c", "d"]);
    assert_eq!(values(&json, "kind"), ["api-call", "internal", "internal", "internal", "internal", "internal"]);
    assert_eq!(values(&json, "doc"), ["Kicks the match off."]);
    assert_eq!(
        json.split_once("\"complexities\":").unwrap().1,
        r#"[{"functionName":"kickoff","complexity":4,"line":2,"endLine":6,"cognitive":5,"nestingDepth":3,"paramCount":0}],"typeReferences":[{"rawType":"Club","typeName":"Club","usageKind":"instantiation","sourceFile":"kit","sourceLine":8,"sourceSymbol":"<setup>","confidence":"INFERRED"}]}"#
    );
    let broken = json_of(&LANGUAGES, "bash", "pass\nfor (( ;;\n");
    assert!(broken.contains("\"parseErrors\":{\"nodes\":1,\"missing\":0,\"ratio\":"), "{broken}");
}
