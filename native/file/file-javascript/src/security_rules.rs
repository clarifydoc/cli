//! What JavaScript has that lets others in: text that becomes a page, a shell command put together, a setting that is off.

use std::ops::Range;
use std::sync::LazyLock;

use file_core::{Finding, Mark, Reads, Rule, Search, Word, CREDENTIAL_CONTEXT};
use js_regex::{built, js_regex, JsRegex};
use model::{trim_start, SecurityCategory, SecuritySeverity};

use crate::html_escapes::{judge_html_assignment, judge_literal_shell_command};
use crate::literal_spans::js_literals;
use crate::template_tags::js_bound_templates;

const MARKUP: Mark = Mark::own(0);
const SET_MARKUP: Mark = Mark::own(1);
const FUNCTION: Mark = Mark::own(2);
const EXEC: Mark = Mark::own(3);
const SHELL: Mark = Mark::own(4);
const CORS: Mark = Mark::own(5);
const NO_CHECK: Mark = Mark::own(6);
const PUBLIC: Mark = Mark::own(7);
const COOKIE: Mark = Mark::own(8);
const WEAK: Mark = Mark::own(9);
const DEBUGGER: Mark = Mark::own(10);

/// The rules of every text with those of JavaScript. What begins in a text or in a pattern is data to all of them, and a
/// query in a template whose tag binds the values is safe.
///
// port: src/extractors/plugins/javascript/meta.ts#SECURITY_RULES@6fd60d6b0be9
pub fn search() -> &'static Search {
    static SEARCH: LazyLock<Search> = LazyLock::new(|| {
        let mut search = Search::new(&WORDS, &RULES);
        search.literals = Some(|text| {
            let literals = js_literals(text);
            Box::new(move |at| literals.holds(at))
        });
        search.bound_templates = Some(|text| {
            let templates = js_bound_templates(text);
            Box::new(move |at| templates.holds(at))
        });
        search.whole = Some(console_calls);
        search
    });
    &SEARCH
}

const WORDS: [Word; 17] = [
    Word::of("cors", CORS),
    Word::of("createcipher", WEAK),
    Word::of("createhash", WEAK),
    Word::of("dangerouslysetinnerhtml", SET_MARKUP),
    Word::of("debugger", DEBUGGER),
    Word { text: "exec", mark: EXEC, counts: is_called },
    Word::of("execfile", SHELL),
    Word { text: "execsync", mark: EXEC, counts: is_called },
    Word { text: "function", mark: FUNCTION, counts: |text, at| &text[at] == "Function" },
    Word::of("httponly", COOKIE),
    Word { text: "import.meta.env", mark: PUBLIC, counts: has_member },
    Word::of("innerhtml", MARKUP),
    Word::of("node_tls_reject_unauthorized", NO_CHECK),
    Word::of("outerhtml", MARKUP),
    Word { text: "process.env", mark: PUBLIC, counts: has_member },
    Word::of("rejectunauthorized", NO_CHECK),
    Word::of("spawn", SHELL),
];

fn is_called(text: &str, at: Range<usize>) -> bool {
    trim_start(&text[at.end..]).starts_with('(')
}

fn has_member(text: &str, at: Range<usize>) -> bool {
    trim_start(&text[at.end..]).starts_with('.')
}

