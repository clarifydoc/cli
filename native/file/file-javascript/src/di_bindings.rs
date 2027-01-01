//! What a file registers for injection.
//!
//! - The objects of providers, wherever they stand: `{ provide: ClubStore, useClass: SqlClubStore }`. One with `multi: true`
//!   adds to a list and registers nothing. `@Injectable({ providedIn: "root", useClass: X })` is a default for its class.
//! - The chains `bind<ClubStore>(id).to(SqlClubStore)`, with `toSelf`, `toService`, `toConstantValue`, `toDynamicValue`, the
//!   names and tags they are kept under and the class they are for; `@provide(id)`.
//! - `register(token, { useClass })`, `registerSingleton`, `registerType`, `registerInstance`, `@registry([…])` and
//!   `@injectable({ token })`.
//!
//! A function names a class only when all it gives is one construction. A token keeps the text it is written with.

use file_tree::Node;
use js_regex::js_regex;

use crate::di::{constructed_class, token_ref, token_text_of, TokenRef};
use crate::index::Index;
use crate::records::{Binding, Text};
use crate::shared::node_helpers::strip_quotes;
use crate::syntax::{fields, kinds, Steps};

// port: src/extractors/plugins/javascript/di-bindings.ts#extractJsDiBindings@9b616298e120
// port: src/extractors/plugins/javascript/di-bindings.ts#ANY_REGISTRATION_GATE@0bd96a241fdc
// port: src/extractors/plugins/javascript/di-bindings.ts#PROVIDER_GATE@a35961e6495c
// port: src/extractors/plugins/javascript/di-bindings.ts#INVERSIFY_GATE@6a67a906b033
// port: src/extractors/plugins/javascript/di-bindings.ts#TSYRINGE_GATE@98a2a645cab5
// port: src/extractors/plugins/javascript/di-bindings.ts#CLASS_DECORATOR_GATE@d2e5404c1cc5
pub fn extract_js_di_bindings<'t>(index: &Index<'t>) -> Vec<Binding<'t>> {
    let text = index.text;
    let any = js_regex!(
        r"\buse(?:Class|Existing|Factory|Value)\b|\.to(?:Self|Service|ConstantValue|DynamicValue)?\s*\(|\bregister(?:Singleton|Type|Instance)?\s*[<(]|@(?:provide|registry)\s*\(|@[Ii]njectable\s*\(\s*\{"
    );
    if !any.test(text) {
        return Vec::new();
    }
    let has_providers = js_regex!(r"\buse(?:Class|Existing|Factory|Value)\b").test(text);
    let has_chains = text.contains("bind") && js_regex!(r"\.to(?:Self|Service|ConstantValue|DynamicValue)?\s*\(").test(text);
    let has_registers = js_regex!(r"\bregister(?:Singleton|Type|Instance)?\s*[<(]").test(text);
    let has_decorators = js_regex!(r"@(?:provide|registry)\s*\(|@[Ii]njectable\s*\(\s*\{").test(text);
    let k = kinds();
    let mut bindings = Vec::new();
    for node in index.of_kinds(&[k.object, k.call_expression, k.decorator]) {
        if node.is(k.object) {
            if has_providers {
                bindings.extend(provider_object(index, node, "provide"));
            }
        } else if node.is(k.decorator) {
            if has_decorators {
                class_decorator(index, node, &mut bindings);
            }
        } else {
            if has_chains {
                bind_chain(index, node, &mut bindings);
            }
            if has_registers {
                bindings.extend(register_call(index, node));
            }
        }
    }
    bindings
}

/// The pairs of an object. Of a key that stands twice the first one counts.
struct Pairs<'t>(Vec<(&'t str, Node<'t>)>);

