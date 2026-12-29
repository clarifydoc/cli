//! What a pointcut says of a method: the pattern of a signature (`execution`) and that of a type. Each is taken apart once.
//! Whether one fits is true, false or not known (`None`): a form that is not read never counts as either.

use super::annotations::{simple_name, split_args};
use super::project::{JoinPoint, Project};
use link_shared::written::{after_last, before_last, first_part, matching_paren};
use model::{is_space, said, trim, ClassInfoKind, FileAnalysis, FunctionInfo};

/// `execution(public * com.example.Club.kick*(.., int))`.
pub(super) struct Execution {
    is_public: bool,
    /// It asks for `protected`, `!static` or another word that no fact answers.
    has_other_modifier: bool,
    name: String,
    result: TypeName,
    /// Nothing for a list with a `Club+` or a `!Club` in it.
    parameters: Option<Vec<Parameter>>,
    declared_in: Option<TypePattern>,
}

enum TypeName {
    Any,
    /// With `+`, `!` or `..`.
    Unknown,
    /// Without its package.
    Named(String),
}

#[derive(PartialEq)]
enum Parameter {
    /// `..`: any number of them.
    Rest,
    /// `*`
    Any,
    /// Without its package.
    Named(String),
}

fn is_modifier(word: &str) -> bool {
    let named = word.strip_prefix('!').unwrap_or(word);
    let is_plain = matches!(word, "abstract" | "synchronized" | "native");
    is_plain || matches!(named, "public" | "protected" | "private" | "static" | "final")
}

impl Execution {
    /// Nothing for a text of another form, as one with `throws`.
    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#compileExecution@75c4f9f044ec
    pub fn read(written: &str) -> Option<Self> {
        let open = written.find('(')?;
        let close = matching_paren(written, open)?;
        if !trim(&written[close + 1..]).is_empty() {
            return None;
        }
        let head: Vec<&str> = written[..open].split(is_space).filter(|word| !word.is_empty()).collect();
        let [modifiers @ .., result, declared] = &head[..] else { return None };
        if !modifiers.iter().all(|word| is_modifier(word)) {
            return None;
        }
        let declared_in = declared.contains('.').then(|| before_last(declared, "."));
        if declared_in.is_some_and(|pattern| pattern.ends_with('.')) {
            return None;
        }
        Some(Execution {
            is_public: modifiers.contains(&"public"),
            has_other_modifier: modifiers.iter().any(|word| *word != "public"),
            name: after_last(declared, ".").to_string(),
            result: read_result(result),
            parameters: read_parameters(&written[open + 1..close]),
            declared_in: declared_in.map(TypePattern::read),
        })
    }

