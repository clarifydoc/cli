//! Helpers over paths and names that core and the languages share (`plugins/shared/path-utils.ts`).

use js_regex::js_regex;
use link_api::{Run, Text};
use model::{FileId, Language};
use std::borrow::Cow;

/// A `::` path of two or more names (`league::Player`, no leading `::`, no spaces): a namespace path to a type.
// port: src/extractors/plugins/shared/path-utils.ts#isNamespacePath@ca259c06c1c1
pub fn is_namespace_path(text: &str) -> bool {
    js_regex!(r"^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)+$").test(text)
}

/// A path through a standard library's namespace (`std::`, `boost::`): never a class of the project.
// port: src/extractors/plugins/shared/path-utils.ts#inStandardNamespace@25405f9e23f5
pub fn in_standard_namespace(path: &str) -> bool {
    path.starts_with("std::") || path.starts_with("boost::")
}

/// The text without its `<…>` lists, however deep (`Map<K, List<V>>` → `Map`). A `<` or `>` without its pair stays.
// port: src/extractors/plugins/shared/path-utils.ts#stripTypeArguments@1a027e256156
pub fn strip_type_arguments(text: &str) -> String {
    let (mut out, mut open) = (String::with_capacity(text.len()), Vec::new());
    for c in text.chars() {
        if c == '>' {
            if let Some(at) = open.pop() {
                out.truncate(at);
                continue;
            }
        } else if c == '<' {
            open.push(out.len());
        }
        out.push(c);
    }
    out
}

/// `a/b//` → `a/b`.
// port: src/extractors/plugins/shared/path-utils.ts#trimTrailingSlashes@2523a902ff5d
pub fn trim_trailing_slashes(text: &str) -> &str {
    text.trim_end_matches('/')
}

/// The text without its `<…>` groups; a `<` that nothing closes goes with everything after it.
// port: src/extractors/plugins/shared/path-utils.ts#stripAngleGroups@d6486ae35a82
pub fn strip_angle_groups(text: &str) -> String {
    let (mut out, mut depth) = (String::with_capacity(text.len()), 0usize);
    for c in text.chars() {
        match c {
            '<' => depth += 1,
            '>' if depth > 0 => depth -= 1,
            _ if depth == 0 => out.push(c),
            _ => {}
        }
    }
    out
}

/// A relative module written as dots and a dotted name as the relative path it stands for: `.graph` → `./graph`,
/// `..utils.text` → `../utils/text`, `...` → `../..`. The first dot is the importer's own folder, each further one a
/// folder up. A path in any other form stays, without the query or fragment after its name (`./pitch.js?raw`).
// port: src/extractors/plugins/shared/path-utils.ts#relativeModulePath@19e6eedef98f
pub fn relative_module_path(written: &str) -> Cow<'_, str> {
    let mut path = written;
    if path.starts_with('.') {
        let name = path.rfind('/').map_or(0, |at| at + 1);
        path = path[name..].find(['?', '#']).map_or(path, |cut| &path[..name + cut]);
    }
    let Some(found) = js_regex!(r"^(\.+)([A-Za-z_][\w.]*)?$").exec(path, 0) else { return Cow::Borrowed(path) };
    let ups = found.get(1).map_or(0, str::len) - 1;
    let up = if ups == 0 { ".".to_string() } else { vec![".."; ups].join("/") };
    Cow::Owned(found.get(2).map_or_else(|| up.clone(), |name| format!("{up}/{}", name.replace('.', "/"))))
}

/// The ending of a path from its last dot on, in lower case. The dot need not be in the last name.
pub(crate) fn ending(path: &str) -> Option<String> {
    path.rfind('.').map(|dot| path[dot..].to_lowercase())
}

/// The language family of a file by its ending. An import by a bare name only means a file of the importer's own family.
// port: src/extractors/plugins/shared/path-utils.ts#extensionFamily@4418707d1cad
pub fn extension_family<'m>(path: &str, run: &Run<'m>) -> Option<&'m str> {
    run.shared().family_of_ending(&ending(path)?)
}

/// The same of a file of the run, made once for each.
pub fn family_name(run: &Run, file: FileId) -> Option<Text> {
    *run.families.of(run, file, || extension_family(run.path(file), run).map(|family| run.texts.keep(family)))
}

/// The language of a file by its ending alone. A rule that has the importing file's path and not its facts asks this.
pub fn language_of_ending(path: &str, run: &Run) -> Option<Language> {
    run.shared().language_of_ending(&ending(path)?)
}

/// Whether `ending` (with its dot) is one of the pieces of a file that an include of the family names.
// port: src/extractors/plugins/shared/path-utils.ts#isFragmentExtension@dd3caa8ee4a1
pub fn is_fragment_extension(family: Option<&str>, ending: &str, run: &Run) -> bool {
    let families = run.shared_facts().fragment_extensions.rows(run.model());
    let of_family = families.iter().find(|row| Some(run.text(row.key)) == family);
    let ending = ending.to_lowercase();
    of_family.is_some_and(|row| row.value.0.of(run.model()).iter().any(|known| run.text(*known) == ending))
}

/// The folder of a file; a file at the root is in ``.
// port: src/extractors/plugins/shared/reachability-kit.ts#dirOf@3485786bc865
// port: src/core/structural-signatures.ts#dirOf@746d4b538010
pub fn dir_of(path: &str) -> &str {
    path.rfind('/').map_or("", |at| &path[..at])
}

