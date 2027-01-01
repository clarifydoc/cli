//! What a file shows: the components, elements and events of its templates, and what is handed from one component to another.

use super::column::record;
use super::{Keyed, Origin, Param, Step, Text};

record! {
    /// A component that the file shows (`SubComponentInfo`).
    pub struct SubComponent<'t> {
        name: Text<'t> = "name" always,
        import_source: Option<Text<'t>> = "importSource" always,
        props: Vec<Text<'t>> = "props" always,
        listeners: Vec<Text<'t>> = "listeners",
        line: u32 = "line" always,
        is_global: bool = "global",
        /// The tag is what the component calls itself, and the name the one it has where it is registered.
        registered_by_name: bool = "registeredByName",
        namespace_member: Option<NamespaceMember<'t>> = "namespaceMember",
        refs: Vec<Text<'t>> = "refs",
    }

    pub struct NamespaceMember<'t> {
        source: Text<'t> = "source" always,
        member: Text<'t> = "member" always,
        through: Option<Text<'t>> = "through",
    }

    /// An element that answers to its user (`InteractiveElementInfo`).
    pub struct InteractiveElement<'t> [ordered] {
        element: &'static str = "element" always,
        event: Text<'t> = "event" always,
        handler: Option<Text<'t>> = "handler" always,
        handler_object: Option<Text<'t>> = "handlerObject",
        line: u32 = "line" always,
        component: Option<Text<'t>> = "component",
        scope: Vec<ScopeName<'t>> = "scope",
        calls: Vec<Text<'t>> = "calls",
        component_candidates: Vec<Text<'t>> = "componentCandidates",
        /// What stands in it for its user to read.
        caption: Option<Text<'t>> = "caption",
        /// It sends its form to the page that it is on.
        own_view_post: bool = "ownViewPost",
        request: Option<ElementRequest<'t>> = "request",
        column: Option<u32> = "column",
        /// The component of a template that it stands in, empty for one without a name.
        component_scope: Option<Text<'t>> = "componentScope",
        /// What a script can find it by.
        selector: Option<Text<'t>> = "selector",
    }

    pub struct ElementRequest<'t> {
        method: Text<'t> = "method" always,
        target: Text<'t> = "target" always,
        attribute: Option<Text<'t>> = "attribute",
    }

    /// A name that a template gives to what is inside of an element.
    pub struct ScopeName<'t> {
        name: Text<'t> = "name" always,
        slot: Option<SlotSource<'t>> = "slot",
        element_of: Option<Text<'t>> = "elementOf",
        of: Option<Text<'t>> = "type",
        from_prop: Option<Text<'t>> = "fromProp",
        callbacks: Option<Keyed<'t, Vec<Text<'t>>>> = "callbacks",
    }

    pub struct SlotSource<'t> {
        component: Text<'t> = "component" always,
        name: Text<'t> = "name" always,
        prop: Text<'t> = "prop" always,
    }

    /// A component or an element of a template with what is in it (`TemplateComponentNode`).
    pub struct TemplateNode<'t> {
        name: Text<'t> = "name" always,
        props: Vec<Text<'t>> = "props" always,
        listeners: Vec<Text<'t>> = "listeners",
        line: u32 = "line" always,
        repeated: bool = "repeated" always,
        children: Vec<TemplateNode<'t>> = "children" always,
        element: Option<&'static str> = "element",
    }

    /// An event that a component sends (`EventInfo`).
    pub struct Event<'t> {
        name: Text<'t> = "name" always,
        params: Vec<Param<'t>> = "params" always,
        line: u32 = "line" always,
        sites: Vec<u32> = "sites",
    }

    pub struct CustomElement<'t> {
        tag: Text<'t> = "tag" always,
        class_name: Text<'t> = "className" always,
        line: u32 = "line" always,
    }

    pub struct DomBinding<'t> {
        selector: Text<'t> = "selector" always,
        event: Text<'t> = "event" always,
        handler: Option<Text<'t>> = "handler" always,
        line: u32 = "line" always,
    }

    pub struct ScopeRegistration<'t> {
        kind: &'static str = "kind" always,
        name: Text<'t> = "name" always,
        value: Option<Text<'t>> = "value",
        line: u32 = "line" always,
    }

    pub struct AttributeRead<'t> {
        attribute: Text<'t> = "attribute" always,
        method: Option<Text<'t>> = "method",
        line: u32 = "line" always,
    }

    pub struct SlotFunction<'t> {
        slot: Text<'t> = "slot" always,
        prop: Text<'t> = "prop" always,
        handler: Text<'t> = "handler" always,
        line: u32 = "line" always,
    }

    pub struct TemplateLoop<'t> {
        name: Text<'t> = "name" always,
        source: Text<'t> = "source" always,
        source_type: Option<Text<'t>> = "sourceType",
        line: u32 = "line" always,
        end_line: u32 = "endLine" always,
    }

    /// What a component is given for one of its properties (`PropBinding`).
    pub struct PropBinding<'t> {
        component: Text<'t> = "component" always,
        prop: Text<'t> = "prop" always,
        line: u32 = "line" always,
        origin: Origin<'t> = "origin" always,
        transform: Option<Text<'t>> = "transform",
        derivation: Vec<Step<'t>> = "derivation",
    }

    pub struct UnreadPropBinding<'t> {
        component: Text<'t> = "component" always,
        prop: Text<'t> = "prop" always,
        line: u32 = "line" always,
    }

    pub struct PropElement<'t> {
        source: Text<'t> = "source" always,
        local: Text<'t> = "local" always,
        line: u32 = "line" always,
        end_line: u32 = "endLine" always,
    }

    /// A function that a component is given (`FunctionPropBinding`).
    pub struct FunctionProp<'t> {
        component: Text<'t> = "component" always,
        prop: Text<'t> = "prop" always,
        handler: Text<'t> = "handler" always,
        line: u32 = "line" always,
        import_source: Option<Text<'t>> = "importSource",
        handler_import: Option<Imported<'t>> = "handlerImport",
        map_import: Option<Imported<'t>> = "mapImport",
    }

    /// A name of another module.
    pub struct Imported<'t> {
        source: Text<'t> = "source" always,
        name: Text<'t> = "name" always,
    }

    pub struct ComponentSubscription<'t> {
        component: Text<'t> = "component" always,
        event: Text<'t> = "event" always,
        line: u32 = "line" always,
        /// `close` or `dismiss`.
        result: Option<&'static str> = "result",
        takes_result: bool = "takesResult",
    }

    /// What a component gives to all below it, or takes from above (`ContextValue`).
    pub struct ContextValue<'t> {
        kind: &'static str = "kind" always,
        key: Text<'t> = "key" always,
        key_ref: bool = "keyRef",
        name: Text<'t> = "name" always,
        factory: bool = "factory",
        line: u32 = "line" always,
        from: Option<Text<'t>> = "from",
        member: Option<Text<'t>> = "member",
    }
}
