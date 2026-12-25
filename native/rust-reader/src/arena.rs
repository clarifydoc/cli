//! One parsed text as an owned tree: the named nodes without comments, attributes, `mut` and labels, linked by index, with the
//! arguments of its macros (which the grammar leaves as tokens) parsed on their own and hung under their token tree.

use crate::lexer::{lex, Tok};
use reader_core::lookup::LookupMap;
use std::cell::{Cell, RefCell};
use std::sync::OnceLock;
use tree_sitter::Node;

/// No node.
pub const NONE: u32 = u32::MAX;

macro_rules! names {
    ($ty:ident, $of:ident, { $($variant:ident = $name:literal,)* }) => {
        #[derive(Clone, Copy, PartialEq, Eq, Debug)]
        #[repr(u8)]
        pub enum $ty { Other, $($variant,)* }

        fn $of(name: &str) -> $ty {
            match name { $($name => $ty::$variant,)* _ => $ty::Other }
        }
    };
}

names!(K, kind_of, {
    Arguments = "arguments",
    ArrayExpr = "array_expression",
    AssignExpr = "assignment_expression",
    AsyncBlock = "async_block",
    Attribute = "attribute_item",
    AwaitExpr = "await_expression",
    BaseFieldInit = "base_field_initializer",
    BinaryExpr = "binary_expression",
    Block = "block",
    BlockComment = "block_comment",
    BoolLit = "boolean_literal",
    BracketedType = "bracketed_type",
    BreakExpr = "break_expression",
    CallExpr = "call_expression",
    CapturedPattern = "captured_pattern",
    CharLit = "char_literal",
    ClosureExpr = "closure_expression",
    ClosureParams = "closure_parameters",
    CompoundAssignExpr = "compound_assignment_expr",
    ConstBlock = "const_block",
    ConstItem = "const_item",
    ContinueExpr = "continue_expression",
    Crate = "crate",
    DeclarationList = "declaration_list",
    EmptyStatement = "empty_statement",
    EnumItem = "enum_item",
    ExprStatement = "expression_statement",
    ExternCrate = "extern_crate_declaration",
    FieldExpr = "field_expression",
    FieldIdent = "field_identifier",
    FieldInit = "field_initializer",
    FieldInitList = "field_initializer_list",
    FieldPattern = "field_pattern",
    FloatLit = "float_literal",
    ForExpr = "for_expression",
    ForeignMod = "foreign_mod_item",
    Function = "function_item",
    FunctionSignature = "function_signature_item",
    FunctionType = "function_type",
    GenBlock = "gen_block",
    GenericFunction = "generic_function",
    GenericType = "generic_type",
    GenericTurbofish = "generic_type_with_turbofish",
    Ident = "identifier",
    IfExpr = "if_expression",
    ImplItem = "impl_item",
    IndexExpr = "index_expression",
    InnerAttribute = "inner_attribute_item",
    IntLit = "integer_literal",
    LetChain = "let_chain",
    LetCondition = "let_condition",
    LetDecl = "let_declaration",
    Label = "label",
    LineComment = "line_comment",
    LoopExpr = "loop_expression",
    // Never a node of the grammar: a macro's arguments parsed on their own.
    MacroArgs = "macro arguments",
    MacroDefinition = "macro_definition",
    MacroInvocation = "macro_invocation",
    MacroRule = "macro_rule",
    MatchArm = "match_arm",
    MatchBlock = "match_block",
    MatchExpr = "match_expression",
    MatchPattern = "match_pattern",
    Metavariable = "metavariable",
    ModItem = "mod_item",
    Mut = "mutable_specifier",
    MutPattern = "mut_pattern",
    OrPattern = "or_pattern",
    Parameter = "parameter",
    Parameters = "parameters",
    ParenExpr = "parenthesized_expression",
    QualifiedType = "qualified_type",
    RangeExpr = "range_expression",
    RangePattern = "range_pattern",
    RawStringLit = "raw_string_literal",
    RefPattern = "ref_pattern",
    ReferenceExpr = "reference_expression",
    ReferencePattern = "reference_pattern",
    ReferenceType = "reference_type",
    RestPattern = "remaining_field_pattern",
    ReturnExpr = "return_expression",
    ScopedIdent = "scoped_identifier",
    ScopedTypeIdent = "scoped_type_identifier",
    SelfParam = "self_parameter",
    SelfValue = "self",
    ShorthandFieldIdent = "shorthand_field_identifier",
    ShorthandFieldInit = "shorthand_field_initializer",
    SlicePattern = "slice_pattern",
    StaticItem = "static_item",
    StringLit = "string_literal",
    StructExpr = "struct_expression",
    StructItem = "struct_item",
    StructPattern = "struct_pattern",
    Super = "super",
    TokenTree = "token_tree",
    TokenTreePattern = "token_tree_pattern",
    TraitItem = "trait_item",
    TryBlock = "try_block",
    TryExpr = "try_expression",
    TupleExpr = "tuple_expression",
    TuplePattern = "tuple_pattern",
    TupleStructPattern = "tuple_struct_pattern",
    TypeCastExpr = "type_cast_expression",
    TypeIdent = "type_identifier",
    TypeItem = "type_item",
    AssociatedType = "associated_type",
    UnaryExpr = "unary_expression",
    Underscore = "_",
    UnionItem = "union_item",
    UnitExpr = "unit_expression",
    UnsafeBlock = "unsafe_block",
    UseDecl = "use_declaration",
    WhileExpr = "while_expression",
    YieldExpr = "yield_expression",
});

