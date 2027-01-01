//! Files that a text names: what a loader takes by a pattern, and scripts whose path stands in a string.
//!
//! What a pattern may name counts whole, so that no file that is loaded looks as if nothing asked for it.

use js_regex::{js_regex, JsRegex, Match};
use lookup::{LookupMap, LookupSet};
use model::{is_space, split_top_level, trim, Split};

use crate::index::Index;
use crate::records::Text;
use crate::shared::node_helpers::unquoted;

// port: src/extractors/plugins/javascript/path-references.ts#extractPathReferences@fc37aad6b733
pub fn extract_path_references<'t>(index: &Index<'t>) -> Vec<Text<'t>> {
    let text = index.text;
    let mut paths: Vec<Text> = Vec::new();
    if text.contains("import.meta.glob") {
        let calls = js_regex!(r#"import\.meta\.glob(?:Eager)?\s*(?:<(?:=>|[^<>]|<[^<>]*>)*>\s*)?\(\s*(\[[^\]]*\]|(["'`])[^"'`\n]*\2)"#, "g");
        for list in calls.match_all(text).filter_map(|call| call.get(1)) {
            // One that begins with `!` only takes from what stands beside it.
            let patterns = quoted().match_all(list).filter_map(|found| found.get(2)).map(trim);
            paths.extend(patterns.filter(|pattern| !pattern.is_empty() && !pattern.starts_with('!')).map(Text::Borrowed));
        }
    }
    if text.contains("require.context") {
        for call in js_regex!(r#"require\.context\(\s*(["'`])([^"'`\n]+)\1\s*(?:,\s*(true|false))?"#, "g").match_all(text) {
            // It goes into every folder below, unless told not to.
            let files = if call.get(3) == Some("false") { "/*" } else { "/**/*" };
            paths.push([group(&call, 2).trim_end_matches('/'), files].concat().into());
        }
    }
    // The modules of routes are named from the folder of the file that lists them.
    if text.contains("@react-router/dev/routes") {
        let modules = js_regex!(r#"\b(?:route|index|layout)\s*\(\s*(?:(["'`])[^"'`\n]*\1\s*,\s*)?(["'`])([^"'`\n]+\.(?:[cm]?[jt]sx?|mdx?))\2"#, "g");
        for module in modules.match_all(text).filter_map(|found| found.get(3)) {
            paths.push(if module.starts_with(['.', '/']) { module.into() } else { ["./", module].concat().into() });
        }
    }
    // The source of an import is none of them: it is known already, with what is taken of it.
    let scripts =
        js_regex!(r#"(?<!\b(?:from|import|require)\s*\(?\s*)(["'`])((?:<rootDir>\/|\.{1,2}\/|\/)?[\w@$\-.][\w@$\-./]*\.(?:[cm]?[jt]sx?|vue|svelte))\1"#, "g");
    paths.extend(scripts.match_all(text).filter_map(|script| script.get(2)).map(Text::Borrowed));
    if text.contains("${") {
        paths.extend(template_paths(text).into_iter().map(Text::Owned));
    }
    if ["import(", "require(", "path"].into_iter().any(|word| text.contains(word)) {
        paths.extend(computed_loads(text).into_iter().map(Text::Owned));
    }
    let mut known: LookupSet<Text> = LookupSet::new();
    paths.retain(|path| known.insert(path.clone()));
    paths
}

/// `QUOTED_RE`: a string in any quotes, on one line.
fn quoted() -> &'static JsRegex {
    js_regex!(r#"(["'`])([^"'`\n]*)\1"#, "g")
}

/// `HOLE_RE`: a place of a template that a name alone fills.
fn holes() -> &'static JsRegex {
    js_regex!(r"\$\{\s*([A-Za-z_$][\w$]*)\s*\}", "g")
}

fn group<'t>(found: &Match<'t>, group: usize) -> &'t str {
    found.get(group).unwrap_or_default()
}