    /// The name is asked first: most methods differ there.
    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#matchExecution@6ea2d3c2e2a5
    pub fn fits(&self, project: &Project, aspect: &FileAnalysis, at: &JoinPoint) -> Option<bool> {
        let run = project.run;
        if !glob_match(&self.name, run.text(at.method.name)) {
            return Some(false);
        }
        let is_public = || at.method.is_exported || project.class(at.class).kind == Some(ClassInfoKind::Interface);
        if self.is_public && !is_public() {
            return Some(false);
        }
        let written_result = at.method.return_type.and_then(said).map(|written| run.text(written));
        let declared =
            || self.declared_in.as_ref().map_or(Some(true), |pattern| pattern.fits(project, aspect, || project.declaring_names(at, pattern.with_subtypes)));
        let modifiers = (!self.has_other_modifier).then_some(true);
        all_of([modifiers, self.result.fits(written_result), self.parameters_fit(project, at.method)].into_iter().chain(std::iter::once_with(declared)))
    }

    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#matchParams@97fa315152ae
    fn parameters_fit(&self, project: &Project, method: &FunctionInfo) -> Option<bool> {
        let (run, model) = (project.run, project.run.model());
        let wanted = self.parameters.as_ref()?;
        let types = || method.params.of(model).iter().map(|param| param.r#type.and_then(said).map(|written| run.text(written)));
        // A pattern writes a type that can be null, an array and `Club...` in another way.
        if types().flatten().any(|written| written.contains(['[', '?']) || written.contains("...")) {
            return wanted.iter().all(|parameter| *parameter == Parameter::Rest).then_some(true);
        }
        if types().any(|written| written.is_none()) && wanted.iter().any(|parameter| matches!(parameter, Parameter::Named(_))) {
            return None;
        }
        // Only a list without a name in it goes on with a parameter that has no type.
        let given: Vec<String> = types().map(|written| first_part(written.unwrap_or_default(), '<').split(is_space).collect()).collect();
        Some(fit_in_order(
            wanted,
            &given,
            |parameter| *parameter == Parameter::Rest,
            |parameter, given| match parameter {
                Parameter::Named(name) => glob_match(name, simple_name(given)),
                _ => true,
            },
        ))
    }
}

/// False where one is, else not known where one is not, as `&&` of a pointcut.
pub(super) fn all_of(answers: impl IntoIterator<Item = Option<bool>>) -> Option<bool> {
    let mut all = Some(true);
    for answer in answers {
        match answer {
            Some(false) => return Some(false),
            Some(true) => {}
            None => all = None,
        }
    }
    all
}

fn read_result(pattern: &str) -> TypeName {
    match pattern {
        "*" => TypeName::Any,
        _ if pattern.contains(['+', '!']) || pattern.contains("..") => TypeName::Unknown,
        _ => TypeName::Named(simple_name(first_part(pattern, '<')).to_string()),
    }
}

impl TypeName {
    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#matchReturn@6b090a58a95b
    fn fits(&self, written: Option<&str>) -> Option<bool> {
        match self {
            TypeName::Any => Some(true),
            TypeName::Unknown => None,
            TypeName::Named(name) => written.map(|written| glob_match(name, simple_name(trim(first_part(written, '<'))))),
        }
    }
}

fn read_parameters(pattern: &str) -> Option<Vec<Parameter>> {
    let written = split_args(pattern).into_iter().map(trim);
    let read = |written: &str| match written {
        ".." => Some(Parameter::Rest),
        "*" => Some(Parameter::Any),
        _ if written.ends_with('+') || written.starts_with('!') => None,
        _ => Some(Parameter::Named(simple_name(written).to_string())),
    };
    written.map(read).collect()
}

/// A type as `within(…)` or `execution(…)` names it (`com.example..*Service+`).
pub(super) struct TypePattern {
    form: TypeForm,
    /// It ends in `+`, and takes the classes below those that it names.
    pub with_subtypes: bool,
}

enum TypeForm {
    Any,
    /// Several patterns in one, and a star without a package.
    Unknown,
    /// A class as the file of the aspect calls it.
    Bare(String),
    Path(Vec<String>),
}

impl TypePattern {
    pub fn read(written: &str) -> Self {
        let written = trim(written);
        let pattern = written.strip_suffix('+').unwrap_or(written);
        let form = match pattern {
            _ if pattern.starts_with('!') || pattern.contains("&&") || pattern.contains("||") => TypeForm::Unknown,
            "*" | ".." => TypeForm::Any,
            _ if pattern.contains('.') => TypeForm::Path(pattern_segments(pattern)),
            _ if pattern.contains('*') => TypeForm::Unknown,
            _ => TypeForm::Bare(pattern.to_string()),
        };
        TypePattern { form, with_subtypes: written.ends_with('+') }
    }

    /// Whether one of the full names fits. They are made only where the pattern asks for them.
    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#matchTypePattern@efda68631eaa
    pub fn fits<'n>(&self, project: &Project, aspect: &FileAnalysis, names: impl FnOnce() -> Vec<&'n str>) -> Option<bool> {
        let fits_one = |segments: &[String]| names().into_iter().any(|name| match_segments(segments, name));
        match &self.form {
            TypeForm::Any => Some(true),
            TypeForm::Unknown => None,
            TypeForm::Path(segments) => Some(fits_one(segments)),
            TypeForm::Bare(name) => project.full_name_in(aspect, name).map(|full_name| fits_one(&pattern_segments(full_name))),
        }
    }
}

/// `..` between two parts of a path: any number of whole parts.
const REST: &str = "..";

/// The parts of a path, `..` as one of them.
// port: src/extractors/plugins/java-kotlin/aop-advice.ts#patternSegments@fc28d59f6bed
fn pattern_segments(pattern: &str) -> Vec<String> {
    let (mut segments, mut rest) = (Vec::new(), pattern);
    while let Some(at) = rest.find('.') {
        let segment = &rest[..at];
        rest = &rest[at + 1..];
        let after_rest = rest.strip_prefix('.');
        if after_rest.is_none() || !segment.is_empty() {
            segments.push(segment.to_string());
        }
        if let Some(after) = after_rest {
            segments.push(REST.to_string());
            rest = after;
        }
    }
    if !rest.is_empty() {
        segments.push(rest.to_string());
    }
    segments
}

