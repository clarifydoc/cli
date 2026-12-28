//! The class or the function that a declaration belongs to, by path (`src/core/owner-paths.ts`).

use super::class_nesting::classes_open_at;
use super::symbol_index::MemberNames;
use super::twin_classes::{written_twice, Twins};
use crate::name_set::NameSet;
use crate::shape::behind;
use crate::Cx;
use link_api::{NumberMap, NumberSet, Run, Text};
use link_shared::is_handed_on_name;
use link_shared::written::is_word;
use model::{said, says, ClassInfo, FileAnalysis, FunctionInfo, InlineModuleSpan, Model, ParamInfo};
use std::cmp::Reverse;

/// The owner paths of the classes of a file. Those of its functions are [`OwnerFunctions`](super::OwnerFunctions).
#[derive(Default)]
pub(crate) struct OwnerIndex {
    /// By the name and the line, for each class that stands in another declaration or whose plugin states a path.
    classes: NumberMap<(Text, u32), Text>,
    /// Whether a name of the file is spelled through its owner at all.
    pub nested: bool,
}

impl<'r> Cx<'r, '_> {
    /// The owner paths of the file, made when somebody first asks.
    // port: src/core/arity-twins.ts#ArityTwins.ownersOf@338a0e644fdd
    pub(crate) fn owner_index(self, file: &FileAnalysis) -> &'r OwnerIndex {
        self.caches.owner_indexes.of(self.run, file.file_path, || owner_index(self.run, file, &MemberNames::of(self.run, file)))
    }
}

impl OwnerIndex {
    /// What the links call the class: its path, or its name where nothing holds it.
    pub fn class_symbol(&self, run: &Run, class: &ClassInfo) -> Text {
        self.path_at(run.class_name(class), class.line)
    }

    /// The same by the name and the line of the class.
    pub(super) fn path_at(&self, name: Text, line: u32) -> Text {
        self.classes.get(&(name, line)).copied().unwrap_or(name)
    }
}

/// A declaration of the file, written or generated.
pub(super) struct Node<'m> {
    /// `None` for a function.
    pub(super) class: Option<&'m ClassInfo>,
    pub(super) name: Text,
    pub(super) line: u32,
    pub(super) end_line: u32,
    /// Only of a function that states them (`FunctionInfo.column`).
    pub(super) columns: Option<Columns>,
    /// A method of a class of the file.
    member: bool,
    pub(super) stated: Stated<'m>,
    pub(super) symbol: Text,
}

#[derive(Clone, Copy)]
pub(super) struct Columns {
    pub(super) start: u32,
    pub(super) end: Option<u32>,
}

impl Columns {
    fn of(model: &Model, function: &FunctionInfo) -> Option<Self> {
        Some(Columns { start: function.column(model)?.get(), end: function.end_column(model).map(|end| end.get()) })
    }
}

/// What the file states of the functions of one name that start on one line.
#[derive(Clone, Copy, Default)]
pub(super) struct Stated<'m> {
    /// The last of them.
    last: Option<&'m FunctionInfo>,
    /// It is a test's title and no member.
    title: bool,
    /// Of the last one that states its columns.
    pub(super) columns: Option<Columns>,
    /// The column of the first.
    first: Option<u32>,
    /// Two of them stand at different columns: each is a declaration of its own.
    pub(super) twins: bool,
    /// A node has the name.
    noded: bool,
}

impl<'m> Node<'m> {
    fn is_function(&self) -> bool {
        self.class.is_none()
    }

    fn trait_impl<'t>(&self, run: &'t Run) -> Option<&'t str> {
        said(self.stated.last?.trait_impl(run.model())).map(|text| run.text(text))
    }

    fn cfg<'t>(&self, run: &'t Run) -> Option<&'t str> {
        said(self.stated.last?.cfg(run.model())).map(|text| run.text(text))
    }
}

/// Strictly larger lines; a function on exactly its class's lines (a one-line record's accessor) is the class's member. Two
/// functions whose columns are known are placed by them on a shared line: one that ends before the other starts there is its
/// sibling (a minified file), one written inside the other is its child.
// port: src/core/owner-paths.ts#contains@dbe6eac96d3b
fn contains(outer: &Node, inner: &Node) -> bool {
    if let (Some(Columns { start: from, end: Some(to) }), Some(Columns { start, end: Some(end) })) = (outer.columns, inner.columns) {
        return (outer.line, from) <= (inner.line, start)
            && (inner.end_line, end) <= (outer.end_line, to)
            && (outer.line < inner.line || outer.end_line > inner.end_line || from < start || end < to);
    }
    outer.line <= inner.line
        && outer.end_line >= inner.end_line
        && (outer.line < inner.line || outer.end_line > inner.end_line || (!outer.is_function() && inner.is_function()))
}