/// The scripts that a template names where each of its places is filled by a name whose strings stand in the file: `` `src/${club}/main.ts` ``
/// with `const club = "home"`, or with `club` going through a list of strings.
///
// port: src/extractors/plugins/javascript/path-references.ts#templatePaths@e21e4bfcbc35
fn template_paths(text: &str) -> Vec<String> {
    /// A template that names more files goes over something else than a list of names.
    const MOST_PATHS: usize = 64;
    let values = named_strings(text);
    if values.is_empty() {
        return Vec::new();
    }
    let is_script = |path: &str| js_regex!(r"^(?:<rootDir>\/|\.{1,2}\/|\/)?[\w@$\-.][\w@$\-./]*\.(?:[cm]?[jt]sx?|vue|svelte)$").test(path);
    let mut paths = Vec::new();
    for template in js_regex!(r"`([^`\n]*)`", "g").match_all(text).filter_map(|found| found.get(1)) {
        let mut names: Vec<&str> = Vec::new();
        for name in holes().match_all(template).map(|hole| group(&hole, 1)) {
            if !names.contains(&name) {
                names.push(name);
            }
        }
        // What it looks like is asked before the values are filled in: it has no other places, and ends as a script does.
        if names.is_empty() || names.iter().any(|name| !values.contains_key(name)) || !is_script(&holes().replace(template, "x")) {
            continue;
        }
        let mut filled = vec![template.to_string()];
        for name in names {
            let of_name = values.get(name);
            let fill = |path: &String| of_name.into_iter().flatten().map(|value| fill(path, name, value)).collect::<Vec<_>>();
            filled = filled.iter().flat_map(fill).collect();
            if filled.len() > MOST_PATHS {
                break;
            }
        }
        if filled.len() <= MOST_PATHS {
            paths.extend(filled.into_iter().filter(|path| is_script(path)));
        }
    }
    paths
}

/// A template with this value in every place that has the name.
fn fill(template: &str, name: &str, value: &str) -> String {
    holes().replace_with(template, |hole| if hole.get(1) == Some(name) { value.to_string() } else { hole.as_str().to_string() })
}

