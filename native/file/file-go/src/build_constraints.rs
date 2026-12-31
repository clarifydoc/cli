//! What keeps a file out of a build: `src/extractors/plugins/go/build-constraints.ts`. The build is one for Linux on amd64.
//! Its constraints stand in the name of the file or in the comments above the package clause.

use js_regex::js_regex;
use model::trim;

// port: src/extractors/plugins/go/build-constraints.ts#GOOS@6b0ec3fdf097
const SYSTEMS: [&str; 18] = [
    "aix",
    "android",
    "darwin",
    "dragonfly",
    "freebsd",
    "hurd",
    "illumos",
    "ios",
    "js",
    "linux",
    "nacl",
    "netbsd",
    "openbsd",
    "plan9",
    "solaris",
    "wasip1",
    "windows",
    "zos",
];
// port: src/extractors/plugins/go/build-constraints.ts#GOARCH@4fcce75091dd
const MACHINES: [&str; 24] = [
    "386",
    "amd64",
    "amd64p32",
    "arm",
    "armbe",
    "arm64",
    "arm64be",
    "loong64",
    "mips",
    "mipsle",
    "mips64",
    "mips64le",
    "mips64p32",
    "mips64p32le",
    "ppc",
    "ppc64",
    "ppc64le",
    "riscv",
    "riscv64",
    "s390",
    "s390x",
    "sparc",
    "sparc64",
    "wasm",
];
/// The tags that this build sets.
// port: src/extractors/plugins/go/build-constraints.ts#DEFAULT_TAGS@0475d0d3550d
const SET: [&str; 3] = ["linux", "amd64", "unix"];
/// The tags that only a code generator sets, to read what it works from. A file that asks for one is in no program.
// port: src/extractors/plugins/go/build-constraints.ts#GENERATOR_TAGS@ee999a72f9e2
const OF_GENERATORS: [&str; 1] = ["wireinject"];
/// Constraints below this line are not read.
const HEADER_LINES: usize = 200;

/// Whether the build has something. None: it depends on what else it is given.
type Answer = Option<bool>;

// port: src/extractors/plugins/go/build-constraints.ts#not@0f484a646c5f
fn not(a: Answer) -> Answer {
    a.map(|a| !a)
}

// port: src/extractors/plugins/go/build-constraints.ts#and@650916837131
fn and(a: Answer, b: Answer) -> Answer {
    if a == Some(false) || b == Some(false) {
        Some(false)
    } else {
        a.and(b)
    }
}

// port: src/extractors/plugins/go/build-constraints.ts#or@d75e2bac747f
fn or(a: Answer, b: Answer) -> Answer {
    not(and(not(a), not(b)))
}

/// A system or a machine that is not the one of this build is not there, and neither is a generator. Any other tag can be
/// given to it.
///
// port: src/extractors/plugins/go/build-constraints.ts#tag@8d4b2904d026
// port: src/extractors/plugins/go/build-constraints.ts#DECIDED@5218dfcddf1d
fn tag(name: &str) -> Answer {
    if SET.contains(&name) {
        return Some(true);
    }
    (SYSTEMS.contains(&name) || MACHINES.contains(&name) || OF_GENERATORS.contains(&name)).then_some(false)
}

/// What a `//go:build` line says of this build. None as well for one that cannot be read.
///
// port: src/extractors/plugins/go/build-constraints.ts#evalGoBuildExpr@b884c422c7ed
fn expression(text: &str) -> Answer {
    let mut reading = Expression { words: js_regex!(r"&&|\|\||[!()]|[\w.]+", "g").match_all(text).map(|word| word.as_str()).collect(), at: 0, is_sound: true };
    let answer = reading.any();
    if reading.is_sound && reading.at == reading.words.len() {
        answer
    } else {
        None
    }
}

struct Expression<'t> {
    words: Vec<&'t str>,
    at: usize,
    is_sound: bool,
}

impl Expression<'_> {
    fn takes(&mut self, word: &str) -> bool {
        let is_next = self.words.get(self.at) == Some(&word);
        self.at += usize::from(is_next);
        is_next
    }

    fn any(&mut self) -> Answer {
        let mut answer = self.all();
        while self.takes("||") {
            answer = or(answer, self.all());
        }
        answer
    }

    fn all(&mut self) -> Answer {
        let mut answer = self.one();
        while self.takes("&&") {
            answer = and(answer, self.one());
        }
        answer
    }

    fn one(&mut self) -> Answer {
        if self.takes("!") {
            return not(self.one());
        }
        if self.takes("(") {
            let answer = self.any();
            self.is_sound &= self.takes(")");
            return answer;
        }
        match self.words.get(self.at) {
            Some(word) if !matches!(*word, "&&" | "||" | ")") => {
                self.at += 1;
                tag(word)
            }
            _ => {
                self.is_sound = false;
                None
            }
        }
    }
}

/// What a `// +build` line says of this build: one of its parts has to hold, with all that stands between its commas.
///
// port: src/extractors/plugins/go/build-constraints.ts#evalPlusBuildLine@ed7f8ad4c6f4
fn older(line: &str) -> Answer {
    let term = |term: &str| term.strip_prefix('!').map_or_else(|| tag(term), |name| not(tag(name)));
    let part = |part: &str| part.split(',').map(term).reduce(and).unwrap_or(Some(true));
    line.split(model::is_space).filter(|text| !text.is_empty()).map(part).reduce(or).unwrap_or(Some(false))
}