/// Of the classes called `name` in the file of `target`, which declares several, the one that code on the line of the other
/// file means by the name alone: the one at the first owner path of the classes that are open there, innermost first, then at
/// the top of the file. `None` where that path holds none or two.
// port: src/core/symbol-linker.ts#enclosingTwin@e1d62287e145
pub(crate) fn enclosing_twin(cx: Cx, (file, line): (&FileAnalysis, u32), name: Text, target: &Twins) -> Option<u32> {
    if line == 0 || !target.has(name) {
        return None;
    }
    let (run, model) = (cx.run, cx.run.model());
    let (here, declaring) = (cx.owner_index(file), run.analysis(target.file));
    let (there, classes) = (cx.owner_index(declaring), declaring.classes.of(model));
    let called = |class: &&ClassInfo| run.class_name(class) == name && class.synthetic(model).is_none();
    let twins = (0..).zip(classes).filter(|(_, class)| called(class)).map(|(at, class)| (at, there.class_symbol(run, class)));
    let twins: Vec<(u32, Text)> = twins.collect();
    let around = file.classes.of(model);
    let mut open: Vec<&str> =
        classes_open_at(model, around, line, true).into_iter().map(|class| run.texts.get(here.class_symbol(run, &around[class as usize]))).collect();
    open.sort_by_key(|path| Reverse(path.matches('.').count()));
    let name = run.texts.get(name);
    for scope in open.into_iter().chain([""]) {
        let is_there =
            |path: &str| if scope.is_empty() { path == name } else { path.strip_prefix(scope).and_then(|rest| rest.strip_prefix('.')) == Some(name) };
        let mut hits = twins.iter().filter(|(_, path)| is_there(run.texts.get(*path)));
        if let Some((hit, _)) = hits.next() {
            return hits.next().is_none().then_some(*hit);
        }
    }
    None
}

/// The index of one file. Functions are the names the links spell: the file's `complexities` rows, its functions and its
/// classes' methods as `Class.method`, generated members included (a link may end at a Lombok getter).
// port: src/core/owner-paths.ts#ownerIndex@f73b62e61fed
pub(super) fn owner_index(run: &Run, file: &FileAnalysis, members: &MemberNames) -> OwnerIndex {
    let nodes = owner_nodes(run, file, members);
    let nested = nodes.iter().any(|n| n.symbol != n.name);
    let mut index = OwnerIndex { nested, ..OwnerIndex::default() };
    if nested {
        for n in &nodes {
            // The last of two classes of a name on one line answers for both.
            if n.class.is_some() {
                index.classes.insert((n.name, n.line), n.symbol);
            }
        }
    }
    index
}

/// Whether the class has lines of its own.
pub(super) fn has_block(model: &Model, class: &ClassInfo) -> bool {
    class.synthetic(model).is_none() && class.line > 0 && class.end_line >= class.line
}

/// The declarations of a file in source order, each with its symbol; none where no owner can be told.
pub(super) fn owner_nodes<'m>(run: &Run<'m>, file: &FileAnalysis, members: &MemberNames) -> Vec<Node<'m>> {
    let model = run.model();
    let lexical = run.states(file.language, |stated| stated.lexical_class_ranges);
    let overloading = run.states(file.language, |stated| stated.overloaded_members);
    let all_classes = file.classes.of(model);
    let classes = || all_classes.iter().enumerate().filter(|(_, c)| has_block(model, c));
    // Where only a name the file declares in two scopes is spelled by its owner: the names written twice.
    let by_owner = !lexical && run.states(file.language, |stated| stated.twin_classes_by_owner);
    let twin_names = if by_owner { written_twice(classes().map(|(_, c)| run.class_name(c))) } else { NameSet::from_iter([]) };
    let modules = Modules::of(run, file);
    let functions = file.functions.of(model);
    let complexities = file.complexities.unwrap_or_default().of(model);

    // Trait and cfg facts need the index even without lexical nesting, as nested functions, overloads and modules do.
    let has_id_facts = |f: &FunctionInfo| says(f.trait_impl(model)) || says(f.cfg(model));
    let needed = overloading
        || !modules.spans.is_empty()
        || functions.len() + complexities.len() >= 2
        || all_classes.iter().flat_map(|c| c.methods.of(model)).chain(functions).any(has_id_facts);
    if !needed && !lexical && twin_names.is_empty() && !classes().any(|(_, c)| states_path(model, c)) {
        return Vec::new();
    }

    let mut nodes = Nodes::default();
    for f in functions {
        nodes.state(model, f.name.into(), f, true);
    }
    for (at, c) in all_classes.iter().enumerate() {
        for (m, name) in c.methods.of(model).iter().zip(members.of_class(at)) {
            nodes.state(model, *name, m, false);
        }
    }
    for (_, c) in classes() {
        let name = run.class_name(c);
        nodes.list.push(Node {
            class: Some(c),
            name,
            line: c.line,
            end_line: c.end_line,
            columns: None,
            member: false,
            stated: Stated::default(),
            symbol: name,
        });
    }
    // A complexities row states no column: the functions of a twin line stand for their rows.
    for c in complexities {
        nodes.add_function(c.function_name.into(), c.line, c.end_line, Placed::Row);
    }
    for f in functions {
        nodes.add_function(f.name.into(), f.line, f.end_line, Placed::Function(Columns::of(model, f)));
    }
    for (at, c) in classes() {
        for (m, name) in c.methods.of(model).iter().zip(members.of_class(at)) {
            nodes.add_function(*name, m.line, m.end_line, Placed::Method);
        }
    }
    let mut nodes = nodes.finish();

    // The innermost container of each node, by a sweep over the nodes in source order.
    let start = |n: &Node| n.columns.map_or(0, |at| at.start);
    let end = |n: &Node| n.columns.and_then(|at| at.end).unwrap_or(0);
    nodes.sort_by_key(|n| (n.line, start(n), Reverse(n.end_line), Reverse(end(n)), n.is_function()));
    let mut around: Vec<Option<u32>> = Vec::with_capacity(nodes.len());
    let mut open: Vec<u32> = Vec::new();
    for (at, n) in nodes.iter().enumerate() {
        while open.pop_if(|o| !contains(&nodes[*o as usize], n)).is_some() {}
        around.push(open.last().copied());
        open.push(at as u32);
    }

    let twins = (!twin_names.is_empty()).then(|| classes_in_several_scopes(run, &nodes, &around, &twin_names));
    let mut owners = Owners { run, modules, twins, container: Vec::new() };
    // Lexical class ranges own class nesting; a function inside a function is owned in every language. Where only the twins
    // are spelled by their owner, so are they and their own members, and nothing else.
    owners.container = (0..nodes.len())
        .map(|at| {
            let holder = around[at]?;
            let (n, outer) = (&nodes[at], &nodes[holder as usize]);
            let owned = lexical
                || (outer.is_function() && n.is_function())
                || owners.is_twin(at)
                || (n.is_function() && owners.is_twin(holder as usize) && owners.behind(n.name, outer.name).is_some());
            owned.then_some(holder)
        })
        .collect();
    // A class whose plugin states its path (`ClassInfo.idPath`) owns the members named through its label, wherever their
    // lines are: `Left::Builder.build` defined outside the class is `Left.Builder.build`.
    for (at, n) in nodes.iter().enumerate().filter(|(_, n)| n.class.is_some_and(|c| says(c.id_path))) {
        for (m, member) in nodes.iter().enumerate() {
            if member.is_function() && owners.container[m].is_none() && owners.behind(member.name, n.name).is_some() {
                owners.container[m] = Some(at as u32);
            }
        }
    }

    let mut symbols = vec![None; nodes.len()];
    for at in 0..nodes.len() {
        owners.symbol_of(&nodes, &mut symbols, at);
    }
    for (n, symbol) in nodes.iter_mut().zip(symbols) {
        n.symbol = symbol.unwrap_or(n.name);
    }
    // Ids of members are final only once every class and function has its owner path.
    if overloading {
        spell_overloads(run, &mut nodes);
    }
    spell_trait_methods(run, &mut nodes);
    spell_cfg_variants(run, &mut nodes);
    nodes
}

