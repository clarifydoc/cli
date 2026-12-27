use link_api::{ImportCx, Run, Text};
use link_shared::{dir_of, posix};
use lookup::LookupMap;
use model::{FileId, ImportInfo, PackageEcosystem};
use std::borrow::Cow;
use std::cell::OnceCell;

/// Cargo's folders of extra crates: each file directly inside one is the root of a crate.
const TARGET_DIRS: [&str; 3] = ["tests", "benches", "examples"];
/// How many re-exports of an item by name are followed from one module to the next.
const MAX_REEXPORT_HOPS: usize = 4;

/// Where the module of a `use` path lies. `crate::a::b` is `a/b.rs` or `a/b/mod.rs` below the crate's `src/`; `self::`
/// and `super::` go from the importing module; any other first name is a crate of the workspace or a child module. A
/// module that does not declare the name and re-exports it, by name or with a glob, answers with the module that does.
pub(crate) fn resolve_import(importing: FileId, source: &str, specifier: Option<&str>, cx: ImportCx) -> Option<FileId> {
    resolve(importing, source, specifier.filter(|name| !name.is_empty()), cx, 0)
}

// port: src/extractors/plugins/rust/module-resolver.ts#resolveRustImport@617e6610d33b
fn resolve(importing: FileId, source: &str, specifier: Option<&str>, cx: ImportCx, depth: usize) -> Option<FileId> {
    if source.starts_with('.') {
        return resolve_loaded_file(importing, source, specifier, cx, depth);
    }
    let path = cx.path(importing);
    let written = colons(source);
    let segments = segments_of(&written);
    let head = *segments.first()?;
    // `self` alone is the importing module itself; `mod tools;` names its child `tools`.
    if segments == ["self"] {
        let child = specifier.and_then(|name| exact_module_file(self_dir_of(path, &cx), &[name], &cx));
        return child.or(Some(importing));
    }
    let start = match head {
        "crate" => crate_src_of_file(importing, cx).map(Cow::Borrowed),
        "self" | "super" => Some(Cow::Borrowed(self_dir_of(path, &cx))),
        _ => workspace_crate(head, cx).map(Cow::Owned),
    };
    let is_child = start.is_none();
    let base = match start {
        Some(base) => base,
        None => Cow::Borrowed(dir_of_child_module(importing, head, cx)?),
    };
    let (mut dir, mut below) = (base.as_ref(), "");
    let mut rest = if is_child { &segments[..] } else { &segments[1..] };
    // Each `super` is one module, so one folder, up.
    if head == "super" {
        (below, dir) = (last_segment(dir), dir_of(dir));
        while let Some((&"super", further)) = rest.split_first() {
            (below, dir, rest) = (last_segment(dir), dir_of(dir), further);
        }
    }
    finish_module_path(dir, rest, specifier, cx, depth, below)
}

/// `#[path = "export.rs"] mod export_;` is an import of that file, relative to the declaring file. Further names
/// (`./export.rs::inner`) are modules below it: a file loaded so holds its children as a `mod.rs` does, beside itself.
fn resolve_loaded_file(importing: FileId, source: &str, specifier: Option<&str>, cx: ImportCx, depth: usize) -> Option<FileId> {
    let (loaded, further) = source.split_once("::").unwrap_or((source, ""));
    let mut parts: Vec<&str> = Vec::new();
    if let Some(at) = cx.path(importing).rfind('/') {
        parts.extend(cx.path(importing)[..at].split('/'));
    }
    for part in loaded.split('/') {
        match part {
            ".." => drop(parts.pop()),
            "." | "" => {}
            _ => parts.push(part),
        }
    }
    let file = cx.file(&parts.join("/"))?;
    let written = colons(further);
    let below = segments_of(&written);
    let dir = dir_of(cx.path(file));
    // The longest run of names that is a module (the rest names an item); without one it is the file itself.
    let module = (1..=below.len()).rev().find(|length| exact_module_file(dir, &below[..*length], &cx).is_some());
    module.map_or(Some(file), |length| finish_module_path(dir, &below[..length], specifier, cx, depth, ""))
}

/// The folder of a child module of the importing one that a path names outright (`pub use club_sql::*` in
/// `persistence/mod.rs`): below the file, or beside it for a file loaded by `#[path]` that declares the module itself.
fn dir_of_child_module<'m>(importing: FileId, name: &str, cx: ImportCx<'_, 'm>) -> Option<&'m str> {
    let path = cx.path(importing);
    let own = self_dir_of(path, &cx);
    if exact_module_file(own, &[name], &cx).is_some() {
        return Some(own);
    }
    let beside = dir_of(path);
    let declared = cx.named_import_of(importing, name).is_some_and(|import| import.source == "self");
    (declared && exact_module_file(beside, &[name], &cx).is_some()).then_some(beside)
}

