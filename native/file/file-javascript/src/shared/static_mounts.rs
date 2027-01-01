//! Folders that a server gives out as they are.

use js_regex::js_regex;
use model::Writer;

use crate::index::Index;
use crate::records::{Json, RouteFact};

/// The folders of a file, each with the path that it is given out under: `app.use("/docs", express.static("site"))`.
///
// port: src/extractors/plugins/shared/static-mounts.ts#staticMountFacts@ca5de17dcc42
// port: src/extractors/plugins/shared/static-mounts.ts#STATIC_MOUNT_FACT@a35bc6f8abdb
// port: src/extractors/plugins/shared/static-mounts.ts#STATIC_USE_RE@579ee6737ed0
pub fn static_mount_facts<'t>(index: &Index<'t>) -> Vec<RouteFact<'t>> {
    let text = index.text;
    if !text.contains("express.static(") {
        return Vec::new();
    }
    let mounts = js_regex!(
        r#"\.use\(\s*(?:(['"`])([^'"`]*)\1\s*,\s*)?express\.static\(\s*(?:path\.(?:join|resolve)\([^()]*?,\s*(['"`])([^'"`]+)\3\s*\)|(['"`])([^'"`]+)\5)"#,
        "g"
    );
    let facts = mounts.match_all(text).filter_map(|mount| {
        let written = mount.get(4).or(mount.get(6)).unwrap_or_default();
        let folder = written.strip_prefix("./").unwrap_or(written).trim_end_matches('/');
        if folder.is_empty() || js_regex!(r"^[a-z]+:|^\/", "i").test(folder) {
            return None;
        }
        let data = Writer::text_of(|out| {
            out.object(|out| {
                out.key("prefix").text(mount.get(2).unwrap_or("/"));
                out.key("dir").text(folder);
            });
        });
        let line = index.line_of(mount.start());
        Some(RouteFact { kind: "static-mount", line, data: Json(data), ..RouteFact::default() })
    });
    facts.collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_tree;

    #[test]
    fn a_server_gives_out_folders() {
        let text = "app.use(express.static(path.join(__dirname, './public/')));\napp.use('/docs', express.static(`site`));\napp.use(express.static('/srv'));\napp.use(express.static('./'));";
        with_tree(text, |index| {
            let facts = static_mount_facts(index);
            let told: Vec<_> = facts.iter().map(|fact| (fact.line, &*fact.data.0)).collect();
            assert_eq!(told, [(1, r#"{"prefix":"/","dir":"public"}"#), (2, r#"{"prefix":"/docs","dir":"site"}"#)]);
        });
    }
}