/// The nodes as they are gathered.
#[derive(Default)]
struct Nodes<'m> {
    list: Vec<Node<'m>>,
    stated: NumberMap<(Text, u32), Stated<'m>>,
    /// The columns that a node of twins has.
    columns: NumberSet<(Text, u32, Option<u32>)>,
}

/// Where a function was found.
enum Placed {
    /// A row of the complexities, which states no column.
    Row,
    /// A function of the file.
    Function(Option<Columns>),
    Method,
}

impl<'m> Nodes<'m> {
    /// The functions of the file come before the methods. Only two of them can be twins: one stands at another column than the
    /// first of the name.
    fn state(&mut self, model: &Model, name: Text, function: &'m FunctionInfo, free: bool) {
        let columns = Columns::of(model, function);
        let key = (name, function.line);
        let title = free && function.test_case.is_some();
        let start = columns.map(|at| at.start);
        let stated = self.stated.entry(key).or_insert(Stated { first: start, ..Stated::default() });
        let elsewhere = start.zip(stated.first).is_some_and(|(own, first)| own != first);
        let twins = stated.twins || (free && elsewhere);
        *stated = Stated { last: Some(function), title, columns: columns.or(stated.columns), twins, ..*stated };
    }

    fn add_function(&mut self, name: Text, line: u32, end_line: u32, placed: Placed) {
        if name == Text::EMPTY || line == 0 {
            return;
        }
        let stated = self.stated.entry((name, line)).or_default();
        let columns = match placed {
            Placed::Function(columns) => columns.filter(|_| stated.twins),
            _ => None,
        };
        if stated.twins {
            let at = (name, line, columns.map(|at| at.start));
            if matches!(placed, Placed::Row) || !self.columns.insert(at) {
                return;
            }
        } else if std::mem::replace(&mut stated.noded, true) {
            return;
        }
        // A generated member states no end line of its own: it is the line it is generated from.
        let end_line = end_line.max(line);
        let member = matches!(placed, Placed::Method);
        self.list.push(Node { class: None, name, line, end_line, columns, member, stated: Stated::default(), symbol: name });
    }

    fn finish(self) -> Vec<Node<'m>> {
        let Nodes { mut list, stated, .. } = self;
        for n in list.iter_mut().filter(|n| n.is_function()) {
            n.stated = stated.get(&(n.name, n.line)).copied().unwrap_or_default();
            n.columns = n.columns.or(n.stated.columns);
        }
        list
    }
}

/// The module blocks written inside the file.
struct Modules<'m> {
    spans: Vec<&'m InlineModuleSpan>,
    symbols: Vec<Text>,
}

impl<'m> Modules<'m> {
    fn of(run: &Run<'m>, file: &FileAnalysis) -> Self {
        let model = run.model();
        let all = file.inline_modules.unwrap_or_default().of(model);
        let spans = all.iter().filter(|m| !run.text(m.name).is_empty() && m.line > 0 && m.end_line >= m.line).collect();
        let mut modules = Modules { spans, symbols: Vec::new() };
        modules.symbols = (0..modules.spans.len()).map(|at| modules.symbol(run, at)).collect();
        modules
    }

