//! Clients that Kubb generates: what its configuration says of the specification and the folder they are written to.

use file_tree::Node;
use js_regex::js_regex;
use model::posix;

use crate::index::Index;
use crate::node_utils::pairs_of;
use crate::records::{GeneratedClient, GeneratedOutput, Text};
use crate::shared::node_helpers::literal_string;
use crate::syntax::{fields, kinds, Steps};

/// The objects of `kubb.config.ts` that name what is read and where the result goes.
///
// port: src/extractors/plugins/javascript/kubb.ts#extractKubbConfigs@d4946609006b
// port: src/extractors/plugins/javascript/kubb.ts#CONFIG_FILE@f808c25995bd
pub fn extract_kubb_configs<'t>(index: &Index<'t>) -> Vec<GeneratedClient<'t>> {
    if !js_regex!(r"(?:^|\/)kubb\.config\.[cm]?[jt]s$").test(index.file.path) || !index.text.contains("input") {
        return Vec::new();
    }
    let folder = posix::dirname(index.file.path);
    let mut clients = Vec::new();
    // An object inside a configuration is a part of it.
    let mut end = 0;
    for object in index.of(kinds().object) {
        if object.start() < end {
            continue;
        }
        let pairs = pairs_of(index, object);
        let value = |key: &str| pairs.iter().find(|(name, _)| *name == key).map(|(_, value)| *value);
        let path = |key| path_of(index, value(key)?).filter(|path| !path.is_empty());
        let (Some(input), Some(output)) = (path("input"), path("output")) else { continue };
        if js_regex!(r"^[a-z]+:\/\/", "i").test(&*input) {
            continue;
        }
        end = object.end();
        let base = join_path(folder, literal(index, value("root")).as_deref().unwrap_or("."));
        let root = join_path(&base, &output);
        let plugins = value("plugins").filter(|plugins| plugins.is(kinds().array));
        let outputs: Vec<_> = plugins.into_iter().flat_map(Node::named_children).filter_map(|plugin| output_of(index, plugin, &root)).collect();
        if !outputs.is_empty() {
            clients.push(GeneratedClient {
                generator: "kubb".into(),
                spec: join_path(&base, &input).into(),
                root: root.into(),
                outputs,
                line: index.line(object),
            });
        }
    }
    clients
}

/// The folder that a plugin writes one module for each operation to.
fn output_of<'t>(index: &Index<'t>, plugin: Node<'t>, root: &str) -> Option<GeneratedOutput<'t>> {
    let (k, f) = (kinds(), fields());
    let (kind, usual) = written_by(plugin.text_of(f.function).filter(|_| plugin.is(k.call_expression))?)?;
    let options = plugin.child(f.arguments).and_then(|all| all.named_child(0)).filter(|options| options.is(k.object));
    let output = options.and_then(|options| pairs_of(index, options).into_iter().find(|(key, _)| key == "output"));
    let folder = output.and_then(|(_, output)| path_of(index, output));
    Some(GeneratedOutput { dir: join_path(root, folder.as_deref().unwrap_or(usual)).into(), kind })
}

/// What a plugin writes, and the folder it takes if it is told none.
///
// port: src/extractors/plugins/javascript/kubb.ts#OUTPUT_PLUGINS@db1ab564ed41
fn written_by(plugin: &str) -> Option<(&'static str, &'static str)> {
    match plugin {
        "pluginClient" => Some(("client", "clients")),
        "pluginReactQuery" | "pluginVueQuery" | "pluginSvelteQuery" | "pluginSolidQuery" | "pluginSwr" => Some(("hook", "hooks")),
        _ => None,
    }
}

// port: src/extractors/plugins/javascript/kubb.ts#stringOf@290b6bb84ae8
fn literal<'t>(index: &Index<'t>, node: Option<Node<'t>>) -> Option<Text<'t>> {
    literal_string(index, node, false, false)
}

/// A path is written alone or as `{ path }`.
///
// port: src/extractors/plugins/javascript/kubb.ts#pathOf@67260c80008f
fn path_of<'t>(index: &Index<'t>, node: Node<'t>) -> Option<Text<'t>> {
    if !node.is(kinds().object) {
        return literal(index, Some(node));
    }
    literal(index, pairs_of(index, node).into_iter().find(|(key, _)| key == "path").map(|(_, path)| path))
}

// port: src/extractors/plugins/javascript/kubb.ts#joinPath@1261fc5eb8d9
fn join_path(folder: &str, path: &str) -> String {
    let joined = posix::join(folder, path);
    let joined = joined.trim_end_matches('/');
    if joined == "." {
        String::new()
    } else {
        joined.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{read, Grammar};
    use file_core::File;

    fn clients(path: &str, text: &str) -> Vec<String> {
        let tree = read(Grammar::TypeScript, text).expect("there is a tree");
        let file = File { path, ..File::default() };
        let index = Index::new(&file, &tree, "typescript", false);
        let outputs = |client: &GeneratedClient| client.outputs.iter().map(|output| format!(" {}:{}", output.kind, output.dir)).collect::<String>();
        extract_kubb_configs(&index).iter().map(|client| format!("{} {} {}{}", client.line, client.spec, client.root, outputs(client))).collect()
    }

    const CONFIG: &str = "export default defineConfig([
  { root: './league', input: { path: './spec.yaml' }, output: { path: './src/api/' }, plugins: [pluginOas(), pluginClient(), pluginSwr({ output: { path: './swr' } })] },
  { input: '../clubs.json', output: 'gen', plugins: [pluginReactQuery({ output: 'queries' }), other] },
  { input: { path: 'https://league.example/spec.json' }, output: 'far', plugins: [pluginClient()] },
  { input: 'a.json', output: 'none', plugins: [] },
])";

    #[test]
    fn a_configuration_names_what_is_written() {
        assert_eq!(
            clients("web/kubb.config.ts", CONFIG),
            [
                "2 web/league/spec.yaml web/league/src/api client:web/league/src/api/clients hook:web/league/src/api/swr",
                "3 clubs.json web/gen hook:web/gen/queries"
            ]
        );
        assert_eq!(clients("kubb.config.mjs", CONFIG)[1], "3 ../clubs.json gen hook:gen/queries");
        assert_eq!(clients("web/other.config.ts", CONFIG), [""; 0]);
    }

    /// What stands inside a configuration is a part of it, what stands around it is none.
    #[test]
    fn a_configuration_can_be_a_value() {
        let text = "const all = { team: { input: 'a.json', output: 'b', plugins: [pluginVueQuery({ input: 'c', output: 'd', plugins: [pluginSwr()] })] } }";
        assert_eq!(clients("kubb.config.js", text), ["1 a.json b hook:b/d"]);
    }
}