/// The module that `path` names below `dir`, then the file that declares `specifier`. `below`: see [`module_file`].
// port: src/extractors/plugins/rust/module-resolver.ts#finishModulePath@b2fde77f3569
fn finish_module_path(dir: &str, path: &[&str], specifier: Option<&str>, cx: ImportCx, depth: usize, below: &str) -> Option<FileId> {
    let module = module_file(dir, path, cx, below)?;
    let Some(name) = specifier.filter(|name| !cx.declares(module, name)) else { return Some(module) };
    // `use crate::garage::tools;` binds the module `tools` itself.
    if let Some(child) = exact_module_file(dir, &[path, &[name]].concat(), &cx) {
        return Some(child);
    }
    let declaring = |found: Option<FileId>| found.filter(|file| *file != module && cx.declares(*file, name));
    // `pub use inner::sweep;` hides a namesake that a glob beside it brings: the `use super::*` of a test module stands
    // among the imports of the file.
    let by_name = cx.named_import_of(module, name).filter(|import| depth < MAX_REEXPORT_HOPS && import.name == name);
    if let Some(found) = by_name.and_then(|import| declaring(resolve(module, import.source, specifier, cx, depth + 1))) {
        return Some(found);
    }
    let mut globs = cx.glob_imports_of(module);
    let by_glob = globs.find_map(|glob| declaring(resolve(module, glob.strip_suffix("::*").unwrap_or(glob), None, cx, depth + 1)));
    by_glob.or(Some(module))
}

/// What a file calls an item that a path names through inline modules of it (`crate::util::pitch::helper`: `pitch::helper`
/// in `util.rs`), and never a namesake at the top of the file. Nothing for a path that ends at the file itself.
// port: src/extractors/plugins/rust/module-resolver.ts#rustImportedItemName@139fb806fa55
pub(crate) fn imported_item_name(importing: FileId, source: &str, name: &str, target: FileId, cx: ImportCx) -> Option<String> {
    let written = colons(source);
    let segments = segments_of(&written);
    // Asked for each import that a call may mean, and hardly a file names a function so: that is seen before any module is
    // looked for.
    let below_the_first = [segments.get(1..)?, &[name]].concat().join("::");
    let mut inline = segments.iter().skip(1).scan(0, |at, segment| Some(std::mem::replace(at, *at + segment.len() + 2)));
    if !inline.any(|at| cx.declares(target, &below_the_first[at..])) {
        return None;
    }
    let to_the_file = (1..=segments.len()).find(|length| resolve(importing, &segments[..*length].join("::"), None, cx, 0) == Some(target))?;
    let inline = &segments[to_the_file..];
    let named = [inline, &[name]].concat().join("::");
    (!inline.is_empty() && cx.declares(target, &named)).then_some(named)
}

/// The folder that a path from `crate::` stays in, which is the crate's own. Nothing for any other path, and for one that
/// a module on it hands to another crate, by re-exporting an item, a module or a glob of that.
// port: src/extractors/plugins/rust/module-resolver.ts#rustImportConfinement@4c5e6fdf3d89
pub(crate) fn import_confinement(importing: FileId, source: &str, cx: ImportCx) -> Option<String> {
    let below_crate = colons(source.strip_prefix("crate::")?);
    let src = crate_src_of_file(importing, cx)?;
    let segments = segments_of(&below_crate);
    // Another crate's path begins with no keyword and no child of the module that holds the `use`.
    let foreign = |from: &str, holder: FileId| {
        let head = from.split("::").next().unwrap_or("");
        let is_child = || exact_module_file(self_dir_of(cx.path(holder), &cx), &[head], &cx).is_some();
        !matches!(head, "crate" | "self" | "super") && !is_child() && workspace_crate(head, cx).is_some()
    };
    // A folder of extra crates has no root file.
    let Some(mut module) = module_file(src, &[], cx, "") else { return Some(src.to_string()) };
    for (place, name) in segments.iter().enumerate() {
        if let Some(next) = exact_module_file(src, &segments[..=place], &cx) {
            module = next;
            continue;
        }
        // The name is no module of the crate: a re-export of the module before it may bind it.
        if cx.named_import_of(module, name).is_some_and(|import| foreign(import.source, module)) {
            return None;
        }
        break;
    }
    let handed_over = cx.glob_imports_of(module).any(|glob| foreign(glob, module));
    (!handed_over).then(|| src.to_string())
}

