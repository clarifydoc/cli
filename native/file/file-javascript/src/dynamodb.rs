//! The tables of DynamoDB.

use file_tree::Node;
use js_regex::{dynamic, escape, js_regex};
use model::trim;

use crate::index::Index;
use crate::records::Text;
use crate::shared::node_helpers::{literal_string, strip_quotes};
use crate::syntax::{fields, kinds, Steps};

pub struct DynamoAccess<'t> {
    pub name: Text<'t>,
    /// `read` or `write`.
    pub access: &'static str,
    pub table: Option<Text<'t>>,
    pub env: Option<Text<'t>>,
}

/// What a request to DynamoDB reads or writes: `client.get({ TableName })`, `new GetCommand({ TableName })`.
///
// port: src/extractors/plugins/javascript/dynamodb.ts#dynamoAccess@d5ae8da853e8
// port: src/extractors/plugins/javascript/dynamodb.ts#COMMANDS@fdb1c7e52171
// port: src/extractors/plugins/javascript/dynamodb.ts#OPS@d06dcf6ff8b6
pub fn dynamo_access<'t>(index: &Index<'t>, node: Node<'t>) -> Option<DynamoAccess<'t>> {
    let (k, f) = (kinds(), fields());
    let (label, reads) = if node.is(k.new_expression) {
        let command = node.text_of(f.constructor)?;
        let verb = js_regex!(r"^(Get|Put|Update|Delete|Query|Scan)(?:Item)?Command$").first_group(command)?;
        (command, matches!(verb, "Get" | "Query" | "Scan"))
    } else if node.is(k.call_expression) {
        let verb = node.child_of(f.function, k.member_expression)?.text_of(f.property)?;
        if !matches!(verb, "get" | "query" | "scan" | "put" | "update" | "delete") {
            return None;
        }
        (verb, matches!(verb, "get" | "query" | "scan"))
    } else {
        return None;
    };
    let request = request_object(node.child(f.arguments)?.named_child(0)?)?;
    let (table, env) = match table_of(index, table_name_value(request)?)? {
        Named::Table(table) => (Some(table), None),
        Named::Setting(name) => (None, Some(name)),
    };
    Some(DynamoAccess { name: ["DynamoDB: ", label].concat().into(), access: if reads { "read" } else { "write" }, table, env })
}

