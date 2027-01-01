//! What is known of one file: its text and tree, the nodes of each kind, and what is worked out of them once.
//!
//! Every reader is given the [`Index`] of its file and asks it. A question whose answer depends on the file alone, and that more
//! than one reader asks or one asks again and again, is a table: one line in [`tables!`], the function that answers it in the
//! file it belongs to. What depends on who asks is an argument of a function, never a part of a table.

use std::cell::OnceCell;

use file_core::File;
use file_tree::{Node, Tree};
use lookup::{LookupMap, LookupSet};

use crate::angularjs::AngularFacts;
use crate::anonymous_scopes::Bodies;
use crate::arg_origins::OriginFacts;
use crate::block_scope::{NameSet, Scopes};
use crate::contract_handlers::ContractObject;
use crate::data_sources::requests::{ImportEvidence, RequestFacts};
use crate::data_sources::stores::clients::ClientKind;
use crate::data_sources::stores::{MqEvidence, RtkEvidence};
use crate::destructured_params::ObjectTypes;
use crate::di::BlockLocals;
use crate::dispatch_maps::MapNames;
use crate::element_types::CollectionElement;
use crate::functions_classes::members::EnclosingTypes;
use crate::functions_classes::origins::PrototypeClass;
use crate::held_functions::HeldFunction;
use crate::iife_locals::ValueNames;
use crate::imports_exports::{AssignedRequire, Handed, ModuleNames};
use crate::library_callbacks::ImportedBinding;
use crate::loaded_members::Loaders;
use crate::member_values::BlockDeclarations;
use crate::name_binding::{BindingAnswers, Declarations};
use crate::per_node::{none_yet, PerNode};
use crate::prop_bindings::Given;
use crate::reactive_cells::CellFacts;
use crate::records::Text;
use crate::routes::express::Carried;
use crate::routes::path_helpers::{MadeRouters, RelativeBindings};
use crate::routes::verb_shapes::ImportShape;
use crate::shared::bound_names::EnclosingNames;
use crate::shared::text_scan::LineStarts;
use crate::value_flow::ModuleFlow;
use crate::vuex::{ActionNames, ScopedDeclarations};

/// Names that are asked for one by one.
pub type Names<'t> = LookupSet<Text<'t>>;

/// The nodes that a walk leaves out with all below them, for the one who asks.
pub type Skip<'s, 't> = Option<&'s dyn Fn(Node<'t>) -> bool>;

/// The name by which a function is held, by the one who asks.
pub type HeldName<'s, 't> = &'s dyn Fn(Node<'t>) -> Option<Text<'t>>;

/// Whether a name means a function at a node.
pub type NamesFunction<'s, 't> = &'s dyn Fn(Node<'t>, &str) -> bool;

