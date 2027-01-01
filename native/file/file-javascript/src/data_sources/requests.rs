//! Requests: who sends one, and to which address.
//!
//! [`urls`] reads the address that an argument stands for, over the values that names hold ([`names`]) and the templates they
//! are put together from ([`templates`]). The cases of the walk ask it: calls of a client ([`calls`], [`clients`]), objects that
//! describe a request ([`descriptors`]), and what loads something when it is made ([`loaders`]).

mod bodies;
mod calls;
mod clients;
mod descriptors;
mod facts;
mod loaders;
mod names;
mod receivers;
mod templates;
#[cfg(test)]
mod tests;
mod urls;

use file_tree::Node;
use js_regex::js_regex;
use model::trim;

use crate::data_sources::stores::ds;
use crate::index::{Index, Names};
use crate::node_utils::is_name;
use crate::packages::npm_packages;
use crate::records::{DataSource, Text};
use crate::shared::node_helpers::{self, strip_quotes};
use crate::syntax::{fields, kinds, Steps};

pub use calls::http_request;
pub use clients::{convex_call, http_resource_call, rtk_call, trpc_call};
pub use descriptors::request_descriptors;
pub use facts::RequestFacts;
pub use loaders::{dynamo_row, loader_request_row, sdk_command};
pub use names::declared_param_in_scope;
pub use receivers::is_injected_fetch;

/// What a file loads that tells of a database.
#[derive(Default)]
pub struct ImportEvidence<'t> {
    pub orm: bool,
    /// Every name that something loaded has.
    pub names: Names<'t>,
    /// Those of models, loaded or declared.
    pub models: Names<'t>,
    /// Those that come from files of the project, and not from a package.
    pub project_names: Names<'t>,
}

/// What the case of a request has done with a call.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Requested {
    No,
    /// It has a row, and is looked at as something else too.
    Row,
    /// Nothing else is to be said of it.
    Whole,
}

const EXTRACTED: &str = "EXTRACTED";
const INFERRED: &str = "INFERRED";

/// The names of methods that are verbs of HTTP. `delete` is a word of the language, so clients say `del` too.
///
// port: src/extractors/plugins/javascript/data-sources.ts#HTTP_VERBS@9aad630647fc
const HTTP_VERBS: [&str; 6] = ["get", "post", "put", "patch", "delete", "del"];

/// An address that an argument stands for.
#[derive(Clone)]
pub struct ResolvedUrl<'t> {
    pub url: Text<'t>,
    /// The other addresses that it can be.
    pub alternatives: Vec<Text<'t>>,
    /// Whether one question of the function decides between them.
    pub choice: bool,
    /// The setting that holds the beginning of it.
    pub base_env: Option<Text<'t>>,
    pub confidence: &'static str,
}

impl<'t> ResolvedUrl<'t> {
    fn of(url: impl Into<Text<'t>>, confidence: &'static str) -> Self {
        ResolvedUrl { url: url.into(), alternatives: Vec::new(), choice: false, base_env: None, confidence }
    }

    /// One that is sure unless a hole is left in it.
    fn written(url: Text<'t>) -> Self {
        let confidence = if url.contains("${") { INFERRED } else { EXTRACTED };
        Self::of(url, confidence)
    }
}

/// The address that an argument of a request stands for.
pub fn resolve_url_arg<'t>(index: &Index<'t>, node: Node<'t>) -> Option<ResolvedUrl<'t>> {
    urls::Urls::of(index).resolve(node)
}

/// A request that stands at a node.
fn request<'t>(index: &Index<'t>, node: Node<'t>, name: Text<'t>, target: Option<Text<'t>>) -> DataSource<'t> {
    DataSource { kind: "api-call", name, target, line: index.line(node), column: Some(index.column(node)), ..DataSource::default() }
}

/// What is read of the settings of the process: `process.env.PORT`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.visitNode@85aa33144ee1
pub fn environment<'t>(index: &Index<'t>, node: Node<'t>, sources: &mut Vec<DataSource<'t>>) {
    let f = fields();
    let Some(object) = node.child(f.object).filter(|object| matches!(object.end() - object.start(), 11 | 15)) else { return };
    if matches!(object.text(), "process.env" | "import.meta.env") {
        let name = node.text_of(f.property).unwrap_or("ENV").into();
        sources.push(ds(DataSource { kind: "env", name, target: Some(node.text().into()), line: index.line(node), ..DataSource::default() }));
    }
}

/// `(this.constructor as any)` without the cast.
///
// port: src/extractors/plugins/javascript/data-sources.ts#uncastConstructor@bd6ceefc1694
// port: src/extractors/plugins/javascript/data-sources.ts#CAST_CONSTRUCTOR@ae3d1e4af950
pub fn uncast_constructor<'t>(target: Text<'t>) -> Text<'t> {
    let cast = js_regex!(r"\(\s*(?:<[^<>()]*>\s*)?this\s*\.\s*constructor(?:\s+(?:as|satisfies)\s[^()]*|\s*)\)", "g");
    if cast.test(&*target) {
        cast.replace(&*target, "this.constructor").into()
    } else {
        target
    }
}

/// The package that a path to load belongs to: `@league/table/row` → `@league/table`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#packageOf@275f20da3d92
fn package_of(source: &str) -> &str {
    let slash = usize::from(source.starts_with('@'));
    let end = source.match_indices('/').nth(slash).map_or(source.len(), |(at, _)| at);
    &source[..end]
}

