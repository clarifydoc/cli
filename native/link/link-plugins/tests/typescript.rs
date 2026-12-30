//! The ported functions beside the TypeScript ones: every `tests/cases.json` of a crate of `native/link` holds questions
//! over invented files with what the TypeScript function said (`answers.mjs` writes them, the suite keeps them fresh).
//!
//! `CLARIFYDOC_LINK_CASES=<file>` asks the questions of one more file of that form.

use link_api::{
    AliasHolds, Asked, CallHooks, ElementUse, ImportedDirectory, ImportedFile, NamesInSight, NotAnswered, Res, Run, RunFacts, Site, Stop, Text, TupleElements,
    TypePlace, ValueForm, ValueHop,
};
use link_javascript::dispatch::children::Children;
use link_javascript::prop_values::PropLiterals;
use link_javascript::{components, prop_values};
use link_plugins::{PLUGINS, RESOLVERS};
use link_shared::dispatch::{Declared, DispatchCx, DispatchLink, Members, Resolver, SeenFiles, Spot, Usage};
use link_shared::{posix, FilePathMap};
use model::{FileAnalysis, FileId, FunctionInfo, Key, Language, List, Model, PackageEcosystem, PluginFactsTable, SubProject};
use serde_json::{json, Value};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

/// The languages whose files the dispatch resolvers of the scripts see.
const SCRIPTS: &[Language] = &[Language::Typescript, Language::Javascript];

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

/// The hooks of a language that choose between overloads.
fn calls_of<'r>(run: &'r Run, language: &Value) -> Asked<'r, CallHooks> {
    run.ask(named(text(language))).calls().unwrap()
}

fn texts(value: &Value) -> Vec<String> {
    list(value).iter().map(|item| text(item).to_string()).collect()
}

fn is_listed(names: &Value, name: &str) -> bool {
    list(names).iter().any(|listed| text(listed) == name)
}

/// The language or the package registry of an id, and back.
fn named<T: Key<()>>(id: &str) -> T {
    T::read(id, &mut ()).unwrap_or_else(|| panic!("{id} is not in the output types"))
}

fn id(value: impl Key<()>) -> String {
    value.text(&()).to_string()
}

/// One world while it is asked about.
struct Asking<'r, 'm> {
    run: &'r Run<'m>,
    paths: FilePathMap<'r, 'm>,
}

impl<'r, 'm> Asking<'r, 'm> {
    fn file(&self, path: &Value) -> FileId {
        self.run.file(text(path)).unwrap_or_else(|| panic!("no file {path}"))
    }

    fn language_of(&self, path: &Value) -> Language {
        self.run.analysis(self.file(path)).language
    }

    /// What a dispatch resolver is given that sees the files of these languages.
    fn seeing(&self, languages: &'static [Language]) -> DispatchCx<'r, 'm> {
        let seen = Rc::new(SeenFiles::new(self.run, languages));
        DispatchCx { run: self.run, seen, members: Rc::new(OwnLookup(self.run)), dropped_routes: Rc::default() }
    }

    /// The links of a resolver, given by its id and the first language that has it.
    fn dispatched(&self, key: &str) -> Result<Value, NotAnswered> {
        let run = self.run;
        let resolver = RESOLVERS.iter().find(|resolver| format!("{}.{}", resolver.id, id(resolver.of[0])) == key);
        let resolver = resolver.unwrap_or_else(|| panic!("no resolver {key}"));
        let links = match (resolver.resolve)(&self.seeing(resolver.languages)) {
            Ok(links) => links,
            Err(Stop::NotAnswered(hook)) => return Err(hook),
            Err(Stop::Outside((at, line))) => panic!("{key} stops at {at}:{line}"),
        };
        let end = |spot: &Spot| json!([spot.file.index(), run.texts.get(spot.symbol), spot.line]);
        let through = |usage: &Usage| usage.through.iter().map(|(file, line)| json!([file.index(), line])).collect::<Value>();
        let usage = |usage: &Usage| json!([usage.file.index(), usage.line, through(usage)]);
        let link = |link: &DispatchLink| {
            let relation = link.relation.map(|relation| relation.text(run.model()));
            let via_type = link.via_type.map(|(name, file)| json!([run.texts.get(name), file.map(FileId::index)]));
            let via_usage = link.via_usage.as_ref().map(|usages| usages.iter().map(usage).collect::<Value>());
            json!([end(&link.source), run.texts.get(link.call_name), end(&link.target), id(link.confidence), relation, link.by_text, via_type, via_usage])
        };
        Ok(links.iter().map(link).collect())
    }