/// The end of a file's name that keeps it out: `_windows` of `kit_windows_test.go`.
///
// port: src/extractors/plugins/go/build-constraints.ts#fileNameConstraint@4b3c0fa94ae9
fn of_name(path: &str) -> Option<&str> {
    let name = path.rsplit('/').next().unwrap_or(path);
    let name = name.strip_suffix(".go").unwrap_or(name);
    let name = name.strip_suffix("_test").unwrap_or(name);
    let (before, last) = name.rsplit_once('_')?;
    let is_machine = MACHINES.contains(&last);
    if let Some((first, system)) = before.rsplit_once('_').filter(|(_, system)| is_machine && SYSTEMS.contains(system)) {
        return (!SET.contains(&system) || !SET.contains(&last)).then(|| &name[first.len()..]);
    }
    ((is_machine || SYSTEMS.contains(&last)) && !SET.contains(&last)).then(|| &name[before.len()..])
}

/// The constraint that keeps the file out, as it is written, by the text of the file as it is written and its path. None:
/// the build has the file, or it depends on what else it is given.
///
// port: src/extractors/plugins/go/build-constraints.ts#goDefaultBuildExclusion@2a57cfa6bce1
pub fn exclusion(source: &str, path: &str) -> Option<String> {
    if let Some(end) = of_name(path) {
        return Some(format!("file name {end}"));
    }
    let mut lines = Vec::new();
    let mut is_comment = false;
    for line in source.split('\n').take(HEADER_LINES).map(trim) {
        if is_comment || line.starts_with("/*") {
            is_comment = !line.contains("*/");
        } else if let Some(constraint) = js_regex!(r"^\/\/go:build\s+(.+)$").first_group(line) {
            // The older lines say nothing beside it.
            return (expression(constraint) == Some(false)).then(|| format!("//go:build {}", trim(constraint)));
        } else if let Some(constraint) = js_regex!(r"^\/\/\s*\+build\s+(.+)$").first_group(line) {
            lines.push(trim(constraint));
        } else if !line.is_empty() && !line.starts_with("//") {
            break;
        }
    }
    let is_out = lines.iter().map(|line| older(line)).reduce(and).unwrap_or(Some(true)) == Some(false);
    is_out.then(|| lines.iter().map(|line| format!("// +build {line}")).collect::<Vec<_>>().join("; "))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(path: &str, source: &str) -> String {
        exclusion(source, path).unwrap_or_default()
    }

    #[test]
    fn a_name_ends_in_the_system_and_the_machine_of_the_file() {
        let names = [
            ("kit/wash_windows.go", "file name _windows"),
            ("wash_linux_arm64_test.go", "file name _linux_arm64"),
            ("wash_kick_arm64.go", "file name _arm64"),
            ("wash_darwin_amd64.go", "file name _darwin_amd64"),
            ("wash_linux_amd64.go", ""),
            ("wash_arm64_linux.go", ""),
            ("wash_linux.go", ""),
            ("windows.go", ""),
            ("_windows.go", "file name _windows"),
            ("kit_windows/wash.go", ""),
            ("wash_unix.go", ""),
            ("wash_windows_test_test.go", ""),
            ("wash_windows", "file name _windows"),
        ];
        for (name, expected) in names {
            assert_eq!(said(name, "package kit\n"), expected, "{name}");
        }
    }

    #[test]
    fn a_line_says_which_builds_have_the_file() {
        let lines = [
            ("windows", true),
            ("!linux", true),
            ("linux && !amd64 || darwin", true),
            ("(windows || darwin) && cup", true),
            ("!(unix || cup)", true),
            ("windows, darwin", false),
            ("windows || cup", false),
            ("!cup && linux", false),
            ("wireinject", true),
            ("!wireinject", false),
            ("!!linux", false),
            ("(windows", false),
            ("windows)", false),
            ("windows &&", false),
            ("&& windows", false),
            ("go1.21 && windows", true),
            ("- windows", true),
            ("windows\rx", false),
        ];
        for (line, is_out) in lines {
            let expected = if is_out { format!("//go:build {line}") } else { String::new() };
            assert_eq!(said("kit.go", &format!("// Kit.\n\n//go:build  {line} \r\npackage kit\n")), expected, "{line}");
        }
    }

    #[test]
    fn the_older_lines_hold_together_where_no_other_is() {
        assert_eq!(said("kit.go", "// +build windows darwin\n//\t+build  cup \npackage kit\n"), "// +build windows darwin; // +build cup");
        assert_eq!(said("kit.go", "// +build windows,cup !linux\npackage kit\n"), "// +build windows,cup !linux");
        for line in ["// +build linux windows", "// +build cup", "// +build !windows,amd64", "// +build", "// +build windows\n//go:build linux"] {
            assert_eq!(said("kit.go", &format!("{line}\npackage kit\n")), "", "{line}");
        }
    }

    #[test]
    fn only_the_comments_above_the_package_clause_are_read() {
        assert_eq!(said("kit.go", "/* Kit.\n//go:build windows\n*/ x\n/* b */ //go:build windows\n//go:build darwin\n"), "//go:build darwin");
        assert_eq!(said("kit.go", "package kit\n//go:build windows\n"), "");
        let far = |lines: usize| said("kit.go", &format!("{}//go:build windows\n", "\n".repeat(lines)));
        assert_eq!((far(199), far(200)), ("//go:build windows".to_string(), String::new()));
    }
}