/// The name of a file or of a folder without the path to it.
// port: src/extractors/plugins/rust/module-resolver.ts#lastSegment@fc1cccff3bc4
pub fn file_name(path: &str) -> &str {
    path.rfind('/').map_or(path, |at| &path[at + 1..])
}

/// The path with `/` between its parts.
pub fn with_slashes(path: &str) -> Cow<'_, str> {
    if path.contains('\\') {
        Cow::Owned(path.replace('\\', "/"))
    } else {
        Cow::Borrowed(path)
    }
}

/// Whether the path lies in the folder or in one below it. All lies below the root, which this does not know as ``.
pub fn is_below(path: &str, dir: &str) -> bool {
    path.strip_prefix(dir).is_some_and(|rest| rest.starts_with('/'))
}

/// The path of what lies in a folder, as both are written; the root is ``.
// port: src/extractors/plugins/rust/module-resolver.ts#join@07c82c67fb7a
pub fn join_dir(dir: &str, path: &str) -> String {
    let between = if dir.is_empty() { "" } else { "/" };
    [dir, between, path].concat()
}

/// How many folders the two paths begin with alike.
// port: src/extractors/plugins/javascript/vuex.ts#commonDirs@4a15c89020bf
// port: src/extractors/plugins/elixir/module-imports.ts#sharedDirectories@d230d1ce8dbe
pub fn shared_directories(a: &str, b: &str) -> usize {
    let directories = |path: &str| path.matches('/').count();
    let both = a.split('/').zip(b.split('/')).take(directories(a).min(directories(b)));
    both.take_while(|(a, b)| a == b).count()
}

/// The path of a folder and one from there, without the steps in it. A step above the root stays there. Core reads a
/// backslash as a slash, which is done before.
// port: src/core/import-index.ts#normalizeJoin@0dd3a028cc7e
// port: src/extractors/plugins/python/module-resolver.ts#normalizeJoin@65344b0c8438
pub fn normalize_join(dir: &str, path: &str) -> String {
    let mut parts = Vec::new();
    for part in dir.split('/').chain(path.split('/')) {
        match part {
            "" | "." => {}
            ".." => drop(parts.pop()),
            _ => parts.push(part),
        }
    }
    parts.join("/")
}

/// The folder of a file with the slash behind it; a file at the root is in ``.
// port: src/core/symbol-linker.ts#dirOf@a5db10c0c420
// port: src/extractors/plugins/python/aiosql.ts#dirOf@f173342e35e3
pub fn dir_with_slash(path: &str) -> &str {
    path.rfind('/').map_or("", |at| &path[..=at])
}

/// The folders of a file's path from its own up to the root, the root as `` (`a/b/c` → `a/b`, `a`, ``).
// port: src/extractors/plugins/shared/path-utils.ts#ancestorDirs@e12e654298a1
pub fn ancestor_dirs(file: &str) -> impl Iterator<Item = &str> {
    std::iter::successors(Some(dir_of(file)), |dir| (!dir.is_empty()).then(|| dir_of(dir)))
}

/// How many UTF-16 units two texts begin with alike: the first half of a pair counts where only the second differs.
// port: src/extractors/plugins/shared/path-utils.ts#commonPrefixLength@6af7f70df35a
pub fn common_prefix_length(a: &str, b: &str) -> usize {
    let mut length = 0;
    for (x, y) in a.chars().zip(b.chars()) {
        if x != y {
            let high = |c: char| (c > '\u{ffff}').then(|| (u32::from(c) - 0x1_0000) >> 10);
            return length + usize::from(high(x).is_some() && high(x) == high(y));
        }
        length += x.len_utf16();
    }
    length
}

/// The candidate whose path shares the longest beginning with `from`, the first of equal ones.
// port: src/extractors/plugins/shared/path-utils.ts#pickByPathAffinity@85fda862bdd0
pub fn pick_by_path_affinity<'p, T: Copy>(candidates: &[T], path_of: impl Fn(T) -> &'p str, from: &str) -> Option<T> {
    let mut best = None;
    for &candidate in candidates {
        let score = common_prefix_length(path_of(candidate), from);
        if best.is_none_or(|(_, most)| score > most) {
            best = Some((candidate, score));
        }
    }
    best.map(|(candidate, _)| candidate)
}

/// The file whose path ends with the path of a view (`/account/details`), its ending or endings left out where the view
/// is written without one (`…/account/details.blade.php`). Of several, the one that shares the longest beginning with
/// the asking file.
// port: src/extractors/plugins/shared/path-utils.ts#resolveViewBySuffix@364e07de453d
pub fn resolve_view_by_suffix(view: &str, candidates: &[FileId], from: FileId, run: &Run) -> Option<FileId> {
    let slashed = with_slashes(view);
    let wanted = slashed.trim_start_matches('/');
    let whole = js_regex!(r"\.\w+$").test(wanted);
    let ends_so = |path: &str| {
        let starts = std::iter::once(0).chain(path.match_indices('/').map(|(at, _)| at + 1));
        let mut rests = starts.filter_map(|at| path[at..].strip_prefix(wanted));
        rests.any(|rest| if whole { rest.is_empty() } else { js_regex!(r"^(?:\.\w+)+$").test(rest) })
    };
    let found: Vec<FileId> = candidates.iter().copied().filter(|file| ends_so(&with_slashes(run.path(*file)))).collect();
    pick_by_path_affinity(&found, |file| run.path(file), run.path(from))
}
