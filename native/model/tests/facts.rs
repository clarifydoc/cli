//! The generated types on the facts of small files: what a field is read as and how it is asked for.

use model::*;

/// Only what the tests ask about is there: the rest is empty.
const CLUB: &str = r#"{
  "filePath": "src/club.ts",
  "language": "typescript",
  "functions": [
    {
      "name": "transfer", "params": [{ "name": "player", "type": "Player" }], "returnType": null, "isAsync": true, "isExported": true,
      "decorators": [], "calls": [
        { "name": "bench.add", "kind": "cross-file", "target": null, "line": 3, "column": 5, "via": "bench" },
        { "name": "bench.add", "kind": "internal", "target": "add", "line": 4 }
      ],
      "line": 2, "endLine": 6, "traitImpl": "Transferable",
      "localTypes": [{ "name": "fee", "type": "Fee", "fromIndex": -1 }]
    }
  ]
}"#;

fn read_club(model: &mut Model) -> FileAnalysis {
    model.list_files(["src/bench.ts", "src/club.ts"]);
    read(model, CLUB).unwrap()
}

#[test]
fn the_facts_of_a_file_are_read_through_the_store() {
    let mut model = Model::default();
    let club = read_club(&mut model);
    assert_eq!(club.file_path.index(), 1);
    assert!(club.classes.is_empty() && club.imports.is_empty());
    let transfer = club.functions.of(&model)[0];
    assert_eq!((model.strings.get(transfer.name), transfer.is_async, transfer.return_type), ("transfer", true, None));
    let [first, second] = transfer.calls.of(&model) else { panic!("two calls") };
    assert_eq!(first.name, second.name);
    assert_eq!((first.kind, second.kind), (CallInfoKind::CrossFile, CallInfoKind::Internal));
    assert_eq!(first.via(&model).map(|via| model.strings.get(via)), Some("bench"));
    assert_eq!(second.via(&model), None);
    assert_eq!(transfer.trait_impl(&model).map(|name| model.strings.get(name)), Some("Transferable"));
    assert_eq!(transfer.accessor(&model), None);
    assert_eq!(transfer.local_types.unwrap().of(&model)[0].from_index, Some(-1));
}

#[test]
fn an_accessor_is_asked_for_in_one_way() {
    let mut model = Model::default();
    let class = r#"{"name":"Club","kind":"class","line":1,"endLine":9,
        "methods":[{"name":"coach","line":2,"endLine":2,"accessor":"get"},{"name":"sign","line":3,"endLine":3}],
        "properties":[{"name":"stadium","accessor":true},{"name":"founded"}]}"#;
    let class: ClassInfo = read(&mut model, class).unwrap();
    let methods: Vec<bool> = class.methods.of(&model).iter().map(|method| method.accessor(&model).is_some()).collect();
    let properties: Vec<bool> = class.properties.of(&model).iter().map(|property| property.accessor(&model).is_some()).collect();
    assert_eq!((methods, properties), (vec![true, false], vec![true, false]));
}

