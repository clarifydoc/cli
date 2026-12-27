//! The tables in the order in which `linkFiles` makes them (`symbol-linker.ts`, 325 to 413), step by step.

use super::{build_class_at, build_symbol_index, files_by_class_name, shared_catalog_inputs, CutAnswers, Missed, Tables, Twins};
use crate::catalog::class_catalog;
use crate::catalogs::{aliases, classes, injection, line_twins, names};
use crate::contracts::{arity_twins, interfaces, supertypes};
use crate::flow::{has_value_flow_facts, invoke_sites, library_types};
use crate::members::types::member_types;
use crate::packages::{directory, outside, projects, scope, NameScope};
use crate::type_files::changes;
use crate::{declared_leaf_names, family_holds_maps, with_patches, Caches, Cx, Res, Stop};
use link_api::Run;
use link_shared::FilePathMap;
use std::mem::take;

/// The making of one table, or of what one call in `linkFiles` gives.
struct Step {
    /// The TypeScript function, or the class that is made.
    name: &'static str,
    /// The steps whose tables the builder reads, itself or through what it asks. Every step after the patches reads the
    /// files with them, so that one is not named. Who lets a builder read another table adds its step here: a table that is
    /// not named may be empty because its own builder stopped.
    reads: &'static [&'static [&'static str]],
    /// Whether the run asks for the table at all. Where it does not, the table is empty and that is the answer.
    asked: fn(&Run) -> bool,
    make: fn(&mut Building) -> Res<()>,
}

const fn step(name: &'static str, reads: &'static [&'static [&'static str]], make: fn(&mut Building) -> Res<()>) -> Step {
    Step { name, reads, asked: |_| true, make }
}

/// The step puts what its builder gives into the table; `some` where the run may leave the table out.
macro_rules! fills {
    ($($table:ident).+, some $builder:path) => {
        |b| {
            b.tables.$($table).+ = Some($builder(b.cx())?);
            Ok(())
        }
    };
    ($($table:ident).+, $builder:path) => {
        |b| {
            b.tables.$($table).+ = $builder(b.cx())?;
            Ok(())
        }
    };
}

const PATCHES: &str = "withPatches";

/// What the look-up of a type by a name reads (`typeFileFor`), in `linkFiles` all from the context.
const TYPE_LOOK_UP: &[&str] = &[
    "buildImportDirectoryResolver",
    "buildSymbolIndex",
    "buildFilePathMap",
    "buildTypeAliasIndex",
    "packageRootsOf",
    "importReachLookup",
    "declaredReferenceClosure",
    "libraryImportTest",
    "createWrittenSupertypes",
    "ArityTwins",
    "buildClassAt",
    "filesByClassName",
    "buildQualifiedDefs",
    "buildClassCatalogByProject",
    "buildPackageProjectIndex",
];

