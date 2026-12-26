//! The ported functions beside the TypeScript ones: every `tests/cases.json` of a crate of `native/link` holds questions
//! over invented files with what the TypeScript function said (`answers.mjs` writes them, the suite keeps them fresh).
//!
//! `CLARIFYDOC_LINK_CASES=<file>` asks the questions of one more file of that form.

use link_api::{Hook, LanguageFacts, NotAnswered, Package, Pattern, PluginFacts, Resolver, Run, RunFacts};
use link_plugins::PLUGINS;
use link_shared::{posix, FilePathMap};
use lookup::LookupMap;
use model::{FileAnalysis, FileId, Key, Language, Model};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};

/// `FILES` in `answers.mjs`.
const EVERY_FILE: &str = "every file";

fn read(path: &Path) -> Value {
    serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap()
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap()
}

fn texts(value: &Value) -> Vec<String> {
    list(value).iter().map(|item| text(item).to_string()).collect()
}

/// The language or the package registry of an id, and back.
fn named<T: Key<()>>(id: &str) -> T {
    T::read(id, &mut ()).unwrap_or_else(|| panic!("{id} is not in the output types"))
}

fn id(value: impl Key<()>) -> String {
    value.text(&()).to_string()
}

fn map<K: Eq + std::hash::Hash, V>(object: &Value, item: impl Fn(&str, &Value) -> (K, V)) -> LookupMap<K, V> {
    let mut out = LookupMap::new();
    for (name, value) in object.as_object().unwrap() {
        let (key, value) = item(name, value);
        out.insert(key, value);
    }
    out
}

fn plugin_facts(facts: &Value) -> PluginFacts {
    let pattern = |name: &str| Pattern { source: text(&facts[name]["source"]).to_string(), flags: text(&facts[name]["flags"]).to_string() };
    let of_language = |facts: &Value| LanguageFacts {
        partial_prefix: facts["partialPrefix"].as_str().map(str::to_string),
        platform_suffixes: texts(&facts["platformSuffixes"]),
        imports_declared_packages: facts["importsDeclaredPackages"] == true,
    };
    PluginFacts {
        language_of_extension: map(&facts["languageOfExtension"], |ending, id| (ending.to_string(), named(text(id)))),
        family_of_extension: map(&facts["familyOfExtension"], |ending, family| (ending.to_string(), text(family).to_string())),
        fragment_extensions: map(&facts["fragmentExtensions"], |family, endings| (family.to_string(), texts(endings))),
        source_extension: pattern("sourceExtension"),
        external_module_prefixes: texts(&facts["externalModulePrefixes"]),
        match_extensions: texts(&facts["matchExtensions"]),
        own_import_rule_extensions: texts(&facts["ownImportRuleExtensions"]).into_iter().collect(),
        compiled_extension: pattern("compiledExtension"),
        aliased_extension: pattern("aliasedExtension"),
        languages: map(&facts["languages"], |id, facts| (named(id), of_language(facts))),
    }
}

fn package(row: &Value) -> Package {
    Package { ecosystem: named(text(&row[0])), name: text(&row[1]).to_string(), root: text(&row[2]).to_string(), external: row[3] == true }
}

/// One world while it is asked about.
struct Asking<'r, 'm> {
    run: &'r Run<'m>,
    paths: FilePathMap<'r, 'm>,
}

impl Asking<'_, '_> {
    fn file(&self, path: &Value) -> FileId {
        self.run.file(text(path)).unwrap_or_else(|| panic!("no file {path}"))
    }

    fn language_of(&self, path: &Value) -> Language {
        self.run.analysis(self.file(path)).language
    }