    /// What the crates say to a question of `answers.mjs`.
    fn answer(&self, name: &str, of: &[&Value]) -> Result<Value, NotAnswered> {
        let run = self.run;
        let resolve = |source: &str, file| self.paths.resolve_target(source, file);
        let number = |file: Option<FileId>| file.map_or(Value::Null, |file| json!(file.index()));
        let has_file = |path: &str| run.file(path).is_some();
        let named_props = |read: &PropLiterals| {
            let places = |places: &[Site]| places.iter().map(|place| json!([place.file.index(), place.line])).collect::<Vec<_>>();
            let names = read.names.iter().map(|(name, at)| json!([run.texts.get(*name), places(at)])).collect::<Vec<_>>();
            json!([names, read.incomplete])
        };
        let imported = |file: ImportedFile| match file {
            ImportedFile::Unknown => json!("unknown"),
            ImportedFile::Outside => json!("outside"),
            ImportedFile::NotAnalyzed => json!("not analyzed"),
            ImportedFile::At(file) => json!(file.index()),
        };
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
            ("resolveImportByFiles", [from, source, name]) => {
                imported(hooks(from).resolve_import_by_files()?.unwrap()(self.file(from), text(source), name.as_str(), run.imports()))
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
                modules.into_iter().map(|(name, file)| json!([run.texts.get(name), file.index()])).collect()
            }
            ("seesRestrictedMember", [declaring, scope, from]) => {
                let sees = hooks(declaring).sees_restricted_member()?.unwrap();
                json!(sees(self.file(declaring), text(scope), self.file(from), run.imports()))
            }
            ("importedFile", [from, source]) => imported(hooks(from).imported_file()?.unwrap()(self.file(from), text(source), run.imports())),
            ("standardImport", [from, source]) => json!(hooks(from).standard_import()?.unwrap()(text(from), text(source), &has_file)),
            ("grpcServiceOf", [from]) => {
                let service_of = hooks(from).grpc_service_of()?.unwrap();
                let services = run.analysis(self.file(from)).classes.of(run.model()).iter().map(|class| service_of(class, run));
                services.map(|service| service.filter(|service| !service.is_empty())).collect()
            }
            ("keepUncalledRoutes", [from]) => {
                let keeps = hooks(from).keep_uncalled_routes()?.unwrap();
                run.analysis(self.file(from)).functions.of(run.model()).iter().map(|function| keeps(function, self.file(from), run)).collect()
            }
            ("foreignImportTarget", [from, source]) => {
                let target = hooks(from).foreign_import_target()?.unwrap()(text(source));
                target.map_or(Value::Null, |target| json!([id(target.language), target.type_name, target.member]))
            }
            ("constantPaths", [from]) => {
                let classes = run.analysis(self.file(from)).classes.of(run.model());
                let path_of = hooks(from).lexical_constants().unwrap().path_of()?.unwrap();
                classes.iter().map(|class| path_of(class, classes, run)).collect()
            }
            ("constantNesting", [from, line]) => {
                let nesting = hooks(from).lexical_constants().unwrap().nesting()?.unwrap();
                json!(nesting(run.analysis(self.file(from)).classes.of(run.model()), line.as_u64().unwrap() as u32, run))
            }

            ("packageDirectory", [from, source]) => {
                let packages = &run.packages_of(self.language_of(from)).in_order;
                let has_directory = |dir: &str| run.files().iter().any(|file| link_shared::dir_of(run.path(file.file_path)) == dir);
                match hooks(from).package_directory()?.unwrap()(text(from), text(source), packages, &has_directory) {
                    ImportedDirectory::Unknown => json!("unknown"),
                    ImportedDirectory::Outside => Value::Null,
                    ImportedDirectory::At(dir) => json!(dir),
                }
            }
            ("importBindingNames", [language, specifiers, clauses]) => {
                let [specifiers, clauses] = [specifiers, clauses].map(|names| list(names).iter().map(text).collect::<Vec<_>>());
                json!(run.ask(named(text(language))).import_binding_names()?.unwrap()(&specifiers, &clauses))
            }

            ("importKey", [ecosystem, source]) => {
                let ecosystem = named(text(ecosystem));
                let rules = PLUGINS.iter().flat_map(|plugin| plugin.hooks.packages).find(|rules| rules.ecosystem == ecosystem);
                json!((rules.unwrap().import_key)(text(source)))
            }
            ("collectionElementOf", [language, written, used]) => {
                let used = used.as_str().map(|used| match used {
                    "iterated" => ElementUse::Iterated,
                    "dereferenced" => ElementUse::Dereferenced,
                    "received" => ElementUse::Received,
                    _ => panic!("no use of an element is {used}"),
                });
                json!(run.ask(named(text(language))).collection_element_of()?.unwrap()(text(written), used))
            }
            ("typeNamedByReceiver", [language, receiver]) => json!(run.ask(named(text(language))).type_named_by_receiver()?.unwrap()(text(receiver))),
            ("autoloadedFiles", [from]) => {
                let is_there = |path: &str, suffix: &str| path.strip_suffix(suffix).is_some_and(|before| before.is_empty() || before.ends_with('/'));
                let files = || run.files().iter().map(|file| file.file_path);
                let ending_with = |suffix: &str| files().filter(|file| is_there(run.path(*file), suffix)).collect();
                hooks(from).autoloaded_files()?.unwrap()(self.file(from), &ending_with, run).iter().map(|file| json!(file.index())).collect()
            }
            ("valueTakes", [language, name, form]) => {
                let hop = ValueHop { name: text(name), call: text(form) == "call", index: text(form) == "index" };
                let taken = run.ask(named(text(language))).value_out().unwrap().takes()?.unwrap()(hop);
                taken.map_or(Value::Null, |taken| json!([taken.wrapper, taken.element]))
            }
            ("valueOf", [language, written, name, form]) => {
                let hop = ValueHop { name: text(name), call: text(form) == "call", index: text(form) == "index" };
                let held = run.ask(named(text(language))).value_out().unwrap().at()?.unwrap()(text(written), hop);
                held.map_or(Value::Null, |held| json!([held.written, held.wrapper, if held.element { "element" } else { "wrapper" }]))
            }
            ("tupleElementsOf", [language, written]) => match run.ask(named(text(language))).tuple_elements_of()?.unwrap()(text(written)) {
                Some(TupleElements::InOrder(types)) => json!(types),
                Some(TupleElements::Each(each)) => json!({ "each": each }),
                None => Value::Null,
            },
            ("functionTypeParameters", [language, written]) => {
                json!(run.ask(named(text(language))).function_type_parameters()?.unwrap()(text(written)))
            }
            ("composedTypeOf", [language, written]) => {
                let composed = run.ask(named(text(language))).composed_type_of()?.unwrap()(text(written));
                composed.map_or(Value::Null, |composed| [&[composed.wrapper], &composed.parts[..]].concat().into())
            }
            ("beanPropertyReads", [language, name]) => json!(run.ask(named(text(language))).bean_property_reads()?.unwrap()(text(name))),
            ("isFunctionType", [language, written]) => json!(calls_of(run, language).is_function_type()?.unwrap()(text(written))),
            ("overloadTypeKey", [language, written]) => json!(calls_of(run, language).overload_type_key()?.unwrap()(text(written))),
            ("valueForm", [language, written]) => json!(calls_of(run, language).value_form()?.unwrap()(text(written)).map(|form| match form {
                ValueForm::Primitive => "primitive",
                ValueForm::Boxed => "boxed",
            })),
            ("refusesArgument", [language, kind, written]) => {
                json!(calls_of(run, language).refuses_argument()?.unwrap()(text(kind), text(written), &NamesInSight::NONE))
            }
            ("refusesArgumentKnowing", [language, kind, written, open, declared]) => {
                let names = NamesInSight { open: &|name| is_listed(open, name), declared: &|name| is_listed(declared, name) };
                json!(calls_of(run, language).refuses_argument()?.unwrap()(text(kind), text(written), &names))
            }
            ("handedArguments", [language, written]) => json!(calls_of(run, language).handed_arguments()?.unwrap()(text(written))),
            ("emptyClosurePicks", [language, own, open]) => {
                let [own, open] = [own, open].map(|types| list(types).iter().map(text).collect::<Vec<_>>());
                json!(calls_of(run, language).empty_closure_picks()?.unwrap()(&own, &open))
            }
            ("resultTypeHint", [language, kind]) => json!(calls_of(run, language).result_type_hint()?.unwrap()(text(kind))),
            ("libraryMemberResult", [language, written, member, handed]) => {
                json!(calls_of(run, language).library_member_result()?.unwrap()(text(written), text(member), handed.as_str()))
            }
            ("libraryStaticResult", [language, owner, member]) => {
                json!(calls_of(run, language).library_static_result()?.unwrap()(text(owner), text(member)))
            }
            ("neverApplied", [language, written, own]) => {
                json!(calls_of(run, language).result_application().unwrap().never()?.unwrap()(text(written), &|name| is_listed(own, name)))
            }
            ("resultTakes", [language, written]) => json!(calls_of(run, language).result_application().unwrap().takes()?.unwrap()(text(written))),
            ("bracedListType", [language, written]) => json!(calls_of(run, language).braced_list_type()?.unwrap()(text(written))),
            ("forwardedParameter", [language, written]) => json!(calls_of(run, language).forwarded_parameter()?.unwrap()(text(written))),
            ("parameterBinding", [language, written]) => {
                let bound = calls_of(run, language).parameter_binding()?.unwrap()(text(written));
                bound.map_or(Value::Null, |bound| json!([id(bound.binding), bound.referent]))
            }
            ("pointeeConst", [language, written]) => json!(calls_of(run, language).pointee_const()?.unwrap()(text(written))),
            ("templateArgumentKind", [language, written]) => {
                json!(calls_of(run, language).template_argument_kind()?.unwrap()(text(written)).map(id))
            }
            ("aliasedValue", [language, written]) => {
                let held = |held| match held {
                    AliasHolds::Value => "value",
                    AliasHolds::Reference => "reference",
                    AliasHolds::Pointer => "pointer",
                };
                let value = calls_of(run, language).aliased_value()?.unwrap()(text(written));
                value.map_or(Value::Null, |value| json!([held(value.held), value.readonly]))
            }
            ("valueSupertypes", [language, key]) => json!(calls_of(run, language).value_supertypes()?.unwrap()(text(key))),
            ("libraryAncestors", [language, name]) => json!(calls_of(run, language).library_ancestors()?.unwrap()(text(name))),
            ("misfitCheckedParam", [language, written]) => json!(calls_of(run, language).misfit_checked_param()?.unwrap()(text(written))),
            ("placeholderType", [language, key]) => json!(calls_of(run, language).placeholder_type()?.unwrap()(text(key))),
            ("knownForeignType", [language, key]) => json!(calls_of(run, language).known_foreign_type()?.unwrap()(text(key))),
            ("librarySupertypes", [language, class]) => json!(run.ask(named(text(language))).library_supertypes()?.unwrap()(text(class))),
            ("libraryPropertyType", [language, class, name]) => {
                json!(run.ask(named(text(language))).library_property_type()?.unwrap()(text(class), text(name)))
            }
            ("typeKey", [language, written, result]) => {
                let place = if result.as_bool() == Some(true) { TypePlace::Result } else { TypePlace::Parameter };
                json!(run.ask(named(text(language))).structural_match().unwrap().type_key()?.unwrap()(written.as_str(), place))
            }
            ("typeNames", [language, written]) => {
                let names = run.ask(named(text(language))).structural_match().unwrap().type_names()?.unwrap()(text(written));
                names.iter().map(|named| json!([named.name, named.qualifier])).collect()
            }
            ("packagePrivate", [language, name]) => {
                json!(run.ask(named(text(language))).structural_match().unwrap().package_private()?.unwrap()(text(name)))
            }

            ("tagKey", [name]) => json!(components::tag_key(text(name))),
            ("globalComponent", [tag]) => {
                let components = components::global_component_files(&components::WholeRun::new(run, &resolve))?;
                number(run.texts.find(text(tag)).and_then(|tag| components.file(tag)))
            }
            ("autoImportedComponent", [project, tag]) => {
                let components = components::auto_imported_components(&components::WholeRun::new(run, &resolve));
                let of_project = run.texts.find(text(project)).and_then(|project| components.get(&project));
                number(run.texts.find(text(tag)).and_then(|tag| of_project?.file(tag)))
            }
            ("propLiterals", [child, prop]) => named_props(&prop_values::prop_literals(run, &resolve, self.file(child), run.texts.keep(text(prop)))?),
            ("propLiteralsSeen", [child, prop]) => {
                let cx = self.seeing(SCRIPTS);
                named_props(&Children::of(&cx)?.prop_literals(self.file(child), run.texts.keep(text(prop)))?)
            }
            ("tagSources", [from]) if !SCRIPTS.contains(&self.language_of(from)) => Value::Null,
            ("tagSources", [from]) => {
                let cx = self.seeing(SCRIPTS);
                Children::of(&cx)?.components(run.analysis(self.file(from))).map(|tag| json!(tag.source)).collect()
            }
            ("recordChoice", [from, prop, keys]) => {
                let keys: Vec<&str> = list(keys).iter().map(text).collect();
                let chosen = hooks(from).record_choice()?.unwrap()(self.file(from), text(prop), &keys, &resolve, run)?;
                let place = |at: &Site| json!([at.file.index(), at.line]);
                chosen.map_or(Value::Null, |chosen| chosen.iter().map(|(key, at)| json!([key, at.iter().map(place).collect::<Vec<_>>()])).collect())
            }
            ("constantValue", [from, written]) => {
                let value = prop_values::constant_value(run, &resolve, self.file(from), text(written))?;
                json!(value.map(|value| run.texts.get(value).to_string()))
            }

            ("declares", [from, name]) => json!(run.imports().declares(self.file(from), text(name))),
            ("declaredBy", [name]) => run.imports().declared_by(text(name)).iter().map(|file| json!(file.index())).collect(),
            ("globImportsOf", [from]) => run.imports().glob_imports_of(self.file(from)).collect(),
            ("namedImportOf", [from, name]) => {
                run.imports().named_import_of(self.file(from), text(name)).map_or(Value::Null, |named| json!([named.source, named.name]))
            }
            ("pathReferencesOf", [from]) => run.imports().path_references_of(self.file(from)).collect(),
            ("packageRoot", [ecosystem, name]) => json!(run.imports().package_root(named(text(ecosystem)), text(name))),

            ("extensionFamily", [path]) => json!(link_shared::extension_family(text(path), run)),
            ("isFragmentExtension", [family, ending]) => json!(link_shared::is_fragment_extension(family.as_str(), text(ending), run)),
            ("relativeModulePath", [path]) => json!(link_shared::relative_module_path(text(path))),
            ("stripTypeArguments", [path]) => json!(link_shared::strip_type_arguments(text(path))),
            ("stripAngleGroups", [path]) => json!(model::type_text::strip_angle_groups(text(path))),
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
            ("relative", [from, to]) => json!(posix::relative(text(from), text(to))),
            ("dispatch", [key]) => self.dispatched(text(key))?,
            ("join", [dir, path]) => json!(posix::join(text(dir), text(path))),
            _ => panic!("no question {name} of {} texts", of.len()),
        })
    }
}