/// The `src/` of the crate a file belongs to: the nearest folder above it with a `lib.rs` or a `main.rs`. A file below
/// `tests/`, `benches/` or `examples/` is in a crate of its own, whose folder that is; the folder of a module below
/// `src/` that is named so is none.
// port: src/extractors/plugins/rust/module-resolver.ts#crateSrcOf@c4d3d4c147f1
fn crate_src_of<'p>(path: &'p str, run: &Run) -> Option<&'p str> {
    let (mut dir, mut target) = (dir_of(path), None);
    loop {
        if target.is_none() && TARGET_DIRS.contains(&last_segment(dir)) {
            target = Some(dir);
        }
        if holds_crate_root(dir, run) {
            return target.filter(|_| last_segment(dir) != "src").or(Some(dir));
        }
        if dir.is_empty() {
            return target;
        }
        dir = dir_of(dir);
    }
}

/// By the number of a file: the length of its [`crate_src_of`], which starts its path.
struct CrateSources(Box<[OnceCell<Option<usize>>]>);

/// The same for a file of the run, whose folders are gone up once.
pub(crate) fn crate_src_of_file<'m>(file: FileId, cx: ImportCx<'_, 'm>) -> Option<&'m str> {
    let known = cx.memo(|| CrateSources(cx.files().iter().map(|_| OnceCell::new()).collect()));
    let path = cx.path(file);
    known.0[file.index()].get_or_init(|| crate_src_of(path, &cx).map(str::len)).map(|end| &path[..end])
}

fn holds_crate_root(dir: &str, run: &Run) -> bool {
    ["lib.rs", "main.rs"].iter().any(|root| run.file(&join(dir, root)).is_some())
}

/// The folder of a file's child modules: `a/b.rs` has them in `a/b`, `a/mod.rs` and the root of a crate in `a`.
// port: src/extractors/plugins/rust/module-resolver.ts#selfDirOf@3a0f08897274
fn self_dir_of<'p>(path: &'p str, run: &Run) -> &'p str {
    let (dir, module) = (dir_of(path), path.strip_suffix(".rs").unwrap_or(path));
    let is_target_root = TARGET_DIRS.contains(&last_segment(dir)) && crate_src_of(path, run) == Some(dir);
    if is_target_root || matches!(last_segment(module), "mod" | "lib" | "main") {
        dir
    } else {
        module
    }
}

/// The crates of the run by the name of their folder, `-` written as `_`: the `src/` of each, `None` where two have the name.
struct Crates(LookupMap<String, Option<String>>);

/// The `src/` of a crate of the workspace by its name.
// port: src/extractors/plugins/rust/module-resolver.ts#workspaceCrate@4394276dee79
fn workspace_crate(name: &str, cx: ImportCx) -> Option<String> {
    // The crate whose manifest names it so: `league_clubs` is the package `league-clubs`, whatever its folder is called.
    for package in [name, &name.replace('_', "-")] {
        let src = cx.package_root(PackageEcosystem::Cargo, package).map(|root| join(root, "src"));
        if let Some(src) = src.filter(|src| holds_crate_root(src, &cx)) {
            return Some(src);
        }
    }
    let crates = cx.memo(|| {
        let mut crates = LookupMap::new();
        for analysis in cx.files() {
            let root = cx.path(analysis.file_path).strip_suffix("/src/lib.rs");
            // TypeScript finds no crate below a folder with a line break in its name.
            let Some(root) = root.filter(|root| !dir_of(root).contains(model::LINE_ENDS)) else { continue };
            crates.entry(last_segment(root).replace('-', "_")).and_modify(|known| *known = None).or_insert(Some(join(root, "src")));
        }
        Crates(crates)
    });
    if let Some(known) = crates.0.get(name) {
        return known.clone();
    }
    // A package named with a prefix that its folder leaves out (`league_api_utils` in `crates/api/api_utils`): the crate
    // whose folder is the longest end of the name after a `_`.
    name.match_indices('_').find_map(|(at, _)| crates.0.get(&name[at + 1..])?.clone())
}