names!(F, field_of, {
    Alias = "alias",
    Arguments = "arguments",
    Body = "body",
    Condition = "condition",
    Consequence = "consequence",
    Field = "field",
    Function = "function",
    Left = "left",
    Length = "length",
    Macro = "macro",
    Name = "name",
    Parameters = "parameters",
    Path = "path",
    Pattern = "pattern",
    Right = "right",
    Type = "type",
    TypeParameters = "type_parameters",
    Value = "value",
});

struct Tables {
    /// Kind by symbol id; an unnamed symbol is `Other` but for `_`, which stands where a pattern does.
    kinds: Vec<K>,
    kept: Vec<bool>,
    fields: Vec<F>,
}

fn tables() -> &'static Tables {
    static TABLES: OnceLock<Tables> = OnceLock::new();
    TABLES.get_or_init(|| {
        let language: tree_sitter::Language = tree_sitter_rust::LANGUAGE.into();
        let symbols = 0..language.node_kind_count() as u16;
        let kept: Vec<bool> = symbols.clone().map(|id| language.node_kind_is_named(id) || language.node_kind_for_id(id) == Some("_")).collect();
        Tables {
            kinds: symbols.map(|id| if kept[id as usize] { kind_of(language.node_kind_for_id(id).unwrap_or("")) } else { K::Other }).collect(),
            kept,
            fields: (0..=language.field_count() as u16).map(|id| field_of(language.field_name_for_id(id).unwrap_or(""))).collect(),
        }
    })
}

#[derive(Clone, Copy)]
struct N {
    kind: K,
    field: F,
    /// On the spine of a chain that starts at a block-like expression where a statement starts (`Arena::tail`).
    tail: bool,
    parent: u32,
    first: u32,
    next: u32,
    start: u32,
    end: u32,
}

/// The lines of the file as it was written: every text read from it keeps its offsets.
pub struct Lines<'s> {
    source: &'s [u8],
    starts: Vec<u32>,
    /// The place asked last, as its line, offset and column: the next is near it, so a long line is not counted from
    /// its start each time.
    last: Cell<(u32, u32, u32)>,
}

impl<'s> Lines<'s> {
    pub fn new(source: &'s [u8]) -> Self {
        let mut starts = vec![0];
        starts.extend(source.iter().enumerate().filter(|(_, &b)| b == b'\n').map(|(i, _)| i as u32 + 1));
        Lines { source, starts, last: Cell::new((0, 0, 0)) }
    }

    pub fn line(&self, at: u32) -> u32 {
        self.starts.partition_point(|&s| s <= at) as u32
    }

