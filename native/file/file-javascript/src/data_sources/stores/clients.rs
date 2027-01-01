//! The clients that a file makes of a package: of an API, or of a store of vectors.

use js_regex::{js_regex, JsRegex};
use lookup::LookupMap;
use model::trim;

use crate::index::Index;

/// What a client talks to that is no database with tables.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClientKind {
    Api,
    Vectors,
}

/// What a file knows of the classes that it loads.
struct Loaded<'t> {
    packages: LookupMap<&'t str, &'t str>,
}

impl Loaded<'_> {
    // port: src/extractors/plugins/javascript/data-sources.ts#API_SDK_RE@65e5b8570277
    // port: src/extractors/plugins/javascript/data-sources.ts#VECTOR_SDK_RE@c6a3c8359685
    // port: src/extractors/plugins/javascript/data-sources.ts#VECTOR_CLIENT_CLASS_RE@5afa0464e425
    fn kind_of(&self, class: &str) -> Option<ClientKind> {
        let package = self.packages.get(class).copied().unwrap_or_default();
        let holds_vectors = js_regex!(r"^(?:@qdrant\/|chromadb|weaviate-client|weaviate-ts-client|@pinecone-database\/|@zilliz\/milvus)").test(package)
            || js_regex!(r"^(?:QdrantClient|ChromaClient|Pinecone|MilvusClient|WeaviateClient)$").test(class);
        if holds_vectors {
            return Some(ClientKind::Vectors);
        }
        let is_api = js_regex!(
            r"^(?:openai|@anthropic-ai\/|@modelcontextprotocol\/|stripe|@aws-sdk\/client-(?!dynamodb|rds|s3\b)|twilio|@slack\/|googleapis|@google\/genai|@google-cloud\/(?!firestore|spanner|bigquery|datastore)|@octokit\/|octokit|@sendgrid\/|resend|ollama|cohere-ai|@mistralai\/|groq-sdk|@huggingface\/|replicate)"
        );
        is_api.test(package).then_some(ClientKind::Api)
    }

    /// The names that a pattern finds before a class of a known package.
    fn named<'t>(&self, text: &'t str, pattern: &JsRegex) -> Vec<(&'t str, ClientKind)> {
        let found = pattern.match_all(text);
        found.filter_map(|found| Some((found.get(1)?, self.kind_of(found.get(2)?)?))).collect()
    }
}

/// The names that hold such a client: one that is made, one of a type, and one that a function of the file returns.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.clientKind@e68b6a491d3c
pub fn client_kinds<'t>(index: &Index<'t>) -> LookupMap<&'t str, ClientKind> {
    let text = index.text;
    let mut loaded = Loaded { packages: LookupMap::new() };
    let imports = js_regex!(r#"import\s+(?:type\s+)?(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*['"]([^'"]+)['"]"#, "g");
    for import in imports.match_all(text) {
        let package = import.get(3).unwrap_or_default();
        let whole = import.get(1).filter(|name| !name.is_empty());
        let named = import.get(2).unwrap_or_default().split(',');
        let named = named.filter_map(|part| js_regex!(r"\s+as\s+").split(trim(part), None).pop().flatten()).map(trim);
        for name in whole.into_iter().chain(named.filter(|name| !name.is_empty())) {
            loaded.packages.insert(name, package);
        }
    }
    let mut kinds = LookupMap::new();
    let made = js_regex!(r"(?:^|[\s,;({])(?:this\.)?([A-Za-z_$][\w$]*)\s*(?:[?!]?:\s*[\w$.<>]+\s*)?=\s*new\s+([A-Za-z_$][\w$]*)\s*\(", "g");
    let typed = js_regex!(r"(?:^|[\s,;({])(?:this\.)?([A-Za-z_$][\w$]*)\s*[?!]?:\s*([A-Za-z_$][\w$]*)\b", "g");
    for (name, kind) in loaded.named(text, made).into_iter().chain(loaded.named(text, typed)) {
        kinds.insert(name, kind);
    }
    for name in http_instances(text) {
        kinds.insert(name, ClientKind::Api);
    }
    let returning = js_regex!(r"function\s+([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*:\s*(?:Promise\s*<\s*)?([A-Za-z_$][\w$]*)", "g");
    let mut factories = LookupMap::new();
    for (name, kind) in loaded.named(text, returning) {
        factories.insert(name, kind);
    }
    if !factories.is_empty() {
        let held = js_regex!(r"(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?([A-Za-z_$][\w$]*)\s*\(", "g");
        for held in held.match_all(text) {
            if let (Some(name), Some(kind)) = (held.get(1), held.get(2).and_then(|factory| factories.get(factory))) {
                kinds.insert(name, *kind);
            }
        }
    }
    kinds
}

/// The names that hold a client for requests with an address of its own.
///
// port: src/extractors/plugins/javascript/data-sources.ts#JavaScriptDataSourceExtractor.httpInstances@dec6a4ccb777
pub fn http_instances(text: &str) -> Vec<&str> {
    let made =
        js_regex!(r"(?:^|[\s,;({])(?:this\.)?([A-Za-z_$][\w$]*)\s*(?:[?!]?:\s*[\w$.<>]+\s*)?=\s*(?:axios|ky|got|wretch|ofetch)\.(?:create|extend)\s*\(", "g");
    made.match_all(text).filter_map(|made| made.get(1)).collect()
}

/// What the client at the beginning of a chain is.
pub fn client_kind(index: &Index, chain: &str) -> Option<ClientKind> {
    let mut parts = chain.split('.').map(trim);
    let root = parts.next().filter(|root| *root != "this").or_else(|| parts.next()).unwrap_or_default();
    index.client_kinds().get(root).copied()
}
