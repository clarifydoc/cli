//! Which files see a member or a type that is kept to a module (`src/extractors/plugins/rust/module-privacy.ts`).
//!
//! An item without `pub` is named by the module it stands in and by every module below that, in whatever file they are;
//! `pub(super)`, `pub(crate)` and `pub(in path)` widen the module. The inline modules of a file are read as the whole file,
//! so the answer may be yes too often and is never no for a caller that the compiler accepts.

use crate::modules::{child_module_file, crate_src_of_file, exact_module_file};
use link_api::{ImportCx, Run};
use link_shared::{ancestor_dirs, dir_of, file_name, join_dir};
use model::FileId;
use std::cell::OnceCell;

/// Which file of the run holds which other one, by the number of the file that is held.
struct ModuleTree {
    /// The files that declare it as their module (`mod pitch;`, `#[path = "…"] mod pitch;`).
    parents: Box<[Vec<FileId>]>,
    /// The files that take its text in as their own (`include!("pitch.rs")`): both are one module.
    includers: Box<[Vec<FileId>]>,
    /// What [`ModuleTree::above`] found.
    above: Box<[OnceCell<Box<[FileId]>>]>,
}

/// Whether `from` is in the module that `scope` names from the declaring file, or below it. Yes where no crate is known to
/// build one of the two.
// port: src/extractors/plugins/rust/module-privacy.ts#seesRestrictedRustMember@513cb0239791
pub(crate) fn sees_restricted_member(declaring: FileId, scope: &str, from: FileId, cx: ImportCx) -> bool {
    let tree = cx.memo(|| ModuleTree::of(cx));
    let above = tree.above(from, &cx);
    let inside = |modules: &[FileId]| modules.iter().any(|module| above.contains(module));
    let mut modules = tree.with_includers(vec![declaring]);
    let path: Vec<&str> = scope.split("::").filter(|name| !name.is_empty() && *name != "self").collect();
    let ups = path.iter().take_while(|name| **name == "super").count();
    for _ in 0..ups {
        let parents: Vec<FileId> = modules.iter().flat_map(|module| tree.parents_of(*module, &cx)).collect();
        modules.extend(parents);
        modules = tree.with_includers(modules);
    }
    let path = &path[ups..];
    if inside(&modules) || path.is_empty() {
        return inside(&modules);
    }
    // `crate`, `crate::league`: from each crate that builds the file, as a `#[path]` can load it into several.
    let named = path.strip_prefix(&["crate"]).unwrap_or(path);
    let (crates, callers) = (tree.crates_of(declaring, cx), tree.crates_of(from, cx));
    let module_in = |src: &str| (1..=named.len()).rev().find_map(|length| exact_module_file(src, &named[..length], &cx));
    let sees = |src: &&str| module_in(src).map_or_else(|| callers.contains(src), |module| inside(&tree.with_includers(vec![module])));
    crates.is_empty() || callers.is_empty() || crates.iter().any(sees)
}

impl ModuleTree {
    // port: src/extractors/plugins/rust/module-privacy.ts#moduleTree@1886b9e5236b
    // port: src/extractors/plugins/rust/module-refs.ts#parseModuleRef@814ba4e7f90b
    fn of(cx: ImportCx) -> Self {
        let files = cx.files().len();
        let none = || vec![Vec::new(); files].into_boxed_slice();
        let mut tree = ModuleTree { parents: none(), includers: none(), above: (0..files).map(|_| OnceCell::new()).collect() };
        for file in cx.files().iter().map(|analysis| analysis.file_path) {
            let path = cx.path(file);
            if !path.ends_with(".rs") {
                continue;
            }
            for reference in cx.path_references_of(file) {
                let Some((kind, target)) = reference.split_once(':') else { continue };
                let (holders, held) = match kind {
                    "mod" => (&mut tree.parents, child_module_file(path, &target.split('/').collect::<Vec<_>>(), &cx)),
                    "path" => (&mut tree.parents, cx.file(&tidy_join(dir_of(path), target))),
                    "include" => (&mut tree.includers, included_file(dir_of(path), target, &cx)),
                    _ => continue,
                };
                if let Some(held) = held.filter(|held| *held != file) {
                    holders[held.index()].push(file);
                }
            }
        }
        tree
    }