    /// The innermost block whose lines hold these. A module is never its own owner, nor is another one on its very lines.
    fn around(&self, line: u32, end_line: u32, own: Option<&InlineModuleSpan>) -> Option<usize> {
        let mut best: Option<usize> = None;
        for (at, m) in self.spans.iter().enumerate() {
            if m.line > line || m.end_line < end_line || own.is_some_and(|own| m.line == own.line && m.end_line == own.end_line) {
                continue;
            }
            if best.is_none_or(|best| (m.line, Reverse(m.end_line)) > (self.spans[best].line, Reverse(self.spans[best].end_line))) {
                best = Some(at);
            }
        }
        best
    }

    fn symbol(&self, run: &Run, at: usize) -> Text {
        let own = self.spans[at];
        match self.around(own.line, own.end_line, Some(own)) {
            Some(up) => run.texts.member(self.symbol(run, up), own.name),
            None => own.name.into(),
        }
    }
}

/// Which node stands in which, and what that makes of its name.
struct Owners<'r, 'm> {
    run: &'r Run<'m>,
    modules: Modules<'m>,
    /// For each node whether it is one of [`classes_in_several_scopes`]; `None` where the file writes no class name twice,
    /// or its language does not tell such classes by their owner.
    twins: Option<Vec<bool>>,
    /// The node that owns each one.
    container: Vec<Option<u32>>,
}

impl<'r> Owners<'r, '_> {
    fn is_twin(&self, at: usize) -> bool {
        self.twins.as_ref().is_some_and(|twins| twins[at])
    }

    /// What a name has behind that of a class.
    fn behind(&self, name: Text, class: Text) -> Option<&'r str> {
        behind(self.run.texts.get(name), self.run.texts.get(class))
    }

    fn symbol_of(&self, nodes: &[Node], symbols: &mut [Option<Text>], at: usize) -> Text {
        if let Some(symbol) = symbols[at] {
            return symbol;
        }
        let n = &nodes[at];
        // Containers are strictly larger, but a class takes a member by its name alone: nothing may go around for ever.
        symbols[at] = Some(n.name);
        let texts = &self.run.texts;
        let owner = self.container[at].map(|owner| owner as usize);
        let owner_symbol = owner.map(|owner| self.symbol_of(nodes, symbols, owner));
        let owner = owner.map(|owner| &nodes[owner]);
        let name = texts.get(n.name);
        let symbol = match (n.class, owner, owner_symbol) {
            (Some(class), ..) => self.class_path(class, name, self.is_twin(at), owner.zip(owner_symbol)),
            (None, Some(owner), Some(path)) if owner.class.is_some() => {
                // A name that already starts with the class (`Builder.build`) takes the class's id in its place; a bare member
                // name is qualified only when the class itself is nested.
                (path != owner.name).then(|| [texts.get(path), ".", self.behind(n.name, owner.name).unwrap_or(name)].concat())
            }
            (None, Some(owner), Some(path)) => {
                // A local function is always owned (`via_def.kickoff`). A test whose label already opens with the suite
                // (`league › builds`) keeps that spelling.
                let label = texts.get(owner.name);
                let opens = || name.strip_prefix(label).is_some_and(|rest| rest.starts_with(" ›") || rest.starts_with(" >") || rest.starts_with(':'));
                (!(name.contains(['›', '>']) && opens())).then(|| [texts.get(path), ".", local_part(n, name)].concat())
            }
            _ if n.member || self.modules.spans.is_empty() || name.contains('.') => None,
            _ => self.modules.around(n.line, n.end_line, None).map(|module| {
                // A function the plugin already named by its module (`pitch::helper`) keeps one spelling: `pitch.helper`.
                let own = name.strip_prefix(self.run.text(self.modules.spans[module].path)).and_then(|rest| rest.strip_prefix("::")).unwrap_or(name);
                [texts.get(self.modules.symbols[module]), ".", own].concat()
            }),
        };
        let symbol = symbol.map_or(n.name, |symbol| texts.keep(&symbol));
        symbols[at] = Some(symbol);
        symbol
    }

    /// `None` where it is the name.
    fn class_path(&self, class: &ClassInfo, name: &str, twin: bool, owner: Option<(&Node, Text)>) -> Option<String> {
        // Where only the twins are spelled by their owner, the owner a plugin states stands inside the one the lines show.
        let says_owner = if self.twins.is_some() { twin } else { owner.is_none() };
        let stated = said(class.owner(self.run.model())).filter(|_| says_owner).map(|text| self.run.text(text));
        let id_path = said(class.id_path).map(|text| self.run.text(text));
        // A path-shaped label the owner's name does not lead (a compact `League::Table` in `module Cup`) is spelled by its path.
        if let (None, Some(path)) = (owner, id_path) {
            return Some(path.to_string());
        }
        let path: Vec<&str> = owner.map(|(_, symbol)| self.run.texts.get(symbol)).filter(|path| !path.is_empty()).into_iter().chain(stated).collect();
        if path.is_empty() {
            return None;
        }
        let leaf = owner.filter(|(owner, _)| owner.class.is_some()).map_or(name, |(owner, _)| leaf_of(name, self.run.texts.get(owner.name)));
        let own = id_path.filter(|_| leaf == name).unwrap_or(leaf);
        Some([&path.join("."), ".", own].concat())
    }
}

