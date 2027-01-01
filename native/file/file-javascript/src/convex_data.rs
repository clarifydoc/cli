//! What a function of Convex reads and writes.

use file_tree::Node;
use js_regex::{dynamic, escape, js_regex};
use model::without_space;

use crate::records::Text;
use crate::shared::node_helpers::strip_quotes;
use crate::syntax::{fields, kinds, Steps};

pub struct ConvexReference<'t> {
    pub method: Text<'t>,
    pub target: Text<'t>,
}
pub struct ConvexAccess<'t> {
    pub op: Text<'t>,
    pub table: Option<Text<'t>>,
    /// `read` or `write`.
    pub access: &'static str,
    pub chain: Text<'t>,
}

/// The request that a call with a function of the generated `api` stands for: `useQuery(api.clubs.list)`.
///
// port: src/extractors/plugins/javascript/convex-data.ts#convexReference@c62f1beb6f97
pub fn convex_reference<'t>(call: Node<'t>) -> Option<ConvexReference<'t>> {
    let (k, f) = (kinds(), fields());
    let callee = call.child(f.function)?;
    let name = if callee.is(k.identifier) { callee.text() } else { callee.text_of(f.property).filter(|_| callee.is(k.member_expression))? };
    let method = method_of(name)?;
    // A timer takes the time first.
    let place = usize::from(matches!(name, "runAfter" | "runAt"));
    let reference = call.child(f.arguments)?.named_child(place).filter(|reference| reference.is(k.member_expression))?;
    let chain = without_space(reference.text()).replace("?.", ".");
    let path = js_regex!(r"^(?:api|internal)((?:\.[A-Za-z_$][\w$]*){2,})$").first_group(&*chain)?;
    Some(ConvexReference { method: method.into(), target: format!("{PREFIX}{}", &path[1..]).into() })
}

/// What an address of a function begins with.
///
// port: src/extractors/plugins/javascript/routes/convex.ts#CONVEX_PREFIX@b84a489fe9ec
const PREFIX: &str = "/convex/";

/// The method with which a call sends the function that it is given.
///
// port: src/extractors/plugins/javascript/convex-data.ts#REFERENCE_CALLS@d2eb03de3cb9
fn method_of(name: &str) -> Option<&'static str> {
    match name {
        "useQuery" | "usePaginatedQuery" | "useSuspenseQuery" | "preloadQuery" | "fetchQuery" | "runQuery" | "query" | "onUpdate" | "watchQuery" => Some("GET"),
        "useMutation" | "fetchMutation" | "runMutation" | "mutation" | "useAction" | "fetchAction" | "runAction" | "action" | "runAfter" | "runAt" => {
            Some("POST")
        }
        _ => None,
    }
}

/// What a call does with the database of its function: `ctx.db.insert("clubs", …)`.
///
// port: src/extractors/plugins/javascript/convex-data.ts#convexDbAccess@8656ef51d564
// port: src/extractors/plugins/javascript/convex-data.ts#DB_OPS@ab696442d196
pub fn convex_db_access<'t>(call: Node<'t>) -> Option<ConvexAccess<'t>> {
    let (k, f) = (kinds(), fields());
    let callee = call.child_of(f.function, k.member_expression)?;
    // A chain can be long: what the method is called on is asked for first.
    let chain = callee.text_of(f.object).filter(|object| object.ends_with("db")).map(|_| without_space(callee.text()))?;
    let op = js_regex!(r"^(?:[\w$]+\.)?db\.(query|get|insert|patch|replace|delete)$").first_group(&*chain)?;
    let first = call.child(f.arguments).and_then(|all| all.named_child(0));
    let table = match first {
        Some(name) if name.is_one_of(&[k.string, k.template_string]) => {
            // Any other text is for a client of something else: `db.query("SELECT …")`.
            let table = strip_quotes(name.text());
            Some(Text::from(js_regex!(r"^[A-Za-z_]\w*$").test(table).then_some(table)?))
        }
        Some(id) if !matches!(op, "query" | "insert") => table_of_id(call, id),
        _ => None,
    };
    let access = if matches!(op, "query" | "get") { "read" } else { "write" };
    Some(ConvexAccess { chain: format!("ctx.db.{op}").into(), op: op.to_owned().into(), table, access })
}