impl<'t> Pairs<'t> {
    // port: src/extractors/plugins/javascript/di-bindings.ts#objectPairs@d124c0491b12
    fn of(object: Node<'t>) -> Self {
        let (k, f) = (kinds(), fields());
        let pair = |member: Node<'t>| {
            let (key, value) = (member.child(f.key)?, member.child(f.value)?);
            Some((if key.is(k.string) { strip_quotes(key.text()) } else { key.text() }, value))
        };
        Pairs(object.named_children().filter(|member| member.is(k.pair)).filter_map(pair).collect())
    }

    fn get(&self, key: &str) -> Option<Node<'t>> {
        self.0.iter().find(|(name, _)| *name == key).map(|(_, value)| *value)
    }
}

/// A registration, unless it binds a service to itself without a name: that adds nothing.
///
// port: src/extractors/plugins/javascript/di-bindings.ts#binding@101cc1825544
fn binding<'t>(service: &Text<'t>, implementation: Option<Text<'t>>, line: u32, via: impl Into<Text<'t>>, more: Binding<'t>) -> Option<Binding<'t>> {
    let implementation = implementation.filter(|implementation| !service.is_empty() && !implementation.is_empty())?;
    let adds = *service != implementation || more.qualifier.is_some();
    adds.then(|| Binding { service: service.clone(), implementation, line, via: via.into(), ..more })
}

/// The class or the token that stands for the service.
///
// port: src/extractors/plugins/javascript/di-bindings.ts#implementationOf@87b7f2330321
fn implementation_of<'t>(index: &Index<'t>, node: Option<Node<'t>>) -> Option<Text<'t>> {
    token_ref(index, node).map(|reference| token_text_of(&reference))
}

/// The class that a reference names, by its last name.
///
// port: src/extractors/plugins/javascript/di-bindings.ts#classReference@4e980bf69fb8
fn class_reference<'t>(index: &Index<'t>, node: Option<Node<'t>>) -> Option<Text<'t>> {
    let node = node?;
    if node.is(kinds().member_expression) {
        return node.text_of(fields().property).map(Text::from);
    }
    match token_ref(index, Some(node))? {
        TokenRef::Class(name) => Some(name),
        TokenRef::Token(_) => None,
    }
}

/// The class that a function constructs, where the construction is all it gives: `() => new X()`, `{ …; return new X(); }`.
/// What keeps the object of a function is looked through: `instanceCachingFactory(() => new X())`.
///
// port: src/extractors/plugins/javascript/di-bindings.ts#factoryProduct@f71ceda772cf
fn factory_product<'t>(index: &Index<'t>, function: Option<Node<'t>>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let mut function = function?;
    while function.is(k.call_expression) {
        if !matches!(function.text_of(f.function), Some("instanceCachingFactory" | "instancePerContainerCachingFactory")) {
            return None;
        }
        function = function.child(f.arguments)?.named_child(0)?;
    }
    let body = function.child(f.body).filter(|_| function.is_one_of(&[k.arrow_function, k.function_expression]))?;
    if !body.is(k.statement_block) {
        return constructed_class(index, Some(body));
    }
    constructed_class(index, only_return(body)?.named_child(0))
}

