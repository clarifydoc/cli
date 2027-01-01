//! What is asked of a whole file by its requests, each answered when it is first asked for.

use std::cell::{Cell, OnceCell, RefCell};

use file_tree::Node;
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};

use super::names::{written, Written};
use super::{clients, receivers, ResolvedUrl};
use crate::data_sources::stores::clients::http_instances;
use crate::index::Index;
use crate::per_node::PerNode;
use crate::routes::convex::names_convex;
use crate::shared::node_helpers::given;
use crate::shared::value_resolver::Scope;
use crate::syntax::{fields, kinds, Steps};
use crate::value_capture::build_scope;

/// A word in the text of a file that a case waits for.
#[derive(Default)]
pub struct Said {
    pub fetch: bool,
    pub convex: bool,
    pub convex_server: bool,
    pub dynamo: bool,
    pub trpc: bool,
    pub amplify: bool,
}

/// The function that sends the request of a hook of RTK Query, and where it is known.
pub struct Trigger<'t> {
    /// The call of the hook, by its place in the tree.
    pub from: usize,
    pub hook: &'t str,
    pub endpoint: String,
    pub start: usize,
    pub end: usize,
}

#[derive(Default)]
pub struct RequestFacts<'t> {
    written: OnceCell<Written<'t>>,
    scope: OnceCell<Scope<'t>>,
    /// The addresses that declarations come to.
    pub folded: PerNode<Option<ResolvedUrl<'t>>>,
    said: OnceCell<Said>,
    handed: OnceCell<LookupMap<&'t str, Vec<Node<'t>>>>,
    signals: OnceCell<LookupMap<&'t str, Vec<Node<'t>>>>,
    /// How many more stored values of signals are read for the address at hand.
    pub stored_left: Cell<u32>,
    triggers: OnceCell<LookupMap<&'t str, Vec<Trigger<'t>>>>,
    resources: OnceCell<LookupSet<&'t str>>,
    instances: OnceCell<LookupSet<&'t str>>,
    collections: OnceCell<LookupSet<&'t str>>,
    fetchers: OnceCell<LookupSet<&'t str>>,
    /// What the text says of a name, by the question.
    of_names: RefCell<LookupMap<(&'static str, String), bool>>,
}

impl<'t> RequestFacts<'t> {
    pub fn written(&self, index: &Index<'t>) -> &Written<'t> {
        self.written.get_or_init(|| written(index))
    }

    /// The values that the names of the file have, whatever function they stand in.
    pub fn scope(&self, index: &Index<'t>) -> &Scope<'t> {
        self.scope.get_or_init(|| build_scope(index, index.tree.root(), true))
    }

    // port: src/extractors/plugins/javascript/data-sources.ts#AMPLIFY_API_IMPORT@fd5c8ee03526
    // port: src/extractors/plugins/javascript/dynamodb.ts#DYNAMO_FILE_RE@e11289e45f21
    pub fn said(&self, index: &Index<'t>) -> &Said {
        let text = index.text;
        self.said.get_or_init(|| Said {
            fetch: text.contains("fetch"),
            convex: names_convex(text),
            convex_server: js_regex!(r"_generated\/server|convex\/server").test(text),
            dynamo: js_regex!(r"dynamodb|aws-sdk", "i").test(text),
            trpc: js_regex!(r"trpc", "i").test(text),
            amplify: js_regex!(r#"\bimport\s*\{[^}]*\bAPI\b[^}]*\}\s*from\s*["'](?:aws-amplify|@aws-amplify\/api)["']"#).test(text),
        })
    }

    /// The calls that are given a name as an argument.
    pub fn handed(&self, index: &Index<'t>, name: &str) -> &[Node<'t>] {
        let handed = self.handed.get_or_init(|| {
            let mut handed: LookupMap<&'t str, Vec<Node<'t>>> = LookupMap::new();
            for call in index.of(kinds().call_expression) {
                for argument in given(call).filter(|argument| argument.is(kinds().identifier)) {
                    handed.entry(argument.text()).or_default().push(call);
                }
            }
            handed
        });
        handed.get(name).map_or(&[], Vec::as_slice)
    }

    /// The calls of `this.<name>.set(…)`.
    pub fn signal_calls(&self, index: &Index<'t>, name: &str) -> &[Node<'t>] {
        let (k, f) = (kinds(), fields());
        let signals = self.signals.get_or_init(|| {
            let mut signals: LookupMap<&'t str, Vec<Node<'t>>> = LookupMap::new();
            for call in index.of(k.call_expression) {
                let set = call.child_of(f.function, k.member_expression).filter(|set| set.text_of(f.property) == Some("set"));
                let signal = set.and_then(|set| set.child_of(f.object, k.member_expression)).filter(|signal| signal.child_of(f.object, k.this).is_some());
                if let Some(name) = signal.and_then(|signal| signal.text_of(f.property)) {
                    signals.entry(name).or_default().push(call);
                }
            }
            signals
        });
        signals.get(name).map_or(&[], Vec::as_slice)
    }

    pub fn triggers(&self, index: &Index<'t>, name: &str) -> &[Trigger<'t>] {
        self.triggers.get_or_init(|| clients::triggers(index)).get(name).map_or(&[], Vec::as_slice)
    }

    /// Whether a name is the `httpResource` of Angular.
    pub fn is_resource(&self, index: &Index<'t>, name: &str) -> bool {
        self.resources.get_or_init(|| clients::resource_names(index.text)).contains(name)
    }

    /// Whether a name holds a client with an address of its own.
    pub fn is_instance(&self, index: &Index<'t>, name: &str) -> bool {
        self.instances.get_or_init(|| http_instances(index.text).into_iter().collect()).contains(name)
    }

    /// Whether a name is declared as a map, a set or the like.
    pub fn is_collection(&self, index: &Index<'t>, name: &str) -> bool {
        self.collections.get_or_init(|| receivers::collections(index.text)).contains(name)
    }

    /// Whether a field or a name is given `fetch` where it has nothing else.
    pub fn is_fetcher(&self, index: &Index<'t>, name: &str) -> bool {
        self.fetchers.get_or_init(|| receivers::fetchers(index.text)).contains(name)
    }

    /// What the text says of a name, read once for each.
    pub fn of_name(&self, question: &'static str, name: &str, answer: impl FnOnce() -> bool) -> bool {
        let key = (question, name.to_owned());
        if let Some(known) = self.of_names.borrow().get(&key) {
            return *known;
        }
        let answer = answer();
        self.of_names.borrow_mut().insert(key, answer);
        answer
    }
}
