use file_core::pieces::json;
use file_core::Record;

use super::column::{Json, Keyed};
use super::*;

/// A record with something in every field, down to where one would hold itself without end.
pub trait Full {
    fn full(depth: u32) -> Self;
}

const DEEPEST: u32 = 7;

macro_rules! full {
    ($($of:ty = $value:expr),* $(,)?) => {
        $(impl Full for $of {
            fn full(_: u32) -> Self {
                $value
            }
        })*
    };
}

full! {
    bool = true,
    u32 = 7,
    f64 = 0.5,
    &str = "club",
    Text<'_> = "club".into(),
    Json = Json("[]".into()),
    Kind = Kind::Database,
    Invoked = Invoked { held: true, unresolved: true, nearer: true, declared: Some(Span::default()) },
    PropsFromRoute<'_> = PropsFromRoute::All,
    Shape<'_> = Shape::Name("club".into()),
    Further<'_> = Further::Allowed(true),
}

impl<C: Full> Full for Option<C> {
    fn full(depth: u32) -> Self {
        (depth < DEEPEST).then(|| C::full(depth + 1))
    }
}

impl<C: Full> Full for Vec<C> {
    fn full(depth: u32) -> Self {
        Option::full(depth).into_iter().collect()
    }
}

impl<C: Full> Full for Box<C> {
    fn full(depth: u32) -> Self {
        Box::new(C::full(depth))
    }
}

impl<'t> Full for Calls<'t> {
    fn full(depth: u32) -> Self {
        Vec::full(depth).into()
    }
}

impl<'t, V: Full> Full for Keyed<'t, V> {
    fn full(depth: u32) -> Self {
        Option::full(depth).into_iter().map(|value| ("club", value)).collect()
    }
}

impl Full for Flow<'_> {
    fn full(depth: u32) -> Self {
        Flow::Invoke { cell: Full::full(depth), call: "club.kick".into(), line: 7, by: Full::full(depth) }
    }
}

/// The keys that an object has itself, in their order.
fn keys(record: &impl Record) -> String {
    let (json, mut depth, mut keys) = (json(record), 0, Vec::new());
    let mut parts = json.split('"');
    while let Some(between) = parts.next() {
        depth += between.matches(['{', '[']).count();
        depth -= between.matches(['}', ']']).count();
        let Some(text) = parts.next() else { break };
        if depth == 1 && parts.clone().next().is_some_and(|behind| behind.starts_with(':')) {
            keys.push(text);
        }
    }
    keys.join(" ")
}

#[test]
fn a_file_has_every_key() {
    let all = "filePath language frameworks projectId imports exports functions classes routes dataSources dataMutations subComponents \
        interactiveElements templateTree events screens lineCount parseErrors minified vendored generated routeFacts entityRelations schemaOps \
        diBindings typeAliases nameAliases moduleNames angularTemplateUrl customElements globalMembers httpClientBases serverListens \
        storeModules storeShapes entryPoints deployedResources httpClientRegistrations proxyRules generatedClients mockedModules filePathReads \
        pathArgCalls domBindings scopeRegistrations instantiations moduleValues stringConstants moduleValueFlow attributeReads \
        browserNavigations appMount pathReferences slotFunctions templateLoops declaredProps propLocals componentName declaredEmits \
        dynamicEmits eventLiterals eventLiteralsByTag propBindings unreadPropBindings propElements functionProps componentSubscriptions \
        contextValues busEvents contractCalls propFlows subjectFlows storeWatch reactiveCells taintFacts complexities";
    assert_eq!(keys(&Analysis::full(0)), all);
    let least = all.split(" parseErrors").next().unwrap();
    assert_eq!(keys(&Analysis::default()), least);
}

#[test]
fn the_functions_have_every_key() {
    let function = "name params returnType isAsync isExported decorators calls line endLine column endColumn abstract iifeLocal localTo \
        typeParameterNames isStatic seesOuterTypeParameters accessor localTypes valueFlow fieldWrites throws fieldReads returnedSpreads \
        returnedMembers returnedListed derivedLocals reactiveGetter returnedFrom returnsEntryOf urlTemplate urlTemplateAlternatives \
        urlTemplateBase requestDescriptor requestAccess responses blockScope testCase onlyCalled doc";
    assert_eq!(keys(&Function::full(0)), function);
    assert_eq!(keys(&Function::default()), function.split(" column").next().unwrap());
    assert_eq!(keys(&Param::full(0)), "name type defaultValue defaultCallback qualifier variadic optional");
    assert_eq!(keys(&Local::full(0)), "name type from indexOrigin member destructured fromIndex element awaited choice key aliasOf qualifier");
    assert_eq!(
        keys(&Import::full(0)),
        "source specifiers isDefault isNamespace isType line commonJs dynamic scope aliases lateReads unused executes rewritten inScope"
    );
    assert_eq!(keys(&Export::full(0)), "name kind line source sourceName instanceOf factoryOf returnsEntryOf");
}

#[test]
fn a_call_has_every_key() {
    let call = "name kind target line column passed returnedAs libraryOption mapMember receiverRebound receiverUntyped receiverFrom \
        ownExport throughVerb boundLocally callbackParam declaredAt boundOutside args argCount argOrigins indexOrigin key receiverType \
        receiverQualifier member headMember confidence via fromTemplate alternative";
    assert_eq!(keys(&Call::full(0)), call);
    assert_eq!(keys(&Call::default()), "name kind target line");
    assert_eq!(keys(&ArgumentOrigin::full(0)), "index origin derivation field transform");
}