/// The `return` of a body that has no other one. What functions and classes in it give back is theirs.
///
// port: src/extractors/plugins/javascript/di-bindings.ts#collectReturns@526c3cc28ae5
fn only_return(body: Node<'_>) -> Option<Node<'_>> {
    let k = kinds();
    let mut only = None;
    let mut walk = body.and_below();
    while let Some(node) = walk.next() {
        if node.is(k.return_statement) {
            if only.replace(node).is_some() {
                return None;
            }
            walk.pass(node);
        } else if node.is_one_of(&[k.arrow_function, k.function_expression, k.function_declaration, k.class_declaration, k.class]) {
            walk.pass(node);
        }
    }
    only
}

/// The registration of an object that names its service under `key`.
///
// port: src/extractors/plugins/javascript/di-bindings.ts#providerObject@78147eb9b381
fn provider_object<'t>(index: &Index<'t>, object: Node<'t>, key: &str) -> Option<Binding<'t>> {
    object.named_child(0).filter(|first| first.is(kinds().pair))?;
    let pairs = Pairs::of(object);
    let provide = pairs.get(key)?;
    if pairs.get("multi").is_some_and(|multi| multi.is(kinds().true_word)) {
        return None;
    }
    let service = implementation_of(index, Some(provide))?;
    use_provider(index, &service, &pairs, index.line(object), Binding::default())
}

/// What a provider gives for the service.
///
// port: src/extractors/plugins/javascript/di-bindings.ts#useProvider@0cac60839b96
fn use_provider<'t>(index: &Index<'t>, service: &Text<'t>, pairs: &Pairs<'t>, line: u32, more: Binding<'t>) -> Option<Binding<'t>> {
    let (key, value) = ["useClass", "useExisting", "useToken", "useFactory", "useValue"].into_iter().find_map(|key| Some((key, pairs.get(key)?)))?;
    let implementation = match key {
        "useClass" => class_reference(index, Some(value)),
        "useExisting" | "useToken" => implementation_of(index, Some(value)),
        "useFactory" => factory_product(index, Some(value)),
        _ => constructed_class(index, Some(value)),
    };
    binding(service, implementation, line, key, more)
}

/// Whether a call of this name can follow `bind(id)`.
///
// port: src/extractors/plugins/javascript/di-bindings.ts#INVERSIFY_LINKS@5c9ad09aa926
fn is_link(name: &str) -> bool {
    matches!(
        name,
        "to" | "toSelf"
            | "toService"
            | "toConstantValue"
            | "toDynamicValue"
            | "inSingletonScope"
            | "inTransientScope"
            | "inRequestScope"
            | "whenTargetNamed"
            | "whenNamed"
            | "whenTargetTagged"
            | "whenTagged"
            | "whenInjectedInto"
            | "onActivation"
            | "onDeactivation"
    )
}

/// The calls of a chain with their names, the first one first. No more than the last twelve are looked at.
///
// port: src/extractors/plugins/javascript/di-bindings.ts#chainLinks@ea6f829bf5ef
fn chain_links(top: Node<'_>) -> Option<Vec<(&str, Node<'_>)>> {
    let (k, f) = (kinds(), fields());
    let mut links = Vec::new();
    let mut next = Some(top);
    while let Some(call) = next.filter(|node| node.is(k.call_expression) && links.len() < 12) {
        let callee = call.child(f.function)?;
        if callee.is(k.member_expression) {
            links.push((callee.text_of(f.property).unwrap_or_default(), call));
            next = callee.child(f.object);
        } else if callee.is(k.identifier) {
            links.push((callee.text(), call));
            next = None;
        } else {
            return None;
        }
    }
    links.reverse();
    Some(links)
}

// port: src/extractors/plugins/javascript/di-bindings.ts#argsOf@22bc84a9dd85
fn arguments_of(call: Node<'_>) -> Vec<Node<'_>> {
    call.child(fields().arguments).map(|arguments| arguments.named_children().collect()).unwrap_or_default()
}

/// The registration of a chain, read at its last call. One that has a name or a tag is registered under the type that `bind`
/// is given too: who asks for the type with the name is asked by one of them only.
///
// port: src/extractors/plugins/javascript/di-bindings.ts#inversifyChain@b105adacd74a
fn bind_chain<'t>(index: &Index<'t>, top: Node<'t>, bindings: &mut Vec<Binding<'t>>) {
    bindings.extend(registered_by_chain(index, top).into_iter().flatten().flatten());
}

fn registered_by_chain<'t>(index: &Index<'t>, top: Node<'t>) -> Option<[Option<Binding<'t>>; 2]> {
    let (k, f) = (kinds(), fields());
    if top.parent().is_some_and(|parent| parent.is(k.member_expression)) {
        return None;
    }
    top.child_of(f.function, k.member_expression)?.text_of(f.property).filter(|name| is_link(name))?;
    let links = chain_links(top)?;
    let (&(head, first), links) = links.split_first().filter(|(_, links)| !links.is_empty())?;
    if !matches!(head, "bind" | "rebind") {
        return None;
    }
    let [id] = arguments_of(first)[..] else { return None };
    let reference = token_ref(index, Some(id))?;
    let service = token_text_of(&reference);
    let of_type = first.child(f.type_arguments).and_then(|types| types.named_child(0)).filter(|of| of.is(k.type_identifier)).map(Node::text);

    let mut implementation = None;
    let mut via = String::new();
    let mut more = Binding::default();
    let unquoted = |node: Node<'t>| if node.is(k.string) { strip_quotes(node.text()) } else { node.text() };
    for &(link, call) in links {
        let given = arguments_of(call);
        let argument = given.first().copied();
        let word = argument.filter(|argument| argument.is(k.string)).map(unquoted);
        match link {
            "to" => implementation = class_reference(index, argument),
            "toSelf" => implementation = Some(&reference).filter(|reference| matches!(reference, TokenRef::Class(_))).map(token_text_of),
            "toService" => implementation = implementation_of(index, argument),
            "toConstantValue" => implementation = constructed_class(index, argument),
            "toDynamicValue" => implementation = factory_product(index, argument),
            "whenTargetNamed" | "whenNamed" => {
                if let Some(name) = word.filter(|name| !name.is_empty()) {
                    keep_under(&mut more, name.into());
                }
            }
            "whenTargetTagged" | "whenTagged" => {
                if let (Some(key), Some(value)) = (word, given.get(1)) {
                    keep_under(&mut more, [key, "=", unquoted(*value)].concat().into());
                }
            }
            "whenInjectedInto" => more.consumer = class_reference(index, argument).filter(|consumer| !consumer.is_empty()).or(more.consumer.take()),
            _ => {}
        }
        if matches!(link, "to" | "toSelf" | "toService" | "toConstantValue" | "toDynamicValue") {
            via = [head, ".", link].concat();
        }
    }
    let found = binding(&service, implementation, index.line(top), via, more)?;
    let under_type = of_type.filter(|of| found.qualifier.is_some() && *of != service);
    let under_type = under_type.map(|of| Binding { service: of.into(), ..found.clone() });
    Some([Some(found), under_type])
}

