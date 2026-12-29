//! What the resolvers of a language read of `RouteFact.data`, which no type of the output states.

use link_api::{no_plugin_facts, Res, Run, RunFacts, Text};
use link_csharp::facts::{AssemblyScan, ASSEMBLY_SCAN};
use link_java_kotlin::facts::{AndroidManifest, ANDROID_MANIFEST};
use link_python::facts::{serializer_class, MetaFields, SerializerFields, SERIALIZER_FIELDS, VIEW_CLASS};
use link_shared::dispatch::facts_of;
use model::{FileAnalysis, Model, RouteFact};

/// What `read` says to each fact of the kind in a file with these facts.
fn read<T>(facts: &[(&str, &str)], kind: &'static str, read: fn(&Run, &RouteFact) -> Res<T>, ask: impl FnOnce(&Run, Vec<Res<T>>)) {
    let mut model = Model::default();
    let table = no_plugin_facts(&mut model);
    model.list_files(["club"]);
    let facts: Vec<String> = facts.iter().map(|(kind, data)| format!(r#"{{"kind":"{kind}","line":3,"data":{data}}}"#)).collect();
    let file: FileAnalysis = model::read(&mut model, &format!(r#"{{"filePath":"club","language":"csharp","routeFacts":[{}]}}"#, facts.join(","))).unwrap();
    let files = [file];
    let run = Run::new(RunFacts::over(&model, &files, &table), &[]);
    ask(&run, facts_of(&run, &run.files()[0], kind).map(|fact| read(&run, fact)).collect());
}

#[test]
fn the_scans_of_an_assembly() {
    let facts = [
        (ASSEMBLY_SCAN, r#"{"family":"mediatr","markers":["Club","league.Match"],"namespaceOnly":true}"#),
        ("other", "{}"),
        (ASSEMBLY_SCAN, r#"{"later":[{"a":[1.5,null]}],"family":"mediatr","markers":[],"namespaceOnly":false}"#),
        (ASSEMBLY_SCAN, r#"{"family":"mediatr","markers":"Club"}"#),
        (ASSEMBLY_SCAN, "null"),
    ];
    read(&facts, ASSEMBLY_SCAN, AssemblyScan::read, |run, scans| {
        let text = |text: &str| run.texts.keep(text);
        let family = Some(text("mediatr"));
        assert_eq!(scans[0], Ok(AssemblyScan { family, markers: vec![text("Club"), text("league.Match")], namespace_only: true }));
        assert_eq!(scans[1], Ok(AssemblyScan { family, ..AssemblyScan::default() }), "a field that nobody asks for");
        assert!(scans.len() == 4 && scans[2].is_err() && scans[3].is_err(), "another form than the types state");
    });
}

#[test]
fn the_components_of_an_android_manifest() {
    let activity = r#"{"tag":"activity","name":".ui.ClubActivity","line":7,"filters":[{"actions":["a"],"categories":[]}],"disabled":true}"#;
    let manifest = format!(r#"{{"package":"com.example.league","components":[{activity},{{"tag":"service","name":"Kick\u002dOff","line":9}}]}}"#);
    read(&[(ANDROID_MANIFEST, &manifest), (ANDROID_MANIFEST, r#"{"package":null,"components":[]}"#)], ANDROID_MANIFEST, AndroidManifest::read, |run, read| {
        let said = |text: Text| run.texts.get(text).to_string();
        let manifest = read[0].as_ref().unwrap();
        assert_eq!(manifest.package.map(said).as_deref(), Some("com.example.league"));
        let components: Vec<_> = manifest.components.iter().map(|own| (said(own.tag), said(own.name), own.line)).collect();
        assert_eq!(components, [("activity".into(), ".ui.ClubActivity".into(), 7), ("service".into(), "Kick-Off".into(), 9)]);
        assert_eq!(read[1], Ok(AndroidManifest::default()));
    });
}

#[test]
fn the_views_and_the_serializers_of_django() {
    let facts = [
        (VIEW_CLASS, r#"{"lookupField":"slug","permissionClasses":["IsStaff"]}"#),
        (
            SERIALIZER_FIELDS,
            r#"{"metaModel":"Club","methodFields":[{"field":"size","method":"get_size"}],"nested":["PlayerSerializer"],"fields":["size"],"metaFields":["name"],"validators":["rules.no_rain"]}"#,
        ),
        (VIEW_CLASS, r#"{"serializerClass":"ClubSerializer"}"#),
        (SERIALIZER_FIELDS, r#"{"metaFields":"__all__"}"#),
    ];
    read(&facts, VIEW_CLASS, serializer_class, |run, read| assert_eq!(read, [Ok(None), Ok(run.texts.find("ClubSerializer"))]));
    read(&facts, SERIALIZER_FIELDS, SerializerFields::read, |run, read| {
        let only = |text: &str| vec![run.texts.keep(text)];
        let whole = SerializerFields {
            meta_model: run.texts.find("Club"),
            method_fields: only("get_size"),
            nested: only("PlayerSerializer"),
            fields: only("size"),
            meta_fields: Some(MetaFields::Of(only("name"))),
            validators: only("rules.no_rain"),
        };
        assert_eq!(read, [Ok(whole), Ok(SerializerFields { meta_fields: Some(MetaFields::All), ..SerializerFields::default() })]);
    });
}
