//! The expression of a pointcut: `execution(…) && !within(…) || kicks()`. It is true, false or not known for a method, and a
//! link is made only where all of it is certainly true: a designator that is not read (`args`, `target`, `bean`) makes its
//! part unknown, and never true by being left out.

use super::annotations::{dotted_head, parse_decorator};
use super::patterns::{all_of, Execution, TypePattern};
use super::project::{names_annotation, JoinPoint, Project};
use super::Aspect;
use link_api::{outside, Res};
use link_shared::only;
use link_shared::written::{is_word, matching_paren, trim_start};
use model::{is_space, said, trim, FunctionInfo, List, Str};

pub(super) enum Node {
    /// Two or more joined by `&&`.
    All(Vec<Node>),
    /// Two or more joined by `||`.
    Any(Vec<Node>),
    Not(Box<Node>),
    /// Nothing for a signature that is not read.
    Execution(Option<Box<Execution>>),
    Within(TypePattern),
    /// `within(@com.example.Service com.example..*)`: a class that has the annotation and fits the rest.
    WithinAnnotated(String, TypePattern),
    /// `@annotation(…)` of the method, `@within(…)` of its class.
    Annotated(On, Annotation),
    /// `kicks()`: a method with `@Pointcut`.
    Named(String),
    Unknown,
}

#[derive(Clone, Copy)]
pub(super) enum On {
    Method,
    Class,
}

pub(super) enum Annotation {
    /// By its full name.
    Full(String),
    /// By the parameter of the advice that takes it.
    OfParameter(String),
}

/// How many brackets and `!` inside each other are read. No pointcut has as many, and each takes some of the stack.
const MAX_NESTING: u32 = 200;

/// The expression as a tree; nothing for a text that is none.
// port: src/extractors/plugins/java-kotlin/aop-advice.ts#parsePointcut@fb287a084c06
pub(super) fn parse_pointcut(text: &str) -> Res<Option<Node>> {
    let mut rest = Rest { text, nesting: 0 };
    let node = rest.any()?;
    Ok(node.filter(|_| trim_start(rest.text).is_empty()))
}

/// What is left to read.
struct Rest<'t> {
    text: &'t str,
    nesting: u32,
}

impl<'t> Rest<'t> {
    /// Goes past the mark where it comes next behind white space. The space goes either way.
    fn takes(&mut self, mark: &str) -> bool {
        self.text = trim_start(self.text);
        let after = self.text.strip_prefix(mark);
        self.text = after.unwrap_or(self.text);
        after.is_some()
    }

    fn any(&mut self) -> Res<Option<Node>> {
        self.joined("||", Self::all, Node::Any)
    }

    fn all(&mut self) -> Res<Option<Node>> {
        self.joined("&&", Self::one, Node::All)
    }

    fn joined(&mut self, mark: &str, part: fn(&mut Self) -> Res<Option<Node>>, join: fn(Vec<Node>) -> Node) -> Res<Option<Node>> {
        let Some(first) = part(self)? else { return Ok(None) };
        let mut parts = vec![first];
        while self.takes(mark) {
            let Some(next) = part(self)? else { return Ok(None) };
            parts.push(next);
        }
        Ok(if parts.len() == 1 { parts.pop() } else { Some(join(parts)) })
    }

    fn one(&mut self) -> Res<Option<Node>> {
        let is_not = self.takes("!");
        if !is_not && !self.takes("(") {
            return Ok(self.atom());
        }
        self.nesting += 1;
        if self.nesting > MAX_NESTING {
            outside!("extractors/plugins/java-kotlin/aop-advice", 325);
        }
        let inner = if is_not { self.one()?.map(|node| Node::Not(Box::new(node))) } else { self.any()?.filter(|_| self.takes(")")) };
        self.nesting -= 1;
        Ok(inner)
    }

    fn atom(&mut self) -> Option<Node> {
        let is_part = |c: char| is_word(c) || matches!(c, '.' | '$');
        let start = usize::from(self.text.starts_with('@'));
        let end = self.text[start..].find(|c| !is_part(c)).map_or(self.text.len(), |end| start + end);
        // The name is read among the next 200 letters. Behind a longer one no bracket follows.
        if end == start || end > 200 {
            return None;
        }
        let (name, rest) = self.text.split_at(end);
        self.text = trim_start(rest);
        let close = self.text.starts_with('(').then(|| matching_paren(self.text, 0))??;
        let argument = trim(&self.text[1..close]);
        self.text = &self.text[close + 1..];
        Some(designator(name, argument))
    }
}

/// What a name with its argument asks for.
// port: src/extractors/plugins/java-kotlin/aop-advice.ts#evalAtom@f366725e8800
fn designator(name: &str, argument: &str) -> Node {
    match name {
        "execution" => Node::Execution(Execution::read(argument).map(Box::new)),
        "within" => read_within(argument),
        "@annotation" => read_annotated(argument, On::Method),
        "@within" => read_annotated(argument, On::Class),
        "args" | "this" | "target" | "bean" | "call" | "get" | "set" | "handler" | "initialization" | "preinitialization" | "staticinitialization" => {
            Node::Unknown
        }
        "cflow" | "cflowbelow" | "adviceexecution" | "if" | "withincode" => Node::Unknown,
        _ if name.starts_with('@') => Node::Unknown,
        _ => Node::Named(name.to_string()),
    }
}