/// Whether a plugin states where the class stands, which its lines need not show.
pub(super) fn states_path(model: &Model, class: &ClassInfo) -> bool {
    says(class.owner(model)) || says(class.id_path)
}

/// A class's own name: one a plugin already writes through its owner (`Left::Builder` inside `Left`) keeps only its last part.
fn leaf_of<'t>(name: &'t str, owner: &str) -> &'t str {
    let Some(behind) = name.strip_prefix(owner) else { return name };
    let rest = behind.trim_start_matches(|c| !is_word(c));
    if rest.is_empty() || rest.len() == behind.len() {
        name
    } else {
        rest
    }
}

/// What a local function adds to its owner's path: the member of a path-shaped name (`Club.build` → `build`). The name of a
/// function written in place and a test's title (`parses 1.5 goals`) are one part, points included.
fn local_part<'t>(n: &Node, name: &'t str) -> &'t str {
    match name.rfind('.') {
        Some(dot) if !n.stated.title && !is_handed_on_name(name) => &name[dot + 1..],
        _ => name,
    }
}

/// For each node whether it is a class among `names` that the file declares in two scopes or more (`Entry` in `HomeTable` and
/// in `AwayTable`): one whose owner paths differ. A class and its companion share one scope, so their paths are the same and
/// they tell nothing apart.
// port: src/core/owner-paths.ts#classesInSeveralScopes@0e22e1a76a02
fn classes_in_several_scopes(run: &Run, nodes: &[Node], around: &[Option<u32>], names: &NameSet) -> Vec<bool> {
    let path_of = |at: usize| {
        std::iter::successors(Some(at), |at| around[*at].map(|up| up as usize)).map(|at| {
            let owner = nodes[at].class.and_then(|c| c.owner(run.model())).map_or("", |owner| run.text(owner));
            (owner, nodes[at].name)
        })
    };
    let mut twins: Vec<usize> = (0..nodes.len()).filter(|at| nodes[*at].class.is_some() && names.contains(nodes[*at].name)).collect();
    twins.sort_unstable_by_key(|at| nodes[*at].name.index());
    let mut several = vec![false; nodes.len()];
    for named in twins.chunk_by(|a, b| nodes[*a].name == nodes[*b].name) {
        // Where one path differs from the first, each has another that differs from it.
        if named.iter().any(|at| !path_of(*at).eq(path_of(named[0]))) {
            named.iter().for_each(|at| several[*at] = true);
        }
    }
    several
}

