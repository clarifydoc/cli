//! Calls of a function of a contract on a chain, by the name of the function: `useReadContract({ abi: clubAbi, functionName: "crest" })`,
//! and `new Contract(address, clubAbi)` with a call on it.

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::compare;

use crate::index::Index;
use crate::node_utils::is_name;
use crate::records::{ContractCall, Text};
use crate::shared::node_helpers::unquoted;
use crate::syntax::{fields, kinds, Steps};

// port: src/extractors/plugins/javascript/contract-calls.ts#contractCalls@c49f3fa790f5
pub fn contract_calls<'t>(index: &Index<'t>) -> Vec<ContractCall<'t>> {
    let has_options = index.text.contains("functionName");
    let has_instances = js_regex!(r"\bContract\s*\(|\bgetContract\s*\(").test(index.text);
    if !has_options && !has_instances {
        return Vec::new();
    }
    let objects = module_objects(index);
    let mut found = Found { deployed: deployed(index), seen: LookupSet::new(), calls: Vec::new() };
    if has_options {
        index.of(kinds().pair).filter_map(|pair| by_options(index, pair, &objects)).for_each(|call| found.add(call));
    }
    if has_instances {
        on_instances(index, &objects, &mut found);
    }
    found.calls.sort_by(|a, b| a.line.cmp(&b.line).then_with(|| compare(&a.function_name, &b.function_name)));
    found.calls
}

struct Found<'t> {
    /// The contract that a name holds.
    deployed: LookupMap<&'t str, &'t str>,
    seen: LookupSet<(u32, Text<'t>, &'static str)>,
    calls: Vec<ContractCall<'t>>,
}

impl<'t> Found<'t> {
    fn add(&mut self, mut call: ContractCall<'t>) {
        // The interface of a contract that is held is the contract; `abi` alone names none.
        call.abi = call.abi.and_then(|abi| match self.deployed.get(&*abi) {
            Some(contract) => Some((*contract).into()),
            None => Some(abi).filter(|abi| abi != "abi"),
        });
        if self.seen.insert((call.line, call.function_name.clone(), call.via)) {
            self.calls.push(call);
        }
    }
}

/// The names that hold a contract by its name: `const club = await viem.deployContract("ClubToken")`.
fn deployed<'t>(index: &Index<'t>) -> LookupMap<&'t str, &'t str> {
    let mut contracts = LookupMap::new();
    for (name, value) in index.of(kinds().variable_declarator).filter_map(held) {
        let deploys = |name| matches!(name, "deployContract" | "getContractAt" | "getContractFactory" | "deployProxy");
        if value.is(kinds().call_expression) && callee_name(value).is_some_and(deploys) {
            let contract = first_argument(value).and_then(literal).filter(|contract| is_name(contract));
            contract.map(|contract| contracts.insert(name, contract));
        }
    }
    contracts
}

/// The objects of the module that another can spread: `const league = { address, abi: clubAbi } as const`.
fn module_objects<'t>(index: &Index<'t>) -> LookupMap<&'t str, Node<'t>> {
    let (k, f) = (kinds(), fields());
    let mut objects = LookupMap::new();
    for statement in index.tree.root().named_children() {
        let declaration = if statement.is(k.export_statement) { statement.child(f.declaration) } else { Some(statement) };
        let declaration = declaration.filter(|declaration| declaration.is_one_of(&[k.lexical_declaration, k.variable_declaration]));
        let declared = declaration.into_iter().flat_map(Node::named_children).filter(|declared| declared.is(k.variable_declarator));
        for (name, value) in declared.filter_map(held).filter(|(_, value)| value.is(k.object)) {
            objects.insert(name, value);
        }
    }
    objects
}

/// A name and the value that it is declared with.
fn held<'t>(declarator: Node<'t>) -> Option<(&'t str, Node<'t>)> {
    let name = declarator.child_of(fields().name, kinds().identifier)?;
    Some((name.text(), unwrap(declarator.child(fields().value)?)?))
}

