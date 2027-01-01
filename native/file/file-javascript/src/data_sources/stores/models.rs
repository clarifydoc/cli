//! Whether a call on an object is one on a table: what the names of its chain say, and what the file loads.

use file_tree::Node;
use js_regex::js_regex;
use model::trim;

use super::{chain_head, is_model_like_root};
use crate::call_verb::argument_nodes;
use crate::data_sources::requests::{chain_has_orm_evidence, literal_string};
use crate::index::Index;
use crate::records::Text;
use crate::syntax::{fields, kinds, Steps};

/// A method of an ORM that changes rows.
///
// port: src/extractors/plugins/javascript/data-sources.ts#ORM_WRITE_METHODS@d64146c8c384
fn writes(method: &str) -> bool {
    matches!(
        method,
        "create"
            | "createMany"
            | "update"
            | "updateMany"
            | "upsert"
            | "delete"
            | "deleteMany"
            | "save"
            | "remove"
            | "destroy"
            | "bulkCreate"
            | "bulkUpdate"
            | "bulkDelete"
            | "findByIdAndUpdate"
            | "findByIdAndDelete"
            | "findByIdAndRemove"
            | "findOneAndUpdate"
            | "findOneAndDelete"
            | "findOneAndRemove"
            | "findOneAndReplace"
            | "updateOne"
            | "deleteOne"
            | "replaceOne"
            | "insertMany"
            | "bulkWrite"
            | "insert"
            | "del"
            | "firstOrCreate"
            | "updateOrCreate"
            | "fetchOrCreateMany"
            | "updateOrCreateMany"
    )
}

/// A method that nothing but an ORM has. All those that write are.
///
// port: src/extractors/plugins/javascript/data-sources.ts#ORM_METHODS@39834734f55a
pub fn is_method(method: &str) -> bool {
    writes(method)
        || matches!(
            method,
            "findUnique"
                | "findFirst"
                | "findMany"
                | "count"
                | "aggregate"
                | "groupBy"
                | "findOne"
                | "findAll"
                | "findByPk"
                | "findOrCreate"
                | "findById"
                | "countDocuments"
                | "estimatedDocumentCount"
                | "distinct"
                | "findOrFail"
                | "findByOrFail"
                | "firstOrFail"
                | "findManyBy"
                | "where"
                | "leftJoin"
                | "rightJoin"
        )
}

// port: src/extractors/plugins/javascript/data-sources.ts#ormAccessKind@c0c573015051
pub fn access_of(method: &str) -> Option<&'static str> {
    if writes(method) {
        Some("write")
    } else {
        (is_method(method) || matches!(method, "all" | "findBy")).then_some("read")
    }
}

/// A method of a document that was loaded or made.
///
// port: src/extractors/plugins/javascript/data-sources.ts#DOCUMENT_WRITES@9cae1ac70ed2
pub fn writes_document(method: &str) -> bool {
    matches!(method, "save" | "remove" | "deleteOne" | "updateOne" | "destroy")
}

/// The model of the document that a variable holds: `new Club({…})`, `await Club.findById(id)`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#localDocumentModel@c564b18b4767
// port: src/extractors/plugins/javascript/data-sources.ts#DOCUMENT_LOADS@11b8bc19de6e
pub fn model_of_document<'t>(index: &Index<'t>, node: Node<'t>, name: &str) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let scopes = [k.function_declaration, k.function_expression, k.arrow_function, k.method_definition, k.program];
    let scope = node.around().find(|around| around.is_one_of(&scopes))?;
    let declarator = index.below(scope, k.variable_declarator).find(|declarator| declarator.text_of(f.name) == Some(name))?;
    let mut value = declarator.child(f.value)?;
    if value.is(k.await_expression) {
        value = value.named_child(0)?;
    }
    let is_class = |name: &Node| name.is(k.identifier) && name.text().starts_with(|c: char| c.is_ascii_uppercase());
    if value.is(k.new_expression) {
        return value.child(f.constructor).filter(is_class).map(|class| class.text().into());
    }
    let mut callee = value.is(k.call_expression).then(|| value.child(f.function)).flatten()?;
    while let Some(before) = callee.is(k.member_expression).then(|| callee.child_of(f.object, k.call_expression)).flatten() {
        callee = before.child(f.function)?;
    }
    let loads = js_regex!(r"^(?:findById|findOne|findByPk|findOrCreate|create|findOneAndUpdate|findByIdAndUpdate|build)$");
    let loads = callee.is(k.member_expression) && loads.test(callee.text_of(f.property).unwrap_or_default());
    loads.then(|| callee.child(f.object)).flatten().filter(is_class).map(|model| model.text().into())
}