#[test]
fn a_symbol_link_names_its_files_by_number() {
    let mut model = Model::default();
    read_club(&mut model);
    let json = |strategy: &str| {
        format!(
            r#"{{"sourceFile":"src/club.ts","sourceSymbol":"transfer","sourceLine":3,"callName":"bench.add","targetFile":"src/bench.ts","targetSymbol":"add","targetLine":1,"confidence":"INFERRED","strategy":"{strategy}","typeArgs":["Player",null]}}"#
        )
    };
    let mut link: SymbolLink = read(&mut model, &json("dispatch:goal")).unwrap();
    assert_eq!([link.source_file, link.target_file].map(|file| file.analyzed().map(FileId::index)), [Some(1), Some(0)]);
    assert_eq!(link.confidence, Some(Confidence::Inferred));
    assert_eq!(link.type_args(&model).unwrap().of(&model)[1], None);
    assert_eq!(write(&model, &link), json("dispatch:goal"));

    // The need a link waits for is a number of the run: it is neither written nor read.
    link.handed = Some(Num::new(3).unwrap());
    assert_eq!(write(&model, &link), json("dispatch:goal"));
    let handed = json("dispatch:goal").replace(r#","typeArgs""#, r#","handed":3,"typeArgs""#);
    let error = read::<_, SymbolLink>(&mut model, &handed).unwrap_err().to_string();
    assert!(error.starts_with("SymbolLink.handed: a field the types do not state"), "{error}");

    let error = read::<_, SymbolLink>(&mut model, &json("guess")).unwrap_err().to_string();
    assert!(error.starts_with(r#"SymbolLink.strategy: "guess", which its type does not list"#), "{error}");
}

#[test]
fn a_need_names_what_each_call_hands_over() {
    let mut model = Model::default();
    read_club(&mut model);
    let need = r#"{"id":3,"inSolve":1,"owner":{"file":"src/club.ts","symbol":"transfer","line":2},"sites":{"src/bench.ts\u00004\u0000transfer":"hands","src/club.ts\u00005\u0000transfer":3},"unknown":true}"#;
    let read: HandedNeed = read(&mut model, need).unwrap();
    assert_eq!(read.owner.of(&model).file.index(), 1);
    let handed: Vec<HandedNeedSites> = read.sites.rows(&model).iter().map(|site| site.value).collect();
    assert!(matches!(handed[..], [HandedNeedSites::Text(HandedNeedSitesText::Hands), HandedNeedSites::Number(3)]), "{handed:?}");
    assert_eq!(write(&model, &read), need);
}

#[test]
fn a_symbol_link_of_a_language_server_may_name_a_file_that_was_not_analyzed() {
    let mut model = Model::default();
    read_club(&mut model);
    let json = |source: &str, target: &str| {
        format!(
            r#"{{"sourceFile":"{source}","sourceSymbol":"transfer","sourceLine":3,"callName":"drawScore","targetFile":"{target}","targetSymbol":"drawScore","targetLine":1,"confidence":"INFERRED","resolvedBy":"lsp"}}"#
        )
    };
    let declared = json("src/club.ts", "node_modules/scoreboard/index.d.ts");
    let link: SymbolLink = read(&mut model, &declared).unwrap();
    assert_eq!(link.source_file.analyzed().map(FileId::index), Some(1));
    assert_eq!(link.target_file.analyzed(), None);
    assert_eq!(write(&model, &link), declared);

    // A reference is found in any file of the project, too.
    let reference = json("build/club.ts", "src/bench.ts");
    let link: SymbolLink = read(&mut model, &reference).unwrap();
    assert_eq!([link.source_file, link.target_file].map(|file| file.analyzed().is_some()), [false, true]);
    assert_eq!(write(&model, &link), reference);
}

#[test]
fn a_path_that_is_no_analyzed_file_is_refused_where_there_must_be_one() {
    let mut model = Model::default();
    let error = read::<_, FileAnalysis>(&mut model, r#"{"filePath":"src/club.ts"}"#).unwrap_err().to_string();
    assert_eq!(error, r#"FileAnalysis.filePath: "src/club.ts", which is no analyzed file (at byte 12)"#);
}

#[test]
fn a_value_within_too_many_others_is_refused() {
    let nested = |depth: usize| format!(r#"{{"kind":"goal","line":1,"data":{}1{}}}"#, "[".repeat(depth), "]".repeat(depth));
    let mut model = Model::default();
    let fact: RouteFact = read(&mut model, &nested(199)).unwrap();
    assert_eq!(write(&model, &fact), nested(199));
    let error = read::<_, RouteFact>(&mut model, &nested(200)).unwrap_err().to_string();
    assert!(error.starts_with("RouteFact.data: more than 200 lists and objects in one another"), "{error}");

    // A record that holds others of its own type takes more of the stack for each.
    let (panel, seat) = (r#"{"name":"stand","category":"container","children":["#, r#"{"name":"seat","category":"container"}"#);
    let screen = |depth: usize| format!("{}{seat}{}", panel.repeat(depth), "]}".repeat(depth));
    let component: ScreenComponentInfo = read(&mut model, &screen(99)).unwrap();
    let written = write(&model, &component);
    assert_eq!(written.matches(r#""name":"stand""#).count(), 99);
    let again: ScreenComponentInfo = read(&mut model, &written).unwrap();
    assert_eq!(write(&model, &again), written);
    assert!(read::<_, ScreenComponentInfo>(&mut model, &screen(100)).is_err());
}

#[test]
fn what_a_plugin_states_is_asked_by_language() {
    let mut model = Model::default();
    let json = r#"{"shared":{"sourceExtension":{"source":"\\.(?:ts|js)$","flags":"i"},"builtinMembers":["push","slice"]},
        "manifests":{"typescript":{"valuesRenameTypes":true,"defaultImportedClasses":["Club","Player"]},"lua":{}},"loaded":{}}"#;
    let table: PluginFactsTable = read(&mut model, json).unwrap();
    let shared = *table.shared.of(&model);
    assert_eq!(model.strings.get(shared.source_extension.of(&model).source), r"\.(?:ts|js)$");
    let slice = model.strings.intern("slice");
    let club = model.strings.intern("Club");
    assert!(shared.builtin_members.has(&model, slice) && !shared.builtin_members.has(&model, club));
    let facts = |language: &str| *table.manifests.get(&model, model.strings.find(language).unwrap()).unwrap();
    assert_eq!((facts("typescript").values_rename_types, facts("lua").values_rename_types), (Some(true), None));
    assert!(facts("typescript").default_imported_classes.unwrap().has(&model, club));
    assert_eq!(table.loaded.rows(&model).len(), 0);
}
