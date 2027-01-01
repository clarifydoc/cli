//! A node of a tree with the text that the tree was made of. The tree is the one a reader has of the runtime, or the copy of
//! one that `file-tree` makes.

use file_tree::Names;

#[derive(Clone, Copy)]
enum Node<'a> {
    Runtime(tree_sitter::Node<'a>),
    /// Its kind and its field are numbers, which the grammar has names for.
    Copied(file_tree::Node<'a>, &'a Names),
}

#[derive(Clone, Copy)]
pub struct Part<'a> {
    node: Node<'a>,
    source: &'a str,
}

impl PartialEq for Part<'_> {
    fn eq(&self, other: &Self) -> bool {
        self.id() == other.id()
    }
}

impl<'a> Part<'a> {
    /// The whole of a tree of the runtime.
    pub fn of(tree: &'a tree_sitter::Tree, source: &'a str) -> Self {
        Part { node: Node::Runtime(tree.root_node()), source }
    }

    /// The whole of a copied tree. The names are those of the grammar it was read with.
    pub fn of_copy(tree: &'a file_tree::Tree<'a>, names: &'a Names, source: &'a str) -> Self {
        Part { node: Node::Copied(tree.root(), names), source }
    }

    fn with(self, node: Node<'a>) -> Self {
        Part { node, ..self }
    }

    fn runtime(self, node: tree_sitter::Node<'a>) -> Self {
        self.with(Node::Runtime(node))
    }

    /// What no other part of its tree has.
    pub fn id(self) -> usize {
        match self.node {
            Node::Runtime(node) => node.id(),
            Node::Copied(node, _) => node.index(),
        }
    }