/// `linkFiles` up to `ready`. A table that the TypeScript hands on before it is made is empty here too: the class catalog
/// while `buildClassCatalog` asks `addsToDeclared` (`symbol-linker.ts:376` and 404). What `linkFiles` makes on demand
/// (`projectWideImports`, `unbuiltImports`, `ownPackageWords`, the four answers of the name scope) is no step but an answer in
/// the caches.
const ORDER: &[Step] = &[
    step("buildImportDirectoryResolver", &[], fills!(import_directory, directory::build)),
    step("packageKeysIn", &[], fills!(package_keys, outside::keys)),
    Step {
        name: "outsidePackageImports",
        reads: &[&["packageKeysIn"]],
        asked: |run| run.facts().package_names.is_some(),
        make: fills!(outside_packages, some outside::outside_packages),
    },
    // Made for their stops alone, until they give the patches that `CutAnswers` brings for now.
    step("narrowedImportBindings", &[&["buildImportDirectoryResolver"]], |b| directory::narrowed_import_bindings(b.cx()).map(drop)),
    step("namespacedPartPlaces", &[], |b| directory::namespaced_part_places(b.cx()).map(drop)),
    step(PATCHES, &[], |b| {
        let Some(patches) = &b.cut.patches else { outside!(324) };
        with_patches(b.run, patches)?;
        b.tables.patches = patches.clone();
        Ok(())
    }),
    step("buildSymbolIndex", &[], |b| {
        b.make_twins();
        b.tables.symbols = build_symbol_index(b.run, &b.tables.twins, &b.cut)?;
        Ok(())
    }),
    // No table: each builder that reads the two lists walks them itself.
    step("sharedCatalogInputs", &[&["buildSymbolIndex"]], |_| Ok(())),
    step("buildFilePathMap", &[], |b| {
        b.paths = FilePathMap::new(b.run)?;
        Ok(())
    }),
    step("buildTypeAliasIndex", &[&["buildFilePathMap"]], fills!(type_aliases, aliases::type_aliases)),
    step("packageRootsOf", &[], |b| {
        b.run.packages();
        Ok(())
    }),
    step("importReachLookup", &[&["buildFilePathMap", "packageRootsOf"]], fills!(name_scope.reach, scope::import_reach)),
    step("declaredReferenceClosure", &[], fills!(declared_references, projects::declared_reference_closure)),
    step(
        "libraryImportTest",
        &[&["packageKeysIn", "outsidePackageImports", "buildFilePathMap", "packageRootsOf"]],
        fills!(name_scope.library, scope::library_import),
    ),
    step("createWrittenSupertypes", &[&["outsidePackageImports", "libraryImportTest"]], fills!(supertypes, supertypes::written_supertypes)),
    step("ArityTwins", &[], fills!(arity_twins, arity_twins::arity_twins)),
    step(
        "buildMemberTypes",
        &[&[
            "buildImportDirectoryResolver",
            "outsidePackageImports",
            "sharedCatalogInputs",
            "buildFilePathMap",
            "buildTypeAliasIndex",
            "importReachLookup",
            "declaredReferenceClosure",
            "libraryImportTest",
            "createWrittenSupertypes",
            "ArityTwins",
        ]],
        |b| {
            let made = member_types(b.cx())?;
            (b.tables.points, b.tables.member_types, b.tables.own_nested) = (made.points, made.types, made.own_nested);
            Ok(())
        },
    ),
    step("buildCollectionTypeIndex", &[&["buildFilePathMap"]], fills!(collection_types, aliases::collection_types)),
    step("buildInjectionMap", &[&["buildMemberTypes"]], fills!(injection_map, injection::injection_map)),
    step("buildBindingIndex", &[], fills!(bindings, injection::bindings)),
    step("buildClassAt", &[], |b| {
        b.make_twins();
        b.tables.class_at = build_class_at(b.run, &b.tables.twins);
        Ok(())
    }),
    step("filesByClassName", &[&["sharedCatalogInputs"]], |b| {
        b.tables.class_files = files_by_class_name(shared_catalog_inputs(b.run, &b.tables.symbols).0);
        Ok(())
    }),
    step("buildExtensionMethods", &[], fills!(extension_methods, names::extension_methods)),
    step("buildQualifiedDefs", &[&["sharedCatalogInputs"]], fills!(qualified_defs, names::qualified_defs)),
    step(
        "buildInterfaceImplMap",
        &[&["buildImportDirectoryResolver", "sharedCatalogInputs", "createWrittenSupertypes", "ArityTwins"]],
        fills!(interfaces, interfaces::interfaces),
    ),
    step("buildClassCatalogByProject", &[&["sharedCatalogInputs"]], fills!(class_by_project, classes::by_project)),
    step("buildLeafCatalog", &[&["sharedCatalogInputs", "buildClassAt"]], fills!(leaf_catalog, classes::leaves)),
    step("buildDirTailIndex", &[&["sharedCatalogInputs"]], fills!(dir_tail_index, names::dir_tails)),
    step("buildClassNameIndex", &[&["sharedCatalogInputs"]], fills!(class_name_index, names::class_names)),
    step("buildNamespaceSuffixIndex", &[&["sharedCatalogInputs"]], fills!(namespace_suffix_index, names::namespace_suffixes)),
    step("buildDottedClassSuffixIndex", &[&["sharedCatalogInputs"]], fills!(dotted_class_suffix_index, names::dotted_class_suffixes)),
    step("buildPackageProjectIndex", &[&["packageKeysIn"]], fills!(package_projects, projects::package_projects)),
    step(
        "buildClassCatalog",
        &[&["sharedCatalogInputs", "buildFilePathMap", "packageRootsOf", "buildClassAt", "filesByClassName"]],
        fills!(class_catalog, class_catalog),
    ),
    // These two change the points in their place. So the list is taken out of the tables, and put back whatever came of it.
    step("typeMembersInScope", &[&["buildMemberTypes"], TYPE_LOOK_UP], |b| {
        let mut points = take(&mut b.tables.points);
        let done = changes::type_members_in_scope(b.cx(), &mut points);
        b.tables.points = points;
        done
    }),
    step("typeOwnNestedMembers", &[&["typeMembersInScope"], TYPE_LOOK_UP], |b| {
        let mut points = take(&mut b.tables.points);
        let done = changes::type_own_nested_members(b.cx(), &mut points);
        b.tables.points = points;
        done
    }),
    Step {
        name: "libraryTypeNamesOf",
        reads: &[&["outsidePackageImports"], TYPE_LOOK_UP],
        asked: |run| run.facts().wants.is_some_and(|wants| wants.library_types == Some(true)),
        make: fills!(library_types, some library_types),
    },
    Step { name: "LineTwins", reads: &[], asked: has_value_flow_facts, make: fills!(line_twins, some line_twins::line_twins) },
    Step { name: "valueFlowInvokeSites", reads: &[&["LineTwins"], TYPE_LOOK_UP], asked: has_value_flow_facts, make: fills!(invoke_sites, some invoke_sites) },
    // Two that the TypeScript makes when the loop first asks for them.
    step("declaredLeafNames", &[&["buildSymbolIndex"]], |b| {
        b.tables.declared_leaves = declared_leaf_names(b.run, &b.tables.symbols);
        Ok(())
    }),
    step("familyHoldsMaps", &[], |b| {
        b.tables.map_families = family_holds_maps(b.run);
        Ok(())
    }),
];