// port: src/extractors/plugins/javascript/data-sources.ts#importEvidence@99474681556d
// port: src/extractors/plugins/javascript/data-sources.ts#PROJECT_SPECIFIER@97ed5a39f549
pub fn import_evidence<'t>(index: &Index<'t>) -> ImportEvidence<'t> {
    let text = index.text;
    let mut evidence = ImportEvidence::default();
    let mut bind = |list: &'t str, source: &str, own_name: &dyn Fn(&'t str) -> Option<&'t str>| {
        evidence.orm |= npm_packages(package_of(source));
        let is_of_models = js_regex!(r"\bmodels?\b").test(source);
        let is_of_project = js_regex!(r"^(?:\.{1,2}\/|[@~#]\/|src\/)").test(source);
        let parts = js_regex!(r"[{}]|\*\s+as\s+", "g").split(list, None).into_iter().flatten().flat_map(|part| part.split(','));
        for name in parts.filter_map(|part| own_name(trim(part))).map(trim).filter(|name| is_name(name)) {
            evidence.names.insert(name.into());
            if is_of_project {
                evidence.project_names.insert(name.into());
            }
            if is_of_models && name.starts_with(|first: char| first.is_ascii_uppercase()) {
                evidence.models.insert(name.into());
            }
        }
    };
    for import in js_regex!(r#"\bimport\s+(?:type\s+)?([^'";]*?)\s+from\s+['"]([^'"]+)['"]"#, "g").match_all(text) {
        let renamed = |name: &'t str| js_regex!(r"\s+as\s+").split(name, None).pop().flatten();
        bind(import.get(1).unwrap_or_default(), import.get(2).unwrap_or_default(), &renamed);
    }
    for import in js_regex!(r#"(?:const|let|var)\s+(\{[^}]*\}|[A-Za-z_$][\w$]*)\s*=\s*require\(\s*['"]([^'"]+)['"]"#, "g").match_all(text) {
        bind(import.get(1).unwrap_or_default(), import.get(2).unwrap_or_default(), &|name| name.split(':').next_back());
    }
    let classes = js_regex!(r"\bclass\s+([A-Z]\w*)\s+extends\s+(?:Model|BaseEntity|Entity)\b", "g").match_all(text);
    let made = js_regex!(r"\b(?:const|let|var)\s+([A-Z]\w*)\s*=\s*(?:mongoose\.)?model\s*\(", "g").match_all(text);
    for model in classes.chain(made).filter_map(|model| model.get(1)) {
        evidence.models.insert(model.into());
    }
    evidence
}

/// Whether the names of a chain say that it is on a database: `prisma.club`, `this.clubRepository`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#chainHasOrmEvidence@6326c043e52e
// port: src/extractors/plugins/javascript/data-sources.ts#ORM_ROOTS@3557b4f264ab
// port: src/extractors/plugins/javascript/data-sources.ts#ORM_SEGMENT_RE@0a2ef5711c3b
// port: src/extractors/plugins/javascript/data-sources.ts#ORM_HANDLE_SEGMENT@e2416dd35e20
pub fn chain_has_orm_evidence(parts: &[&str]) -> bool {
    let is_root = |part: &str| matches!(part, "prisma" | "db" | "client");
    let is_handle = |part: &str| {
        js_regex!(r"(Repo|Repository|repo|repository|Model|model|Dao|DAO|dao|EntityManager|entityManager|^em)$").test(part)
            || js_regex!(r"^(?:db|knex|sequelize|mongoose|drizzle|kysely|orm)$").test(part)
    };
    let Some((_, holders)) = parts.split_last() else { return false };
    parts.first().is_some_and(|first| is_root(first) || first.ends_with("Repository")) || holders.iter().any(|part| is_root(part) || is_handle(part))
}

/// The text of a value that is written down, also under a cast.
///
// port: src/extractors/plugins/javascript/data-sources.ts#literalString@54703a38b475
pub fn literal_string<'t>(node: Option<Node<'t>>) -> Option<Text<'t>> {
    node_helpers::literal_string(node, true, true)
}

/// The value of a key of an object, written with quotes or without.
///
// port: src/extractors/plugins/javascript/data-sources.ts#objectPropValue@52e959b2d41e
// port: src/extractors/plugins/javascript/cdk-resources.ts#propOf@6f1540210fc4
// port: src/extractors/plugins/javascript/dynamodb.ts#tableNameValue@067fcbd523ec
pub fn object_prop_value<'t>(object: Node<'t>, key: &str) -> Option<Node<'t>> {
    let (k, f) = (kinds(), fields());
    let is_key = |name: Node| if name.is(k.string) { strip_quotes(name.text()) == key } else { name.text() == key };
    object.named_children().find(|pair| pair.is(k.pair) && pair.child(f.key).is_some_and(is_key))?.child(f.value)
}

/// Whether an object has a key, also as a name alone: `{ handler }`.
///
// port: src/extractors/plugins/javascript/data-sources.ts#hasProp@3847f88b1ac7
fn has_prop(object: Node<'_>, key: &str) -> bool {
    object_prop_value(object, key).is_some() || short_key(object, key).is_some()
}

/// A key of an object that is a name alone.
fn short_key<'t>(object: Node<'t>, key: &str) -> Option<Node<'t>> {
    object.named_children().find(|member| member.is(kinds().shorthand_property_identifier) && member.text() == key)
}