/// What the name of a table is: written out, or in a setting of the environment.
enum Named<'t> {
    Table(Text<'t>),
    Setting(Text<'t>),
}

/// A value, or a constant of the file that holds it.
///
// port: src/extractors/plugins/javascript/dynamodb.ts#tableOf@5d0c83f4a1d6
fn table_of<'t>(index: &Index<'t>, value: Node<'t>) -> Option<Named<'t>> {
    if let Some(table) = literal_string(index, Some(value), false, false).filter(|table| !table.is_empty()) {
        return Some(Named::Table(table));
    }
    let written = value.text();
    if let Some(setting) = setting(trim(written)) {
        return Some(Named::Setting(setting));
    }
    if !value.is(kinds().identifier) {
        return None;
    }
    let name = escape(written);
    let declares = dynamic(&format!(r"(?:const|let|var)\s+{name}\s*(?::[^=]+)?=\s*([^;\n]+)"), "g").ok()?;
    let mut declared = declares.match_all(index.text);
    // A name that is declared twice names nothing: which of the two is meant is not asked.
    if let (Some(declared), None) = (declared.next(), declared.next()) {
        let declared = trim(declared.get(1)?);
        if let Some(text) = js_regex!(r#"^(['"])([^'"\n]*)\1$"#).exec(declared, 0) {
            return Some(Named::Table(text.get(2)?.into()));
        }
        if let Some(setting) = setting(declared) {
            return Some(Named::Setting(setting));
        }
    }
    let taken = dynamic(&format!(r"(?:const|let|var)\s*\{{[^}}:]*\b{name}\b[^}}:]*\}}\s*=\s*process\.env\b"), "").ok()?;
    taken.test(index.text).then(|| Named::Setting(written.into()))
}

/// The name of the setting that is read: `process.env.CLUBS_TABLE`.
///
// port: src/extractors/plugins/javascript/dynamodb.ts#ENV_RE@4e85d38a129d
fn setting(text: &str) -> Option<Text<'_>> {
    let read = js_regex!(r#"^process\.env\.([A-Za-z_]\w*)\s*(?:!|\s+as\s+string)?$|^process\.env\[['"]([^'"]+)['"]\]\s*(?:!|\s+as\s+string)?$"#);
    read.exec(text, 0)?.first_of(1..=2).map(Text::from)
}

/// The object of a request, written out or declared by a statement of a block around it.
///
// port: src/extractors/plugins/javascript/dynamodb.ts#requestObject@c55c3712d069
fn request_object<'t>(argument: Node<'t>) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    if !argument.is(k.identifier) {
        return Some(argument).filter(|argument| argument.is(k.object));
    }
    let declaration = |statement: Node<'t>| {
        if statement.is(k.export_statement) {
            statement.named_child(0)
        } else {
            Some(statement).filter(|it| it.is_one_of(&[k.lexical_declaration, k.variable_declaration]))
        }
    };
    let object = |declared: Node<'t>| {
        let is_it = declared.is(k.variable_declarator) && declared.text_of(f.name) == Some(argument.text());
        declared.child_of(f.value, k.object).filter(|_| is_it)
    };
    let blocks = argument.ancestors().filter(|around| around.is_one_of(&[k.statement_block, k.program]));
    let declarations = blocks.flat_map(Node::named_children).filter_map(declaration);
    declarations.flat_map(Node::named_children).find_map(object)
}

// port: src/extractors/plugins/javascript/dynamodb.ts#tableNameValue@067fcbd523ec
fn table_name_value(request: Node<'_>) -> Option<Node<'_>> {
    let (k, f) = (kinds(), fields());
    let key = |pair: Node<'_>| pair.child(f.key).is_some_and(|key| (if key.is(k.string) { strip_quotes(key.text()) } else { key.text() }) == "TableName");
    request.children().filter(|member| member.is(k.pair)).find(|pair| key(*pair))?.child(f.value)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn requests(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let found = index.tree.nodes().filter_map(|node| dynamo_access(index, node));
            found.map(|it| format!("{} {} {} {}", it.name, it.access, it.table.as_deref().unwrap_or("-"), it.env.as_deref().unwrap_or("-"))).collect()
        })
    }

    #[test]
    fn a_request_names_its_table() {
        let text = "const TABLE = 'clubs'; const SQUADS = process.env.SQUADS_TABLE!; const { COACHES } = process.env;
let twice = 'a'; { let twice = 'b' }
db.get({ TableName: 'players' }); db.put({ 'TableName': TABLE }); send(new ScanCommand({ TableName: SQUADS }));
send(new UpdateItemCommand({ TableName: process.env['SEATS'] })); db.delete({ TableName: COACHES });
db.get({ TableName: twice }); db.get({ Key: 1 }); db.find({ TableName: 'players' }); new OtherCommand({ TableName: 'players' });";
        assert_eq!(
            requests(text),
            [
                "DynamoDB: get read players -",
                "DynamoDB: put write clubs -",
                "DynamoDB: ScanCommand read - SQUADS_TABLE",
                "DynamoDB: UpdateItemCommand write - SEATS",
                "DynamoDB: delete write - COACHES"
            ]
        );
    }

    #[test]
    fn a_request_can_be_held() {
        let text = "export const far = { TableName: 'clubs' };
function load() { const near = { TableName: `players` }; if (x) { db.query(near); db.query(far); db.query(none); } }";
        assert_eq!(requests(text), ["DynamoDB: query read players -", "DynamoDB: query read clubs -"]);
    }
}