    /// 1-based line and column in code points.
    pub fn at(&self, at: u32) -> (u32, u32) {
        let line = self.line(at);
        let start = self.starts[line as usize - 1];
        let at = at.min(self.source.len() as u32);
        let count = |from: u32, to: u32| self.source[from as usize..to as usize].iter().filter(|&&b| b & 0xC0 != 0x80).count() as u32;
        let (last_line, last, column) = self.last.get();
        let column = if last_line != line || last > at && last - at > at - start {
            count(start, at)
        } else if last > at {
            column - count(at, last)
        } else {
            column + count(last, at)
        };
        self.last.set((line, at, column));
        (line, column)
    }
}

/// How deep macros are opened: the arguments of a macro in the arguments of a macro.
pub const MACRO_DEPTH: u32 = 3;

pub struct Arena<'s> {
    nodes: Vec<N>,
    text: &'s str,
    /// Where `text` starts in the file.
    base: u32,
    pub root: u32,
    pub lines: &'s Lines<'s>,
    /// The parsed arguments of a macro by its token tree.
    arguments: LookupMap<u32, u32>,
    tokens: RefCell<LookupMap<u32, std::rc::Rc<Vec<Tok>>>>,
    last_tokens: RefCell<LookupMap<u32, u32>>,
}

impl<'s> Arena<'s> {
    /// The tree of `text`, parsed as `root`, with the macro arguments in it; `depth` is how many macros `text` stands in.
    pub fn new(text: &'s str, base: u32, root: Node, lines: &'s Lines<'s>, depth: u32) -> Self {
        let mut arena = Arena {
            nodes: Vec::with_capacity(text.len() / 4),
            text,
            base,
            root: 0,
            lines,
            arguments: LookupMap::new(),
            tokens: RefCell::default(),
            last_tokens: RefCell::default(),
        };
        arena.root = arena.add(root, i64::from(base), NONE);
        arena.open_macros(depth);
        arena
    }