/// Declares the tables. Each is made by its function when it is first asked for, and so may ask for others but not for itself.
macro_rules! tables {
    ($($(#[$about:meta])* $name:ident: $of:ty = $make:path;)*) => {
        #[derive(Default)]
        struct Tables<'t> {
            $($name: OnceCell<$of>,)*
        }

        impl<'t> Index<'t> {
            $($(#[$about])* pub fn $name(&self) -> &$of {
                self.tables.$name.get_or_init(|| $make(self))
            })*
        }
    };
}

tables! {
    /// The classes of the file by name, and whether each has a constructor.
    local_classes: LookupMap<&'t str, bool> = crate::functions_classes::bodies::local_classes_of;
    module_strings: LookupMap<&'t str, Text<'t>> = crate::functions_classes::bodies::module_string_constants;
    module_collections: LookupMap<&'t str, CollectionElement<'t>> = crate::functions_classes::bodies::module_literal_collections;
    /// The same names in the order of the file, each once.
    module_typed: Vec<&'t str> = crate::functions_classes::bodies::module_typed;
    /// The names of the functions and the variables that the file declares.
    declared_names: LookupSet<&'t str> = crate::functions_classes::bodies::declared_names;
    object_types: ObjectTypes = crate::destructured_params::object_types_of;
    token_types: LookupMap<Text<'t>, Text<'t>> = crate::di::collect_injection_token_types;
    dispatch_props: LookupMap<Text<'t>, Text<'t>> = crate::functions_classes::members::dispatch_props_of;
    dispatch_mappers: LookupSet<&'t str> = crate::functions_classes::members::dispatch_mappers_of;
    prototype_classes: Vec<PrototypeClass<'t>> = crate::functions_classes::members::prototype_classes;
    states_types_in_comments: bool = crate::functions_classes::reader::states_types_in_comments;
    /// The objects whose members are read as those of something else, by the places of their nodes.
    claimed_literals: LookupSet<usize> = crate::functions_classes::members::claimed_literals;
    /// The functions, methods, variables and fields that hold a function by their name.
    callable_names: LookupSet<&'t str> = crate::held_functions::callable_names;
    /// What the file registers with AngularJS.
    angular: AngularFacts<'t> = crate::angularjs::facts_of;
    /// The texts that constants hold, by their names with dots.
    route_constants: LookupMap<Text<'t>, &'t str> = crate::routes::vue_router::route_constants_of;
    held_functions: Vec<HeldFunction<'t>> = crate::held_functions::held_function_nodes;
    map_names: MapNames<'t> = crate::dispatch_maps::map_names;
    functions_at_top: LookupMap<&'t str, Node<'t>> = crate::dispatch_maps::functions_at_top;
    contract_objects: Vec<ContractObject<'t>> = crate::contract_handlers::contract_handler_objects;
    cells: CellFacts<'t> = crate::reactive_cells::reactive_cells_of;
    library_factory: bool = crate::library_callbacks::imports_library_factory;
    imported_bindings: LookupMap<&'t str, ImportedBinding<'t>> = crate::library_callbacks::imported_bindings;
    /// The module of each name that the file imports.
    import_sources: LookupMap<&'t str, &'t str> = crate::reactive_cells::parts::import_sources;
    default_imports: LookupMap<&'t str, &'t str> = crate::library_callbacks::default_imports;
    imported_locals: LookupSet<&'t str> = crate::library_callbacks::imported_locals;
    library_bound_names: LookupSet<&'t str> = crate::library_callbacks::library_bound_names;
    library_holders: LookupSet<&'t str> = crate::library_callbacks::library_holder_names;
    exported_factories: LookupSet<&'t str> = crate::imports_exports::exported_factory_names;
    assigned_requires: Vec<Text<'t>> = crate::imports_exports::assigned_require_names;
    /// The calls that are kept as routes, by the places of their nodes, and the line of each.
    registrations: LookupMap<usize, u32> = crate::routes::verb_shapes::registrations;
    made_routers: MadeRouters<'t> = crate::routes::path_helpers::made_routers;
    relative_bindings: RelativeBindings<'t> = crate::routes::path_helpers::relative_bindings;
    express: Carried<'t> = none_yet;
    is_hono: bool = crate::routes::express::is_hono;
    reads_as_express: bool = crate::routes::path_helpers::reads_as_express;
    /// The names by which each function holds what a function of the project hands over, where it gives them back.
    held_routers: PerNode<NameSet<'t>> = none_yet;
    import_shape: ImportShape<'t> = crate::routes::verb_shapes::import_shape;
    server_routers: NameSet<'t> = crate::routes::verb_shapes::server_routers;
    /// The names of the parameters and the variables of a function.
    bound_in_functions: PerNode<NameSet<'t>> = none_yet;
    imported_databases: ImportEvidence<'t> = crate::data_sources::requests::import_evidence;
    /// What is asked again of names while addresses are read.
    request_facts: RequestFacts<'t> = none_yet;
    queues: MqEvidence<'t> = crate::data_sources::stores::mq_evidence;
    slices: RtkEvidence<'t> = crate::data_sources::stores::rtk_evidence;
    /// What the names of the file hold that are a client of a package.
    client_kinds: LookupMap<&'t str, ClientKind> = crate::data_sources::stores::clients::client_kinds;
    /// The names that are the tag of a template with a statement in it.
    sql_tags: Names<'t> = crate::data_sources::stores::sql::tag_names;
    kysely_tables: Names<'t> = crate::data_sources::stores::kysely_tables;
    /// The bytes of the comments, in the order of the text.
    comments: Vec<(usize, usize)> = crate::shared::node_helpers::comments_of;
    /// What is asked of the scopes again and again, by their nodes.
    scopes: Scopes<'t> = none_yet;
    block_functions: LookupMap<usize, Vec<&'t str>> = crate::block_scope::block_functions;
    published_paths: LookupSet<String> = crate::block_scope::published_paths;
    declared_function_names: NameSet<'t> = crate::block_scope::declared_function_names;
    class_expression_names: NameSet<'t> = crate::block_scope::class_expression_names;
    stated_exports: LookupMap<&'t str, Option<&'t str>> = crate::block_scope::stated_exports;
    has_require: bool = crate::block_scope::has_require;
    value_names: ValueNames<'t> = none_yet;
    bodies: Bodies<'t> = none_yet;
    block_locals: BlockLocals<'t> = none_yet;
    has_instance_tests: bool = crate::narrowing::has_instance_tests;
    module_loaders: Loaders<'t> = crate::loaded_members::module_loaders;
    member_loaders: NameSet<'t> = crate::loaded_members::member_loaders;
    module_names: ModuleNames<'t> = crate::imports_exports::module_names;
    assigned_bindings: Vec<AssignedRequire<'t>> = crate::imports_exports::assigned_requires;
    assigned_targets: NameSet<'t> = crate::imports_exports::assigned_targets;
    block_declarations: BlockDeclarations<'t> = crate::member_values::block_declarations;
    top_level_values: LookupMap<&'t str, Node<'t>> = crate::imports_exports::top_level_values;
    handed_by_name: Handed<'t> = none_yet;
    declarations: Declarations<'t> = Declarations::of;
    binding_answers: BindingAnswers<'t> = none_yet;
    enclosing_types: EnclosingTypes<'t> = none_yet;
    /// What the scopes of functions make of the names that are called in them.
    enclosing_names: PerNode<EnclosingNames<'t>> = none_yet;
    mapped_actions: LookupMap<Text<'t>, Text<'t>> = crate::call_hooks::mapped_actions;
    mapped_mutations: LookupMap<Text<'t>, Text<'t>> = crate::call_hooks::mapped_mutations;
    copies_to_global: bool = crate::name_binding::copies_to_global;
    scoped_declarations: ScopedDeclarations<'t> = crate::vuex::scoped_declarations;
    action_names: ActionNames = none_yet;
    given_to_components: Given<'t> = crate::prop_bindings::given_to_components;
    /// The names that the file can bind to a function.
    known_names: NameSet<'t> = crate::value_flow::known_names;
    project_imports: NameSet<'t> = crate::value_flow::project_imports;
    module_flow: ModuleFlow<'t> = crate::value_flow::module_flow_of;
    origin_facts: OriginFacts<'t> = none_yet;
}

/// One file. Places are bytes of its text, unless they are called positions: those are what the analysis holds, units of UTF-16.
pub struct Index<'t> {
    pub file: &'t File<'t>,
    pub tree: &'t Tree<'t>,
    /// What the grammar has read.
    pub text: &'t str,
    /// The language of that text. A component file has the one of its script.
    pub language: &'static str,
    pub in_test: bool,
    lines: LineStarts,
    /// Behind each sign of more than one byte: its place, and how many bytes more than units there are up to there.
    wide: Vec<(u32, u32)>,
    /// The nodes of a kind are those of `nodes` from the entry of the kind up to the next.
    kinds: Vec<u32>,
    nodes: Vec<u32>,
    tables: Tables<'t>,
}

