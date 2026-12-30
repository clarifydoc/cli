//! Descriptions of an interface in YAML or JSON (`src/extractors/plugins/openapi/`): the routes of OpenAPI and Swagger, the
//! channels of AsyncAPI, and the schemas of both, of which one can be a file of its own.

mod channels;
mod claim;
mod requests;
mod schemas;

use file_core::{Class, Document, Facts, Node, Reading, Relation, Spec};
use lookup::LookupSet;

use channels::Channels;
use claim::{described, Described};

/// The language of this crate by its name in an analysis.
pub const LANGUAGES: [(&str, &Spec); 1] = [("openapi", &OPENAPI)];

/// Such a file is no code, so it is not searched for what code should not hold.
const OPENAPI: Spec = Spec { claim: Some(claim::claim), searched: false, facts: Some(read), ..Spec::NONE };

// port: src/extractors/plugins/openapi/index.ts#openapiSpec@5a50a80828b3
fn read(reading: &Reading, facts: &mut Facts) {
    let Ok(document) = Document::read(reading) else { return facts.fail("it is nested too deep") };
    let root = document.root();
    facts.list("routes", &requests::Shared::of(root).routes());
    // The schemas that the document declares, and which hold others.
    let entities: Vec<Class> = schemas::named_schemas(root).map(|(name, schema)| schemas::entity(name, schema)).collect();
    let known: LookupSet<&str> = entities.iter().map(|class| class.name).collect();
    let relations = schemas::relations(root, &known);
    facts.classes(entities, &relations);
    match described(reading.text, reading.path) {
        Some(Described::Channels) => read_channels(root, &relations, facts),
        Some(Described::Schema) => read_schema(root, reading.path, &relations, facts),
        Some(Described::Requests) | None => {}
    }
}

// port: src/extractors/plugins/openapi/meta.ts#openapiMeta.preprocess@0a67e6f39350
fn read_channels(root: Node, declared: &[Relation], facts: &mut Facts) {
    // In the words of TypeScript, which cannot read such a file either: the two are taken to fail alike.
    let Ok(channels) = Channels::read(root) else { return facts.fail("URI malformed") };
    let relations = channels.relations();
    facts.after();
    facts.classes(channels.entities(), if relations.is_empty() { declared } else { &relations });
    facts.list("busContracts", &channels.contracts);
}

/// A schema has the name of its file.
// port: src/extractors/plugins/openapi/index.ts#extractSchemaFragment@1762de2abf8a
fn read_schema(root: Node, path: &str, declared: &[Relation], facts: &mut Facts) {
    let name = schemas::without_ending(path.rsplit('/').next().unwrap_or_default());
    let mut relations = Vec::new();
    schemas::relations_of(name, root, &LookupSet::new(), &mut relations);
    facts.after();
    facts.classes(vec![schemas::entity(name, root)], if relations.is_empty() { declared } else { &relations });
}
