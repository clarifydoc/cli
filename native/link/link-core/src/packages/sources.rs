//! The file that the path of an import means, by the endings that a script leaves out.

use crate::{Cx, Res};
use link_api::ImportedFile;
use link_shared::{dir_of, extension_family, is_standard_import, language_of_ending, normalize_join, relative_module_path};
use model::FileId;

/// What a path without an ending may stand for, in this order.
const OF_PROJECT_PATH: &[&str] = &[".ts", ".tsx", ".js", ".jsx", ".mjs", ".vue", ".svelte", "/index.ts", "/index.tsx", "/index.js", "/index.vue"];

/// The same for a path from the importing file.
const OF_RELATIVE_PATH: &[&str] = &[
    "",
    ".ts",
    ".tsx",
    ".mts",
    ".cts",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".d.ts",
    ".vue",
    "/index.ts",
    "/index.tsx",
    "/index.js",
    "/index.jsx",
    "/index.vue",
    ".py",
    "/__init__.py",
];

/// By the ending of a file that TypeScript writes, those that its source may have (`./client.gen.js` is `client.gen.ts`).
const SOURCES_OF_WRITTEN: &[(&str, &[&str])] =
    &[(".js", &[".ts", ".tsx"]), (".mjs", &[".mts", ".tsx"]), (".cjs", &[".cts", ".tsx"]), (".jsx", &[".tsx"]), (".mjsx", &[".tsx"]), (".cjsx", &[".tsx"])];

impl Cx<'_, '_> {
    /// The file that the path of an import means. `None` for a package and where no analyzed file fits. `name` is what the
    /// import binds, where it is known: the last part of the path may be a file of that name.
    // port: src/core/import-index.ts#resolveImportSource@013d5c241a23
    pub(crate) fn resolve_import_source(self, file: FileId, source: &str, name: Option<&str>) -> Res<Option<FileId>> {
        if source.is_empty() {
            return Ok(None);
        }
        let run = self.run;
        let with = |path: &str, endings: &[&str]| endings.iter().find_map(|ending| run.file(&[path, ending].concat()));
        let relative = source.starts_with(['.', '/']);
        if !relative && is_standard_import(file, source, &|path| run.file(path).is_some(), run)? {
            return Ok(None);
        }
        // A file whose name begins with a dot (`.bashrc`) is not a module of the folder.
        if relative && !source.starts_with("./") && !source.starts_with("..") {
            if let Some(found) = run.file(source) {
                return Ok(Some(found));
            }
        }
        match self.import_by_files(file, source, name)? {
            ImportedFile::Unknown => {}
            ImportedFile::At(found) => return Ok(Some(found)),
            ImportedFile::Outside | ImportedFile::NotAnalyzed => return Ok(None),
        }
        if !relative {
            // An alias of a `tsconfig` stands here as a path of the project, and a package (`lodash/fp`) as one where no file is.
            return Ok(source.contains('/').then(|| run.file(source).or_else(|| with(source, OF_PROJECT_PATH))).flatten());
        }
        let path = run.path(file);
        let joined = normalize_join(dir_of(path), &relative_module_path(source).replace('\\', "/"));
        if let Some(found) = with(&joined, OF_RELATIVE_PATH) {
            return Ok(Some(found));
        }
        let written = SOURCES_OF_WRITTEN.iter().find_map(|(ending, sources)| Some((joined.strip_suffix(ending)?, *sources)));
        if let Some(found) = written.and_then(|(stem, sources)| with(stem, sources)) {
            return Ok(Some(found));
        }
        // Another ending of the importing file's family: `require './routes/orders'` in CoffeeScript is `orders.coffee`. A
        // family may write the name of a part with a sign before it (`_buttons.scss`).
        let partial = language_of_ending(path, run).and_then(|language| run.facts_for(language)?.partial_prefix).map(|prefix| run.text(prefix));
        let families = run.shared_facts().extensions_of_family.rows(run.model());
        let family = extension_family(path, run).and_then(|own| families.iter().find(|row| run.text(row.key) == own));
        let (dir, last) = joined.split_at(joined.rfind('/').map_or(0, |slash| slash + 1));
        for ending in family.map_or(&[][..], |row| row.value.of(run.model())) {
            let ending = run.text(*ending);
            let plain = [[&joined, ending].concat(), [&joined, "/index", ending].concat()];
            let parts = partial
                .filter(|prefix| !prefix.is_empty())
                .map(|prefix| [[dir, prefix, last, ending].concat(), [&joined, "/", prefix, "index", ending].concat()]);
            if let Some(found) = plain.iter().chain(parts.iter().flatten()).find_map(|path| run.file(path)) {
                return Ok(Some(found));
            }
        }
        Ok(None)
    }