/// A member lookup without the linker, which is not here: `dispatchRun` of `answers.mjs` says what it finds.
struct OwnLookup<'r, 'm>(&'r Run<'m>);

impl<'m> Members<'m> for OwnLookup<'_, 'm> {
    fn declared(&self, class: Text, file: FileId, name: Text) -> Res<Vec<Declared<'m>>> {
        let (run, model) = (self.0, self.0.model());
        let classes = run.analysis(file).classes.of(model);
        let mut held = Some(class);
        for _ in 0..=classes.len() {
            let Some(class) = classes.iter().find(|class| held == Some(run.class_name(class))) else { break };
            let methods = class.methods.of(model).iter().filter(|method| method.name == name);
            let declared: Vec<_> = methods.map(|method| Declared { file, class, method }).collect();
            if !declared.is_empty() {
                return Ok(declared);
            }
            held = class.extends.map(Text::from);
        }
        Ok(Vec::new())
    }

    fn fitting(&self, group: &[&'m FunctionInfo], arguments: u32) -> Vec<usize> {
        let fits: Vec<usize> = (0..group.len()).filter(|place| group[*place].params.len() == arguments as usize).collect();
        if fits.is_empty() {
            (0..group.len()).collect()
        } else {
            fits
        }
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
fn ask(world: &Value, table: &str, compared: &mut Compared) {
    let mut model = Model::default();
    let table: PluginFactsTable = model::read(&mut model, table).unwrap();
    let paths: Vec<Value> = list(&world["files"]).iter().map(|file| file["filePath"].clone()).collect();
    model.list_files(paths.iter().map(text));
    let files: Vec<FileAnalysis> = list(&world["files"]).iter().map(|file| model::read(&mut model, &file.to_string()).unwrap()).collect();
    let sub_projects: List<SubProject> = model::read(&mut model, &world["subProjects"].to_string()).unwrap();
    let run = Run::new(RunFacts { sub_projects: sub_projects.of(&model), ..RunFacts::over(&model, &files, &table) }, PLUGINS);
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
    let table = cases["table"].to_string();
    let mut compared = Compared::default();
    list(&cases["worlds"]).iter().for_each(|world| ask(world, &table, &mut compared));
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

/// The flags of the plugin table, by which the run asks, beside the functions of the plugins themselves.
#[test]
fn every_language_has_the_hooks_of_its_plugin() {
    let plugins = read(&Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/plugins.json"));
    let rows = list(&plugins["languages"]);
    let mut model = Model::default();
    let of = |name: &str| rows.iter().map(|row| (text(&row["language"]).to_string(), row[name].clone())).collect::<serde_json::Map<_, _>>();
    let table = link_api::no_plugin_facts(&mut model);
    let (manifests, loaded) = (json!(of("manifest")).to_string(), json!(of("loaded")).to_string());
    let table = PluginFactsTable { manifests: model::read(&mut model, &manifests).unwrap(), loaded: model::read(&mut model, &loaded).unwrap(), ..table };
    model.list_files([]);
    let run = Run::new(RunFacts::over(&model, &[], &table), PLUGINS);

    // The one function that the table does not tell of where the object around it is there.
    const UNTOLD: &str = "calls.result_application.takes";
    let known = |names: Vec<String>| {
        let mut names: Vec<String> = names.into_iter().filter(|name| name != UNTOLD).collect();
        names.sort();
        names
    };
    let mut ported = 0;
    let mut asked = 0;
    let keyed: Vec<PackageEcosystem> = rows.iter().flat_map(|row| texts(&row["registries"])).map(|registry| named(&registry)).collect();
    for row in rows {
        let language: Language = named(text(&row["language"]));
        let has = texts(&row["hooks"]);
        assert_eq!(known(run.ask(language).paths().iter().map(|path| path.to_string()).collect()), known(has.clone()), "{language:?}");
        for path in run.hooks(language).ported() {
            assert!(path == UNTOLD || has.iter().any(|name| name == path), "{language:?}: {path} is ported, and the plugin has no such function");
            ported += 1;
        }
        // Several plugins read the imports of one registry, and one of them has the rule for it.
        let registries = texts(&row["registries"]);
        let rules = run.hooks(language).packages;
        assert!(
            registries.iter().all(|registry| rules.iter().any(|rule| rule.ecosystem == named(registry))),
            "{language:?}: a rule for each of {registries:?}"
        );
        assert!(rules.iter().all(|rule| keyed.contains(&rule.ecosystem)), "{language:?}: a rule that no plugin has");
        asked += usize::from(PLUGINS.iter().any(|plugin| plugin.language == language) && !(has.is_empty() && registries.is_empty()));
    }
    assert!(ported > 0 && asked == PLUGINS.len(), "a language with a crate has a plugin with a function to port");
}

/// What a language's plugin has and its crate does not is told by `NotAnswered` only once the linker asks it.
#[test]
fn the_open_hooks_are_those_of_the_list() {
    let directory = Path::new(env!("CARGO_MANIFEST_DIR"));
    let plugins = read(&directory.join("tests/plugins.json"));
    let rows = list(&plugins["languages"]);
    let stated: Vec<(&str, String)> = rows.iter().flat_map(|row| texts(&row["hooks"]).into_iter().map(|hook| (text(&row["language"]), hook))).collect();
    // `calls` is stated beside `calls.library_ancestors`: it is the record that holds hooks.
    let is_record = |name: &str| stated.iter().any(|(_, hook)| hook.strip_prefix(name).is_some_and(|rest| rest.starts_with('.')));
    let is_ported = |language: &str, hook: &str| PLUGINS.iter().any(|plugin| id(plugin.language) == language && plugin.hooks.ported().contains(&hook));
    let open = stated.iter().filter(|(language, hook)| !is_record(hook) && !is_ported(language, hook));
    let open: BTreeSet<String> = open.map(|(language, hook)| format!("{language} {hook}")).collect();

    let listed = fs::read_to_string(directory.join("../../open-hooks.txt")).unwrap();
    let lines: Vec<&str> = listed.lines().map(|line| line.split('#').next().unwrap().trim()).filter(|line| !line.is_empty()).collect();
    let listed: BTreeSet<String> = lines.iter().map(|line| line.to_string()).collect();
    assert_eq!(listed.len(), lines.len(), "native/open-hooks.txt has a line twice");
    assert_eq!(open.difference(&listed).collect::<Vec<_>>(), [""; 0], "open, and not in native/open-hooks.txt");
    assert_eq!(listed.difference(&open).collect::<Vec<_>>(), [""; 0], "in native/open-hooks.txt, and not open");
}

#[test]
fn the_resolvers_are_those_of_the_plugins_in_their_order() {
    let plugins = read(&Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/plugins.json"));
    let ids = |languages: &[Language]| languages.iter().copied().map(id).collect::<Vec<_>>();
    let row = |resolver: &Resolver| json!({ "id": resolver.id, "languages": ids(resolver.languages), "priority": resolver.priority, "loadedWith": ids(resolver.loaded_with) });
    let rows = RESOLVERS.iter().map(row);
    assert_eq!(rows.collect::<Value>(), plugins["resolvers"]);
    for (number, resolver) in RESOLVERS.iter().enumerate() {
        let having = list(&plugins["languages"]).iter().filter(|row| list(&row["resolvers"]).contains(&json!(number)));
        assert_eq!(json!(ids(resolver.of)), having.map(|row| row["language"].clone()).collect::<Value>(), "whose plugins have {}", resolver.id);
    }
}