// port: src/extractors/plugins/java-kotlin/aop-advice.ts#matchSegments@547c553209c3
fn match_segments(pattern: &[String], name: &str) -> bool {
    fit_in_order(pattern, &name.split('.').collect::<Vec<_>>(), |segment| segment == REST, |segment, part| glob_match(segment, part))
}

/// Whether the items are what the patterns ask for one after the other, where one for which `is_rest` holds takes any number of
/// items and each other one takes one. The time is that of the one list times the other.
fn fit_in_order<P, T>(patterns: &[P], items: &[T], is_rest: impl Fn(&P) -> bool, fits: impl Fn(&P, &T) -> bool) -> bool {
    // Whether the patterns so far take the first items, by the number of these.
    let mut taken = vec![false; items.len() + 1];
    taken[0] = true;
    for pattern in patterns {
        if is_rest(pattern) {
            let first = taken.iter().position(|taken| *taken).unwrap_or(taken.len());
            taken[first..].fill(true);
            continue;
        }
        for (before, item) in items.iter().enumerate().rev() {
            taken[before + 1] = taken[before] && fits(pattern, item);
        }
        taken[0] = false;
    }
    taken[items.len()]
}

/// Whether the text is the pattern, whose `*` takes any run of letters. In bytes, which part a text where letters do.
// port: src/extractors/plugins/java-kotlin/aop-advice.ts#globMatch@c69f2766d555
fn glob_match(pattern: &str, text: &str) -> bool {
    let (pattern, text) = (pattern.as_bytes(), text.as_bytes());
    let (mut p, mut t, mut star) = (0, 0, None);
    while t < text.len() {
        if pattern.get(p) == Some(&b'*') {
            star = Some((p, t));
            p += 1;
        } else if pattern.get(p) == Some(&text[t]) {
            p += 1;
            t += 1;
        } else if let Some((at, taken)) = star {
            star = Some((at, taken + 1));
            (p, t) = (at + 1, taken + 1);
        } else {
            return false;
        }
    }
    pattern[p..].iter().all(|c| *c == b'*')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_star_takes_any_run() {
        let fitting = [("kick", "kick"), ("*", ""), ("k*k", "kick"), ("*k*", "kick"), ("k**", "k"), ("*ic*ic*", "kickickic"), ("été*", "étés")];
        fitting.iter().for_each(|(pattern, text)| assert!(glob_match(pattern, text), "{pattern} {text}"));
        let missing = [("kick", "kic"), ("kic", "kick"), ("", "k"), ("k*k", "kicked"), ("*ic*ic*", "kick"), ("k", ""), ("k*x*", "k")];
        missing.iter().for_each(|(pattern, text)| assert!(!glob_match(pattern, text), "{pattern} {text}"));
    }

    #[test]
    fn two_dots_take_whole_parts() {
        let fits = |pattern: &str, name: &str| match_segments(&pattern_segments(pattern), name);
        let name = "com.example.league.Club";
        for pattern in [name, "com..Club", "com.example..league.Club", "..Club", "com..", "*..*", "com.*.league.C*", "com..league..Club"] {
            assert!(fits(pattern, name), "{pattern}");
        }
        for pattern in ["com.exam..Club", "com.*.Club", "com", "com.example.league.Club.Kit", "com..x..Club", "Club"] {
            assert!(!fits(pattern, name), "{pattern}");
        }
        assert_eq!(pattern_segments("a...b..c."), ["a", "..", "", "b", "..", "c"]);
        assert_eq!(pattern_segments(".a...."), ["", "a", "..", ".."]);
    }

    #[test]
    fn a_signature_of_another_form_is_not_read() {
        let is_read = |written: &str| Execution::read(written).is_some();
        assert!(is_read("* kick(..)") && is_read(" public !static void com.Club.kick( int , (a) ) ") && is_read("* .kick()"));
        for written in ["", "* kick", "* kick(", "kick()", "* kick() throws Foul", "loud * kick()", "!native * kick()", "!!final * kick()", "* com..kick()"] {
            assert!(!is_read(written), "{written}");
        }
    }

    #[test]
    fn one_answer_that_is_not_known_makes_all_so_but_for_a_false_one() {
        assert_eq!(all_of([Some(true), Some(true)]), Some(true));
        assert_eq!([all_of([None, Some(true)]), all_of([None, Some(false)])], [None, Some(false)]);
    }
}