static RULES: [Rule; 11] = [
    Rule {
        priority: 20.0,
        judge: Some(judge_html_assignment),
        ..Rule::new(
            MARKUP,
            SecurityCategory::Xss,
            SecuritySeverity::High,
            || js_regex!(r"(?:inner|outer)HTML\s*\+?=(?!=)\s*(?:[A-Za-z_$]|[^;\n]*?(?:\$\{|\+\s*[A-Za-z_$]))"),
            "Direct innerHTML assignment can lead to XSS. Sanitize user input.",
        )
    },
    Rule {
        priority: 21.0,
        ..Rule::new(
            SET_MARKUP,
            SecurityCategory::Xss,
            SecuritySeverity::High,
            || js_regex!(r"dangerouslySetInnerHTML"),
            "dangerouslySetInnerHTML can lead to XSS attacks. Sanitize input.",
        )
    },
    Rule {
        priority: 31.0,
        ..Rule::new(
            FUNCTION,
            SecurityCategory::EvalExec,
            SecuritySeverity::Medium,
            || js_regex!(r"new\s+Function\s*\("),
            "Function constructor is similar to eval(). Consider alternatives.",
        )
    },
    Rule {
        priority: 32.0,
        ..Rule::new(
            EXEC,
            SecurityCategory::CommandInjection,
            SecuritySeverity::High,
            || {
                js_regex!(
                    r#"(?:(?<![.\w$])|\b(?:child_process|childProcess|cp|proc|shell)\.)(?:exec|execSync)\s*\(\s*(?:`[^`]*\$\{|['"][^'"\n]*['"]\s*\+|[A-Za-z_$][\w$.]*\s*\+)"#
                )
            },
            "A shell command built from values: anything that reaches them can run commands. Pass arguments to execFile/spawn instead.",
        )
    },
    Rule {
        priority: 32.0,
        reads: Reads::Text,
        can_match: |text| text.contains("shell"),
        judge: Some(judge_literal_shell_command),
        ..Rule::new(
            SHELL,
            SecurityCategory::CommandInjection,
            SecuritySeverity::Medium,
            || js_regex!(r"\b(?:spawn|spawnSync|execFile|execFileSync)\s*\([^;]*?\bshell\s*:\s*true\b", "g"),
            "A process started through a shell (shell: true): its arguments are parsed by the shell. Drop the shell or quote every value.",
        )
    },
    Rule {
        priority: 33.0,
        reads: Reads::Text,
        can_match: |text| text.contains("credentials"),
        ..setting(
            CORS,
            "CWE-942",
            SecuritySeverity::High,
            || {
                js_regex!(
                    r#"\bcors\s*\(\s*\{[^}]*\borigin\s*:\s*(?:['"`]\*['"`]|true)[^}]*\bcredentials\s*:\s*true|\bcors\s*\(\s*\{[^}]*\bcredentials\s*:\s*true[^}]*\borigin\s*:\s*(?:['"`]\*['"`]|true)"#,
                    "g"
                )
            },
            "CORS reflects any origin together with credentials: any site can make authenticated requests on a user's behalf.",
        )
    },
    Rule {
        priority: 34.0,
        ..setting(
            NO_CHECK,
            "CWE-295",
            SecuritySeverity::High,
            || js_regex!(r#"\brejectUnauthorized\s*:\s*false\b|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0"#),
            "TLS certificate verification is turned off.",
        )
    },
    Rule {
        priority: 34.0,
        ..setting(
            PUBLIC,
            "CWE-200",
            SecuritySeverity::High,
            || {
                js_regex!(
                    r"\b(?:process\.env|import\.meta\.env)\s*\.\s*(?:NEXT_PUBLIC|NUXT_PUBLIC|VITE|REACT_APP|EXPO_PUBLIC|GATSBY|PUBLIC)_\w*?(?:SECRET|PRIVATE_KEY|PASSWORD|PASSWD|SERVICE_ROLE)\w*"
                )
            },
            "A secret read from a public build variable: the bundler inlines it into the code every browser downloads.",
        )
    },
    Rule {
        priority: 35.0,
        ..setting(
            COOKIE,
            "CWE-1004",
            SecuritySeverity::Medium,
            || js_regex!(r"\bhttpOnly\s*:\s*false\b"),
            "A cookie readable from JavaScript (httpOnly: false): one XSS reads the session.",
        )
    },
    Rule {
        priority: 36.0,
        ..Rule::new(
            WEAK,
            SecurityCategory::WeakCrypto,
            SecuritySeverity::Medium,
            || {
                built!(JsRegex::new(
                    &[
                        r#"\bcreateHash\s*\(\s*['"\x60](?:md5|sha1|MD5|SHA1)['"\x60](?=.*"#,
                        CREDENTIAL_CONTEXT,
                        r#")|\bcreateCipheriv?\s*\(\s*['"\x60](?:des|rc4|bf|DES|RC4|BF|[\w-]*-ecb)"#
                    ]
                    .concat(),
                    ""
                ))
            },
            "Broken or weak cryptography (MD5/SHA-1, DES/RC4, ECB). Use SHA-256+ and AES-GCM.",
        )
    },
    Rule {
        priority: 90.0,
        in_tests: true,
        ..Rule::new(
            DEBUGGER,
            SecurityCategory::DebugStatement,
            SecuritySeverity::Low,
            || js_regex!(r"\bdebugger\b"),
            "debugger statement found. Remove before production.",
        )
    },
];

/// A setting that weakens what it is for.
const fn setting(mark: Mark, cwe: &'static str, severity: SecuritySeverity, pattern: fn() -> &'static JsRegex, message: &'static str) -> Rule {
    Rule { cwe: Some(cwe), ..Rule::new(mark, SecurityCategory::InsecureConfig, severity, pattern, message) }
}

/// One finding for a file that writes to the console on more than three lines.
///
// port: src/extractors/plugins/javascript/meta.ts#consolePostScan@5898f9e92836
fn console_calls(lines: &[&str]) -> Option<Finding> {
    let mut rows = (0..lines.len()).filter(|row| lines[*row].contains("console.") && js_regex!(r"console\.(log|debug|info)\(").test(lines[*row]));
    let first = rows.next()?;
    let count = rows.count() + 1;
    (count > 3).then(|| Finding {
        category: SecurityCategory::DebugStatement,
        severity: SecuritySeverity::Low,
        message: format!("{count} console statements found. Remove before production.").into(),
        line: first + 1,
        snippet: String::new(),
        cwe: Some("CWE-489"),
        flow: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use file_core::pieces::{file, values};
    use file_core::{read, Answer, FrameworkHints};

    /// What is found in a text, by its number in the CWE list.
    fn found_in(path: &str, text: &str) -> Vec<String> {
        match read(&file("typescript", path, text), crate::LANGUAGES[0].1, &FrameworkHints::default()) {
            Answer::Json(json) => values(&json, "cwe"),
            other => panic!("{other:?}"),
        }
    }

    fn found(text: &str) -> Vec<String> {
        found_in("club/match.ts", &format!("export function kickoff() {{\n{text}\n}}\n"))
    }

    #[test]
    fn each_rule_finds_its_line() {
        for (text, cwe) in [
            ("board.innerHTML = goals;", "CWE-79"),
            ("board.outerHTML += `<b>${goals}</b>`;", "CWE-79"),
            ("board.innerHTML = '<b>' + goals;", "CWE-79"),
            ("return <p dangerouslySetInnerHTML={{ __html: goals }} />;", "CWE-79"),
            ("return new Function ('club', body);", "CWE-95"),
            ("exec(`tar xf ${kit}`);", "CWE-78"),
            ("child_process.execSync ('tar xf ' + kit);", "CWE-78"),
            ("exec(tar + kit);", "CWE-78"),
            ("spawnSync('tar', [kit], {\n  shell: true,\n});", "CWE-78"),
            ("execFile(tar, { shell : true });", "CWE-78"),
            ("app.use(cors({\n  origin: '*',\n  credentials: true\n}));", "CWE-942"),
            ("app.use(cors({ credentials: true, origin: true }));", "CWE-942"),
            ("open({ rejectUnauthorized: false });", "CWE-295"),
            ("process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';", "CWE-295"),
            ("open(process.env.NEXT_PUBLIC_CLUB_SECRET);", "CWE-200"),
            ("open(import.meta.env . VITE_SERVICE_ROLE_KEY);", "CWE-200"),
            ("keep('club', { httpOnly: false });", "CWE-1004"),
            ("createHash('md5').update(password);", "CWE-327"),
            ("createCipheriv(\"aes-128-ecb\", key, null);", "CWE-327"),
            ("debugger;", "CWE-489"),
        ] {
            assert_eq!(found(text), [cwe], "{text}");
        }
    }

    #[test]
    fn what_lets_nobody_in_is_none() {
        for text in [
            "board.innerHTML = '';",
            "if (board.innerHTML === goals) return;",
            "return isFunction (club);",
            "pattern.exec(`${club}`);",
            "exec('tar xf kit.tar');",
            "spawn('tar', [kit]);\nopen({ shell: true });",
            "app.use(cors({ origin: '*' }));",
            "open({ rejectUnauthorized: true });",
            "open(process.env.NEXT_PUBLIC_MAP_TOKEN);",
            "createHash('md5').update(page);",
            "// debugger;",
        ] {
            assert_eq!(found(text), [""; 0], "{text}");
        }
    }

    #[test]
    fn many_calls_of_the_console_are_one_finding() {
        let lines = ["console.log(1);", "console.debug(2);", "console.warn(3);", "console.info(4);"];
        assert_eq!(found(&lines.join("\n")), [""; 0]);
        assert_eq!(found(&[&lines[..], &["club.console.log(5); console.log(6);"]].concat().join("\n")), ["CWE-489"]);
    }

    #[test]
    fn a_test_has_only_what_is_left_in_it_by_mistake() {
        let text = "board.innerHTML = goals;\ndebugger;\n";
        assert_eq!(found_in("club/match_spec.ts", text), ["CWE-489"]);
        assert_eq!(found_in("test/match.ts", text), ["CWE-489"]);
        assert_eq!(found_in("pages/test/match.ts", text), ["CWE-79", "CWE-489"]);
    }
}
