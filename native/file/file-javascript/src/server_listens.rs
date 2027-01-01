//! The ports that a server listens on.

use file_tree::Node;
use js_regex::js_regex;
use lookup::LookupMap;
use model::without_space;

use crate::index::Index;
use crate::records::ServerListen;
use crate::shared::node_helpers::{given, unquoted};
use crate::syntax::{fields, kinds, Steps};

/// What a value makes.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Made {
    Http,
    Tcp,
    Other,
}

/// The servers that a file starts: `express().listen(4142)`, and `app.listen(PORT)` with an app of another file. One without a
/// port is open: the environment sets it. A server of plain sockets and a listener that is called back are none.
///
// port: src/extractors/plugins/javascript/server-listens.ts#extractServerListens@ea75393a90ca
pub fn extract_server_listens(index: &Index) -> Vec<ServerListen> {
    let (k, f) = (kinds(), fields());
    if !js_regex!(r"\.listen\s*\(").test(index.text) {
        return Vec::new();
    }
    let bare = if js_regex!(r#"['"](?:node:)?(?:net|tls)['"]"#).test(index.text) { Made::Other } else { Made::Http };
    let mut made: LookupMap<&str, Made> = LookupMap::new();
    let mut numbers: LookupMap<&str, Option<u32>> = LookupMap::new();
    for declaration in index.of(k.variable_declarator) {
        let (Some(name), Some(value)) = (declaration.child_of(f.name, k.identifier), declaration.child(f.value)) else { continue };
        made.insert(name.text(), made_by(Some(value), bare));
        let around = declaration.parent();
        let is_const = around.is_some_and(|around| around.child_at(0).is_some_and(|word| word.text() == "const"));
        if is_const && value.is(k.number) && around.and_then(Node::parent).is_some_and(|outer| outer.is(k.program)) {
            numbers.insert(name.text(), port(value.text()));
        }
    }
    for assignment in index.of(k.assignment_expression) {
        let Some(left) = assignment.child_of(f.left, k.identifier) else { continue };
        let what = made_by(assignment.child(f.right), bare);
        if what != Made::Other {
            made.insert(left.text(), what);
        }
    }
    let mut listens = Vec::new();
    for call in index.of(k.call_expression) {
        let callee = call.child_of(f.function, k.member_expression).filter(|callee| callee.text_of(f.property) == Some("listen"));
        let Some(callee) = callee else { continue };
        let receiver = callee.child(f.object);
        let what = match receiver.filter(|receiver| receiver.is(k.identifier)) {
            Some(name) => made.get(name.text()).copied().unwrap_or(Made::Other),
            None => made_by(receiver, bare),
        };
        let first = given(call).next();
        let port = first.and_then(|first| port_of(first, &numbers));
        let is_called_back = first.is_none_or(|first| first.is_one_of(&[k.arrow_function, k.function_expression]) || (first.is(k.string) && port.is_none()));
        if what == Made::Http || (what == Made::Other && !is_called_back) {
            listens.push(ServerListen { line: index.line(call), port });
        }
    }
    listens
}

fn made_by(value: Option<Node>, bare: Made) -> Made {
    let (k, f) = (kinds(), fields());
    let Some(value) = value.and_then(|value| value.under(&[k.await_expression, k.parenthesized_expression])) else { return Made::Other };
    if value.is(k.new_expression) {
        return if value.text_of(f.constructor) == Some("Koa") { Made::Http } else { Made::Other };
    }
    let Some(factory) = Some(value).filter(|value| value.is(k.call_expression)).and_then(|call| call.text_of(f.function)) else { return Made::Other };
    let factory = &*without_space(factory);
    if factory == "createServer" {
        bare
    } else if js_regex!(r"^(?:net|tls|dgram)\.create(?:Server|Socket)$").test(factory) {
        Made::Tcp
    } else if js_regex!(r"^(?:express|fastify|Fastify|polka|restify\.createServer|https?\.create(?:Secure)?Server|http2\.create(?:Secure)?Server|createSecureServer|NestFactory\.create(?:<[^>]*>)?|connect)$").test(factory) {
        Made::Http
    } else {
        Made::Other
    }
}

/// A port that is written there, or that of a constant of the file.
fn port_of(node: Node, numbers: &LookupMap<&str, Option<u32>>) -> Option<u32> {
    let (k, f) = (kinds(), fields());
    let mut node = node;
    while node.is(k.object) {
        let is_port = |pair: &Node| pair.is(k.pair) && pair.text_of(f.key).is_some_and(|key| without_quotes(key) == "port");
        node = node.named_children().find(is_port)?.child(f.value)?;
    }
    if node.is(k.number) {
        port(node.text())
    } else if node.is(k.string) {
        Some(unquoted(node.text())).filter(|digits| !digits.is_empty() && digits.bytes().all(|digit| digit.is_ascii_digit())).and_then(port)
    } else if node.is(k.identifier) {
        *numbers.get(node.text())?
    } else {
        None
    }
}

/// `replace(/^['"]|['"]$/g, "")`.
pub fn without_quotes(text: &str) -> &str {
    let text = text.strip_prefix(['\'', '"']).unwrap_or(text);
    text.strip_suffix(['\'', '"']).unwrap_or(text)
}

/// `Number(text)`, where that is a port.
fn port(text: &str) -> Option<u32> {
    let radix = |digits: &str, radix| u64::from_str_radix(digits, radix).ok().map(|number| number as f64);
    let lower = text.to_ascii_lowercase();
    let number = match lower.get(..2) {
        Some("0x") => radix(&lower[2..], 16),
        Some("0o") => radix(&lower[2..], 8),
        Some("0b") => radix(&lower[2..], 2),
        _ => lower.parse::<f64>().ok(),
    }?;
    (number.fract() == 0.0 && number > 0.0 && number < 65536.0).then_some(number as u32)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    fn read(text: &str) -> Vec<(u32, Option<u32>)> {
        with_tree(text, |index| extract_server_listens(index).into_iter().map(|listen| (listen.line, listen.port)).collect())
    }

    #[test]
    fn a_server_listens_on_a_port() {
        assert_eq!(read("const PITCH = 0x102E;\nconst app = express();\napp.listen(PITCH)"), [(3, Some(4142))]);
        assert_eq!(read("http.createServer(app).listen({ host, 'port': '4142' })"), [(1, Some(4142))]);
        assert_eq!(read("let app; app = await (new Koa()); app.listen()"), [(1, None)]);
        assert_eq!(read("app.listen(process.env.PORT ?? 4142); app.listen(70000); app.listen(1e3)"), [(1, None), (1, None), (1, Some(1000))]);
        assert_eq!(read("function run() { const PITCH = 4142; app.listen(PITCH) }"), [(1, None)]);
        assert_eq!(read("createServer(kick).listen(() => {})"), [(1, None)]);
    }

    #[test]
    fn a_listener_and_a_plain_socket_are_no_server() {
        assert_eq!(read("history.listen(club => 1); league.listen('goal', kick); league.listen()"), []);
        assert_eq!(read("import net from 'net'; net.createServer().listen(4142); createServer().listen('goal')"), []);
        assert_eq!(read("const club = net.createServer(); club.listen(4142)"), []);
    }
}