impl<'t> Index<'t> {
    pub fn new(file: &'t File<'t>, tree: &'t Tree<'t>, language: &'static str, in_test: bool) -> Self {
        let text = tree.text();
        let (kinds, nodes) = by_kind(tree);
        Index { file, tree, text, language, in_test, lines: LineStarts::of(text), wide: wide(text), kinds, nodes, tables: Tables::default() }
    }

    /// The nodes of a kind, in the order of the text.
    pub fn of(&self, kind: u16) -> impl DoubleEndedIterator<Item = Node<'t>> + ExactSizeIterator + use<'t, '_> {
        let tree = self.tree;
        self.places(kind).iter().map(move |at| tree.node(*at as usize))
    }

    /// Those of several kinds, in the order of the text.
    pub fn of_kinds(&self, kinds: &[u16]) -> Vec<Node<'t>> {
        let mut places: Vec<u32> = kinds.iter().flat_map(|kind| self.places(*kind)).copied().collect();
        places.sort_unstable();
        places.dedup();
        places.into_iter().map(|at| self.tree.node(at as usize)).collect()
    }

    /// Those of a kind that are the node or stand below it.
    pub fn below(&self, node: Node<'t>, kind: u16) -> impl DoubleEndedIterator<Item = Node<'t>> + ExactSizeIterator + use<'t, '_> {
        let (tree, places) = (self.tree, self.places(kind));
        let from = places.partition_point(|at| (*at as usize) < node.index());
        let to = places.partition_point(|at| (*at as usize) < node.end_index());
        places[from..to].iter().map(move |at| tree.node(*at as usize))
    }

    pub fn has(&self, kind: u16) -> bool {
        !self.places(kind).is_empty()
    }

    fn places(&self, kind: u16) -> &[u32] {
        let kind = kind as usize;
        match (self.kinds.get(kind), self.kinds.get(kind + 1)) {
            (Some(from), Some(to)) => &self.nodes[*from as usize..*to as usize],
            _ => &[],
        }
    }

    /// The line on which a node begins, from 1.
    pub fn line(&self, node: Node) -> u32 {
        node.row() as u32 + 1
    }

    pub fn end_line(&self, node: Node) -> u32 {
        node.end_row() as u32 + 1
    }

    /// The column at which a node begins, from 0.
    pub fn column(&self, node: Node) -> u32 {
        self.column_of(node.start(), self.line(node))
    }

    pub fn end_column(&self, node: Node) -> u32 {
        self.column_of(node.end(), self.end_line(node))
    }

    /// The column of a byte, from 0.
    pub fn column_at(&self, at: usize) -> u32 {
        self.column_of(at, self.line_of(at))
    }

    fn column_of(&self, at: usize, line: u32) -> u32 {
        self.position(at) - self.line_start(line).map_or(0, |start| self.position(start))
    }

    /// The line of a byte, from 1.
    pub fn line_of(&self, at: usize) -> u32 {
        self.lines.line(at)
    }

    /// Where a line begins, counted from 1.
    pub fn line_start(&self, line: u32) -> Option<usize> {
        self.lines.start(line)
    }

    /// The position of a byte.
    pub fn position(&self, at: usize) -> u32 {
        let at = at as u32;
        let behind = self.wide.partition_point(|(place, _)| *place <= at);
        at - behind.checked_sub(1).map_or(0, |last| self.wide[last].1)
    }
}

fn wide(text: &str) -> Vec<(u32, u32)> {
    if text.is_ascii() {
        return Vec::new();
    }
    let mut more = 0;
    let signs = text.char_indices().filter(|(_, sign)| !sign.is_ascii());
    signs
        .map(|(at, sign)| {
            more += (sign.len_utf8() - sign.len_utf16()) as u32;
            ((at + sign.len_utf8()) as u32, more)
        })
        .collect()
}

/// The places of all nodes, sorted by kind, and where each kind begins among them.
fn by_kind(tree: &Tree) -> (Vec<u32>, Vec<u32>) {
    let mut from: Vec<u32> = Vec::new();
    let mut count = 0;
    for node in tree.nodes() {
        let kind = node.kind() as usize;
        if from.len() < kind + 2 {
            from.resize(kind + 2, 0);
        }
        from[kind + 1] += 1;
        count += 1;
    }
    for kind in 1..from.len() {
        from[kind] += from[kind - 1];
    }
    let mut next = from.clone();
    let mut nodes = vec![0; count];
    for node in tree.nodes() {
        let place = &mut next[node.kind() as usize];
        nodes[*place as usize] = node.index() as u32;
        *place += 1;
    }
    (from, nodes)
}
