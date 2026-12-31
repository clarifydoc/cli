//! A node of a tree with the text that the tree was made of.

use tree_sitter::Node;

#[derive(Clone, Copy)]
pub struct Part<'a> {
    pub node: Node<'a>,
    source: &'a str,
}

impl PartialEq for Part<'_> {
    fn eq(&self, other: &Self) -> bool {
        self.node.id() == other.node.id()
    }
}

impl<'a> Part<'a> {
    pub fn new(node: Node<'a>, source: &'a str) -> Self {
        Part { node, source }
    }

    fn with(self, node: Node<'a>) -> Self {
        Part { node, ..self }
    }

    pub fn kind(self) -> &'a str {
        self.node.kind()
    }

    pub fn is(self, kind: &str) -> bool {
        self.kind() == kind
    }

    pub fn text(self) -> &'a str {
        &self.source[self.node.byte_range()]
    }

    /// The line it begins on, from 1.
    pub fn line(self) -> u32 {
        self.node.start_position().row as u32 + 1
    }

    /// Where it begins on its line, in UTF-16 units.
    pub fn column(self) -> u32 {
        let start = self.node.start_byte();
        js_regex::units(&self.source[start - self.node.start_position().column..start]) as u32
    }

    pub fn field(self, name: &str) -> Option<Self> {
        self.node.child_by_field_name(name).map(|node| self.with(node))
    }

    /// Every part that stands in this field.
    pub fn fields(self, name: &str) -> Vec<Self> {
        self.node.children_by_field_name(name, &mut self.node.walk()).map(|node| self.with(node)).collect()
    }

    pub fn children(self) -> Vec<Self> {
        self.node.children(&mut self.node.walk()).map(|node| self.with(node)).collect()
    }

    /// The children that the grammar has a name for.
    pub fn named(self) -> Vec<Self> {
        self.node.named_children(&mut self.node.walk()).map(|node| self.with(node)).collect()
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
        &self.source[inner.node.end_byte()..self.node.end_byte()]
    }

    /// The first named part in this one that begins at a byte of the source or behind it.
    ///
    // port: src/extractors/plugins/shared/handler-taint.ts#firstNamedFrom@18fdb28f8314
    pub fn first_from(self, at: usize) -> Option<Self> {
        self.named().into_iter().find_map(|part| match part.node.byte_range() {
            range if range.start >= at => Some(part),
            range if range.end > at => part.first_from(at),
            _ => None,
        })
    }

    pub fn first_named(self) -> Option<Self> {
        self.node.named_child(0).map(|node| self.with(node))
    }

    /// Whether the grammar has a name for it.
    pub fn is_named(self) -> bool {
        self.node.is_named()
    }

    pub fn is_leaf(self) -> bool {
        self.node.child_count() == 0
    }

    pub fn parent(self) -> Option<Self> {
        self.node.parent().map(|node| self.with(node))
    }

    /// The named part before this one in the same parent.
    pub fn previous_named(self) -> Option<Self> {
        self.node.prev_named_sibling().map(|node| self.with(node))
    }

    /// The named part behind this one in the same parent.
    pub fn next_named(self) -> Option<Self> {
        self.node.next_named_sibling().map(|node| self.with(node))
    }

    /// Calls `each` for this part and all named ones in it, in the order of the text.
    pub fn each_named(self, each: &mut impl FnMut(Self)) {
        each(self);
        for child in self.named() {
            child.each_named(each);
        }
    }
}