/// `a/b.rs` or `a/b/mod.rs` below `dir`, the names from the end left out until one is a module; without any the root file
/// of `dir`, else the `<dir>.rs` beside it. `below` is the module that a `super` path climbed from. That last file has to
/// declare it (`mod bay;`, also with `#[path = "league/bay.rs"]`): a file that another one loads by `#[path]` has its
/// loader above it, and not the module that its folder is named after.
// port: src/extractors/plugins/rust/module-resolver.ts#moduleFile@b9cadd8c20f8
fn module_file(dir: &str, path: &[&str], cx: ImportCx, below: &str) -> Option<FileId> {
    if let Some(module) = (1..=path.len()).rev().find_map(|length| exact_module_file(dir, &path[..length], &cx)) {
        return Some(module);
    }
    if let Some(root) = ["lib.rs", "mod.rs", "main.rs"].iter().find_map(|root| cx.file(&join(dir, root))) {
        return Some(root);
    }
    let beside = cx.file(&[dir, ".rs"].concat()).filter(|_| !dir.is_empty())?;
    if below.is_empty() {
        return Some(beside);
    }
    let declared = cx.named_import_of(beside, below)?.source;
    let loaded = format!("./{}/{below}", last_segment(dir));
    let is_declared = declared == "self" || declared.strip_prefix(loaded.as_str()).is_some_and(|rest| matches!(rest, ".rs" | "/mod.rs"));
    is_declared.then_some(beside)
}

/// `a/b.rs` or `a/b/mod.rs` below `dir`.
// port: src/extractors/plugins/rust/module-resolver.ts#exactModuleFile@08ee97054ccf
pub(crate) fn exact_module_file(dir: &str, path: &[&str], run: &Run) -> Option<FileId> {
    let mut module = String::with_capacity(dir.len() + path.iter().map(|name| name.len() + 1).sum::<usize>() + "/mod.rs".len());
    module.push_str(dir);
    for name in path {
        if !module.is_empty() {
            module.push('/');
        }
        module.push_str(name);
    }
    let named = module.len();
    module.push_str(".rs");
    run.file(&module).or_else(|| {
        module.truncate(named);
        module.push_str("/mod.rs");
        run.file(&module)
    })
}

/// The file of the module that a file declares (`mod x;`): below the file, else beside it, where the root of a crate and a
/// file loaded by `#[path]` hold theirs.
// port: src/extractors/plugins/rust/module-resolver.ts#childModuleFile@66df6b2ab2f4
pub(crate) fn child_module_file(declaring: &str, module: &[&str], run: &Run) -> Option<FileId> {
    exact_module_file(self_dir_of(declaring, run), module, run).or_else(|| exact_module_file(dir_of(declaring), module, run))
}

/// The modules that a file declares by name (`child_module_file`); `#[path = "…"] mod x;` names the file itself.
// port: src/extractors/plugins/rust/module-resolver.ts#rustChildModules@5d0696a052a1
pub(crate) fn child_modules(importing: FileId, imports: &[ImportInfo], run: &Run) -> Vec<(Text, FileId)> {
    let path = run.path(importing);
    let beside = dir_of(path);
    let mut modules: Vec<(Text, FileId)> = Vec::new();
    for import in imports {
        let source = run.text(import.source);
        let is_loaded = source.starts_with("./") || source.starts_with("../");
        if !is_loaded && source != "self" {
            continue;
        }
        let loaded = if is_loaded { run.file(&posix::normalize(&join(beside, source))) } else { None };
        for name in run.specifiers(import).iter() {
            let module = if is_loaded { loaded } else { child_module_file(path, &[run.texts.get(name)], run) };
            if let Some(module) = module.filter(|module| *module != importing && modules.iter().all(|(known, _)| *known != name)) {
                modules.push((name, module));
            }
        }
    }
    modules
}

/// A path may be joined with `.` to the name that an import binds (`crate::garage.tools`).
fn colons(path: &str) -> Cow<'_, str> {
    if path.contains('.') {
        path.replace('.', "::").into()
    } else {
        path.into()
    }
}

fn segments_of(path: &str) -> Vec<&str> {
    path.split("::").filter(|segment| !segment.is_empty() && *segment != "*").collect()
}

fn last_segment(path: &str) -> &str {
    &path[path.rfind('/').map_or(0, |at| at + 1)..]
}

pub(crate) fn join(dir: &str, path: &str) -> String {
    if dir.is_empty() {
        path.to_string()
    } else {
        [dir, path].join("/")
    }
}

/// The crate that a path begins with, by the key that its name compares under: a manifest may write `-` for `_`. None for a
/// path inside of the own crate and for the crates that come with the compiler.
// port: src/extractors/plugins/rust/package-manifests.ts#cargoPackageManager.importKey@7e0b9bb018fb
pub(crate) fn import_key(source: &str) -> Option<Cow<'_, str>> {
    let head = source.split("::").next().unwrap_or(source).to_lowercase();
    (!["crate", "self", "super", "std", "core", "alloc"].contains(&head.as_str())).then(|| head.replace('_', "-").into())
}