    /// The file and every module above it: by what declares it and by the directories, as a `mod` that a macro writes is in
    /// no declaration.
    // port: src/extractors/plugins/rust/module-privacy.ts#modulesAbove@b44576ebdde3
    fn above(&self, file: FileId, run: &Run) -> &[FileId] {
        self.above[file.index()].get_or_init(|| {
            let of = |module: FileId| self.parents_of(module, run).chain(self.includers[module.index()].iter().copied());
            followed(vec![file], |module| of(module).collect()).into()
        })
    }

    /// The modules right above a file.
    // port: src/extractors/plugins/rust/module-privacy.ts#parentsOf@4d9c1d727596
    fn parents_of(&self, file: FileId, run: &Run) -> impl Iterator<Item = FileId> + '_ {
        self.parents[file.index()].iter().copied().chain(parent_by_directory(run.path(file), run))
    }

    /// The source directories of the crates that a file is built into.
    // port: src/extractors/plugins/rust/module-privacy.ts#cratesOf@bf39602072c2
    fn crates_of<'m>(&self, file: FileId, cx: ImportCx<'_, 'm>) -> Vec<&'m str> {
        self.above(file, &cx).iter().filter_map(|module| crate_src_of_file(*module, cx)).collect()
    }

    // port: src/extractors/plugins/rust/module-privacy.ts#withIncluders@fb35c82cbb7a
    fn with_includers(&self, files: Vec<FileId>) -> Vec<FileId> {
        followed(files, |file| self.includers[file.index()].clone())
    }
}

/// The files and those that `next` leads to from one of them, each once.
fn followed(mut files: Vec<FileId>, next: impl Fn(FileId) -> Vec<FileId>) -> Vec<FileId> {
    let mut at = 0;
    while let Some(file) = files.get(at).copied() {
        for further in next(file) {
            if !files.contains(&further) {
                files.push(further);
            }
        }
        at += 1;
    }
    files
}

/// The nearest module file above a file in the directories: `a/b/c.rs` is below `a/b.rs`, else `a/b/mod.rs` or the root of a
/// crate there, else below what is above `a/b`. The root of a crate has none.
// port: src/extractors/plugins/rust/module-privacy.ts#parentByDirectory@b8a4c3b2bd8c
fn parent_by_directory(path: &str, run: &Run) -> Option<FileId> {
    if matches!(file_name(path), "lib.rs" | "main.rs") {
        return None;
    }
    let modules = |dir: &str| [[dir, ".rs"].concat(), join_dir(dir, "mod.rs"), join_dir(dir, "lib.rs"), join_dir(dir, "main.rs")];
    ancestor_dirs(path).flat_map(modules).filter(|module| module != path).find_map(|module| run.file(&module))
}

/// The file that an `include!` names in a file of the directory. A target from `/` on lies below the directory of the crate,
/// which is the nearest one above that has such a file.
// port: src/extractors/plugins/rust/module-refs.ts#includedFile@55d8eefdaf96
fn included_file(dir: &str, target: &str, run: &Run) -> Option<FileId> {
    let below = |dir: &str| run.file(&tidy_join(dir, target));
    if target.starts_with('/') {
        [dir].into_iter().chain(ancestor_dirs(dir)).find_map(below)
    } else {
        below(dir)
    }
}

/// The two paths as one without empty and `.` parts, each `..` taken with the folder before it.
// port: src/extractors/plugins/rust/foreign-bindings.ts#join@17d587a17877
fn tidy_join(dir: &str, path: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in dir.split('/').chain(path.split('/')).filter(|part| !part.is_empty() && *part != ".") {
        if part == ".." && parts.last().is_some_and(|last| *last != "..") {
            parts.pop();
        } else {
            parts.push(part);
        }
    }
    parts.join("/")
}