/// The call that an object with `functionName` stands for. Without an interface and without a function of the library around it
/// `args` has to stand beside the name.
///
// port: src/extractors/plugins/javascript/contract-calls.ts#CONTRACT_CALLEE@4da259bbeecf
fn by_options<'t>(index: &Index<'t>, pair: Node<'t>, objects: &LookupMap<&'t str, Node<'t>>) -> Option<ContractCall<'t>> {
    let (k, f) = (kinds(), fields());
    if key_of(pair) != Some("functionName") {
        return None;
    }
    let name = literal(pair.child(f.value)?).filter(|name| is_name(name))?;
    let object = pair.parent().filter(|object| object.is(k.object))?;
    let abi = abi_of_object(object, objects, 0).filter(|abi| !abi.is_empty());
    let call = object.parent().filter(|around| around.is(k.arguments)).and_then(Node::parent).filter(|call| call.is(k.call_expression));
    let is_of_library = |name: &str| {
        js_regex!(r"^(?:use)?(?:Read|Write|Simulate|Watch)Contracts?(?:Async)?$|^(?:read|write|simulate|estimate|multicall|getContract)\w*$", "i").test(name)
    };
    let via = if abi.is_some() || call.and_then(callee_name).is_some_and(is_of_library) {
        "options"
    } else if object.named_children().any(|member| states(member, "args")) {
        "named"
    } else {
        return None;
    };
    let arguments = object.named_children().find(|member| member.is(k.pair) && key_of(*member) == Some("args"));
    let arguments = arguments.and_then(|arguments| unwrap(arguments.child(f.value)?)).filter(|arguments| arguments.is(k.array));
    Some(ContractCall { function_name: name.into(), abi: abi.map(Text::from), via, line: index.line(pair), argument_count: arguments.and_then(count) })
}

/// The calls on an object that is built from an interface, `getContract({ abi, client })` with it.
fn on_instances<'t>(index: &Index<'t>, objects: &LookupMap<&'t str, Node<'t>>, found: &mut Found<'t>) {
    let (k, f) = (kinds(), fields());
    let mut bound: LookupMap<&str, Option<&str>> = LookupMap::new();
    for (name, value) in index.of(k.variable_declarator).filter_map(held) {
        if value.is(k.new_expression) {
            let class = value.child(f.constructor);
            let class = class.and_then(|class| if class.is(k.member_expression) { class.text_of(f.property) } else { Some(class.text()) });
            if class == Some("Contract") {
                let abi = value.child(f.arguments).and_then(|all| all.named_child(1));
                bound.insert(name, abi.and_then(abi_name));
            }
        } else if value.is(k.call_expression) && callee_name(value) == Some("getContract") {
            let options = first_argument(value).filter(|options| options.is(k.object));
            bound.insert(name, options.and_then(|options| abi_of_object(options, objects, 0)));
        }
    }
    if bound.is_empty() {
        return;
    }
    for call in index.of(k.call_expression) {
        let Some((object, method)) = call.child(f.function).and_then(method_of_contract) else { continue };
        let abi = bound.get(object.text()).filter(|_| object.is(k.identifier));
        if let Some(abi) = abi.filter(|_| !method.is_empty() && !is_of_library_object(method)) {
            found.add(ContractCall {
                function_name: method.into(),
                abi: abi.filter(|abi| !abi.is_empty()).map(Text::from),
                via: "instance",
                line: index.line(call),
                argument_count: call.child(f.arguments).map_or(Some(0), count),
            });
        }
    }
}