/// Keeps a registration under a name. The key of a class that stands before it goes first.
fn keep_under<'t>(more: &mut Binding<'t>, name: Text<'t>) {
    if more.consumer.is_some() && more.qualifier.is_none() {
        more.order = vec![("consumer", "via")];
    }
    more.qualifier = Some(name);
    more.keyed_only = true;
}

/// `container.register(token, …)` and the calls like it. A `register` that is no member is any function of a project.
///
// port: src/extractors/plugins/javascript/di-bindings.ts#tsyringeRegister@25cfeffc7aae
fn register_call<'t>(index: &Index<'t>, call: Node<'t>) -> Option<Binding<'t>> {
    let (k, f) = (kinds(), fields());
    let callee = call.child(f.function)?;
    let method = match callee.is(k.member_expression) {
        true => callee.text_of(f.property)?,
        false => Some(callee.text()).filter(|name| callee.is(k.identifier) && *name != "register")?,
    };
    if !matches!(method, "register" | "registerSingleton" | "registerType" | "registerInstance") {
        return None;
    }
    let given = arguments_of(call);
    let (token, provider) = (*given.first()?, *given.get(1)?);
    let service = implementation_of(index, Some(token))?;
    let line = index.line(call);
    if method == "register" {
        let pairs = Some(provider).filter(|provider| provider.is(k.object)).map(Pairs::of)?;
        let found = use_provider(index, &service, &pairs, line, Binding::default())?;
        return Some(Binding { via: ["register/", &found.via].concat().into(), ..found });
    }
    let implementation = if method == "registerInstance" { constructed_class(index, Some(provider)) } else { class_reference(index, Some(provider)) };
    binding(&service, implementation, line, method, Binding::default())
}

/// The class that a decorator stands at.
///
// port: src/extractors/plugins/javascript/di-bindings.ts#decoratedClassName@66b9205c20b0
fn decorated_class<'t>(decorator: Node<'t>) -> Option<&'t str> {
    let (k, f) = (kinds(), fields());
    let around = decorator.parent()?;
    let class = if around.is(k.export_statement) { around.child(f.declaration)? } else { around };
    class.text_of(f.name).filter(|_| class.is_one_of(&[k.class_declaration, k.abstract_class_declaration]))
}