#[test]
fn the_other_records_have_every_key() {
    assert_eq!(
        keys(&Class::full(0)),
        "name extends implements decorators markers methods properties isExported registered line endLine tableName kind typeParameterNames \
        abstract fieldValues superArgs structural owner assignedMembers doc"
    );
    assert_eq!(keys(&Property::full(0)), "name type visibility isStatic seesOuterTypeParameters isReadonly decorators isRequired qualifier column");
    assert_eq!(
        keys(&Route::full(0)),
        "path httpMethod kind handler componentPath propsFromRoute redirectTo name calls middleware line handlerEndLine responses mount internal \
        declaredIn owner middlewareCalls auth versions params filters pathTemplate contract prefixUnresolved leadsTo mountModule"
    );
    assert_eq!(
        keys(&DataSource::full(0)),
        "kind name target topic targetAlternatives envRef targetChoice receiverIsInstance line column access whereFields endpoint pathValues client \
        clientUnconfirmed requestBody responseReads expectedResponseFields calls targetConfidence entity joined targetRef topicSyntax baseEnv \
        handler channelParameter methodParam thisUnbound"
    );
    assert_eq!(
        keys(&InteractiveElement::full(0)),
        "element event handler handlerObject line component scope calls componentCandidates caption ownViewPost request column componentScope selector"
    );
    assert_eq!(keys(&EntityRelation::full(0)), "fromEntity fromLine fromField toEntity cardinality foreignKey inverseField joinTable optional orm confidence");
}

#[test]
fn a_key_stands_where_its_record_says() {
    let mut call = Call {
        name: "kick".into(),
        line: 2,
        column: Some(4),
        confidence: Some("EXTRACTED"),
        via: Some("squad".into()),
        from_template: true,
        ..Call::default()
    };
    assert_eq!(keys(&call), "name kind target line column confidence via fromTemplate");
    call.order = vec![("fromTemplate", "column"), ("via", "column")];
    assert_eq!(keys(&call), "name kind target line column fromTemplate via confidence");

    let mut analysis = Analysis { route_facts: vec![RouteFact::default()], function_props: vec![FunctionProp::default()], ..Analysis::default() };
    analysis.order = vec![("functionProps", "slotFunctions"), ("routeFacts", "reactiveCells")];
    assert!(keys(&analysis).ends_with(" lineCount functionProps routeFacts"));
}

#[test]
fn what_was_looked_for_and_not_found_is_said() {
    let relation =
        EntityRelation { foreign_key: Some(None), join_table: Some(None), optional: Some(false), cardinality: "many-to-one", ..EntityRelation::default() };
    let told = r#"{"fromEntity":"","fromField":"","toEntity":"","cardinality":"many-to-one","foreignKey":null,"joinTable":null,"optional":false}"#;
    assert_eq!(json(&relation), told);
    let function = Function { returned_members: Some(vec![]), returned_listed: None, ..Function::setup(Calls::default()) };
    assert!(json(&function).ends_with(r#""calls":[],"line":1,"endLine":1,"returnedMembers":[]}"#));
}

#[test]
fn the_keys_of_a_map_stand_as_in_an_object() {
    let mut values: Keyed<Text> = [("home", "a"), ("10", "b"), ("away", "c"), ("9", "d")].map(|(key, value)| (key, value.into())).into_iter().collect();
    values.set("home", "e".into());
    values.set("__proto__", "f".into());
    let shapes = StoreShapes { values: [("club", Shape::Member(None, "name".into()))].into_iter().collect(), ..StoreShapes::default() };
    assert_eq!(model::Writer::text_of(|out| values.write(out)), r#"{"9":"d","10":"b","home":"e","away":"c"}"#);
    let mut own: Keyed<Text> = [("__proto__", "a".into())].into_iter().collect();
    own.set("__proto__", "b".into());
    assert_eq!(model::Writer::text_of(|out| own.clone().write(out)), r#"{"__proto__":"b"}"#);
    let mut nothing: Keyed<Text> = Keyed::default();
    assert!(!nothing.is_there());
    nothing.stand();
    nothing.set("__proto__", "f".into());
    assert!(nothing.is_there() && nothing.clone().is_there() && nothing.is_empty());
    assert_eq!(values.get("away").map(|value| &**value), Some("c"));
    assert_eq!(json(&shapes), r#"{"values":{"club":{"member":null,"key":"name"}}}"#);
}

#[test]
fn a_flow_says_what_its_kind_has() {
    let cell = |name: &'static str| Cell { name: name.into(), ..Cell::default() };
    let written = |flow: Flow| json(&flow);
    assert_eq!(written(Flow::Copy { from: cell("a"), to: cell("b"), line: 2 }), r#"{"kind":"copy","from":{"name":"a"},"to":{"name":"b"},"line":2}"#);
    assert_eq!(written(Flow::Seed { to: cell("a"), function: "kick".into(), line: 2 }), r#"{"kind":"seed","to":{"name":"a"},"fn":"kick","line":2}"#);
    assert_eq!(
        written(Flow::Argument { call: "pass".into(), line: 2, index: 0, from: cell("a") }),
        r#"{"kind":"arg","call":"pass","line":2,"index":0,"from":{"name":"a"}}"#
    );
    assert_eq!(written(Flow::Result { call: "pass".into(), line: 2, to: cell("a") }), r#"{"kind":"result","call":"pass","line":2,"to":{"name":"a"}}"#);
    assert_eq!(written(Flow::Return { from: cell("a"), line: 2 }), r#"{"kind":"return","from":{"name":"a"},"line":2}"#);
    assert_eq!(keys(&Flow::full(0)), "kind cell call line held unresolved nearer declared");
}