/// What a method is called on and its name, past the steps of the library: `token.read.crest()`, `token.sign.staticCall()`.
fn method_of_contract<'t>(callee: Node<'t>) -> Option<(Node<'t>, &'t str)> {
    let (k, f) = (kinds(), fields());
    let object = callee.child(f.object).filter(|_| callee.is(k.member_expression))?;
    let method = callee.text_of(f.property)?;
    if object.is(k.member_expression) {
        let inner = object.text_of(f.property);
        if matches!(inner, Some("read" | "write" | "simulate" | "estimateGas")) {
            return Some((object.child(f.object)?, method));
        }
        if matches!(method, "staticCall" | "estimateGas" | "populateTransaction") {
            return Some((object.child(f.object)?, inner?));
        }
    }
    Some((object, method))
}

/// A method of the object that the library makes, not a function of the contract.
///
// port: src/extractors/plugins/javascript/contract-calls.ts#INSTANCE_NOT_FUNCTIONS@acf2f9e28774
fn is_of_library_object(method: &str) -> bool {
    matches!(
        method,
        "connect"
            | "attach"
            | "getAddress"
            | "deployed"
            | "waitForDeployment"
            | "on"
            | "off"
            | "once"
            | "removeAllListeners"
            | "queryFilter"
            | "interface"
            | "runner"
            | "target"
            | "address"
            | "abi"
            | "read"
            | "write"
            | "simulate"
            | "estimateGas"
            | "events"
            | "getFunction"
            | "getEvent"
            | "listenerCount"
            | "listeners"
            | "emit"
            | "fallback"
            | "then"
            | "catch"
            | "finally"
            | "toString"
            | "toJSON"
    )
}

/// How many values a list has. A spread one leaves that open.
fn count(list: Node<'_>) -> Option<u32> {
    let k = kinds();
    let is_open = list.named_children().any(|item| item.is(k.spread_element));
    (!is_open).then(|| list.named_children().filter(|item| !item.is(k.comment)).count() as u32)
}

/// The text of a literal on one line, or of a template without values in it.
///
// port: src/extractors/plugins/javascript/contract-calls.ts#unquote@d6b6742960dc
fn literal(node: Node<'_>) -> Option<&str> {
    let text = node.text();
    let is_literal = if node.is(kinds().string) { text.len() >= 2 && !text.contains('\n') } else { node.is(kinds().template_string) && !text.contains("${") };
    is_literal.then(|| unquoted(text))
}

/// The value under `as const`, `satisfies`, `await`, `!` and parentheses.
///
// port: src/extractors/plugins/javascript/contract-calls.ts#unwrap@1fb4ac8e7e0c
fn unwrap(mut node: Node<'_>) -> Option<Node<'_>> {
    let k = kinds();
    let around = [k.as_expression, k.satisfies_expression, k.await_expression, k.parenthesized_expression, k.non_null_expression];
    while node.is_one_of(&around) {
        // The value comes before its type.
        node = node.named_children().find(|part| !part.is(k.type_annotation))?;
    }
    Some(node)
}

/// The interface that an expression names: `clubAbi`, the last part of `abis.club`, and the contract before `.abi`.
///
// port: src/extractors/plugins/javascript/contract-calls.ts#abiName@8b964f23f20f
fn abi_name(node: Node<'_>) -> Option<&str> {
    let (k, f) = (kinds(), fields());
    let node = unwrap(node)?;
    if node.is_one_of(&[k.identifier, k.shorthand_property_identifier]) {
        return Some(node.text());
    }
    let property = node.text_of(f.property).filter(|_| node.is(k.member_expression))?;
    match node.child(f.object).filter(|_| property == "abi") {
        Some(object) if object.is(k.identifier) => Some(object.text()),
        Some(object) if object.is(k.member_expression) => object.text_of(f.property),
        _ => Some(property),
    }
}

// port: src/extractors/plugins/javascript/contract-calls.ts#keyOf@dc4a559a55e5
fn key_of(pair: Node<'_>) -> Option<&str> {
    let key = pair.child(fields().key)?;
    Some(if key.is(kinds().string) { unquoted(key.text()) } else { key.text() })
}

/// The interface that an object states, or one of the module that it spreads.
///
// port: src/extractors/plugins/javascript/contract-calls.ts#abiOfObject@97489bc69ce2
fn abi_of_object<'t>(object: Node<'t>, objects: &LookupMap<&'t str, Node<'t>>, depth: u32) -> Option<&'t str> {
    let k = kinds();
    for member in object.named_children() {
        if states(member, "abi") {
            return if member.is(k.pair) { abi_name(member.child(fields().value)?) } else { Some("abi") };
        }
        if member.is(k.spread_element) && depth < 2 {
            let target = member.named_child(0).and_then(unwrap).filter(|target| target.is(k.identifier));
            let spread = target.and_then(|target| objects.get(target.text()));
            let abi = spread.and_then(|spread| abi_of_object(*spread, objects, depth + 1)).filter(|abi| !abi.is_empty());
            if abi.is_some() {
                return abi;
            }
        }
    }
    None
}