/// What a decorator registers for its class.
///
// port: src/extractors/plugins/javascript/di-bindings.ts#classDecorator@390d5863ed58
fn class_decorator<'t>(index: &Index<'t>, decorator: Node<'t>, bindings: &mut Vec<Binding<'t>>) {
    let (k, f) = (kinds(), fields());
    let Some(call) = decorator.named_child(0).filter(|call| call.is(k.call_expression)) else { return };
    let Some(callee) = call.child_of(f.function, k.identifier) else { return };
    let argument = call.child(f.arguments).and_then(|arguments| arguments.named_child(0));
    let line = index.line(decorator);
    if callee.text() == "registry" {
        let entries = argument.filter(|list| list.is(k.array)).into_iter().flat_map(Node::named_children).filter(|entry| entry.is(k.object));
        let found = entries.filter_map(|entry| provider_object(index, entry, "token"));
        bindings.extend(found.map(|found| Binding { via: "@registry".into(), ..found }));
        return;
    }
    let Some(class) = decorated_class(decorator).filter(|name| !name.is_empty()) else { return };
    let named = |token: Node<'t>, via: &'static str| binding(&implementation_of(index, Some(token))?, Some(class.into()), line, via, Binding::default());
    match callee.text() {
        "Injectable" => {
            let Some(pairs) = argument.filter(|options| options.is(k.object)).map(Pairs::of) else { return };
            let found = use_provider(index, &class.into(), &pairs, line, Binding { if_absent: true, ..Binding::default() });
            bindings.extend(found.map(|found| Binding { via: ["@Injectable/", &found.via].concat().into(), ..found }));
        }
        "injectable" => match argument.filter(|options| options.is(k.object)).and_then(|options| Pairs::of(options).get("token")) {
            Some(tokens) if tokens.is(k.array) => bindings.extend(tokens.named_children().filter_map(|token| named(token, "@injectable"))),
            token => bindings.extend(token.and_then(|token| named(token, "@injectable"))),
        },
        "provide" => bindings.extend(argument.and_then(|token| named(token, "@provide"))),
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn read(text: &str) -> Vec<String> {
        with_tree(text, |index| extract_js_di_bindings(index).iter().map(|found| told(found)).collect())
    }

    fn told(of: &Binding) -> String {
        let more = [
            of.qualifier.as_deref().unwrap_or_default(),
            if of.keyed_only { "keyed" } else { "" },
            of.consumer.as_deref().unwrap_or_default(),
            if of.if_absent { "absent" } else { "" },
        ];
        let more: Vec<&str> = more.into_iter().filter(|more| !more.is_empty()).collect();
        [&[&of.service, "=", &of.implementation, &of.via], &more[..]].concat().join(" ")
    }

    #[test]
    fn an_object_of_a_provider_registers() {
        assert_eq!(read("const a = { provide: ClubStore, useClass: stores.SqlClubStore, provide: Other }"), ["ClubStore = SqlClubStore useClass"]);
        assert_eq!(
            read("const a = [{ 'provide': TYPES.Club, useExisting: CLUB }, { provide: 'club', useToken: Club }]"),
            ["TYPES.Club = CLUB useExisting", "club = Club useToken"]
        );
        assert_eq!(
            read("const a = [{ provide: CLUB, useFactory: () => new Club(1) }, { provide: CLUB, useValue: new Club() }]"),
            ["CLUB = Club useFactory", "CLUB = Club useValue"]
        );
        assert_eq!(
            read("const a = [{ provide: Club, useClass: Club }, { provide: CLUB, useClass: Club, multi: true }, { ...b, provide: CLUB, useClass: Club }, {}]"),
            [""; 0]
        );
        assert_eq!(read("const a = [{ provide: club(), useClass: Club }, { provide: CLUB, useClass: CLUB }, { provide: CLUB, useValue: 1 }]"), [""; 0]);
    }

    #[test]
    fn a_function_names_the_one_class_it_constructs() {
        let given = |function: &str| read(&["c.register(CLUB, { useFactory: ", function, " })"].concat());
        for function in [
            "() => new Club()",
            "function () { if (a) { go(() => { return 1 }) } class B { a() { return 2 } } return new Club() }",
            "instanceCachingFactory(instancePerContainerCachingFactory(async () => { return new Club() }))",
        ] {
            assert_eq!(given(function), ["CLUB = Club register/useFactory"], "{function}");
        }
        for function in ["() => { if (a) return new Club(); return new Car() }", "() => { }", "cached(() => new Club())", "make", "() => { return }"] {
            assert_eq!(given(function), [""; 0], "{function}");
        }
    }

    #[test]
    fn a_chain_binds() {
        assert_eq!(read("container.bind(Club).to(SqlClub).inSingletonScope()"), ["Club = SqlClub bind.to"]);
        assert_eq!(read("rebind(CLUB).toService(TYPES.Other)"), ["CLUB = TYPES.Other rebind.toService"]);
        assert_eq!(
            read("c.bind(CLUB).toConstantValue(new Club()); c.bind(CLUB).toDynamicValue(() => new Club())"),
            ["CLUB = Club bind.toConstantValue", "CLUB = Club bind.toDynamicValue"]
        );
        assert_eq!(read("c.bind(Club).toSelf().whenTargetNamed('home')"), ["Club = Club bind.toSelf home keyed"]);
        assert_eq!(
            read("c.bind<IClub>(CLUB).to(Club).whenTargetTagged('side', HOME)"),
            ["CLUB = Club bind.to side=HOME keyed", "IClub = Club bind.to side=HOME keyed"]
        );
        assert_eq!(
            read("c.bind(CLUB).toSelf(); c.bind(CLUB, 1).to(Club); c.bond(CLUB).to(Club); c.bind(CLUB).to(Club).go(); c.bind.to(Club); x[0]().to(bind)"),
            [""; 0]
        );
    }

    #[test]
    fn a_class_that_stands_before_the_name_goes_first() {
        let order = |text: &str| with_tree(text, |index| extract_js_di_bindings(index).pop().map(|found| (found.consumer.is_some(), found.order)));
        assert_eq!(order("c.bind(CLUB).to(Club).whenInjectedInto(Match).whenNamed('home')"), Some((true, vec![("consumer", "via")])));
        assert_eq!(order("c.bind(CLUB).to(Club).whenNamed('home').whenInjectedInto(Match)"), Some((true, vec![])));
    }

    #[test]
    fn a_register_call_registers() {
        assert_eq!(
            read("registerSingleton(IClub, Club); c.registerType('club', Club); c.registerInstance(CLUB, new Club()); c.register(CLUB, { useToken: Club })"),
            ["IClub = Club registerSingleton", "club = Club registerType", "CLUB = Club registerInstance", "CLUB = Club register/useToken"]
        );
        assert_eq!(read("register(CLUB, { useClass: Club }); c.register(CLUB, Club); c.registerType(CLUB); a.b(CLUB, Club)"), [""; 0]);
    }

    #[test]
    fn a_decorator_registers_its_class() {
        assert_eq!(read("@registry([{ token: CLUB, useClass: Club }, other]) class A {}"), ["CLUB = Club @registry"]);
        assert_eq!(
            read("@Injectable({ providedIn: 'root', useClass: SqlClub }) export abstract class Club {}"),
            ["Club = SqlClub @Injectable/useClass absent"]
        );
        assert_eq!(read("@injectable({ token: ['IA', IB] }) export class Club {}"), ["IA = Club @injectable", "IB = Club @injectable"]);
        assert_eq!(read("@injectable({ token: 'IA' }) class Club {}"), ["IA = Club @injectable"]);
        assert_eq!(read("@provide(CLUB) export class Club {}"), ["CLUB = Club @provide"]);
        assert_eq!(read("class A { @provide(CLUB) b() {} } @provide() class B {} @other.provide(CLUB) class C {}"), [""; 0]);
    }
}