/// Whether anything says that a chain with a common verb is one on a database: what the file loads, the names in the chain, or a
/// model at its beginning.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.hasOrmEvidence@470e2bd637f3
pub fn has_evidence(index: &Index, chain: &str) -> bool {
    let loaded = index.imported_databases();
    let parts: Vec<&str> = chain.split('.').map(trim).collect();
    if loaded.orm || chain_has_orm_evidence(&parts) {
        return true;
    }
    let root = js_regex!(r"^this$").replace(parts[0], parts.get(1).copied().unwrap_or_default());
    if loaded.models.contains(&*root) {
        return true;
    }
    let is_client = js_regex!(r"(?:API|Api|Service|Client|Store|Helper|Utils?|Wrapper|View)$");
    is_model_like_root(&root) && !is_client.test(&*root) && !loaded.names.contains(&*root)
}

/// Whether a chain ends in a part of a handle that changes the tables themselves.
///
// port: src/extractors/plugins/javascript/data-sources.ts#SCHEMA_API_HEAD@eccc0a0db2c7
pub fn is_of_schema(chain: &str) -> bool {
    js_regex!(r"\.(?:migrate\.(?:make|latest|rollback|up|down|list|status|currentVersion|unlock|forceFreeMigrationsLock)|seed\.(?:make|run)|schema\.(?:table|raw|withSchema|(?:create|alter|drop|rename|refresh|has)(?:Materialized)?(?:Table|Column|View|Index|Schema|Type)\w*))$")
        .test(&*chain_head(chain))
}

/// Whether a call on a handle asks nothing of the database: it builds a text, or is a method of the value that a member holds.
///
// port: src/extractors/plugins/javascript/data-sources.ts#isHandleValueCall@90c330f5fd54
// port: src/extractors/plugins/javascript/data-sources.ts#PRISMA_CHAIN@9464e58c2b68
pub fn is_of_value<'t>(index: &Index<'t>, chain: &str, call: Node<'t>) -> bool {
    let head = &*chain_head(chain);
    if of_member(head) {
        return true;
    }
    let joins = js_regex!(r"\.[\w$]+\.join$").test(head);
    if !joins && !builds(head) {
        return false;
    }
    let argument = argument_nodes(index, first_call(call)).first().copied();
    if joins {
        let separator = literal_string(index, argument);
        return argument.is_none() || separator.is_some_and(|separator| !js_regex!(r"^[A-Za-z_][\w.]*$").test(&*separator));
    }
    if head.ends_with(".fn.count") && argument.is_none_or(|argument| argument.is(kinds().object)) {
        return false;
    }
    !js_regex!(r"(?:^|\.)_?prisma\w*\.", "i").test(head)
}

// port: src/extractors/plugins/javascript/data-sources.ts#MEMBER_VALUE_HEAD@42f984d30247
fn of_member(head: &str) -> bool {
    js_regex!(r"\.[\w$]+\.(?:bind|then|catch|finally|split|trim|startsWith|endsWith|mock[A-Z]\w*|mock\.(?:calls|results)\.\w+)$").test(head)
}

// port: src/extractors/plugins/javascript/data-sources.ts#SQL_BUILDER_HEAD@cd41800872cf
fn builds(head: &str) -> bool {
    js_regex!(r"(?:^|\.)(?:pgp\.helpers\.\w+|\w+\.fn\.(?:agg|any|avg|coalesce|count|countAll|jsonAgg|max|min|sum|toJson|now|uuid|uuidToBin|binToUuid))$")
        .test(head)
}

/// The call that a chain begins with.
///
// port: src/extractors/plugins/javascript/data-sources.ts#firstCallOfChain@31434697dabf
fn first_call(call: Node<'_>) -> Node<'_> {
    let (k, f) = (kinds(), fields());
    let mut first = call;
    let mut receiver = call.child(f.function);
    while let Some(member) = receiver.filter(|receiver| receiver.is(k.member_expression)) {
        receiver = member.child(f.object);
        if let Some(before) = receiver.filter(|receiver| receiver.is(k.call_expression)) {
            first = before;
            receiver = before.child(f.function);
        }
    }
    first
}
