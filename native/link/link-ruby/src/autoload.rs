//! The files that Rails loads by the constants they define, and the class that the name of a local states
//! (`src/extractors/plugins/ruby/autoload.ts`).

use link_api::Run;
use link_shared::written::is_word;
use model::{trim, CallInfo, FileId, Model};

/// `Club::MatchReport`: `club/match_report`.
// port: src/extractors/plugins/ruby/autoload.ts#underscoreConstant@38abd0b11346
fn underscored(constant: &str) -> String {
    let path = constant.replace("::", "/");
    let mut out = String::with_capacity(path.len() + 4);
    let mut before = None;
    let mut rest = path.chars().peekable();
    while let Some(c) = rest.next() {
        let begins_word = |before: char| {
            let ends_word = before.is_ascii_lowercase() || before.is_ascii_digit();
            ends_word || before.is_ascii_uppercase() && rest.peek().is_some_and(char::is_ascii_lowercase)
        };
        if c.is_ascii_uppercase() && before.is_some_and(begins_word) {
            out.push('_');
        }
        out.push(c);
        before = Some(c);
    }
    out.to_lowercase()
}

/// Whether Rails loads from the directory: from each that lies directly in `app/`, from its `concerns/`, and from `lib/`,
/// wherever the application is.
fn is_autoload_root(directory: &str) -> bool {
    let Some(path) = directory.strip_suffix('/') else { return false };
    let mut parts = path.rsplit('/');
    let [last, second, third] = [(); 3].map(|()| parts.next());
    let is_app = |parent: Option<&str>, child: Option<&str>| parent == Some("app") && child.is_some_and(|child| !child.is_empty());
    last == Some("lib") || is_app(second, last) || last == Some("concerns") && is_app(third, second)
}

/// The path of a constant that a text begins with (`Club::MatchReport.new`, `::Club`), without the `::` before it.
fn constant_head(text: &str) -> Option<&str> {
    let text = trim(text);
    let path = text.strip_prefix("::").unwrap_or(text);
    let mut end = 0;
    loop {
        let part = &path[end + if end > 0 { 2 } else { 0 }..];
        let length = part.find(|c| !is_word(c)).unwrap_or(part.len());
        if !part.starts_with(|c: char| c.is_ascii_uppercase()) {
            break;
        }
        end = path.len() - part.len() + length;
        if !path[end..].starts_with("::") {
            break;
        }
    }
    (end > 0).then(|| &path[..end])
}

fn add<'t>(names: &mut Vec<&'t str>, name: &'t str) {
    if !names.contains(&name) {
        names.push(name);
    }
}

/// The constants that the file names: as types, as what a call is made on, and as what its classes extend.
// port: src/extractors/plugins/ruby/autoload.ts#constantsOf@76161d82e236
fn constants_of<'m>(file: FileId, run: &Run<'m>) -> Vec<&'m str> {
    let (model, analysis): (&'m Model, _) = (run.model(), run.analysis(file));
    let mut names = Vec::new();
    let mut read = |text: &'m str| {
        if let Some(name) = constant_head(text) {
            add(&mut names, name);
        }
    };
    let called = |calls: &'m [CallInfo]| calls.iter().map(|call| run.text(call.name));
    analysis.type_references.unwrap_or_default().of(model).iter().for_each(|named| read(run.text(named.raw_type)));
    analysis.functions.of(model).iter().flat_map(|function| called(function.calls.of(model))).for_each(&mut read);
    for class in analysis.classes.of(model) {
        class.extends.into_iter().for_each(|base| read(run.text(base)));
        class.implements.of(model).iter().for_each(|base| read(run.text(*base)));
        class.methods.of(model).iter().flat_map(|method| called(method.calls.of(model))).for_each(&mut read);
    }
    names
}

/// The files that the constants of a file are loaded from. A constant is looked up in each namespace that the classes of
/// the file open: `Tie` inside `Cup::Round` is `Cup::Round::Tie`, `Cup::Tie` or `Tie`.
// port: src/extractors/plugins/ruby/autoload.ts#rubyAutoloadedFiles@6fc865d2de59
pub(crate) fn autoloaded_files(file: FileId, files_ending_with: &dyn Fn(&str) -> Vec<FileId>, run: &Run) -> Vec<FileId> {
    let mut scopes = vec![""];
    for class in run.analysis(file).classes.of(run.model()) {
        let name = run.text(class.name);
        add(&mut scopes, name);
        name.rmatch_indices("::").for_each(|(end, _)| add(&mut scopes, &name[..end]));
    }
    let mut found = Vec::new();
    for constant in constants_of(file, run) {
        for scope in &scopes {
            let path = underscored(&if scope.is_empty() { constant.to_owned() } else { format!("{scope}::{constant}") }) + ".rb";
            for target in files_ending_with(&path) {
                let directory = run.path(target).strip_suffix(&path);
                if target != file && directory.is_some_and(is_autoload_root) && !found.contains(&target) {
                    found.push(target);
                }
            }
        }
    }
    found
}

/// The class that the name of a local states: `match_report` and `@match_report` are a `MatchReport`.
// port: src/extractors/plugins/ruby/autoload.ts#rubyTypeNamedByReceiver@3ef7a7aa9f8b
pub(crate) fn type_named_by_receiver(receiver: &str) -> Option<String> {
    let name = receiver.trim_start_matches('@');
    let is_part = |part: &str| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit());
    if receiver.len() - name.len() > 2 || !name.starts_with(|c: char| c.is_ascii_lowercase()) || !name.split('_').all(is_part) {
        return None;
    }
    Some(name.split('_').map(|part| part[..1].to_ascii_uppercase() + &part[1..]).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_named_by_the_words_of_its_constant() {
        let paths = ["Club::MatchReport", "HTMLParser", "XGModel2Go", "AB", "A1B", "Club::XG", "Ab_Cd"].map(underscored);
        assert_eq!(paths, ["club/match_report", "html_parser", "xg_model2_go", "ab", "a1_b", "club/xg", "ab_cd"]);
    }

    #[test]
    fn rails_loads_from_the_directories_of_the_application() {
        assert!(["app/models/", "engines/cup/app/jobs/", "app/models/concerns/", "app/concerns/", "lib/", "cup/lib/"].into_iter().all(is_autoload_root));
        assert!(!["", "/", "app/", "app//", "app//concerns/", "app/models/club/", "lib", "glib/", "myapp/models/", "app/models"]
            .into_iter()
            .any(is_autoload_root));
    }

    #[test]
    fn a_text_begins_with_a_constant() {
        assert_eq!(constant_head(" ::Club::MatchReport.new"), Some("Club::MatchReport"));
        assert_eq!(constant_head("Club::kick"), Some("Club"));
        assert_eq!(constant_head("Club::"), Some("Club"));
        assert_eq!(["club", "", "::", ":::Club", "@Club"].map(constant_head), [None; 5]);
    }
}