    /// What the crates say to a question of `answers.mjs`.
    fn answer(&self, name: &str, of: &[&Value]) -> Result<Value, NotAnswered> {
        let run = self.run;
        let number = |file: Option<FileId>| file.map_or(Value::Null, |file| json!(file.index()));
        let has_file = |path: &str| run.file(path).is_some();
        let hooks = |path: &Value| run.ask(self.language_of(path));
        Ok(match (name, of) {
            ("resolveTarget", [source, from]) => number(self.paths.resolve_target(text(source), self.file(from))?),
            ("isExternalPackage", [source]) => json!(link_shared::is_external_package(text(source), run)),
            ("isStandardImport", [from, source]) => json!(link_shared::is_standard_import(self.file(from), text(source), &has_file, run)?),
            ("ownModuleRules", [from]) => json!(link_shared::has_own_import_rules(self.file(from), run)),

            ("resolveImport", [from, source, name]) => {
                let resolve = hooks(from).resolve_import()?.unwrap();
                number(resolve(self.file(from), text(source), name.as_str(), run.imports()))
            }
            ("importedItemName", [from, source, name, target]) => {
                let named = hooks(from).imported_item_name()?.unwrap();
                json!(named(self.file(from), text(source), text(name), self.file(target), run.imports()))
            }
            ("importConfinement", [from, source]) => {
                let confined = hooks(from).import_confinement()?.unwrap();
                json!(confined(self.file(from), text(source), run.imports()))
            }
            ("childModules", [from]) => {
                let modules = hooks(from).child_modules()?.unwrap()(self.file(from), run.imports_of(self.file(from)), run);
                modules.into_iter().map(|(name, file)| json!([run.text(name), file.index()])).collect()
            }
            ("importedFile", [from, source]) => match hooks(from).imported_file()?.unwrap()(self.file(from), text(source), run.imports()) {
                link_api::ImportedFile::Unknown => json!("unknown"),
                link_api::ImportedFile::Outside => json!("outside"),
                link_api::ImportedFile::NotAnalyzed => json!("not analyzed"),
                link_api::ImportedFile::At(file) => json!(file.index()),
            },
            ("standardImport", [from, source]) => json!(hooks(from).standard_import()?.unwrap()(self.file(from), text(source), &has_file)),
            ("foreignImportTarget", [from, source]) => {
                let target = hooks(from).foreign_import_target()?.unwrap()(text(source));
                target.map_or(Value::Null, |target| json!([id(target.language), target.type_name, target.member]))
            }

            ("declares", [from, name]) => json!(run.imports().declares(self.file(from), text(name))),
            ("declaredBy", [name]) => run.imports().declared_by(text(name)).iter().map(|file| json!(file.index())).collect(),
            ("globImportsOf", [from]) => run.imports().glob_imports_of(self.file(from)).collect(),
            ("namedImportOf", [from, name]) => {
                run.imports().named_import_of(self.file(from), text(name)).map_or(Value::Null, |named| json!([named.source, named.name]))
            }
            ("pathReferencesOf", [from]) => run.imports().path_references_of(self.file(from)).collect(),
            ("packageRoot", [ecosystem, name]) => json!(run.imports().package_root(named(text(ecosystem)), text(name))),

            ("extensionFamily", [path]) => json!(link_shared::extension_family(text(path), run.plugins())),
            ("isFragmentExtension", [family, ending]) => json!(link_shared::is_fragment_extension(family.as_str(), text(ending), run.plugins())),
            ("relativeModulePath", [path]) => json!(link_shared::relative_module_path(text(path))),
            ("stripTypeArguments", [path]) => json!(link_shared::strip_type_arguments(text(path))),
            ("stripAngleGroups", [path]) => json!(link_shared::strip_angle_groups(text(path))),
            ("trimTrailingSlashes", [path]) => json!(link_shared::trim_trailing_slashes(text(path))),
            ("isNamespacePath", [path]) => json!(link_shared::is_namespace_path(text(path))),
            ("inStandardNamespace", [path]) => json!(link_shared::in_standard_namespace(text(path))),
            ("dirOf", [path]) => json!(link_shared::dir_of(text(path))),
            ("ancestorDirs", [path]) => link_shared::ancestor_dirs(text(path)).collect(),
            ("commonPrefixLength", [a, b]) => json!(link_shared::common_prefix_length(text(a), text(b))),
            ("pickByPathAffinity", [candidates, from]) => {
                let candidates: Vec<&str> = list(candidates).iter().map(text).collect();
                json!(link_shared::pick_by_path_affinity(&candidates, |path| path, text(from)))
            }
            ("resolveViewBySuffix", [view, from]) => {
                let all: Vec<FileId> = run.files().iter().map(|file| file.file_path).collect();
                number(link_shared::resolve_view_by_suffix(text(view), &all, self.file(from), run))
            }
            ("dirname", [path]) => json!(posix::dirname(text(path))),
            ("extname", [path]) => json!(posix::extname(text(path))),
            ("normalize", [path]) => json!(posix::normalize(text(path))),
            ("join", [dir, path]) => json!(posix::join(text(dir), text(path))),
            _ => panic!("no question {name} of {} texts", of.len()),
        })
    }
}

/// The answers beside those of TypeScript.
#[derive(Default)]
struct Compared {
    count: usize,
    different: Vec<String>,
    /// The questions that ended at a function that is not ported.
    not_answered: Vec<String>,
}