/// The table that a key is of: from its check (`clubId: v.id("clubs")`), its type (`Id<"clubs">`) or the row it was made with.
///
// port: src/extractors/plugins/javascript/convex-data.ts#idTable@fbe6aad44b09
fn table_of_id<'t>(call: Node<'t>, id: Node<'t>) -> Option<Text<'t>> {
    let (k, f) = (kinds(), fields());
    let text = exported_around(call)?.text();
    let name = if id.is(k.member_expression) { id.text_of(f.property) } else { id.is(k.identifier).then_some(id.text()) };
    let name = escape(name.filter(|name| js_regex!(r"^[\w$]+$").test(*name))?);
    let ways = [
        dynamic(&format!(r#"\b{name}\s*:\s*v\s*\.\s*(?:optional\s*\(\s*)?id\s*\(\s*["'](\w+)["']"#), ""),
        dynamic(&format!(r#"\b{name}\s*\??\s*:\s*Id\s*<\s*["'](\w+)["']\s*>"#), ""),
        dynamic(&format!(r#"\b{name}\s*=\s*await\s+[\w$]+\.db\.insert\s*\(\s*["'](\w+)["']"#), ""),
    ];
    ways.into_iter().flatten().find_map(|way| way.first_group(text)).map(Text::from)
}

/// The exported declaration around a node: `export const close = mutation({ … })`.
///
// port: src/extractors/plugins/javascript/convex-data.ts#enclosingFunctionDeclaration@420deb68d4aa
fn exported_around(node: Node<'_>) -> Option<Node<'_>> {
    let k = kinds();
    let is_exported = |node: &Node| node.parent().and_then(Node::parent).is_some_and(|around| around.is(k.export_statement));
    node.around().find(|around| around.is(k.variable_declarator) && is_exported(around))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn references(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let calls = index.of(kinds().call_expression).filter_map(|call| convex_reference(call));
            calls.map(|call| format!("{} {}", call.method, call.target)).collect()
        })
    }

    fn accesses(text: &str) -> Vec<String> {
        with_tree(text, |index| {
            let calls = index.of(kinds().call_expression).filter_map(|call| convex_db_access(call));
            calls.map(|call| format!("{} {} {} {}", call.chain, call.op, call.table.as_deref().unwrap_or("-"), call.access)).collect()
        })
    }

    #[test]
    fn a_function_of_the_generated_api_is_a_request() {
        let text = "useQuery(api.clubs.list, {}); convex.mutation(internal.league\n  ?.players.sign); s.runAfter(0, internal.clubs.close);
useQuery(api.clubs); useQuery(other.clubs.list); send(api.clubs.list); runAt(api.clubs.list);";
        assert_eq!(references(text), ["GET /convex/clubs.list", "POST /convex/league.players.sign", "POST /convex/clubs.close"]);
    }

    #[test]
    fn a_call_on_the_database_names_its_table() {
        let text = "export const close = mutation({ args: { clubId: v.id('clubs') }, handler: async (ctx, args) => {
  const player = await ctx.db.insert('players', {}); await ctx.db.patch(player, {}); await ctx.db.delete(args.clubId);
  await ctx.db.query('SELECT 1'); await db.query(`matches`); await ctx.db.get(unknown); await ctx.db.get(find());
} });
export const show = query({ handler: (ctx, { coach }: { coach?: Id<\"coaches\"> }) => ctx.db.get(coach) });
const none = (ctx, id: Id<'clubs'>) => ctx.db.get(id);";
        assert_eq!(
            accesses(text),
            [
                "ctx.db.insert insert players write",
                "ctx.db.patch patch players write",
                "ctx.db.delete delete clubs write",
                "ctx.db.query query matches read",
                "ctx.db.get get - read",
                "ctx.db.get get - read",
                "ctx.db.get get coaches read",
                "ctx.db.get get - read"
            ]
        );
    }
}