/// `/^@([\w.]+)\s+(\S+)$/` is a type with an annotation. An annotation without a package is not read.
fn read_within(argument: &str) -> Node {
    let annotated = argument.strip_prefix('@').and_then(dotted_head).filter(|(_, rest)| rest.starts_with(is_space));
    match annotated.map(|(annotation, rest)| (annotation, trim_start(rest))).filter(|(_, pattern)| !pattern.contains(is_space)) {
        Some((annotation, _)) if !annotation.contains('.') => Node::Unknown,
        Some((annotation, pattern)) => Node::WithinAnnotated(annotation.to_string(), TypePattern::read(pattern)),
        None => Node::Within(TypePattern::read(argument)),
    }
}

fn read_annotated(argument: &str, on: On) -> Node {
    match argument {
        "" => Node::Unknown,
        _ if !argument.contains('.') => Node::Annotated(on, Annotation::OfParameter(argument.to_string())),
        _ => Node::Annotated(on, Annotation::Full(argument.to_string())),
    }
}

/// A question to the pointcuts: whether the advice runs around the method.
#[derive(Clone, Copy)]
pub(super) struct Asked<'a, 'r, 'm> {
    pub project: &'a Project<'r, 'm>,
    pub aspects: &'a [Aspect<'m>],
    /// The method of the advice, whose parameters an annotation can be bound to. A pointcut that is named from there sees them too.
    pub bound: &'m FunctionInfo,
    pub at: &'a JoinPoint<'m>,
}

impl<'m> Asked<'_, '_, 'm> {
    /// `aspect` is the one whose text the node is from. `named` counts the names of pointcuts that led there.
    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#evalNode@fbc43cc8ec84
    pub fn node(self, node: &Node, aspect: &Aspect<'m>, named: u32) -> Option<bool> {
        let project = self.project;
        let aspect_file = project.file(aspect.class);
        let within = |pattern: &TypePattern| {
            let own = || vec![project.full_name(self.at.class)];
            pattern.fits(project, aspect_file, || if pattern.with_subtypes { project.declaring_names(self.at, true) } else { own() })
        };
        match node {
            Node::All(nodes) => all_of(nodes.iter().map(|node| self.node(node, aspect, named))),
            // One is true unless all are not.
            Node::Any(nodes) => all_of(nodes.iter().map(|node| self.node(node, aspect, named).map(|is| !is))).map(|none| !none),
            Node::Not(node) => self.node(node, aspect, named).map(|is| !is),
            Node::Execution(execution) => execution.as_ref()?.fits(project, aspect_file, self.at),
            Node::Within(pattern) => within(pattern),
            Node::WithinAnnotated(annotation, pattern) => {
                let has_it = self.has_annotation(project.class(self.at.class).decorators, annotation);
                if has_it {
                    within(pattern)
                } else {
                    Some(false)
                }
            }
            Node::Annotated(on, annotation) => self.annotated(*on, annotation, aspect),
            Node::Named(name) => self.named(name, aspect, named),
            Node::Unknown => None,
        }
    }

    /// A pointcut of the aspect itself (`kicks()`), or of the one other that the name states (`League.kicks()`).
    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#evalNamed@e911acdf0b26
    fn named(self, name: &str, aspect: &Aspect<'m>, named: u32) -> Option<bool> {
        if named >= 8 {
            return None;
        }
        let (class, method) = name.rsplit_once('.').map_or((None, name), |(class, method)| (Some(class), method));
        let method = self.project.run.texts.find(method)?;
        let is_owner = |aspect: &&Aspect<'m>| {
            let (_, own_name) = self.project.named(aspect.class);
            let is_named = |class: &str| self.project.full_name(aspect.class) == class || self.project.run.texts.get(own_name) == class;
            aspect.pointcuts.contains_key(&method) && class.is_none_or(is_named)
        };
        let owner = if class.is_none() { Some(aspect).filter(is_owner) } else { only(self.aspects.iter().filter(is_owner)) }?;
        self.node(owner.pointcuts.get(&method)?.as_ref()?, owner, named + 1)
    }

    /// The type of a parameter counts only where the file or its package certainly names it: a guess would make a `!` true.
    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#matchAnnotation@0de8a64ffdc1
    fn annotated(self, on: On, annotation: &Annotation, aspect: &Aspect<'m>) -> Option<bool> {
        let (project, run) = (self.project, self.project.run);
        let full_name = match annotation {
            Annotation::Full(full_name) => full_name,
            Annotation::OfParameter(name) => {
                let mut parameters = self.bound.params.of(run.model()).iter().rev().filter(|parameter| run.text(parameter.name) == name);
                let written = parameters.find_map(|parameter| parameter.r#type.and_then(said))?;
                project.full_name_in(project.file(aspect.class), trim(run.text(written)))?
            }
        };
        if full_name.contains(['*', '+']) {
            return None;
        }
        let written = match on {
            On::Method => self.at.method.decorators,
            On::Class => project.class(self.at.class).decorators,
        };
        Some(self.has_annotation(written, full_name))
    }

    // port: src/extractors/plugins/java-kotlin/aop-advice.ts#matchWithin@d60caeb73090
    fn has_annotation(self, written: List<Str>, full_name: &str) -> bool {
        let run = self.project.run;
        let file = self.project.file(self.at.class);
        let is_it = |written: &Str| parse_decorator(run.text(*written)).is_some_and(|(name, _)| names_annotation(run, file, name, full_name));
        written.of(run.model()).iter().any(is_it)
    }
}