/// Asks every question of a world.
fn ask(world: &Value, plugins: &PluginFacts, compared: &mut Compared) {
    let mut model = Model::default();
    let paths: Vec<Value> = list(&world["files"]).iter().map(|file| file["filePath"].clone()).collect();
    model.list_files(paths.iter().map(text));
    let files: Vec<FileAnalysis> = list(&world["files"]).iter().map(|file| model::read(&mut model, &file.to_string()).unwrap()).collect();
    let packages: Vec<Package> = list(&world["packages"]).iter().map(package).collect();
    let run = Run::new(RunFacts { model: &model, files: &files, packages: &packages, plugins }, PLUGINS);
    let asking = Asking { run: &run, paths: FilePathMap::new(&run).unwrap() };
    let mut ended = 0;
    for question in list(&world["questions"]) {
        let name = text(&question["ask"]);
        let lists: Vec<&[Value]> = list(&question["of"]).iter().map(|of| if of == EVERY_FILE { &paths } else { list(of) }).collect();
        let answers = list(&question["answers"]);
        assert_eq!(answers.len(), lists.iter().map(|of| of.len()).product::<usize>(), "an answer for each combination of {name}");
        for (n, expected) in answers.iter().enumerate() {
            let mut rest = n;
            let mut of: Vec<&Value> = lists.iter().rev().map(|items| (&items[rest % items.len()], rest /= items.len()).0).collect();
            of.reverse();
            compared.count += 1;
            match asking.answer(name, &of) {
                Ok(answer) if answer == *expected => {}
                Ok(answer) => compared.different.push(format!("{name} of {}: {answer}, TypeScript {expected}", json!(of))),
                Err(_) => ended += 1,
            }
        }
    }
    let counts = run.not_answered();
    assert_eq!(counts.iter().map(|(_, count)| count).sum::<u32>(), ended, "the run counts every question that ended");
    compared.not_answered.extend(counts.iter().map(|(question, count)| format!("{} of {}: {count}", question.hook, id(question.language))));
}

fn compare(path: &Path) -> Compared {
    let cases = read(path);
    let plugins = plugin_facts(&cases["facts"]);
    let mut compared = Compared::default();
    list(&cases["worlds"]).iter().for_each(|world| ask(world, &plugins, &mut compared));
    let Compared { count, different, not_answered } = &compared;
    println!("{}: {count} compared, {} different, not answered {not_answered:?}", path.display(), different.len());
    assert!(different.is_empty(), "{} answers differ:\n{}", different.len(), different[..different.len().min(40)].join("\n"));
    compared
}

#[test]
fn the_answers_are_those_of_the_typescript_functions() {
    let link = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let of_crates = fs::read_dir(link).unwrap().map(|entry| entry.unwrap().path().join("tests/cases.json"));
    let files: Vec<PathBuf> = of_crates.filter(|path| path.exists()).collect();
    assert!(files.len() >= 3, "every crate with ported functions has questions: {files:?}");
    for path in files {
        let compared = compare(&path);
        assert!(compared.count > 0, "{} asks nothing", path.display());
        assert!(compared.not_answered.is_empty(), "{} asks what is not ported: {:?}", path.display(), compared.not_answered);
    }
    if let Ok(path) = std::env::var("CLARIFYDOC_LINK_CASES") {
        compare(Path::new(&path));
    }
}

#[test]
fn every_language_has_the_hooks_of_its_plugin() {
    let plugins = read(&Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/plugins.json"));
    let ids: Vec<String> = PLUGINS.iter().map(|plugin| id(plugin.language)).collect();
    assert_eq!(json!(ids), list(&plugins["languages"]).iter().map(|row| row["language"].clone()).collect::<Value>(), "the languages in their order");

    let mut resolvers: Vec<&Resolver> = Vec::new();
    for (plugin, row) in PLUGINS.iter().zip(list(&plugins["languages"])) {
        let language = id(plugin.language);
        let there: Vec<&str> = plugin.hooks.states().iter().filter(|(_, state)| *state != "absent").map(|(name, _)| *name).collect();
        assert_eq!(sorted(json!(there)), sorted(row["hooks"].clone()), "{language}: the hooks that are there or not ported");

        let packages = plugin.hooks.packages.iter().map(|rules| json!([id(rules.ecosystem), rules.import_key.exists(), rules.package_key.exists()]));
        assert_eq!(packages.collect::<Value>(), row["packages"], "{language}: the package registries with a function");

        for resolver in plugin.hooks.resolvers {
            if !resolvers.iter().any(|known| std::ptr::eq(*known, *resolver)) {
                resolvers.push(*resolver);
            }
        }
        let numbers = plugin.hooks.resolvers.iter().map(|resolver| json!(resolvers.iter().position(|known| std::ptr::eq(*known, *resolver))));
        assert_eq!(numbers.collect::<Value>(), row["resolvers"], "{language}: its resolvers, one that two languages share being one");
    }
    let rows = resolvers.iter().map(|resolver| {
        assert!(matches!(resolver.resolve, Hook::NotPorted | Hook::There(_)), "{}: a resolver is a function", resolver.id);
        let languages: Vec<String> = resolver.languages.iter().copied().map(id).collect();
        json!({ "id": resolver.id, "languages": languages, "priority": resolver.priority })
    });
    assert_eq!(rows.collect::<Value>(), plugins["resolvers"], "the resolvers in the order of the languages");
}

fn sorted(names: Value) -> Vec<String> {
    let mut names = texts(&names);
    names.sort();
    names
}