    /// Copies the tree under `top`, whose offsets are `shift` short of the file's. An iterative walk: chains nest deep.
    fn add(&mut self, top: Node, shift: i64, parent: u32) -> u32 {
        let t = tables();
        let from = self.nodes.len() as u32;
        let mut cursor = top.walk();
        // The open ancestors, each with the last child added to it.
        let mut open: Vec<(u32, u32)> = vec![(parent, NONE)];
        // For each cursor level: whether its node was kept (and so opened).
        'walk: loop {
            let node = cursor.node();
            let id = node.kind_id() as usize;
            let kept = t.kept.get(id).copied().unwrap_or(node.is_named());
            let kind = t.kinds.get(id).copied().unwrap_or(K::Other);
            if kept && !matches!(kind, K::LineComment | K::BlockComment | K::Attribute | K::InnerAttribute | K::Mut | K::Label) {
                let at = self.nodes.len() as u32;
                let (above, last) = *open.last().unwrap();
                let field = cursor.field_id().map_or(F::Other, |f| t.fields[f.get() as usize]);
                self.nodes.push(N {
                    kind,
                    field,
                    tail: false,
                    parent: above,
                    first: NONE,
                    next: NONE,
                    start: (node.start_byte() as i64 + shift) as u32,
                    end: (node.end_byte() as i64 + shift) as u32,
                });
                if last != NONE {
                    self.nodes[last as usize].next = at;
                } else if at != from {
                    self.nodes[above as usize].first = at;
                }
                open.last_mut().unwrap().1 = at;
                let opaque = matches!(kind, K::TokenTree | K::TokenTreePattern | K::StringLit | K::RawStringLit | K::UseDecl);
                if !opaque && cursor.goto_first_child() {
                    open.push((at, NONE));
                    continue;
                }
            }
            while !cursor.goto_next_sibling() {
                if !cursor.goto_parent() {
                    break 'walk;
                }
                open.pop();
            }
        }
        from
    }

    /// Parses the arguments of each `(…)` / `[…]` macro standing as an expression, those in arguments too.
    fn open_macros(&mut self, depth: u32) {
        let mut level = depth;
        let mut from = 0;
        while level < MACRO_DEPTH && from < self.nodes.len() {
            let to = self.nodes.len();
            for n in from as u32..to as u32 {
                if self.kind(n) != K::MacroInvocation || self.is_item_macro(n) || crate::macros::generates(self, n) {
                    continue;
                }
                let Some(group) = self.token_tree(n) else { continue };
                let (start, end) = (self.start(group), self.end(group));
                let written = &self.text[(start - self.base) as usize..(end - self.base) as usize];
                if written.starts_with('{') || written.len() <= 2 {
                    continue;
                }
                const OPEN: &str = "fn _(){_(";
                let wrapped = format!("{OPEN}{}\n);}}", &written[1..written.len() - 1]);
                let Some(tree) = reader_core::parse(wrapped.as_bytes()) else { continue };
                if tree.root_node().has_error() {
                    continue;
                }
                let Some(arguments) = arguments_of(tree.root_node(), OPEN.len() as u32 - 1) else { continue };
                let shift = i64::from(start) - (OPEN.len() as i64 - 1);
                let root = self.add(arguments, shift, group);
                // `add` links a root to nothing below its parent: the token tree keeps no children.
                self.nodes[root as usize].kind = K::MacroArgs;
                self.nodes[root as usize].field = F::Other;
                self.arguments.insert(group, root);
            }
            from = to;
            level += 1;
        }
        self.mark_tails();
    }

    /// Marks the spine of each `match x { … }.unwrap()?.len()` where a statement or a match arm's value starts with the
    /// block: Rust ends the statement at the block's `}`, and what follows it is no ordinary receiver chain.
    fn mark_tails(&mut self) {
        for n in 0..self.nodes.len() as u32 {
            let starts = match self.kind(n) {
                K::Block => self.kids(n).collect::<Vec<_>>(),
                K::MatchArm => self.field(n, F::Value).into_iter().collect(),
                _ => continue,
            };
            for mut at in starts {
                if self.kind(at) == K::ExprStatement {
                    let Some(inner) = self.kid(at, 0) else { continue };
                    at = inner;
                }
                let mut spine = Vec::new();
                while let Some(left) = self.leftmost(at) {
                    spine.push(at);
                    at = left;
                }
                if self.is_block_like(at) {
                    for s in spine {
                        self.nodes[s as usize].tail = true;
                    }
                }
            }
        }
    }

    /// The operand a postfix or binary expression starts with.
    fn leftmost(&self, n: u32) -> Option<u32> {
        use K::*;
        if !matches!(
            self.kind(n),
            CallExpr | FieldExpr | GenericFunction | TryExpr | AwaitExpr | IndexExpr | BinaryExpr | TypeCastExpr | RangeExpr | AssignExpr | CompoundAssignExpr
        ) {
            return None;
        }
        self.kid(n, 0).filter(|&left| self.start(left) == self.start(n))
    }

    /// An expression that ends in a block, which ends the statement it starts.
    pub fn is_block_like(&self, n: u32) -> bool {
        use K::*;
        matches!(self.kind(n), Block | UnsafeBlock | AsyncBlock | ConstBlock | TryBlock | GenBlock | IfExpr | MatchExpr | WhileExpr | LoopExpr | ForExpr)
    }

    /// Whether the expression statement `n`, or the value a block ends in, starts with a block-like expression.
    pub fn starts_with_block(&self, n: u32) -> bool {
        let n = if self.kind(n) == K::ExprStatement { self.kid(n, 0).unwrap_or(n) } else { n };
        self.is_tail(n) || self.is_block_like(n)
    }

    /// A macro where an item stands: in a file, a module, an `impl` or a `trait`.
    pub fn is_item_macro(&self, n: u32) -> bool {
        let mut up = self.parent(n);
        if up != NONE && self.kind(up) == K::ExprStatement {
            up = self.parent(up);
        }
        up != NONE && (up == self.root && self.kind(up) != K::MacroArgs || self.kind(up) == K::DeclarationList)
    }

    pub fn token_tree(&self, macro_node: u32) -> Option<u32> {
        self.kids(macro_node).find(|&c| self.kind(c) == K::TokenTree)
    }

    pub fn macro_arguments(&self, group: u32) -> Option<u32> {
        self.arguments.get(&group).copied()
    }

    /// The tokens between a token tree's brackets.
    pub fn tokens(&self, group: u32) -> std::rc::Rc<Vec<Tok>> {
        self.tokens
            .borrow_mut()
            .entry(group)
            .or_insert_with(|| std::rc::Rc::new(lex(self.text, self.start(group) - self.base + 1, self.end(group) - self.base - 1, self.base)))
            .clone()
    }

    #[inline]
    pub fn kind(&self, n: u32) -> K {
        self.nodes[n as usize].kind
    }
    pub fn field_name(&self, n: u32) -> F {
        self.nodes[n as usize].field
    }
    pub fn is_tail(&self, n: u32) -> bool {
        self.nodes[n as usize].tail
    }
    /// The node around `n`; the token tree a macro's parsed arguments were written in, `NONE` for the root.
    pub fn parent(&self, n: u32) -> u32 {
        self.nodes[n as usize].parent
    }
    pub fn start(&self, n: u32) -> u32 {
        self.nodes[n as usize].start
    }
    pub fn end(&self, n: u32) -> u32 {
        self.nodes[n as usize].end
    }
    pub fn kids(&self, n: u32) -> Kids<'_> {
        Kids { nodes: &self.nodes, at: self.nodes[n as usize].first }
    }
    pub fn kid(&self, n: u32, index: usize) -> Option<u32> {
        self.kids(n).nth(index)
    }
    pub fn field(&self, n: u32, field: F) -> Option<u32> {
        self.kids(n).find(|&c| self.nodes[c as usize].field == field)
    }

    /// The text as written, spaces and comments with it.
    pub fn text(&self, n: u32) -> &'s str {
        self.slice(self.start(n), self.end(n))
    }
    pub fn slice(&self, start: u32, end: u32) -> &'s str {
        &self.text[(start - self.base) as usize..(end - self.base) as usize]
    }

    /// The node's tokens one after another, no space or comment between them.
    pub fn token_text(&self, n: u32) -> std::borrow::Cow<'s, str> {
        let text = self.text(n);
        if text.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.:()&?*,<>[]".contains(&b)) {
            return text.into();
        }
        let toks = lex(self.text, self.start(n) - self.base, self.end(n) - self.base, self.base);
        toks.iter().map(|t| self.slice(t.start, t.end)).collect::<String>().into()
    }

    /// Where the last token of `n` starts; read once per node, since every name of a long `match` asks for its `let`.
    pub fn last_token(&self, n: u32) -> u32 {
        *self
            .last_tokens
            .borrow_mut()
            .entry(n)
            .or_insert_with(|| lex(self.text, self.start(n) - self.base, self.end(n) - self.base, self.base).last().map_or(self.start(n), |t| t.start))
    }
}

pub struct Kids<'a> {
    nodes: &'a [N],
    at: u32,
}

impl Iterator for Kids<'_> {
    type Item = u32;
    #[inline]
    fn next(&mut self) -> Option<u32> {
        if self.at == NONE {
            return None;
        }
        let at = self.at;
        self.at = self.nodes[at as usize].next;
        Some(at)
    }
}

/// The argument list of `fn _(){_(…);}`: the whole text is that one call, whose `(` is at `open`.
fn arguments_of(root: Node, open: u32) -> Option<Node> {
    let only = |n: Node<'_>| -> Option<usize> { (n.named_child_count() == 1).then_some(0) };
    let function = root.named_child(only(root)?)?;
    let body = function.child_by_field_name("body")?;
    let statement = body.named_child(only(body)?)?;
    let call = statement.named_child(only(statement)?)?;
    let arguments = call.child_by_field_name("arguments")?;
    (call.kind() == "call_expression" && arguments.start_byte() as u32 == open).then_some(arguments)
}
