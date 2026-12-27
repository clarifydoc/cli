//! Files and definitions by a part of a name. Each table is made from `shared_catalog_inputs`.

use super::append;
use crate::tables::{is_shared, shared_catalog_inputs, type_decls, FilesByText, NamedIn};
use crate::{Cx, Res};
use link_api::{NumberTable, Text};
use link_shared::{dir_of, is_builtin_type};
use model::{FileId, FunctionInfo};

/// The functions that extend a type, by file and symbol: those with a receiver among their parameters, and the methods that
/// a block adds to a type of a library. A method has both spellings of the index, its name with the class and alone.
// port: src/core/symbol-linker.ts#buildExtensionMethods@57b29a614c88
pub(crate) fn extension_methods(cx: Cx) -> Res<NumberTable<(FileId, Text), ()>> {
    let (run, model) = (cx.run, cx.run.model());
    let has_receiver = |function: &&FunctionInfo| function.params.of(model).iter().any(|param| param.is_receiver(model) == Some(true));
    let mut found = NumberTable::default();
    for file in run.files() {
        for function in file.functions.of(model).iter().filter(has_receiver) {
            found.set((file.file_path, function.name.into()), ());
        }
        for class in file.classes.of(model) {
            let name = run.texts.get(run.class_name(class));
            let of_library = class.adds_methods(model).is_some() && is_builtin_type(name, file.language, run);
            for method in class.methods.of(model).iter().filter(|method| of_library || has_receiver(method)) {
                let whole = run.texts.keep(&format!("{name}.{}", run.text(method.name)));
                found.set((file.file_path, whole), ());
                found.set((file.file_path, method.name.into()), ());
            }
        }
    }
    Ok(found)
}

/// The files of a name with its class. The names of a language without case are in lower case, and a file is listed once for
/// each spelling it has.
// port: src/core/symbol-linker.ts#buildQualifiedDefs@1fc83ac272f0
// port: src/core/symbol-linker.ts#nameKey@64a181022244
pub(crate) fn qualified_defs(cx: Cx) -> Res<FilesByText> {
    let run = cx.run;
    let mut found = FilesByText::default();
    for (file, name) in shared_catalog_inputs(run, &cx.tables.symbols).1 {
        let written = run.texts.get(name);
        if written.find('.').is_some_and(|dot| dot > 0 && !written[dot + 1..].contains('.')) {
            let key = if cx.case_insensitive(run.language_of(file)) { run.texts.keep(&written.to_lowercase()) } else { name };
            append(&mut found, key, file);
        }
    }
    Ok(found)
}

/// The files by the last name of their folder; none for a file at the root.
// port: src/core/symbol-linker.ts#buildDirTailIndex@ddeaabb9eda6
pub(crate) fn dir_tails(cx: Cx) -> Res<FilesByText> {
    let run = cx.run;
    let mut found = FilesByText::default();
    for file in run.files().iter().filter(|file| is_shared(run, file)).map(|file| file.file_path) {
        if run.path(file).contains('/') {
            let folder = dir_of(run.path(file));
            append(&mut found, run.texts.keep(folder.rsplit('/').next().unwrap_or(folder)), file);
        }
    }
    Ok(found)
}

/// The files that define a name outside every class. The first of them is the one that a class name means.
// port: src/core/symbol-linker.ts#buildClassNameIndex@c55c76ddb7e9
pub(crate) fn class_names(cx: Cx) -> Res<FilesByText> {
    let run = cx.run;
    let mut found = FilesByText::default();
    for (file, name) in shared_catalog_inputs(run, &cx.tables.symbols).1 {
        if !run.texts.get(name).contains('.') {
            append(&mut found, name, file);
        }
    }
    Ok(found)
}

