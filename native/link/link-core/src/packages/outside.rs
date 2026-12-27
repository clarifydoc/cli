//! The packages that the manifests declare (`src/core/outside-packages.ts`).

use crate::name_set::NameSet;
use crate::{Cx, Res};
use link_api::{Cached, NumberMap, Run, Text};
use link_shared::names_package_of;
use model::{trim, Language, PackageEcosystem, PackageKey};
use std::borrow::Cow;

/// `keyOfPackage`: how the names of the packages compare.
#[derive(Default)]
pub struct PackageKeys(NumberMap<(PackageEcosystem, Text), Text>);

/// Of two rows for one name the last holds.
// port: src/core/outside-packages.ts#packageKeysIn@dfdc1b05cfc6
pub(crate) fn keys(cx: Cx) -> Res<PackageKeys> {
    let mut keys = PackageKeys::default();
    for PackageKey { ecosystem, name, key } in cx.run.facts().package_keys {
        keys.0.insert((*ecosystem, (*name).into()), (*key).into());
    }
    Ok(keys)
}

impl PackageKeys {
    /// The key of a package. A name without one ends the question: the TypeScript throws there.
    pub fn of(&self, cx: Cx, ecosystem: PackageEcosystem, name: &str) -> Res<Text> {
        match cx.run.texts.find(name).and_then(|name| self.0.get(&(ecosystem, name))) {
            Some(key) => Ok(*key),
            None => outside!("outside-packages", 31),
        }
    }
}

/// `thirdPartyImport`: what `outsidePackageImports` gives.
pub struct OutsidePackages {
    /// What the packages of the repository are called.
    own: NameSet,
    /// The keys of the declared packages, by the registry.
    declared: Vec<(PackageEcosystem, NameSet)>,
}

#[cfg(test)]
impl PackageKeys {
    /// Each name with its key.
    pub(super) fn of_rows(run: &Run, rows: &[(PackageEcosystem, &str, &str)]) -> Self {
        let mut keys = PackageKeys::default();
        for (ecosystem, name, key) in rows {
            keys.0.insert((*ecosystem, run.texts.keep(name)), run.texts.keep(key));
        }
        keys
    }
}

#[cfg(test)]
impl OutsidePackages {
    /// Packages of one registry by their keys, and none of the repository.
    pub(super) fn of_keys(run: &Run, ecosystem: PackageEcosystem, keys: &[&str]) -> Self {
        let keys = keys.iter().map(|key| run.texts.keep(key)).collect();
        OutsidePackages { own: std::iter::empty().collect(), declared: vec![(ecosystem, keys)] }
    }
}

/// What the packages were asked, by the language of who asks and the source.
#[derive(Default)]
pub(super) struct Asked(Cached<(Language, Text), bool>);

/// Asked only where the run has read the manifests. A registry whose packages no import names (Maven, NuGet) has no part in
/// it.
// port: src/core/outside-packages.ts#outsidePackageImports@aa3bba1b2fb7
// port: src/core/outside-packages.ts#declaredPackageImports@efe943214852
pub(crate) fn outside_packages(cx: Cx) -> Res<OutsidePackages> {
    let model = cx.run.model();
    let names = cx.run.facts().package_names.expect("the step is asked only of a run that has read the manifests");
    let mut declared: Vec<(PackageEcosystem, Vec<Text>)> = Vec::new();
    for package in names.declared.of(model) {
        if !cx.run.shared_facts().ecosystems_with_import_key.has(model, package.ecosystem) {
            continue;
        }
        let key = cx.tables.package_keys.of(cx, package.ecosystem, cx.run.text(package.name))?;
        match declared.iter_mut().find(|(ecosystem, _)| *ecosystem == package.ecosystem) {
            Some((_, keys)) => keys.push(key),
            None => declared.push((package.ecosystem, vec![key])),
        }
    }
    Ok(OutsidePackages {
        own: names.workspace_names.of(model).iter().map(|name| Text::from(*name)).collect(),
        declared: declared.into_iter().map(|(ecosystem, keys)| (ecosystem, keys.into_iter().collect())).collect(),
    })
}

impl OutsidePackages {
    /// Whether an import, or a path the code writes, names a package that a manifest declares and none of the repository.
    pub fn names(&self, cx: Cx, source: &str, language: Language) -> Res<bool> {
        if self.declared.is_empty() {
            return Ok(false);
        }
        cx.caches.packages.outside.0.get_or_try((language, cx.run.texts.keep(source)), || {
            let own = |name: &str| cx.run.texts.find(name).is_some_and(|name| self.own.contains(name));
            Ok(!names_package_of(own, source) && self.declares(cx.run, source, language)?)
        })
    }