    /// What the language of the importing file, by the file's ending, says from the paths of all files.
    // port: src/extractors/registry.ts#resolveImportByFiles@06531abd1f8a
    fn import_by_files(self, file: FileId, source: &str, name: Option<&str>) -> Res<ImportedFile> {
        let Some(language) = language_of_ending(self.run.path(file), self.run) else { return Ok(ImportedFile::Unknown) };
        let rule = self.run.ask(language).resolve_import_by_files()?;
        Ok(rule.map_or(ImportedFile::Unknown, |rule| rule(file, source, name, self.run.imports())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_shared, Given};
    use link_api::Hooks;

    /// `fmt` is of the standard library, and the rule by the paths of all files knows three sources.
    static HOOKS: Hooks = Hooks {
        standard_import: Some(|_, source, _| source == "fmt"),
        resolve_import_by_files: Some(|_, source, name, cx| match source {
            "ruled" => cx.file(name.unwrap_or("club.ts")).map_or(ImportedFile::Unknown, ImportedFile::At),
            "league/outside" => ImportedFile::Outside,
            "./made" => ImportedFile::NotAnalyzed,
            _ => ImportedFile::Unknown,
        }),
        ..Hooks::NONE
    };

    const SHARED: &str = r#""languageOfExtension":{".coffee":"typescript",".scss":"typescript",".ts":"typescript"},
        "familyOfExtension":{"coffee":"script","scss":"style","ts":"script"},"extensionsOfFamily":{"script":[".ts",".coffee"],"style":[".scss"]}"#;
    const STATED: &str = r#""has":{"standardImport":true,"resolveImportByFiles":true},"partialPrefix":"_""#;

    /// What each source means in the file, empty for nothing.
    fn found<const N: usize>(stated: &str, files: &[&str], from: &str, sources: [&str; N]) -> [String; N] {
        let files: Vec<(&str, &str)> = files.iter().map(|path| (*path, "")).collect();
        let given = Given { language: "typescript", hooks: &HOOKS, stated, files: &files, ..Given::default() };
        with_shared(
            SHARED,
            given,
            |_, _| (),
            |cx| {
                let of = |source: &str| cx.resolve_import_source(cx.file_of(from), source, None).unwrap();
                sources.map(|source| of(source).map_or(String::new(), |file| cx.run.path(file).to_string()))
            },
        )
    }

    #[test]
    fn a_path_from_the_file_stands_for_a_file_or_a_folder() {
        let files = ["src/a.ts", "src/club.ts", "src/club/index.ts", "src/kit/index.js", "cup.d.ts", "src/pad.py", "src/box/__init__.py", "src/exact.txt"];
        let sources = ["./club", "./club.ts", "./kit", "../cup", "./pad", "./box", "./exact.txt", "./none", ".club", "", "..", "./club?raw"];
        let expected = [
            "src/club.ts",
            "src/club.ts",
            "src/kit/index.js",
            "cup.d.ts",
            "src/pad.py",
            "src/box/__init__.py",
            "src/exact.txt",
            "",
            "src/club.ts",
            "",
            "",
            "src/club.ts",
        ];
        assert_eq!(found("", &files, "src/a.ts", sources), expected);
        assert_eq!(found("", &files, "src/a.ts", [r"./sub\..\club"]), ["src/club.ts"]);
    }

    #[test]
    fn a_path_from_the_root_is_an_alias_that_the_build_has_read() {
        let files = ["a.ts", "src/club.ts", "src/kit/index.vue", "club.ts", ".profile", "src/cup.mts"];
        let sources = ["src/club", "src/club.ts", "src/kit", "club", "club.ts", "src/cup", "src/none", ".profile", "./.profile"];
        let expected = ["src/club.ts", "src/club.ts", "src/kit/index.vue", "", "", "", "", ".profile", ".profile"];
        assert_eq!(found("", &files, "a.ts", sources), expected, "a lone name is a package");
    }

    #[test]
    fn the_ending_of_a_written_file_stands_for_that_of_its_source() {
        let files = ["a.ts", "club.gen.ts", "kit.tsx", "one.mts", "two.cts", "pad.jsx", "box.tsx", "real.js", "real.ts"];
        let sources = ["./club.gen.js", "./kit.js", "./one.mjs", "./two.cjs", "./box.jsx", "./box.mjsx", "./box.cjsx", "./real.js", "./one.js", "./pad.js"];
        let expected = ["club.gen.ts", "kit.tsx", "one.mts", "two.cts", "box.tsx", "box.tsx", "box.tsx", "real.js", "", ""];
        assert_eq!(found("", &files, "a.ts", sources), expected);
    }

    #[test]
    fn a_file_of_the_family_is_found_by_its_ending() {
        let files =
            ["routes/a.coffee", "routes/orders.coffee", "routes/club/index.coffee", "css/a.scss", "css/_buttons.scss", "css/kit/_index.scss", "css/pad.scss"];
        assert_eq!(found(STATED, &files, "routes/a.coffee", ["./orders", "./club", "../css/pad"]), ["routes/orders.coffee", "routes/club/index.coffee", ""]);
        assert_eq!(found(STATED, &files, "css/a.scss", ["./buttons", "./kit", "./pad"]), ["css/_buttons.scss", "css/kit/_index.scss", "css/pad.scss"]);
        assert_eq!(found("", &files, "css/a.scss", ["./buttons", "./kit"]), ["", ""], "a family without such a sign");
    }

    #[test]
    fn the_language_goes_before_the_general_rules() {
        let files = ["a.ts", "club.ts", "fmt.ts", "league/outside.ts", "made.ts", "kit.none"];
        assert_eq!(found(STATED, &files, "a.ts", ["ruled", "fmt", "league/outside", "./made"]), ["club.ts", "", "", ""]);
        assert_eq!(found("", &files, "a.ts", ["ruled", "league/outside", "./made"]), ["", "league/outside.ts", "made.ts"]);
        assert_eq!(found(STATED, &files, "kit.none", ["ruled", "./made"]), ["", "made.ts"], "no language has the ending of the file");
        let given = Given { language: "typescript", hooks: &HOOKS, stated: STATED, files: &[("a.ts", ""), ("kit.ts", "")], ..Given::default() };
        with_shared(
            SHARED,
            given,
            |_, _| (),
            |cx| {
                assert_eq!(cx.resolve_import_source(cx.file_of("a.ts"), "ruled", Some("kit.ts")), Ok(Some(cx.file_of("kit.ts"))), "what the import binds");
            },
        );
    }
}
