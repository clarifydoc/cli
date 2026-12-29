//! The queries that `aiosql` and PugSQL make of the files of a folder: `queries = aiosql.from_path("sql", "asyncpg")` gives an object
//! whose methods are the `-- name:` blocks of its `.sql` files, so `queries.get_club(…)` runs one of them. Dashes in the name of a
//! query are read as underscores. A name that two files below the folder have leads nowhere.

use js_regex::js_regex;
use link_api::{Cached, NumberMap, NumberSet, Res, Run, Text};
use link_shared::dispatch::{functions_of, symbol_of, DispatchCx, DispatchLink, Spot};
use link_shared::{dir_with_slash, file_name, only};
use lookup::LookupMap;
use model::{said, CallInfoKind, Confidence, FileId, FunctionInfo, Language, SymbolLinkRelation};

/// The links of `aiosql`.
// port: src/extractors/plugins/python/aiosql.ts#AiosqlQueryResolver.resolve@6fd55f0b7efe
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let run = cx.run;
    let mut links = Vec::new();
    let queries = named_queries(cx);
    if queries.is_empty() {
        return Ok(links);
    }
    let loaders = loaders(cx);
    if loaders.is_empty() {
        return Ok(links);
    }
    let modules = Modules::of(cx);
    let module_of_target = Cached::default();
    for file in cx.files_of(Language::Python) {
        for (class, function) in functions_of(run, file) {
            for call in function.calls.of(run.model()) {
                let Some((_, query)) = run.text(call.name).split_once('.').filter(|(_, query)| !query.contains('.')) else { continue };
                let loader = match said(call.target).filter(|_| call.kind == CallInfoKind::CrossFile) {
                    Some(module) => module_of_target.get_or(module, || modules.file(cx, run.text(module))),
                    None => Some(file.file_path),
                };
                let Some(loader) = loader.filter(|loader| loaders.contains(loader)) else { continue };
                let below = dir_with_slash(run.path(loader));
                let named = queries.get(&query_key(run, query)).into_iter().flatten();
                let Some((sql, block)) = only(named.filter(|(sql, _)| run.path(*sql).starts_with(below))) else { continue };
                let source = Spot { file: file.file_path, symbol: symbol_of(run, class, function), line: call.line };
                let target = Spot { file: *sql, symbol: block.name.into(), line: block.line };
                links.push(DispatchLink {
                    by_text: true,
                    relation: Some(SymbolLinkRelation::Dispatch),
                    ..DispatchLink::between(source, call.name.into(), target, Confidence::Inferred)
                });
            }
        }
    }
    Ok(links)
}

/// The blocks of the `.sql` files by the name that a call says.
fn named_queries<'m>(cx: &DispatchCx<'_, 'm>) -> NumberMap<Text, Vec<(FileId, &'m FunctionInfo)>> {
    let run = cx.run;
    let mut queries: NumberMap<Text, Vec<_>> = NumberMap::default();
    for file in cx.files_of(Language::Sql) {
        for block in file.functions.of(run.model()) {
            let markers = block.markers(run.model()).unwrap_or_default().of(run.model());
            if markers.iter().any(|marker| run.text(*marker).starts_with("@named-query(")) {
                queries.entry(query_key(run, run.text(block.name))).or_default().push((file.file_path, block));
            }
        }
    }
    queries
}

/// The modules that load a folder of queries on their top level.
fn loaders(cx: &DispatchCx) -> NumberSet<FileId> {
    let run = cx.run;
    let loads = |name: &str| js_regex!(r"^(?:aiosql\.from_(?:path|str)|pugsql\.module)$").test(name);
    let is_loader =
        |function: &FunctionInfo| run.text(function.name) == "<setup>" && function.calls.of(run.model()).iter().any(|call| loads(run.text(call.name)));
    cx.files_of(Language::Python).filter(|file| file.functions.of(run.model()).iter().any(is_loader)).map(|file| file.file_path).collect()
}

/// The Python files by their name, to find the ones that end with the path of a module.
struct Modules<'m>(LookupMap<&'m str, Vec<FileId>>);

impl<'m> Modules<'m> {
    fn of(cx: &DispatchCx<'_, 'm>) -> Self {
        let mut modules = LookupMap::new();
        for file in cx.files() {
            let path = cx.run.path(file.file_path);
            if path.ends_with(".py") {
                modules.entry(file_name(path)).or_insert_with(Vec::new).push(file.file_path);
            }
        }
        Modules(modules)
    }

    /// The file that a dotted path names: the one at that path, else the only one that ends with it.
    // port: src/extractors/plugins/python/aiosql.ts#moduleFile@9e2ba357060a
    fn file(&self, cx: &DispatchCx, module: &str) -> Option<FileId> {
        let path = module.trim_start_matches('.').replace('.', "/");
        [format!("{path}.py"), format!("{path}/__init__.py")].iter().find_map(|path| {
            let ends = |file: &&FileId| cx.run.path(**file).strip_suffix(path.as_str()).is_some_and(|before| before.ends_with('/'));
            cx.file(path).or_else(|| only(self.0.get(file_name(path)).into_iter().flatten().filter(ends)).copied())
        })
    }
}

// port: src/extractors/plugins/python/aiosql.ts#queryKey@b7a7fb4d61ad
fn query_key(run: &Run, name: &str) -> Text {
    run.texts.keep(&name.replace('-', "_").to_lowercase())
}