/// The definitions by each ending of a path of namespaces (`League::Club::Kit` under `Club::Kit` and `Kit`).
// port: src/core/symbol-linker.ts#buildNamespaceSuffixIndex@e14b1150fe96
pub(crate) fn namespace_suffixes(cx: Cx) -> Res<NumberTable<Text, Vec<NamedIn>>> {
    let run = cx.run;
    let mut found = NumberTable::default();
    for (file, name) in shared_catalog_inputs(run, &cx.tables.symbols).1 {
        let mut ending = run.texts.get(name);
        if ending.contains("::") && !ending.contains('.') {
            while let Some((_, inner)) = ending.split_once("::") {
                ending = inner;
                append(&mut found, run.texts.keep(ending), NamedIn { file, name });
            }
        }
    }
    Ok(found)
}

/// The classes whose name is a path of classes, by each ending of it and by all of it (`Club.Kit` and `Kit`).
// port: src/core/symbol-linker.ts#buildDottedClassSuffixIndex@5c672a71431c
pub(crate) fn dotted_class_suffixes(cx: Cx) -> Res<NumberTable<Text, Vec<NamedIn>>> {
    let run = cx.run;
    let mut found = NumberTable::default();
    for file in type_decls(run) {
        for name in file.classes.of(run.model()).iter().map(|class| run.class_name(class)) {
            let named = NamedIn { file: file.file_path, name };
            let mut ending = run.texts.get(name);
            if ending.contains('.') {
                append(&mut found, name, named);
                while let Some((_, inner)) = ending.split_once('.') {
                    ending = inner;
                    append(&mut found, run.texts.keep(ending), named);
                }
            }
        }
    }
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, fields, function, list, with_hooks, with_run, Given, NO_FACTS};
    use crate::{table_lines, Building};
    use link_api::Hooks;

    /// The lines of a table, one behind the other.
    fn lines(cx: Cx, table: &str) -> String {
        table_lines(cx, table).unwrap().trim_end().replace('\n', " ")
    }

    fn told(files: &[(&str, &str)], stated: &str, table: &str, wanted: &str) {
        with_run(Given { files, stated, ..Given::default() }, |cx| assert_eq!(lines(cx, table), wanted));
    }

    fn functions(names: &[&str]) -> String {
        list("functions", &names.iter().map(|name| function(name, [1, 2], "")).collect::<Vec<_>>())
    }

    fn classes(names: &[&str]) -> String {
        list("classes", &names.iter().map(|name| class(name, [1, 2], &[], "")).collect::<Vec<_>>())
    }

    #[test]
    fn what_has_a_receiver_extends_a_type() {
        let on = |receiver: bool| format!(r#""params":[{{"name":"club"}},{{"name":"by","isReceiver":{receiver}}}]"#);
        let club = class("Club", [5, 9], &[function("train", [6, 7], &on(true)), function("play", [8, 9], &on(false))], "");
        let file = fields(&[&list("functions", &[function("mow", [1, 2], &on(true)), function("kick", [3, 4], "")]), &list("classes", &[club])]);
        told(&[("club.go", &file)], "", "extensionMethods", r#""club.go\u0000mow" "club.go\u0000Club.train" "club.go\u0000train""#);
    }

    #[test]
    fn a_block_adds_its_methods_to_a_type_of_a_library() {
        let adds = |name| class(name, [1, 9], &[function("shuffle", [2, 3], "")], r#""addsMethods":true"#);
        let file = |name: &str, language: &str, class: &str| format!(r#"{{"filePath":"{name}","language":"{language}",{}}}"#, list("classes", &[class]));
        let files = [
            file("deck.m", "objc", &adds("NSArray")),
            file("kit.m", "objc", &adds("Kit")),
            file("own.m", "objc", &class("NSArray", [1, 9], &[function("draw", [2, 3], "")], "")),
            file("deck.go", "go", &adds("NSArray")),
        ];
        let facts = [NO_FACTS[0], r#"{"objc":{"builtinTypes":["NSArray"]},"go":{}}"#];
        with_hooks(&format!("[{}]", files.join(",")), ["", "[]"], facts, &Hooks::NONE, |run| {
            let building = Building::make(run, &mut ());
            assert_eq!(lines(building.cx(), "extensionMethods"), r#""deck.m\u0000NSArray.shuffle" "deck.m\u0000shuffle""#);
        });
    }

    #[test]
    fn a_name_with_one_class_before_it_is_listed_by_its_file() {
        let names = functions(&["Club.run", "Club.Kit.wash", "run", ".run", "Club."]);
        let files = [("a.go", names.as_str()), ("b.go", &functions(&["Club.run"])), ("own.go", &fields(&[&names, r#""localDefinitions":true"#]))];
        told(&files, "", "qualifiedDefs", r#"["Club.run",["a.go","b.go"]] ["Club.",["a.go"]]"#);
    }

    #[test]
    fn a_language_without_case_has_its_names_in_lower_case() {
        let names = functions(&["Club.Run", "club.run", "CLUB.kick"]);
        told(&[("a.php", &names)], r#""caseInsensitiveNames":true"#, "qualifiedDefs", r#"["club.run",["a.php","a.php"]] ["club.kick",["a.php"]]"#);
    }

    #[test]
    fn a_file_is_known_by_the_last_name_of_its_folder() {
        let files = [
            ("club.go", ""),
            ("kit/away.go", ""),
            ("club/kit/home.go", ""),
            ("club/bus.go", ""),
            ("/car.go", ""),
            ("kit/own.go", r#""localDefinitions":true"#),
        ];
        told(&files, "", "dirTailIndex", r#"["kit",["kit/away.go","club/kit/home.go"]] ["club",["club/bus.go"]] ["",["/car.go"]]"#);
    }

    #[test]
    fn a_name_without_a_class_is_listed_by_its_files() {
        let own = fields(&[&functions(&["mow"]), r#""localDefinitions":true"#]);
        let files = [("a.go", functions(&["mow", "Club.run", "League::Club"])), ("own.go", own), ("b.go", functions(&["kick", "mow"]))];
        told(
            &files.each_ref().map(|(path, holds)| (*path, holds.as_str())),
            "",
            "classNameIndex",
            r#"["mow",["a.go","b.go"]] ["League::Club",["a.go"]] ["kick",["b.go"]]"#,
        );
    }

    #[test]
    fn a_name_is_found_by_each_ending_of_its_namespaces() {
        let files = [("a.cc", functions(&["League::Club::Kit", "Kit", "League::Club.run"])), ("b.cc", functions(&["Cup::Kit", "Cup::"]))];
        let club = r#"["Club::Kit",[{"file":"a.cc","name":"League::Club::Kit"}]]"#;
        let kit = r#"["Kit",[{"file":"a.cc","name":"League::Club::Kit"},{"file":"b.cc","name":"Cup::Kit"}]]"#;
        let empty = r#"["",[{"file":"b.cc","name":"Cup::"}]]"#;
        told(&files.each_ref().map(|(path, holds)| (*path, holds.as_str())), "", "namespaceSuffixIndex", &[club, kit, empty].join(" "));
    }

    #[test]
    fn a_nested_class_is_found_by_each_ending_and_by_its_whole_name() {
        let files = [
            ("a.cs", classes(&["Club.Kit.Sock", "Club"])),
            ("b.cs", classes(&["Garage.Sock"])),
            ("own.cs", fields(&[&classes(&["Cup.Sock"]), r#""localDefinitions":true"#])),
        ];
        let sock = r#"{"file":"a.cs","name":"Club.Kit.Sock"}"#;
        let garage = r#"{"file":"b.cs","name":"Garage.Sock"}"#;
        let rows = [("Club.Kit.Sock", sock), ("Kit.Sock", sock), ("Sock", &format!("{sock},{garage}")), ("Garage.Sock", garage)];
        let rows = rows.map(|(ending, named)| format!(r#"["{ending}",[{named}]]"#)).join(" ");
        told(&files.each_ref().map(|(path, holds)| (*path, holds.as_str())), "", "dottedClassSuffixIndex", &rows);
    }
}