/// The names of the steps in their order.
pub const STEPS: &[&str] = &{
    let mut names = [""; ORDER.len()];
    let mut at = 0;
    while at < names.len() {
        names[at] = ORDER[at].name;
        at += 1;
    }
    names
};

#[derive(Clone, Copy)]
enum State {
    Unmade,
    Made,
    /// Where the builder stopped, and the step that did where this one waits for it.
    Missed(Stop, Option<&'static str>),
}

/// Told when a step begins and ends, for who measures the time. `()` is nobody.
pub trait Listen {
    fn begins(&mut self, _step: &'static str) {}
    fn ended(&mut self, _step: &'static str, _of: &Res<()>) {}
}

impl Listen for () {}

/// The tables of a run while they are made. A builder is given what there is so far and gives its table back. One that stops
/// leaves its table empty, and no step reads that: those that would are not run and wait for it.
pub struct Building<'r, 'm> {
    run: &'r Run<'m>,
    paths: FilePathMap<'r, 'm>,
    pub tables: Tables,
    pub caches: Caches,
    pub cut: CutAnswers,
    /// By the place in the order.
    states: Vec<State>,
}

impl<'r, 'm> Building<'r, 'm> {
    pub fn new(run: &'r Run<'m>) -> Self {
        let tables = Tables {
            implicit_imports: projects::stated_by_project(run, |project| project.implicit_imports),
            root_namespaces: projects::stated_by_project(run, |project| project.root_namespaces),
            name_scope: NameScope::default(),
            ..Tables::default()
        };
        let (paths, caches) = (FilePathMap::empty(run), Caches::new(run));
        Building { run, paths, tables, caches, cut: CutAnswers::default(), states: vec![State::Unmade; ORDER.len()] }
    }

    /// Every step.
    pub fn make(run: &'r Run<'m>, cut: CutAnswers, listen: &mut impl Listen) -> Self {
        let mut building = Building { cut, ..Building::new(run) };
        for (at, step) in ORDER.iter().enumerate() {
            listen.begins(step.name);
            let done = building.step_at(at);
            listen.ended(step.name, &done);
        }
        building
    }

    /// One step. The error is where it stopped, or where the step stopped that it waits for.
    pub fn step(&mut self, name: &str) -> Res<()> {
        self.step_at(place_of(name))
    }

    fn step_at(&mut self, at: usize) -> Res<()> {
        let step = &ORDER[at];
        let missed = if (step.asked)(self.run) { self.waits_for(at) } else { None };
        self.states[at] = match missed {
            Some((stop, name)) => State::Missed(stop, Some(name)),
            None if !(step.asked)(self.run) => State::Made,
            None => (step.make)(self).map_or_else(|stop| State::Missed(stop, None), |()| State::Made),
        };
        match self.states[at] {
            State::Missed(stop, _) => Err(stop),
            _ => Ok(()),
        }
    }

    /// The first of the steps read that was not made, by the one that stopped.
    fn waits_for(&self, at: usize) -> Option<(Stop, &'static str)> {
        let patches = place_of(PATCHES);
        let read = ORDER[at].reads.iter().copied().flatten().map(|name| place_of(name));
        (at > patches).then_some(patches).into_iter().chain(read).find_map(|read| match self.states[read] {
            State::Unmade => panic!("{} comes before {}", ORDER[read].name, ORDER[at].name),
            State::Made => None,
            State::Missed(stop, waits_for) => Some((stop, waits_for.unwrap_or(ORDER[read].name))),
        })
    }

    /// The table of the step was put into [`Building::tables`] by who holds it already.
    pub fn given(&mut self, name: &str) {
        self.make_twins();
        self.states[place_of(name)] = State::Made;
    }

    /// The steps that made nothing, in their order.
    pub fn missed(&self) -> Vec<Missed> {
        let missed = |(step, state): (&Step, &State)| match state {
            State::Missed(stop, waits_for) => Some(Missed { step: step.name, stop: *stop, waits_for: *waits_for }),
            _ => None,
        };
        ORDER.iter().zip(&self.states).filter_map(missed).collect()
    }

    /// What there is so far.
    pub fn cx(&self) -> Cx<'_, 'm> {
        Cx { run: self.run, paths: &self.paths, tables: &self.tables, caches: &self.caches }
    }

    /// Two steps read the classes and functions of one name in a file.
    fn make_twins(&mut self) {
        if self.tables.twins.is_empty() {
            self.tables.twins = Twins::of_files(self.run);
        }
    }
}

fn place_of(name: &str) -> usize {
    STEPS.iter().position(|step| *step == name).unwrap_or_else(|| panic!("no step is called {name}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_facts, NO_FACTS};
    use link_api::Patch;

    const CLUB: &str = r#"[{"filePath":"club.go","language":"go","classes":[{"name":"Club","line":1,"endLine":2}]}]"#;

    fn with_patches(patches: Vec<Patch>) -> CutAnswers {
        CutAnswers { patches: Some(patches), ..CutAnswers::default() }
    }

    /// The steps that ended this way, with the step each waits for.
    fn missed_by(building: &Building, stop: Stop) -> Vec<(&'static str, Option<&'static str>)> {
        building.missed().iter().filter(|missed| missed.stop == stop).map(|missed| (missed.step, missed.waits_for)).collect()
    }

    #[test]
    fn a_step_reads_only_what_was_made_before_it() {
        for (at, step) in ORDER.iter().enumerate() {
            assert!(step.reads.iter().copied().flatten().all(|read| place_of(read) < at), "{}", step.name);
        }
    }

    #[test]
    fn a_step_waits_for_the_one_that_stopped_and_the_others_are_made() {
        with_facts(CLUB, NO_FACTS, |run| {
            let building = Building::make(run, with_patches(Vec::new()), &mut ());
            let of_members = Stop::Outside(("symbol-linker", 11060));
            assert_eq!(missed_by(&building, of_members), [("buildBindingIndex", None)]);
            let of_directory = missed_by(&building, Stop::Outside(("import-directories", 96)));
            let through_another = [("buildInjectionMap", Some("buildImportDirectoryResolver")), ("typeOwnNestedMembers", Some("buildImportDirectoryResolver"))];
            assert_eq!(of_directory[0], ("buildImportDirectoryResolver", None));
            assert!(through_another.iter().all(|step| of_directory.contains(step)), "{of_directory:?}");
            assert_eq!((building.tables.class_at.own.len(), building.tables.symbols.made.len()), (1, 1));
        });
    }

    #[test]
    fn nothing_is_made_after_patches_that_nobody_gives_or_puts_in() {
        with_facts(CLUB, NO_FACTS, |run| {
            let kit = Patch::Class { file: run.files()[0].file_path, class: 0, name: run.texts.keep("Kit"), namespace: run.texts.keep("league") };
            let given = [(CutAnswers::default(), ("symbol-linker", 324)), (with_patches(vec![kit]), ("analysis-patches", 30))];
            for (cut, place) in given {
                let building = Building::make(run, cut, &mut ());
                let missed = missed_by(&building, Stop::Outside(place));
                let after = STEPS.iter().skip(place_of(PATCHES) + 1).filter(|name| !["libraryTypeNamesOf", "LineTwins", "valueFlowInvokeSites"].contains(name));
                assert_eq!(missed[0], (PATCHES, None));
                assert!(missed[1..].iter().map(|(step, _)| step).eq(after), "{missed:?}");
                assert!(missed[1..].iter().all(|(_, waits_for)| *waits_for == Some(PATCHES)));
            }
        });
    }

    #[test]
    fn a_table_that_no_file_asks_for_is_made_and_empty() {
        with_facts(CLUB, NO_FACTS, |run| {
            let mut building = Building::make(run, CutAnswers::default(), &mut ());
            assert!(["outsidePackageImports", "libraryTypeNamesOf", "LineTwins"].iter().all(|name| building.step(name) == Ok(())));
            assert!(building.tables.outside_packages.is_none() && building.tables.library_types.is_none() && building.tables.line_twins.is_none());
        });
    }

    #[test]
    fn who_listens_is_told_each_step_and_how_it_ended() {
        #[derive(Default)]
        struct Heard(Vec<(&'static str, Option<bool>)>);
        impl Listen for Heard {
            fn begins(&mut self, step: &'static str) {
                self.0.push((step, None));
            }
            fn ended(&mut self, step: &'static str, of: &Res<()>) {
                self.0.push((step, Some(of.is_ok())));
            }
        }
        with_facts(CLUB, NO_FACTS, |run| {
            let mut heard = Heard::default();
            Building::make(run, with_patches(Vec::new()), &mut heard);
            assert_eq!(heard.0[..2], [("buildImportDirectoryResolver", None), ("buildImportDirectoryResolver", Some(false))]);
            assert_eq!(heard.0[heard.0.len() - 2..], [("familyHoldsMaps", None), ("familyHoldsMaps", Some(true))]);
            assert_eq!(heard.0.len(), 2 * STEPS.len());
        });
    }

    #[test]
    fn a_table_that_is_given_is_read_by_the_steps_after_it() {
        with_facts(CLUB, NO_FACTS, |run| {
            let mut building = Building::new(run);
            building.cut = with_patches(Vec::new());
            assert_eq!(building.step(PATCHES), Ok(()));
            building.given("buildSymbolIndex");
            assert_eq!([building.step("sharedCatalogInputs"), building.step("filesByClassName")], [Ok(()), Ok(())]);
            assert_eq!(building.tables.class_files.of(run.texts.keep("Club")).len(), 1);
        });
    }

    #[test]
    #[should_panic(expected = "buildSymbolIndex comes before sharedCatalogInputs")]
    fn a_step_does_not_run_before_what_it_reads() {
        with_facts(CLUB, NO_FACTS, |run| {
            let mut building = Building::new(run);
            building.cut = with_patches(Vec::new());
            building.step(PATCHES).expect("no patch is given");
            let _ = building.step("sharedCatalogInputs");
        });
    }
}