/// A parameter list as the id writes it: each type as the source writes it, whitespace dropped, no names, an untyped
/// parameter `_` (so `Pick(_,_)` still says two); joined with `,`.
// port: src/core/owner-paths.ts#parameterTypes@fe5814b90c16
fn parameter_types(run: &Run, params: &[ParamInfo]) -> String {
    let mut spelled = String::new();
    for (at, p) in params.iter().enumerate() {
        if at > 0 {
            spelled.push(',');
        }
        let from = spelled.len();
        // A C++ `const std::string&` is as written, so that the ids of a header and of its `.cpp` are the same.
        spell_type(&mut spelled, p.type_as_written.or(p.r#type).map_or("", |written| run.text(written)));
        if spelled.len() == from {
            spelled.push('_');
        }
    }
    spelled
}

/// The type without whitespace, except one space where two words would otherwise run together (`const string`).
fn spell_type(spelled: &mut String, written: &str) {
    let mut parts = written.split(model::is_space).filter(|part| !part.is_empty());
    spelled.push_str(parts.next().unwrap_or(""));
    for part in parts {
        if spelled.ends_with(is_word) && part.starts_with(is_word) {
            spelled.push(' ');
        }
        spelled.push_str(part);
    }
}

/// The nodes that `among` takes, those of one symbol together and in their order: only groups of two or more.
fn alike(nodes: &[Node], among: impl Fn(&Node) -> bool) -> Vec<Vec<usize>> {
    let mut all: Vec<usize> = (0..nodes.len()).filter(|at| nodes[*at].is_function() && among(&nodes[*at])).collect();
    all.sort_by_key(|at| nodes[*at].symbol.index());
    all.chunk_by(|a, b| nodes[*a].symbol == nodes[*b].symbol).filter(|group| group.len() > 1).map(<[usize]>::to_vec).collect()
}

/// Where a name is declared at two or more lines in one scope (the same owner-qualified symbol) and none of those is a property
/// accessor, each declaration's id carries its parameter types: `Squad.Pick(int)`. Members of a group that still spell alike
/// (`Pick(int)` twice, an overload told apart only by a Swift label) keep the plain name. Templates the head tells apart
/// (`FunctionInfo.templated`) are declarations of their own, though they spell alike: the second and later carry `#2`, `#3`.
// port: src/core/owner-paths.ts#spellOverloads@9d7770eca2b1
fn spell_overloads(run: &Run, nodes: &mut [Node]) {
    let model = run.model();
    let templated = |n: &Node| n.stated.last.is_some_and(|f| f.templated(model).is_some());
    for group in alike(nodes, |n| n.stated.last.is_some_and(|f| f.accessor(model).is_none() && f.getter(model).is_none())) {
        let spelled: Vec<String> = group
            .iter()
            .map(|at| {
                let params = nodes[*at].stated.last.map(|f| f.params).unwrap_or_default().of(model);
                [run.texts.get(nodes[*at].symbol), "(", &parameter_types(run, params), ")"].concat()
            })
            .collect();
        // Those that spell alike together, in the order of the group.
        let mut order: Vec<usize> = (0..group.len()).collect();
        order.sort_by_key(|i| &spelled[*i]);
        for same in order.chunk_by(|a, b| spelled[*a] == spelled[*b]) {
            if same.len() > 1 && !same.iter().all(|i| templated(&nodes[group[*i]])) {
                continue;
            }
            for (before, i) in same.iter().enumerate() {
                nodes[group[*i]].symbol = match before {
                    0 => run.texts.keep(&spelled[*i]),
                    _ => run.texts.keep(&format!("{}#{}", spelled[*i], before + 1)),
                };
            }
        }
    }
}

/// Trait or cfg text as an id's suffix: `::` → `.`, whitespace dropped.
// port: src/core/owner-paths.ts#idFactSuffix@aae2dba7618c
fn id_fact_suffix(text: &str) -> String {
    text.replace("::", ".").split(model::is_space).collect()
}

/// Where an inherent method and a trait method of one type share a name, or two traits' methods do, the trait one's id carries
/// the trait: `Club.name(Named)`. A lone inherent or lone trait method keeps `Club.name`.
// port: src/core/owner-paths.ts#spellTraitMethods@13c23407d3de
fn spell_trait_methods(run: &Run, nodes: &mut [Node]) {
    if !nodes.iter().any(|n| n.trait_impl(run).is_some()) {
        return;
    }
    for at in alike(nodes, |_| true).concat() {
        if let Some(name) = nodes[at].trait_impl(run) {
            nodes[at].symbol = run.texts.keep(&[run.texts.get(nodes[at].symbol), "(", &id_fact_suffix(name), ")"].concat());
        }
    }
}

/// Where the same owner-qualified name exists under different `#[cfg]` predicates, each id carries its predicate:
/// `Club.save#unix`. A single-cfg method (or none) keeps its plain name.
// port: src/core/owner-paths.ts#spellCfgVariants@7662673be08b
fn spell_cfg_variants(run: &Run, nodes: &mut [Node]) {
    for group in alike(nodes, |n| n.cfg(run).is_some()) {
        let first = nodes[group[0]].cfg(run);
        if group.iter().all(|at| nodes[*at].cfg(run) == first) {
            continue;
        }
        for at in group {
            let suffix = id_fact_suffix(nodes[at].cfg(run).unwrap_or(""));
            nodes[at].symbol = run.texts.keep(&[run.texts.get(nodes[at].symbol), "#", &suffix].concat());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::with_facts;

    const FACTS: [&str; 2] = [
        r#"{"java":{"has":{},"lexicalClassRanges":true,"overloadedMembers":true},"rust":{"has":{},"lexicalClassRanges":true},"scala":{"has":{},"twinClassesByOwner":true}}"#,
        "{}",
    ];

    /// Each declaration of the one file as `name@line symbol`, in source order.
    #[track_caller]
    fn symbols(language: &str, file: &str, wanted: &[&str]) {
        let files = format!(r#"[{{"filePath":"club","language":"{language}",{file}}}]"#);
        with_facts(&files, FACTS, |run| {
            let nodes = owner_nodes(run, &run.files()[0], &MemberNames::of(run, &run.files()[0]));
            let text = |text: Text| run.texts.get(text);
            let found: Vec<String> = nodes.iter().map(|n| format!("{}@{} {}", text(n.name), n.line, text(n.symbol))).collect();
            assert_eq!(found, wanted);
        });
    }

    #[test]
    fn a_nested_class_and_its_members_have_the_path_of_the_owner() {
        let classes = r#""classes":[
            {"name":"Garage","line":1,"endLine":20,"methods":[{"name":"open","line":2,"endLine":3}]},
            {"name":"Car","line":5,"endLine":15,"methods":[{"name":"build","line":6,"endLine":7}]},
            {"name":"Car.Builder","line":8,"endLine":12,"methods":[{"name":"build","line":9,"endLine":9}]}]"#;
        let wanted = [
            "Garage@1 Garage",
            "Garage.open@2 Garage.open",
            "Car@5 Garage.Car",
            "Car.build@6 Garage.Car.build",
            "Car.Builder@8 Garage.Car.Builder",
            "Car.Builder.build@9 Garage.Car.Builder.build",
        ];
        symbols("java", classes, &wanted);
        // A language that says nothing of its class ranges.
        symbols("go", classes, &[]);
        let plain = ["Garage@1 Garage", "Garage.open@2 Garage.open", "Car@5 Car", "Car.build@6 Car.build", "Car.Builder@8 Car.Builder"];
        let functions = r#""functions":[{"name":"open","line":30,"endLine":31},{"name":"run","line":40,"endLine":41}]"#;
        let wanted = [&plain[..], &["Car.Builder.build@9 Car.Builder.build", "open@30 open", "run@40 run"]].concat();
        symbols("go", &format!("{classes},{functions}"), &wanted);
    }

    #[test]
    fn a_member_on_the_very_lines_of_its_class_is_the_class_s() {
        let classes =
            r#""classes":[{"name":"Club","line":1,"endLine":9},{"name":"Badge","line":3,"endLine":3,"methods":[{"name":"rank","line":3,"endLine":0}]}]"#;
        symbols("java", classes, &["Club@1 Club", "Badge@3 Club.Badge", "Badge.rank@3 Club.Badge.rank"]);
    }

    #[test]
    fn a_local_function_has_the_path_of_the_one_around_it() {
        let functions = r#""functions":[
            {"name":"kickoff","line":1,"endLine":20},
            {"name":"Match.score","line":2,"endLine":9},
            {"name":"<items[].run@3#2>","line":3,"endLine":4},
            {"name":"parses 1.5 goals","line":5,"endLine":6,"testCase":{"kind":"case"}},
            {"name":"league","line":30,"endLine":40},
            {"name":"league › builds","line":31,"endLine":39},
            {"name":"cup › builds","line":32,"endLine":33}]"#;
        let wanted = [
            "kickoff@1 kickoff",
            "Match.score@2 kickoff.score",
            "<items[].run@3#2>@3 kickoff.score.<items[].run@3#2>",
            "parses 1.5 goals@5 kickoff.score.parses 1.5 goals",
            "league@30 league",
            "league › builds@31 league › builds",
            "cup › builds@32 league › builds.cup › builds",
        ];
        symbols("go", functions, &wanted);
    }

    #[test]
    fn functions_of_one_line_are_placed_by_their_columns() {
        let functions = r#""functions":[
            {"name":"home","line":1,"endLine":1,"column":1,"endColumn":40},
            {"name":"pick","line":1,"endLine":1,"column":5,"endColumn":20},
            {"name":"away","line":1,"endLine":1,"column":50,"endColumn":90},
            {"name":"pick","line":1,"endLine":1,"column":60,"endColumn":70},
            {"name":"pick","line":1,"endLine":1,"column":60,"endColumn":70}]"#;
        let placed = ["home@1 home", "pick@1 home.pick", "away@1 away", "pick@1 away.pick"];
        symbols("go", functions, &placed);
        // A row states no column: the twins stand for theirs.
        let rows = r#""complexities":[{"functionName":"pick","line":1,"endLine":1},{"functionName":"score","line":4,"endLine":5}]"#;
        symbols("go", &format!("{functions},{rows}"), &[&placed[..], &["score@4 score"]].concat());
        let same = r#""functions":[{"name":"pick","line":1,"endLine":2,"column":5},{"name":"pick","line":1,"endLine":3,"column":5},{"name":"pick","line":1,"endLine":4}]"#;
        symbols("go", same, &["pick@1 pick"]);
    }

    #[test]
    fn a_stated_path_is_the_one_of_the_class_and_its_members() {
        let file = r#""classes":[
            {"name":"Left::Builder","idPath":"Left.Builder","line":1,"endLine":3},
            {"name":"Table","owner":"League","line":5,"endLine":9,"methods":[{"name":"rank","line":6,"endLine":6}]},
            {"name":"Kit","owner":"","idPath":"","line":11,"endLine":12}],
            "functions":[{"name":"Left::Builder.build","line":20,"endLine":21}]"#;
        let wanted = [
            "Left::Builder@1 Left.Builder",
            "Table@5 League.Table",
            "Table.rank@6 League.Table.rank",
            "Kit@11 Kit",
            "Left::Builder.build@20 Left.Builder.build",
        ];
        symbols("java", file, &wanted);
        let inside = r#""classes":[{"name":"Left","line":1,"endLine":9},{"name":"Left::Builder","line":2,"endLine":3}]"#;
        symbols("java", inside, &["Left@1 Left", "Left::Builder@2 Left.Builder"]);
    }

    #[test]
    fn a_name_goes_without_that_of_its_owner_and_what_is_between() {
        for (name, leaf) in [("Left::Builder", "Builder"), ("Left.Kit", "Kit"), ("Lefty", "Lefty"), ("Left", "Left"), ("Left::", "Left::"), ("Kit", "Kit")] {
            assert_eq!(leaf_of(name, "Left"), leaf);
        }
    }

    #[test]
    fn only_the_twins_have_the_path_of_the_owner_where_a_language_says_so() {
        let classes = r#""classes":[
            {"name":"HomeTable","line":1,"endLine":9},
            {"name":"Entry","line":2,"endLine":4,"methods":[{"name":"rank","line":3,"endLine":3}]},
            {"name":"Badge","line":5,"endLine":6},
            {"name":"AwayTable","line":11,"endLine":19},
            {"name":"Entry","owner":"Cup","line":12,"endLine":14}]"#;
        let wanted = [
            "HomeTable@1 HomeTable",
            "Entry@2 HomeTable.Entry",
            "Entry.rank@3 HomeTable.Entry.rank",
            "Badge@5 Badge",
            "AwayTable@11 AwayTable",
            "Entry@12 AwayTable.Cup.Entry",
        ];
        symbols("scala", classes, &wanted);
        // A class and its companion share one scope.
        let companions = r#""classes":[{"name":"League","line":1,"endLine":9},{"name":"Club","line":2,"endLine":3},{"name":"Club","line":4,"endLine":5}]"#;
        symbols("scala", companions, &["League@1 League", "Club@2 Club", "Club@4 Club"]);
    }

    #[test]
    fn a_function_in_a_module_block_has_its_path() {
        let file = r#""inlineModules":[
            {"name":"pitch","path":"pitch","line":1,"endLine":20},
            {"name":"inner","path":"pitch::inner","line":3,"endLine":9},
            {"name":"","path":"","line":4,"endLine":5}],
            "functions":[
            {"name":"pitch::inner::mow","line":4,"endLine":5},
            {"name":"water","line":11,"endLine":12},
            {"name":"Club.run","line":13,"endLine":14},
            {"name":"sell","line":30,"endLine":31}]"#;
        symbols("rust", file, &["pitch::inner::mow@4 pitch.inner.mow", "water@11 pitch.water", "Club.run@13 Club.run", "sell@30 sell"]);
    }

    /// The symbols of two methods `pick` of a `Squad`, each with these fields beside its name and lines.
    #[track_caller]
    fn picks(language: &str, given: [&str; 2], wanted: [&str; 2]) {
        let [second, third] = given;
        let methods = format!(r#"{{"name":"pick","line":2,"endLine":2{second}}},{{"name":"pick","line":3,"endLine":3{third}}}"#);
        let wanted = [format!("Squad.pick@2 {}", wanted[0]), format!("Squad.pick@3 {}", wanted[1])];
        let classes = format!(r#""classes":[{{"name":"Squad","line":1,"endLine":20,"methods":[{methods}]}}]"#);
        symbols(language, &classes, &["Squad@1 Squad", &wanted[0], &wanted[1]]);
    }

    #[test]
    fn overloads_carry_their_parameter_types() {
        let of_int = r#","params":[{"name":"a","type":"int"},{"name":"b","type":null}]"#;
        let of_list = r#","params":[{"name":"a","type":"Kits","typeAsWritten":"List < Kit >"}]"#;
        picks("java", [of_int, of_list], ["Squad.pick(int,_)", "Squad.pick(List<Kit>)"]);
        picks("java", [of_int, ""], ["Squad.pick(int,_)", "Squad.pick()"]);
        picks("java", [of_int, of_int], ["Squad.pick", "Squad.pick"]);
        picks("rust", [of_int, of_list], ["Squad.pick", "Squad.pick"]);
        let template = &format!(r#"{of_int},"templated":true"#);
        picks("java", [template, template], ["Squad.pick(int,_)", "Squad.pick(int,_)#2"]);
        picks("java", [template, of_int], ["Squad.pick", "Squad.pick"]);
        // Those that spell alike are told apart by their order among themselves.
        let method = |line: u32, more: &str| format!(r#"{{"name":"pick","line":{line}{more}}}"#);
        let methods = [method(2, template), method(3, ""), method(4, template), method(5, of_list), method(6, template)].join(",");
        let wanted = ["(int,_)", "()", "(int,_)#2", "(List<Kit>)", "(int,_)#3"];
        let wanted: Vec<String> = wanted.iter().zip(2..).map(|(params, line)| format!("Squad.pick@{line} Squad.pick{params}")).collect();
        let wanted: Vec<&str> = std::iter::once("Squad@1 Squad").chain(wanted.iter().map(String::as_str)).collect();
        symbols("java", &format!(r#""classes":[{{"name":"Squad","line":1,"endLine":20,"methods":[{methods}]}}]"#), &wanted);
        // An accessor is no overload.
        picks("java", [of_int, r#","getter":true"#], ["Squad.pick", "Squad.pick"]);
        picks("java", [of_int, r#","accessor":"set""#], ["Squad.pick", "Squad.pick"]);
    }

    #[test]
    fn a_type_keeps_one_space_between_two_words() {
        let written = ["const  std::string &", " Map < A ,\tB > ", "a\u{85}b", "\u{feff}Kit\u{a0}Bag", " "];
        for (written, wanted) in written.into_iter().zip(["const std::string&", "Map<A,B>", "a\u{85}b", "Kit Bag", ""]) {
            let mut spelled = String::new();
            spell_type(&mut spelled, written);
            assert_eq!(spelled, wanted);
        }
    }

    #[test]
    fn a_trait_and_a_predicate_tell_namesakes_apart() {
        let (unix, other) = (r#","cfg":"unix""#, r#","cfg":"not( unix )""#);
        picks("rust", ["", r#","traitImpl":"cup::Into < Kit >""#], ["Squad.pick", "Squad.pick(cup.Into<Kit>)"]);
        picks("rust", [unix, other], ["Squad.pick#unix", "Squad.pick#not(unix)"]);
        picks("rust", [unix, unix], ["Squad.pick", "Squad.pick"]);
        picks("rust", [unix, ""], ["Squad.pick", "Squad.pick"]);
    }

    #[test]
    fn a_class_symbol_is_the_name_where_nothing_holds_the_class() {
        let files = r#"[
            {"filePath":"club","language":"java","classes":[
                {"name":"Club","line":1,"endLine":9},{"name":"Kit","line":2,"endLine":3},{"name":"Bag","line":4,"endLine":5,"synthetic":true}]},
            {"filePath":"league","language":"java","classes":[{"name":"League","line":1,"endLine":9}]}]"#;
        with_facts(files, FACTS, |run| {
            let index = |at: usize| owner_index(run, &run.files()[at], &MemberNames::of(run, &run.files()[at]));
            let classes = run.files()[0].classes.of(run.model());
            let spelled: Vec<&str> = classes.iter().map(|class| run.texts.get(index(0).class_symbol(run, class))).collect();
            assert_eq!(spelled, ["Club", "Club.Kit", "Bag"]);
            assert_eq!([index(0).nested, index(1).nested], [true, false]);
        });
    }
}