    fn declares(&self, run: &Run, source: &str, language: Language) -> Res<bool> {
        for ecosystem in ecosystems_of(run, language) {
            let Some((_, keys)) = self.declared.iter().find(|(declared, _)| declared == ecosystem) else { continue };
            if imported_key(run, language, *ecosystem, trim(source))?.is_some_and(|key| is_below_one_of(run, *ecosystem, &key, keys)) {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

/// The registries whose packages the language imports.
pub(super) fn ecosystems_of<'m>(run: &Run<'m>, language: Language) -> &'m [PackageEcosystem] {
    run.facts_for(language).and_then(|facts| facts.package_ecosystems).unwrap_or_default().of(run.model())
}

/// The key of the package that an import names.
pub(super) fn imported_key<'s>(run: &Run, language: Language, ecosystem: PackageEcosystem, source: &'s str) -> Res<Option<Cow<'s, str>>> {
    Ok(run.import_key(language, ecosystem)?.and_then(|rule| rule(source)).filter(|key| !key.is_empty()))
}

/// Whether the key of an import is one of the packages, or lies below one.
pub(super) fn is_below_one_of(run: &Run, ecosystem: PackageEcosystem, key: &str, packages: &NameSet) -> bool {
    let has = |name: &str| run.texts.find(name).is_some_and(|name| packages.contains(name));
    let separator = run.shared_facts().package_separators.get(run.model(), ecosystem).map(|separator| run.text(*separator));
    let above = |separator: &str| key.char_indices().any(|(at, _)| key[at..].starts_with(separator) && has(&key[..at]));
    has(key) || separator.is_some_and(above)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tables::Building;
    use link_api::{Hooks, NotAnswered, PackageRules, Plugin, RunFacts};
    use model::{Id, List, Model, PackageNames};

    static WITH_KEYS: Hooks = Hooks {
        packages: &[
            PackageRules { ecosystem: PackageEcosystem::Npm, import_key: |source| Some(source.strip_prefix("npm:").unwrap_or(source).to_lowercase().into()) },
            PackageRules { ecosystem: PackageEcosystem::Cargo, import_key: |source| source.split("::").next().map(Into::into) },
        ],
        ..Hooks::NONE
    };

    const SHARED: &str = r#""ecosystemsWithImportKey":["cargo","npm"],"packageSeparators":{"cargo":"::","npm":"/"}"#;
    const NAMES: &str = r#"{"declared":[
        {"name":"League","ecosystem":"npm"},{"name":"@cup/kit","ecosystem":"npm"},{"name":"com.example:club","ecosystem":"maven"},{"name":"Own","ecosystem":"npm"}
    ],"workspaceNames":["own"]}"#;
    const KEYS: &str = r#"[
        {"ecosystem":"npm","name":"League","key":"late"},{"ecosystem":"npm","name":"League","key":"league"},{"ecosystem":"cargo","name":"League","key":"crate"},
        {"ecosystem":"npm","name":"@cup/kit","key":"@cup/kit"},{"ecosystem":"npm","name":"Own","key":"own"}
    ]"#;

    /// Asks a run that has read these manifests, before any step.
    fn with_manifests(names: &str, keys: &str, hooks: &'static Hooks, ask: impl FnOnce(Building)) {
        let mut model = Model::default();
        let mut table = link_api::shared_plugin_facts(&mut model, SHARED);
        let stated = r#"{"typescript":{"has":{},"packageEcosystems":["maven","npm"]},"rust":{"has":{},"packageEcosystems":["cargo"]},"go":{"has":{}}}"#;
        table.manifests = model::read(&mut model, stated).unwrap();
        table.loaded = model::read(&mut model, "{}").unwrap();
        let names: Id<PackageNames> = model::read(&mut model, names).unwrap();
        let keys: List<PackageKey> = model::read(&mut model, keys).unwrap();
        let plugins: Vec<Plugin> = Language::ALL.iter().map(|language| Plugin { language: *language, hooks }).collect();
        let facts = RunFacts { package_names: Some(names.of(&model)), package_keys: keys.of(&model), ..RunFacts::over(&model, &[], &table) };
        ask(Building::new(&Run::new(facts, &plugins)));
    }

    #[test]
    fn the_last_row_of_a_name_holds_and_a_name_without_one_ends_the_question() {
        with_manifests(NAMES, KEYS, &WITH_KEYS, |building| {
            let (cx, keys) = (building.cx(), keys(building.cx()).unwrap());
            let of = |ecosystem, name: &str| keys.of(cx, ecosystem, name).map(|key| cx.run.texts.get(key));
            assert_eq!([of(PackageEcosystem::Npm, "League"), of(PackageEcosystem::Cargo, "League")], [Ok("league"), Ok("crate")]);
            let missing = [of(PackageEcosystem::Maven, "League"), of(PackageEcosystem::Npm, "league"), of(PackageEcosystem::Npm, "never written")];
            assert_eq!(missing, [const { Err(crate::Stop::Outside(("outside-packages", 31))) }; 3]);
        });
    }

    #[test]
    fn an_import_is_outside_where_a_manifest_declares_its_package_and_the_repository_does_not() {
        with_manifests(NAMES, KEYS, &WITH_KEYS, |mut building| {
            building.step("packageKeysIn").unwrap();
            building.step("outsidePackageImports").unwrap();
            let cx = building.cx();
            let names = |language, source: &str| cx.tables.outside_packages.as_ref().unwrap().names(cx, source, language).unwrap();
            let typescript = |source: &str| names(Language::Typescript, source);
            assert_eq!(["League", "league/table", " npm:league ", "@cup/kit/size", "@cup/kit"].map(typescript), [true, true, true, true, true]);
            assert_eq!(["leagues", "@cup", "@cup/kits", "none", "", "npm:"].map(typescript), [false; 6]);
            assert_eq!(["own", "own/table", "npm:own"].map(typescript), [false, false, true], "a package of the repository goes by what the import writes");
            assert!(!typescript("com.example:club"), "no import names a package of that registry");
            assert_eq!([Language::Rust, Language::Go].map(|language| names(language, "league")), [false; 2], "another registry, and none");
        });
    }

    #[test]
    fn nothing_is_outside_where_the_manifests_declare_nothing_that_an_import_names() {
        let maven = r#"{"declared":[{"name":"club","ecosystem":"maven"}],"workspaceNames":[]}"#;
        with_manifests(maven, "[]", &Hooks::NONE, |mut building| {
            building.step("packageKeysIn").unwrap();
            building.step("outsidePackageImports").unwrap();
            let cx = building.cx();
            assert_eq!(cx.tables.outside_packages.as_ref().unwrap().names(cx, "club", Language::Typescript), Ok(false));
            assert!(cx.run.not_answered().is_empty(), "no import is read for its key");
        });
    }

    #[test]
    fn a_registry_whose_rule_is_not_here_ends_the_question() {
        with_manifests(NAMES, KEYS, &Hooks::NONE, |mut building| {
            building.step("packageKeysIn").unwrap();
            building.step("outsidePackageImports").unwrap();
            let cx = building.cx();
            let asked = cx.tables.outside_packages.as_ref().unwrap().names(cx, "league", Language::Typescript);
            assert_eq!(asked, Err(NotAnswered { hook: "packages.import_key", language: Language::Typescript }.into()));
        });
        with_manifests(NAMES, "[]", &WITH_KEYS, |mut building| {
            building.step("packageKeysIn").unwrap();
            assert_eq!(building.step("outsidePackageImports"), Err(crate::Stop::Outside(("outside-packages", 31))));
        });
    }

    #[test]
    fn a_key_is_below_a_package_behind_the_separator_of_the_registry() {
        with_manifests(NAMES, KEYS, &WITH_KEYS, |building| {
            let run = building.cx().run;
            let packages: NameSet = ["league", "cup/kit"].map(|name| run.texts.keep(name)).into_iter().collect();
            let below = |ecosystem, key: &str| is_below_one_of(run, ecosystem, key, &packages);
            assert_eq!(
                ["league", "league/a/b", "cup/kit/size", "cup", "league::a"].map(|key| below(PackageEcosystem::Npm, key)),
                [true, true, true, false, false]
            );
            assert_eq!(["league::a", "league/a"].map(|key| below(PackageEcosystem::Cargo, key)), [true, false]);
            assert_eq!(["league", "league/a"].map(|key| below(PackageEcosystem::Maven, key)), [true, false], "a registry without one");
        });
    }
}