/// Whether a member of an object has the key.
///
// port: src/extractors/plugins/javascript/contract-calls.ts#hasKey@7026421b20de
fn states(member: Node<'_>, key: &str) -> bool {
    let k = kinds();
    (member.is(k.pair) && key_of(member) == Some(key)) || (member.is(k.shorthand_property_identifier) && member.text() == key)
}

// port: src/extractors/plugins/javascript/contract-calls.ts#calleeName@54b352435f28
fn callee_name(call: Node<'_>) -> Option<&str> {
    let (k, f) = (kinds(), fields());
    let callee = call.child(f.function)?;
    if callee.is(k.identifier) {
        Some(callee.text())
    } else {
        callee.text_of(f.property).filter(|_| callee.is(k.member_expression))
    }
}

fn first_argument(call: Node<'_>) -> Option<Node<'_>> {
    call.child(fields().arguments)?.named_child(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn calls(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let row = |call: &ContractCall| {
                let count = call.argument_count.map_or("?".to_owned(), |count| count.to_string());
                format!("{} {}.{}/{} {}", call.line, call.abi.as_deref().unwrap_or("-"), call.function_name, count, call.via)
            };
            contract_calls(index).iter().map(row).collect()
        })
    }

    #[test]
    fn options_name_a_function() {
        let text = "const league = { address, abi: clubAbi } as const;
useReadContract({ address, abi: squadAbi, functionName: 'crest', args: [who, /* home */ 2] });
writeContractAsync({ ...league, functionName: 'sign', args: [...ids] });
readContract({ functionName: `title` });
send({ functionName: 'cancelTransfer', args });
log({ functionName: 'onClick' });
use({ abi: deployments.club.abi, functionName: 'stand' });
use({ abi: Club__factory.abi, functionName: 'seat' });
use({ abi, functionName: 'bench' });";
        assert_eq!(
            calls(text),
            [
                "2 squadAbi.crest/2 options",
                "3 clubAbi.sign/? options",
                "4 -.title/? options",
                "5 -.cancelTransfer/? named",
                "7 club.stand/? options",
                "8 Club__factory.seat/? options",
                "9 -.bench/? options"
            ]
        );
    }

    #[test]
    fn an_object_of_an_interface_has_its_functions() {
        let text = "const token = new ethers.Contract(address, clubAbi, signer);
const club = getContract({ abi: (abis.squad as Abi), client });
const held = await viem.deployContract('Stadium'); const gate = new Contract(address, held);
token.sign(to, 1); token.connect(other); token.sell.staticCall(3);
club.read.crest(); club.write.sign([...ids]);
gate.open(); other.open();";
        assert_eq!(
            calls(text),
            ["4 clubAbi.sell/1 instance", "4 clubAbi.sign/2 instance", "5 squad.crest/0 instance", "5 squad.sign/1 instance", "6 Stadium.open/0 instance"]
        );
    }

    #[test]
    fn a_function_is_named_once_in_a_line() {
        assert_eq!(calls("a({ abi: clubAbi, functionName: 'sign' }, { abi: squadAbi, functionName: 'sign' })"), ["1 clubAbi.sign/? options"]);
    }
}