    pub fn kind(self) -> &'a str {
        match self.node {
            Node::Runtime(node) => node.kind(),
            Node::Copied(node, names) => names.kind_name(node.kind()),
        }
    }

    /// Whether the grammar has a name for it.
    pub fn is_named(self) -> bool {
        match self.node {
            Node::Runtime(node) => node.is_named(),
            Node::Copied(node, _) => node.is_named(),
        }
    }

    /// The byte of the source that it begins at.
    pub fn start(self) -> usize {
        match self.node {
            Node::Runtime(node) => node.start_byte(),
            Node::Copied(node, _) => node.start(),
        }
    }

    /// The byte behind its last one.
    pub fn end(self) -> usize {
        match self.node {
            Node::Runtime(node) => node.end_byte(),
            Node::Copied(node, _) => node.end(),
        }
    }

    /// The line it begins on, from 1.
    pub fn line(self) -> u32 {
        let row = match self.node {
            Node::Runtime(node) => node.start_position().row,
            Node::Copied(node, _) => node.row(),
        };
        row as u32 + 1
    }

    pub fn parent(self) -> Option<Self> {
        match self.node {
            Node::Runtime(node) => node.parent().map(|node| self.runtime(node)),
            Node::Copied(node, names) => node.parent().map(|node| self.with(Node::Copied(node, names))),
        }
    }

    pub fn children(self) -> Vec<Self> {
        match self.node {
            Node::Runtime(node) => node.children(&mut node.walk()).map(|node| self.runtime(node)).collect(),
            Node::Copied(node, names) => node.children().map(|node| self.with(Node::Copied(node, names))).collect(),
        }
    }

    /// The children that the grammar has a name for.
    pub fn named(self) -> Vec<Self> {
        match self.node {
            Node::Runtime(node) => node.named_children(&mut node.walk()).map(|node| self.runtime(node)).collect(),
            Node::Copied(node, names) => node.named_children().map(|node| self.with(Node::Copied(node, names))).collect(),
        }
    }

    pub fn first_named(self) -> Option<Self> {
        match self.node {
            Node::Runtime(node) => node.named_child(0).map(|node| self.runtime(node)),
            Node::Copied(node, names) => node.named_children().next().map(|node| self.with(Node::Copied(node, names))),
        }
    }

    pub fn is_leaf(self) -> bool {
        match self.node {
            Node::Runtime(node) => node.child_count() == 0,
            Node::Copied(node, _) => node.children().next().is_none(),
        }
    }

    /// The named part before this one in the same parent.
    pub fn previous_named(self) -> Option<Self> {
        match self.node {
            Node::Runtime(node) => node.prev_named_sibling().map(|node| self.runtime(node)),
            Node::Copied(node, names) => {
                let before = node.parent()?.named_children().take_while(|child| child.index() < node.index());
                before.last().map(|node| self.with(Node::Copied(node, names)))
            }
        }
    }

    /// The named part behind this one in the same parent.
    pub fn next_named(self) -> Option<Self> {
        match self.node {
            Node::Runtime(node) => node.next_named_sibling().map(|node| self.runtime(node)),
            Node::Copied(node, names) => {
                let behind = node.parent()?.named_children().find(|child| child.index() > node.index());
                behind.map(|node| self.with(Node::Copied(node, names)))
            }
        }
    }

    pub fn field(self, name: &str) -> Option<Self> {
        match self.node {
            Node::Runtime(node) => node.child_by_field_name(name).map(|node| self.runtime(node)),
            Node::Copied(node, names) => node.child(names.field(name)?).map(|node| self.with(Node::Copied(node, names))),
        }
    }

    /// Every part that stands in this field.
    pub fn fields(self, name: &str) -> Vec<Self> {
        match self.node {
            Node::Runtime(node) => node.children_by_field_name(name, &mut node.walk()).map(|node| self.runtime(node)).collect(),
            Node::Copied(node, names) => {
                let field = names.field(name);
                let of_field = node.children().filter(|child| field == Some(child.field()));
                of_field.map(|node| self.with(Node::Copied(node, names))).collect()
            }
        }
    }

    pub fn is(self, kind: &str) -> bool {
        self.kind() == kind
    }

    pub fn text(self) -> &'a str {
        &self.source[self.start()..self.end()]
    }

    /// Where it begins on its line, in UTF-16 units.
    pub fn column(self) -> u32 {
        let before = &self.source[..self.start()];
        js_regex::units(&before[before.rfind('\n').map_or(0, |at| at + 1)..]) as u32
    }

    /// The named children of what stands in a field.
    pub fn named_in(self, field: &str) -> Vec<Self> {
        self.field(field).map(Self::named).unwrap_or_default()
    }

    /// The text of what stands in a field. Empty where nothing does.
    pub fn text_in(self, field: &str) -> &'a str {
        self.field(field).map_or("", Self::text)
    }

    /// What `a + b + c` begins with. None for any other expression.
    pub fn first_operand(self) -> Option<Self> {
        if !self.is("binary_expression") || self.text_in("operator") != "+" {
            return None;
        }
        let mut first = self;
        while first.is("binary_expression") {
            first = first.field("left")?;
        }
        Some(first)
    }

    /// The text of this part behind one that stands in it.
    pub fn text_behind(self, inner: Self) -> &'a str {
        &self.source[inner.end()..self.end()]
    }

    /// The first named part in this one that begins at a byte of the source or behind it.
    ///
    // port: src/extractors/plugins/shared/handler-taint.ts#firstNamedFrom@18fdb28f8314
    pub fn first_from(self, at: usize) -> Option<Self> {
        self.named().into_iter().find_map(|part| match part {
            part if part.start() >= at => Some(part),
            part if part.end() > at => part.first_from(at),
            _ => None,
        })
    }

    /// This part and all named ones in it, in the order of the text.
    pub fn all_named(self) -> impl Iterator<Item = Self> {
        let mut left = vec![self];
        std::iter::from_fn(move || {
            let part = left.pop()?;
            left.extend(part.named().into_iter().rev());
            Some(part)
        })
    }
}