/// The strings that a name of the file can be: the one that a constant is, and those of a list whose elements it goes through.
fn named_strings(text: &str) -> LookupMap<&str, Vec<String>> {
    let mut lists: LookupMap<&str, Vec<String>> = LookupMap::new();
    for list in js_regex!(r"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*\[([^\]]*)\]", "g").match_all(text) {
        let items = js_regex!(r"\/\/[^\n]*|\/\*[\s\S]*?\*\/", "g").replace(group(&list, 2), "");
        let strings: Vec<String> = quoted().match_all(&*items).map(|found| group(&found, 2).to_string()).collect();
        // Only strings, and what stands between them.
        if !strings.is_empty() && quoted().replace(&*items, "").chars().all(|c| is_space(c) || c == ',') {
            lists.insert(group(&list, 1), strings);
        }
    }
    let mut values: LookupMap<&str, Vec<String>> = LookupMap::new();
    let mut known: LookupSet<(&str, String)> = LookupSet::new();
    let mut bind = |name, strings: &[String]| {
        let own = values.entry(name).or_default();
        own.extend(strings.iter().filter(|string| known.insert((name, string.to_string()))).cloned());
    };
    let constants = js_regex!(r#"\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=\s*(["'])([^"'\n]*)\2\s*[;\n]"#, "g");
    constants.match_all(text).for_each(|constant| bind(group(&constant, 1), &[group(&constant, 3).to_string()]));
    let callbacks = js_regex!(r"\b([A-Za-z_$][\w$]*)\s*\.\s*(?:map|flatMap|forEach)\s*\(\s*(?:async\s*)?(?:\(\s*)?([A-Za-z_$][\w$]*)\s*(?:[,)]|=>)", "g");
    let loops = js_regex!(r"\bfor\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s+of\s+([A-Za-z_$][\w$]*)\s*\)", "g");
    let elements = callbacks.match_all(text).map(|found| (group(&found, 1), group(&found, 2)));
    for (list, element) in elements.chain(loops.match_all(text).map(|found| (group(&found, 2), group(&found, 1)))) {
        if let Some(strings) = lists.get(list) {
            bind(element, strings);
        }
    }
    values
}

/// What the modules can be called that are loaded by a name which is put together: `` import(`./clubs/${name}`) ``,
/// `require("./cars/" + name)`, `` path.resolve("configs", `config.${mode}.ts`) ``.
///
// port: src/extractors/plugins/javascript/path-references.ts#computedLoadGlobs@fc0dae0e6e8e
// port: src/extractors/plugins/javascript/path-references.ts#splitArgs@5797d7833083
fn computed_loads(text: &str) -> Vec<String> {
    let mut patterns = Vec::new();
    let loads =
        js_regex!(r#"\b(?:import|require)\s*\(\s*(?:`([^`\n]*\$\{[^`\n]*)`|(["'])([^"'\n]*)\2\s*\+[^+),;\n]+?(?:\+\s*(["'])([^"'\n]*)\4\s*)?[,)])"#, "g");
    for load in loads.match_all(text) {
        let (before, behind) = load.get(1).map_or_else(|| (group(&load, 3), group(&load, 5)), around_holes);
        patterns.extend(computed_pattern(before, behind, false));
    }
    if !text.contains("path") {
        return patterns;
    }
    for call in js_regex!(r"\bpath\s*\.\s*(?:resolve|join)\s*\(((?:[^()\n]|\([^()\n]*\))*)\)", "g").match_all(text) {
        let mut arguments = split_top_level(group(&call, 1), Split::default());
        let Some(last) = arguments.pop().map(trim).filter(|last| last.starts_with('`') && js_regex!(r"\$\{[^}\n]*\}").test(*last)) else { continue };
        let Some((folder, is_beside)) = folder_of(&arguments) else { continue };
        let (before, behind) = around_holes(unquoted(last));
        // A path without a root begins at the folder of the project, unless `__dirname` stands before it.
        let root = if is_beside { "./" } else { "/" };
        patterns.extend(computed_pattern(&[&*folder, before].concat(), behind, true).map(|pattern| [root, &pattern].concat()));
    }
    patterns
}

/// What a template has before the first of its places and behind the last.
fn around_holes(template: &str) -> (&str, &str) {
    let first = template.find("${").unwrap_or(template.len());
    (&template[..first], &template[template.rfind('}').map_or(0, |last| last + 1)..])
}

/// The folder that arguments of `path.join` name, with a stroke at its end, and whether it is counted from that of the file.
/// Nothing where one of them is no string, or leads out of the project.
fn folder_of(arguments: &[&str]) -> Option<(String, bool)> {
    let (mut folder, mut is_beside) = (String::new(), false);
    for argument in arguments.iter().map(|argument| trim(argument)) {
        if let Some(literal) = js_regex!(r#"^(["'])([^"'\n]*)\1$"#).exec(argument, 0) {
            let part = group(&literal, 2);
            let part = part.strip_prefix("./").unwrap_or(part).trim_end_matches('/');
            if part.is_empty() || part.starts_with("..") || part.starts_with('/') {
                return None;
            }
            folder = [&folder, part, "/"].concat();
        } else if matches!(argument, "__dirname" | "import.meta.dirname") && folder.is_empty() {
            is_beside = true;
        } else {
            return None;
        }
    }
    Some((folder, is_beside))
}

/// The pattern of the files whose path begins and ends so: the text before the first place of the name gives a folder and how a
/// file begins, the one behind the last gives how it ends. `./clubs/` gives `./clubs/**`, and `./cars/` with `.ts` behind it
/// `./cars/**/*.ts`.
///
// port: src/extractors/plugins/javascript/path-references.ts#computedGlob@f6fd818a5314
fn computed_pattern(before: &str, behind: &str, needs_ending: bool) -> Option<String> {
    let (folder, head) = before.rsplit_once('/')?;
    let folder = folder.trim_end_matches('/');
    let has_signs = [before, behind].into_iter().any(|text| text.contains(['*', '?', '{', '}', '[', ']']));
    if folder.is_empty() || has_signs || (needs_ending && !js_regex!(r"\.(?:[cm]?[jt]sx?|vue|svelte)$").test(behind)) {
        return None;
    }
    // `./${name}` names what lies in this folder, and nothing below it.
    let is_near = matches!(folder, "." | "..");
    let below = if is_near { "" } else { "**/" };
    Some(match (head, behind) {
        ("", "") => [folder, if is_near { "/*" } else { "/**" }].concat(),
        _ => [folder, "/", below, head, "*", behind, if js_regex!(r"\.[A-Za-z0-9]+$").test(behind) { "" } else { "*" }].concat(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn read(text: &str) -> Vec<String> {
        with_tree(text, |index| extract_path_references(index).into_iter().map(Text::into_owned).collect())
    }

    #[test]
    fn a_loader_takes_files_by_a_pattern() {
        assert_eq!(
            read("import.meta.glob<{ default: () => Club }>(['./clubs/*.vue', '!./clubs/old.vue', ' ']); import.meta.globEager(`./cars/*.md`)"),
            ["./clubs/*.vue", "./cars/*.md"]
        );
        assert_eq!(
            read("require.context('./clubs//', false); require.context(\"./cars\", true, /x/); require.context('/')"),
            ["./clubs/*", "./cars/**/*", "/**/*"]
        );
    }

    #[test]
    fn a_long_list_of_strings_is_read_once() {
        let clubs = (0..50_000).map(|at| format!("'club{at}'")).collect::<Vec<_>>().join(",");
        let uses = "clubs.map((club) => club);\n".repeat(20);
        assert_eq!(read(&format!("const clubs = [{clubs}];\n{uses}`src/${{club}}/main.ts`")), [""; 0]);
    }

    #[test]
    fn routes_name_their_modules() {
        let text =
            "import { route } from '@react-router/dev/routes'; export default [route('club', 'routes/club.tsx'), index('/home.mdx'), layout('./frame.jsx')]";
        assert_eq!(read(text), ["./routes/club.tsx", "/home.mdx", "./frame.jsx", "routes/club.tsx"]);
    }

    #[test]
    fn a_string_names_a_script() {
        let text =
            "import a from './a.ts'; require('./b.js'); fork('./child.mjs'); const setup = '<rootDir>/setup.ts'; fork(\"./child.mjs\"); files('**/*.ts')";
        assert_eq!(read(text), ["./child.mjs", "<rootDir>/setup.ts"]);
    }

    #[test]
    fn a_template_names_a_script_for_each_value() {
        let lists = "const CLUBS = ['home', /* 'old', */ 'away'] as const;\nconst MIXED = ['home', club];\nconst car = 'red';\n";
        let with = |rest: &str| read(&[lists, rest].concat());
        assert_eq!(with("CLUBS.map((club) => `src/${club}/${ car }.ts`)"), ["src/home/red.ts", "src/away/red.ts"]);
        assert_eq!(with("for (const club of CLUBS) use(`./${club}-${club}.js`)"), ["./home-home.js", "./away-away.js"]);
        assert_eq!(with("MIXED.map(club => `src/${club}.ts`); use(`src/${car.name}/${car}.ts`, `src/${car}.md`)"), [""; 0]);
        let many = format!("const CLUBS = [{}]; CLUBS.map(club => `${{club}}.ts`)", (0..65).map(|at| format!("'c{at}',")).collect::<String>());
        assert_eq!(read(&many), [""; 0]);
    }

    #[test]
    fn a_name_that_is_put_together_gives_a_pattern() {
        let text = "import(`./clubs/${name}`); require('./cars/' + name + '.ts'); import(`./${name}`); import(`../a-${name}.b`); import(`${name}/a`); require('./x*/' + name)";
        assert_eq!(read(text), ["./clubs/**", "./cars/**/*.ts", "./*", "../a-*.b"]);
        let text = "path.resolve('./configs/', `config.${mode}.ts`); path.join(__dirname, 'cars', `${name}.js`); path.join(home, `${name}.js`)";
        assert_eq!(read(text), ["/configs/**/config.*.ts", "./cars/**/*.js"]);
        assert_eq!(read("path.join('../cars', `${name}.js`); path.join('cars', `${name}`); path.join(`${name}.js`)"), [""; 0]);
    }
}
