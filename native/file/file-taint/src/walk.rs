//! The way of a request's values through one function, statement after statement, and into the functions of the file that
//! are given one.

use std::borrow::Cow;
use std::rc::Rc;
use std::vec::IntoIter;

use file_core::Finding;
use file_program::{Steps, TaintedArgument, TaintedCall};
use js_regex::js_regex;
use lookup::LookupMap;
use model::{cut_text, is_space, is_word_byte, trim, trim_start, SecurityCategory, SecuritySeverity};

use crate::guards::{is_negated, Condition};
use crate::names::{mentions, own_parameters};
use crate::part::Part;
use crate::spec::{Assignment, Call, TaintSpec, Worth};

/// So many calls into functions of the file are followed one after the other.
// port: src/extractors/plugins/shared/handler-taint.ts#MAX_DEPTH@7b0804791cbc
const MAX_DEPTH: u32 = 2;

/// Where a value comes from, and how it got to a place.
#[derive(Clone)]
pub(crate) struct Way {
    /// The line where it is read of the request.
    pub line: u32,
    pub path: Steps,
    /// Only the name of a file is left of it.
    pub is_file_name: bool,
    /// The host of what it is in is not of the request.
    pub has_host: bool,
}

impl Way {
    pub fn from(line: u32, note: String) -> Self {
        Way { line, path: vec![(line, note)], is_file_name: false, has_host: false }
    }

    /// That of a parameter which the request gives.
    pub fn of_parameter(function: Part, name: &str) -> Self {
        let body = function.field("body").unwrap_or(function);
        let line = parameter(function, body, name).unwrap_or(function).line();
        Way::from(line, format!("request parameter {name}"))
    }
}

/// The path with one more step, which goes into the last one where that has the same line.
fn with_step(path: &Steps, line: u32, note: &str) -> Steps {
    let mut path = path.clone();
    match path.last_mut().filter(|(last, _)| *last == line) {
        Some((_, before)) => *before = format!("{before}; {note}"),
        None => path.push((line, note.to_string())),
    }
    path
}

/// A dangerous call that a value reaches.
#[derive(Clone)]
pub(crate) struct Reached {
    pub category: SecurityCategory,
    pub cwe: &'static str,
    pub what: &'static str,
    pub callee: String,
    /// The line where the value comes from.
    pub from: u32,
    pub line: u32,
    pub snippet: String,
    /// The steps to the call.
    pub flow: Steps,
}

impl Reached {
    pub fn finding(self) -> Finding {
        let from = if self.from == self.line { String::new() } else { format!(" (from line {})", self.from) };
        Finding {
            category: self.category,
            severity: SecuritySeverity::High,
            message: Cow::Owned(format!("Request input{from} reaches {} of {}() unsanitized.", self.what, self.callee)),
            line: self.line as usize,
            snippet: self.snippet,
            cwe: Some(self.cwe),
            // One step is the line of the finding.
            flow: if self.flow.len() > 1 { self.flow } else { Steps::new() },
        }
    }
}

/// What a function does with values of a request.
#[derive(Default)]
struct Summary {
    reached: Vec<Reached>,
    returned: Option<Way>,
}

/// The parameters of a function that have a value of a request, and whether only the name of a file is left of each.
type Given = Vec<(String, bool)>;

/// What is known of a file while its functions are read.
pub(crate) struct File<'a> {
    pub spec: &'a dyn TaintSpec,
    pub by_name: LookupMap<&'a str, Vec<Part<'a>>>,
    /// By the function and what it is given.
    summaries: LookupMap<(usize, Given), Rc<Summary>>,
    /// What the callers in other files have to know: of handlers alone.
    pub facts: Facts,
}

#[derive(Default)]
pub(crate) struct Facts {
    /// The line and the kind of each dangerous call that a check stands before.
    pub cleared: Vec<(usize, SecurityCategory)>,
    pub calls: Vec<TaintedCall<'static>>,
}

impl<'a> File<'a> {
    pub fn new(spec: &'a dyn TaintSpec, by_name: LookupMap<&'a str, Vec<Part<'a>>>) -> Self {
        File { spec, by_name, summaries: LookupMap::new(), facts: Facts::default() }
    }

    /// The dangerous calls that a value of a request reaches from a function. `ways` are those to its parameters that have one.
    pub fn reached(&mut self, function: Part<'a>, ways: Ways, depth: u32) -> Vec<Reached> {
        self.follow(function, ways, depth, false).reached
    }

    // port: src/extractors/plugins/shared/handler-taint.ts#taintFunction@702c703d93ba
    fn follow(&mut self, function: Part<'a>, ways: Ways, depth: u32, is_result_asked: bool) -> Summary {
        let (spec, summary) = (self.spec, Summary::default());
        let mut follower = Follower { file: self, spec, function, depth, is_result_asked, summary, ways, row: 0, checked: Vec::new(), cleared: Vec::new() };
        follower.walk(function.field("body").unwrap_or(function));
        follower.summary
    }
}

/// The name of a parameter in the head of a function.
fn parameter<'a>(function: Part<'a>, body: Part, name: &str) -> Option<Part<'a>> {
    let mut left = vec![function];
    while let Some(part) = left.pop() {
        if part == body {
            continue;
        }
        if (part.is_leaf() || part.is("variable_name")) && part.text() == name {
            return Some(part);
        }
        left.extend(part.children().into_iter().rev());
    }
    None
}

/// The names that have a value of a request, in the order they got one.
#[derive(Default)]
pub(crate) struct Ways(Vec<(String, Way)>);

impl FromIterator<(String, Way)> for Ways {
    fn from_iter<I: IntoIterator<Item = (String, Way)>>(all: I) -> Self {
        let mut ways = Ways::default();
        all.into_iter().for_each(|(name, way)| ways.set(name, way));
        ways
    }
}

impl Ways {
    fn set(&mut self, name: String, way: Way) {
        match self.0.iter_mut().find(|(known, _)| *known == name) {
            Some((_, known)) => *known = way,
            None => self.0.push((name, way)),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    fn take(&mut self, name: &str) -> Option<Way> {
        let at = self.0.iter().position(|(known, _)| known == name)?;
        Some(self.0.remove(at).1)
    }

    fn has(&self, name: &str) -> bool {
        self.0.iter().any(|(known, _)| known == name)
    }

    /// That of the first name that a text says.
    fn of(&self, text: &str) -> Option<&Way> {
        self.0.iter().find(|(name, _)| mentions(text, name)).map(|(_, way)| way)
    }
}

/// What a check clears in one branch only.
struct Scoped<'a> {
    branch: Part<'a>,
    names: Vec<String>,
    reads: Vec<String>,
}

/// A part whose text is read piece after piece. As the levels of the walk, those that are open are kept in a list and not on the
/// stack: a chain of calls nests as deep as it is long.
struct Pieces<'a> {
    left: IntoIter<Part<'a>>,
    code: String,
    /// A space stands between any two, and not only between two that would be one word.
    is_apart: bool,
    is_begun: bool,
    /// What is read by the name of a string. None: the text is not trimmed.
    end: Option<String>,
}

impl<'a> Pieces<'a> {
    fn of(parts: Vec<Part<'a>>, is_apart: bool, end: Option<String>) -> Self {
        Pieces { left: parts.into_iter(), code: String::new(), is_apart, is_begun: false, end }
    }

    fn take(&mut self, next: &str) {
        if (self.is_apart && self.is_begun) || (!self.is_apart && would_join(&self.code, next)) {
            self.code.push(' ');
        }
        self.is_begun = true;
        self.code.push_str(next);
    }

    fn text(self) -> String {
        match self.end {
            Some(end) => trim(&format!("{} {end}", self.code)).to_string(),
            None => self.code,
        }
    }
}

enum Code<'a> {
    Is(String),
    Of(Pieces<'a>),
}

/// A part whose children are walked, and what follows behind the last one.
struct Level<'a> {
    left: IntoIter<Part<'a>>,
    /// What a condition clears in one of the children only.
    scoped: Vec<Scoped<'a>>,
    then: Then<'a>,
}

enum Then<'a> {
    Nothing,
    /// The names that the parameters of a function hid in it are what they were.
    Shown(Hidden<'a>),
    /// The names that a check cleared in this branch are what they were.
    Uncleared(Part<'a>, Vec<(String, Way)>),
    /// The value of an assignment was walked: its names get it, on this line.
    Assigned(Assignment<'a>, u32),
}

/// The names that the parameters of a function hide in it.
struct Hidden<'a> {
    own: Vec<&'a str>,
    ways: Vec<(String, Way)>,
    cleared: Vec<String>,
}

/// Whether a name is one of a parameter or of a member of it.
fn is_of(name: &str, parameter: &str) -> bool {
    name.strip_prefix(parameter).is_some_and(|rest| rest.is_empty() || rest.starts_with('.'))
}

/// A function of the file that a call names.
struct Target<'a> {
    function: Part<'a>,
    parameters: Vec<&'a str>,
    /// The first parameter that the call has an argument for.
    first: usize,
}

struct Follower<'f, 'a> {
    file: &'f mut File<'a>,
    spec: &'a dyn TaintSpec,
    function: Part<'a>,
    /// How many calls led here.
    depth: u32,
    is_result_asked: bool,
    summary: Summary,
    ways: Ways,
    /// The line of the statement that is read, where a value of the request is said to come from. 0 before the first one.
    row: u32,
    /// What a condition checked of the request (`reads`), as `read_key` says it.
    checked: Vec<String>,
    /// The names that a check cleared.
    cleared: Vec<String>,
}

fn add(names: &mut Vec<String>, name: &str) {
    if !names.iter().any(|known| known == name) {
        names.push(name.to_string());
    }
}

impl<'a> Follower<'_, 'a> {
    fn clear(&mut self, name: &str) -> Option<Way> {
        add(&mut self.cleared, name);
        self.ways.take(name)
    }

    /// Whether all that a text reads of the request was checked.
    fn is_checked(&self, text: &str) -> bool {
        let Some(reads) = self.spec.reads().filter(|_| !self.checked.is_empty()) else { return false };
        let mut found = reads.match_all(text).peekable();
        found.peek().is_some() && found.all(|read| self.checked.contains(&read_key(read.as_str()))) && !self.spec.source().test(&*reads.replace(text, ""))
    }

    /// The way of the value that a text has. `written` is the text with what `code` leaves out of it.
    fn way_of(&self, text: &str, written: Option<&str>) -> Option<Way> {
        if self.spec.source().test(text) && !written.is_some_and(|written| self.is_checked(written)) {
            return Some(Way::from(self.row, "request input read here".to_string()));
        }
        self.ways.of(text).cloned()
    }

    /// The way of the value of an expression.
    fn way_to(&mut self, value: Part<'a>) -> Option<Way> {
        let text = self.code(value, false);
        let mut way = self.way_of(&text, Some(value.text()))?;
        way.is_file_name |= self.is_file_name(value);
        Some(way)
    }

    /// Whether a call leaves only the name of a file.
    fn leaves_file_name(&self, text: &str) -> bool {
        self.spec.file_name().is_some_and(|name| name.test(text))
    }

    /// Whether only the names of files are left of the values in an expression: `path.join(root, path.basename(name))`.
    fn is_file_name(&mut self, value: Part<'a>) -> bool {
        if self.spec.file_name().is_none() {
            return false;
        }
        self.leaves_file_name(value.text())
            || self.holds_file_name(value) && {
                let text = self.code(value, true);
                self.way_of(&text, None).is_none()
            }
    }

    fn holds_file_name(&self, value: Part<'a>) -> bool {
        let mut left = vec![value];
        while let Some(part) = left.pop() {
            if self.spec.call(part).is_some() && self.leaves_file_name(part.text()) {
                return true;
            }
            left.extend(part.named().into_iter().rev());
        }
        false
    }

    /// Whether the text that an expression puts together begins with something that is not of the request, and that says the
    /// host where it is a URL.
    fn has_host(&mut self, value: Part<'a>) -> bool {
        let Some(first) = self.spec.leading(value) else { return false };
        let code = self.code(first, false);
        if self.way_of(&code, None).is_some() {
            return false;
        }
        // One that ends before the host leaves it to the request.
        // port: src/extractors/plugins/shared/handler-taint.ts#LITERAL_ENDS_RE@b6abe99301ab
        let text = js_regex!(r#"^[@$\w]{0,3}#{0,3}["'`]+|["'`]+#{0,3}$"#, "g").replace(first.text(), "");
        if js_regex!(r"^(?:[a-z][a-z0-9+.-]*:)?[/\\]{0,2}$", "i").test(trim(&text)) {
            return false;
        }
        // `scheme + "://" + host`: it begins with the scheme, and the host is the value behind that.
        // port: src/extractors/plugins/shared/handler-taint.ts#SCHEME_END_RE@44288daa9574
        let Some(scheme) = js_regex!(r#"^[\s)}"'`+@$]*:\/\/(?![\w[])"#).exec(value.text_behind(first), 0) else { return true };
        let Some(host) = value.first_from(first.end() + scheme.end()) else { return false };
        let code = self.code(host, false);
        // port: src/extractors/plugins/shared/handler-taint.ts#HOST_END_RE@06fd8fd158fc
        self.way_of(&code, None).is_none() && js_regex!(r#"^[\s)}"'`+@$]*[/?#:]"#).test(value.text_behind(host))
    }

    /// The text of an expression without what its strings say and without the arguments of calls whose result does not hold
    /// them. With `strips_file_names` what stands in a call that leaves only the name of a file is left out as well.
    ///
    // port: src/extractors/plugins/shared/handler-taint.ts#valueOf@25a6ef4ee3dd
    // port: src/extractors/plugins/shared/handler-taint.ts#STRING_CONTAINERS@a72b631fef30
    // port: src/extractors/plugins/shared/handler-taint.ts#INTERPOLATIONS@104179cc9fd9
    fn code(&mut self, part: Part<'a>, strips_file_names: bool) -> String {
        let mut open: Vec<Pieces> = Vec::new();
        let mut code = self.piece(part, strips_file_names);
        loop {
            match code {
                Code::Of(pieces) => open.push(pieces),
                Code::Is(text) => match open.last_mut() {
                    Some(around) => around.take(&text),
                    None => return text,
                },
            }
            code = match open.last_mut().and_then(|around| around.left.next()) {
                Some(child) => self.piece(child, strips_file_names),
                None => Code::Is(open.pop().map(Pieces::text).unwrap_or_default()),
            };
        }
    }

    /// The text of a part, or the parts that it is put together of.
    fn piece(&mut self, part: Part<'a>, strips_file_names: bool) -> Code<'a> {
        let (spec, kind) = (self.spec, part.kind());
        if spec.is_bound(part) {
            return Code::Is(String::new());
        }
        if let Some(parts) = worth(spec, part) {
            return Code::Of(Pieces::of(parts, true, Some(String::new())));
        }
        if matches!(kind, "string" | "template_string" | "concatenated_string") || spec.strings().contains(&kind) {
            let is_code =
                |child: &Part| matches!(child.kind(), "interpolation" | "template_substitution" | "string") || spec.interpolations().contains(&child.kind());
            let inside = part.named().into_iter().filter(is_code).collect();
            return Code::Of(Pieces::of(inside, true, spec.string_reads(part).filter(|names| !names.is_empty())));
        }
        let text = part.text();
        if part.is_leaf() {
            return Code::Is(text.to_string());
        }
        if let Some(call) = spec.call(part) {
            // What cleans a value does so in the middle of an expression too.
            if spec.sanitizer().test(text) || (strips_file_names && self.leaves_file_name(text)) {
                return Code::Is(String::new());
            }
            if !spec.propagator().test(&*call.callee) && !self.leaves_file_name(&format!("{}(", call.callee)) && !spec.source().test(text) {
                return Code::Is(match self.result(&call) {
                    Some(name) => format!("{} {name}", call.callee),
                    None => call.callee,
                });
            }
        }
        Code::Of(Pieces::of(part.children(), false, None))
    }

    /// The one function of the file that a call names.
    fn target(&self, call: &Call) -> Option<Target<'a>> {
        if self.depth >= MAX_DEPTH {
            return None;
        }
        let leaf = call.callee.rsplit(['.', ':', '>', '\\']).next().unwrap_or_default();
        let named = self.file.by_name.get(leaf)?;
        let others = named.iter().copied().filter(|function| *function != self.function && self.spec.handler(*function).is_none());
        let others: Vec<_> = others.map(|function| (function, self.spec.holder(function))).collect();
        // What this very name holds is that function, whatever other one has the name too.
        let is_called = |holder: &Option<Part>| holder.is_some_and(|holder| self.spec.is_called(self.function, &call.callee, holder));
        let mut called: Vec<_> = others.iter().filter(|(_, holder)| is_called(holder)).collect();
        if called.is_empty() {
            called = others.iter().filter(|(_, holder)| holder.is_none()).collect();
        }
        let [&(function, _)] = called[..] else { return None };
        let parameters = self.spec.parameters(function);
        let is_method = parameters.first().is_some_and(|first| js_regex!(r"^(?:self|cls)$").test(*first)) && js_regex!(r"^(?:self|cls)\.").test(&*call.callee);
        Some(Target { function, parameters, first: usize::from(is_method) })
    }

    /// What a function of the file does with the values of the request that a call gives it.
    fn helper(&mut self, call: &Call<'a>, line: u32) -> Option<Rc<Summary>> {
        let target = self.target(call)?;
        let mut into = Ways::default();
        for (at, argument) in call.arguments.iter().enumerate() {
            let Some(parameter) = target.parameters.get(at + target.first).filter(|name| !name.is_empty()) else { continue };
            if self.spec.sanitizer().test(argument.text()) {
                continue;
            }
            if let Some(mut way) = self.way_to(*argument) {
                way.path.push((line, format!("passed to {}() as {parameter}", call.callee)));
                into.set(parameter.to_string(), way);
            }
        }
        if into.is_empty() {
            return None;
        }
        let mut given: Given = into.0.iter().map(|(name, way)| (name.clone(), way.is_file_name)).collect();
        given.sort();
        let key = (target.function.id(), given);
        if let Some(known) = self.file.summaries.get(&key) {
            return Some(known.clone());
        }
        // A function that calls itself sees nothing there.
        self.file.summaries.insert(key.clone(), Rc::default());
        let summary = Rc::new(self.file.follow(target.function, into, self.depth + 1, true));
        self.file.summaries.insert(key, summary.clone());
        Some(summary)
    }

    /// The name that the result of a function of the file gets where it is a value of the request.
    fn result(&mut self, call: &Call<'a>) -> Option<String> {
        let summary = self.helper(call, self.row)?;
        let mut way = summary.returned.clone()?;
        let name = format!("__returned_{}_{}", self.row, way.line);
        way.path.push((self.row, format!("returned by {}()", call.callee)));
        self.ways.set(name.clone(), Way { is_file_name: false, has_host: false, ..way });
        Some(name)
    }

    /// Reads a statement or an expression and all that is in it.
    fn walk(&mut self, node: Part<'a>) {
        let mut open: Vec<Level> = Vec::new();
        open.extend(self.enter(node));
        while let Some(level) = open.last_mut() {
            let next = match level.left.next() {
                Some(child) if level.scoped.iter().any(|scoped| scoped.branch == child) => Some(self.branch(child, &level.scoped)),
                Some(child) => self.enter(child),
                None => {
                    let then = open.pop().map_or(Then::Nothing, |level| level.then);
                    self.finish(then, open.last().map_or(&[], |around| &around.scoped));
                    None
                }
            };
            open.extend(next);
        }
    }

    /// Reads a node itself. What it has in it is walked next, None: nothing.
    fn enter(&mut self, node: Part<'a>) -> Option<Level<'a>> {
        let kind = node.kind();
        if self.is_result_asked && self.spec.returns().contains(&kind) {
            self.give_back(node);
        }
        if node != self.function && self.is_function(node) {
            return self.inner(node);
        }
        self.bind(node);
        let scoped = if self.spec.conditionals().contains(&kind) { self.check(node) } else { Vec::new() };
        if let Some(assignment) = self.spec.assignment(node) {
            // The calls in the value come before the names have it.
            return Some(Level { left: vec![assignment.value].into_iter(), scoped: Vec::new(), then: Then::Assigned(assignment, node.line()) });
        }
        self.call(node);
        Some(Level { left: node.named().into_iter(), scoped, then: Then::Nothing })
    }

    /// What follows behind a part. `around` is what is cleared in single children of the part that has it.
    fn finish(&mut self, then: Then<'a>, around: &[Scoped<'a>]) {
        match then {
            Then::Nothing => {}
            Then::Shown(hidden) => self.show(hidden),
            Then::Uncleared(branch, before) => self.leave_branch(branch, before, around),
            Then::Assigned(assignment, line) => self.assign(assignment, line),
        }
    }

    fn is_function(&self, node: Part) -> bool {
        self.spec.functions().contains(&node.kind()) || self.spec.lambdas().contains(&node.kind())
    }

    /// Goes into a function that stands in this one. A name that is its own parameter is not the outer one in it, and is that
    /// again behind it.
    fn inner(&mut self, inner: Part<'a>) -> Option<Level<'a>> {
        // A handler in a function is read by itself.
        if self.spec.functions().contains(&inner.kind()) && self.spec.handler(inner).is_some() {
            return None;
        }
        let mut own = own_parameters(inner);
        own.retain(|parameter| {
            let is_known = self.ways.0.iter().map(|(name, _)| name).chain(&self.cleared).any(|name| is_of(name, parameter));
            !(is_known && self.is_handed_in(inner, parameter))
        });
        if own.is_empty() {
            return Some(Level { left: inner.named().into_iter(), scoped: Vec::new(), then: Then::Nothing });
        }
        let is_own = |name: &str| own.iter().any(|parameter| is_of(name, parameter));
        let ways = self.ways.0.extract_if(.., |(name, _)| is_own(name)).collect();
        let cleared = self.cleared.extract_if(.., |name| is_own(name)).collect();
        Some(Level { left: inner.named().into_iter(), scoped: Vec::new(), then: Then::Shown(Hidden { own, ways, cleared }) })
    }

    fn show(&mut self, hidden: Hidden<'a>) {
        let is_own = |name: &str| hidden.own.iter().any(|parameter| is_of(name, parameter));
        self.ways.0.retain(|(name, _)| !is_own(name));
        self.cleared.retain(|name| !is_own(name));
        self.ways.0.extend(hidden.ways);
        self.cleared.extend(hidden.cleared);
    }

    /// Whether a function in this one is given the outer value of a name as its parameter of that name: of what the call is
    /// made on that has the function (`kit.split(",").map(|kit| …)`), because it stands behind the function there
    /// (`kits.fold(|kit, bay| …, kit)`), or because the function is called with it where it stands.
    fn is_handed_in(&mut self, inner: Part<'a>, name: &str) -> bool {
        let mut part = inner;
        while let Some(outer) = part.parent().filter(|outer| !self.is_function(*outer)) {
            // port: src/extractors/plugins/shared/handler-taint.ts#ARGUMENT_LIST_RE@cba627561db3
            let is_behind = |child: &Part| child.start() >= part.end() && child.text() == name;
            if js_regex!(r"argument(?:s|_list)$").test(outer.kind()) && outer.children().iter().any(is_behind) {
                return true;
            }
            // port: src/extractors/plugins/shared/handler-taint.ts#CALL_TYPE_RE@b9e36ea1e6db
            if js_regex!(r"(?:^|_)(?:call|invocation)(?:_expression)?$").test(outer.kind()) {
                let children = outer.children();
                let first = children.first().filter(|first| first.end() <= part.start());
                return match first {
                    Some(first) => js_regex!(r"[\w$]+").exec(first.text(), 0).is_some_and(|word| word.as_str() == name),
                    None => children.into_iter().filter(|child| *child != part).any(|child| mentions(&self.code(child, false), name)),
                };
            }
            part = outer;
        }
        false
    }

    /// Keeps the way of the value that a function gives back, the first one.
    fn give_back(&mut self, node: Part<'a>) {
        if let Some(value) = node.first_named() {
            let text = self.code(value, false);
            let way = self.way_of(&text, None);
            self.summary.returned = self.summary.returned.take().or(way);
        }
    }

    /// The names that a call fills with the body of the request.
    fn bind(&mut self, node: Part<'a>) {
        for name in self.spec.binds(node, self.function) {
            let way = Way::from(node.line(), format!("request body bound into {name}"));
            self.ways.set(name, way);
        }
    }

    /// Gives the names of an assignment the way of its value.
    fn assign(&mut self, assignment: Assignment<'a>, line: u32) {
        self.row = line;
        let way = if self.spec.sanitizer().test(assignment.value.text()) { None } else { self.way_to(assignment.value) };
        let way = way.map(|way| Way { has_host: way.has_host || self.has_host(assignment.value), ..way });
        for name in assignment.names {
            match &way {
                Some(way) => self.ways.set(name.to_string(), Way { path: with_step(&way.path, self.row, &format!("{name} carries it")), ..way.clone() }),
                None if assignment.keeps => {}
                None => drop(self.ways.take(name)),
            }
        }
    }

    fn call(&mut self, node: Part<'a>) {
        let Some(call) = self.spec.call(node) else { return };
        self.row = node.line();
        self.dangers(node, &call);
        if !self.spec.dangers().iter().any(|danger| danger.callee.test(&*call.callee)) {
            self.handed_on(node, &call);
        }
    }

    /// Goes into a branch of a statement, without what a check clears in it only.
    fn branch(&mut self, child: Part<'a>, scoped: &[Scoped<'a>]) -> Level<'a> {
        let mut before = Vec::new();
        for scoped in scoped.iter().filter(|scoped| scoped.branch == child) {
            for name in scoped.names.iter().filter(|name| self.ways.has(name)).cloned().collect::<Vec<_>>() {
                before.extend(self.clear(&name).map(|way| (name, way)));
            }
            scoped.reads.iter().for_each(|read| add(&mut self.checked, read));
        }
        Level { left: vec![child].into_iter(), scoped: Vec::new(), then: Then::Uncleared(child, before) }
    }

    /// What was cleared in a branch only is as it was behind it, unless the branch gave a name another value.
    fn leave_branch(&mut self, branch: Part<'a>, before: Vec<(String, Way)>, scoped: &[Scoped<'a>]) {
        for (name, way) in before {
            self.cleared.retain(|cleared| *cleared != name);
            if !self.ways.has(&name) {
                self.ways.set(name, way);
            }
        }
        for scoped in scoped.iter().filter(|scoped| scoped.branch == branch) {
            self.checked.retain(|read| !scoped.reads.contains(read));
        }
    }

    /// What the condition of a statement checks. It is clean for the rest of the function where the branch of a check that
    /// fails leaves it, else in the branch where the check holds.
    fn check(&mut self, statement: Part<'a>) -> Vec<Scoped<'a>> {
        let spec = self.spec;
        let condition = Condition::new(spec.condition(statement));
        if !condition.has_guard(spec.guard()) {
            return Vec::new();
        }
        let then = statement.field("consequence").or_else(|| statement.field("body"));
        let is_unless = statement.kind().contains("unless");
        let guards = condition.guards(spec.guard());
        let names: Vec<_> = self.ways.0.iter().map(|(name, _)| name.clone()).filter(|name| mentions(&condition.text, name)).collect();
        let (failing, holding): (Vec<_>, Vec<_>) = names.into_iter().partition(|name| is_unless || is_negated(&guards, Some(name)));
        let reads: Vec<_> = spec.reads().into_iter().flat_map(|reads| reads.match_all(&*condition.text)).map(|read| read_key(read.as_str())).collect();
        let (failing_reads, holding_reads) = if is_unless || is_negated(&guards, None) { (reads, Vec::new()) } else { (Vec::new(), reads) };
        let mut scoped = Vec::new();
        for (is_failing, names, reads) in [(true, failing, failing_reads), (false, holding, holding_reads)] {
            if names.is_empty() && reads.is_empty() {
                continue;
            }
            let branch = match then {
                Some(then) if !(is_failing && self.leaves(then)) => Some(if is_failing { statement.field("alternative") } else { Some(then) }),
                _ => None,
            };
            match branch {
                None => {
                    names.iter().for_each(|name| drop(self.clear(name)));
                    reads.iter().for_each(|read| add(&mut self.checked, read));
                }
                Some(Some(branch)) => {
                    let reads = reads.into_iter().filter(|read| !self.checked.contains(read)).collect();
                    scoped.push(Scoped { branch, names, reads });
                }
                Some(None) => {}
            }
        }
        scoped
    }

    /// Whether a branch leaves the function or the turn of a loop by a statement of its own, not by one in an `if` in it.
    ///
    // port: src/extractors/plugins/shared/handler-taint.ts#exits@55411999fe99
    // port: src/extractors/plugins/shared/handler-taint.ts#EXIT_RE@a9c2f6a3c923
    // port: src/extractors/plugins/shared/handler-taint.ts#BLOCK_RE@d88d2c21d8ee
    // port: src/extractors/plugins/shared/handler-taint.ts#IF_TYPE_RE@deed16105266
    fn leaves(&self, branch: Part) -> bool {
        let mut left = vec![branch];
        while let Some(part) = left.pop() {
            if js_regex!(r"block|suite|body|then|compound|statements|statement_list|clause").test(part.kind()) {
                left.extend(part.named().into_iter().filter(|child| !js_regex!(r"^(?:elif|else_if|if)(?:_|$)").test(child.kind())));
                continue;
            }
            let text = trim_start(part.text());
            let is_exit = js_regex!(
                r"^(?:return|throw|raise|break|continue|abort|die|exit|panic|halt|next\s*\(|process\.exit|sys\.exit|os\.Exit|log\.Fatal)\b|\band\s+return\s*$"
            );
            if is_exit.test(text) || self.spec.exit().is_some_and(|exit| exit.test(text)) {
                return true;
            }
        }
        false
    }

    /// Looks whether a call is one that must not have what it is given.
    fn dangers(&mut self, node: Part<'a>, call: &Call<'a>) {
        let spec = self.spec;
        for danger in spec.dangers().iter().filter(|danger| danger.callee.test(&*call.callee)) {
            let Some(argument) = call.arguments.get(danger.argument).copied() else { continue };
            if spec.sanitizer().test(argument.text()) || danger.when.is_some_and(|when| !when(&call.arguments)) {
                continue;
            }
            let Some(way) = self.way_to(argument) else {
                let is_cleared = self.cleared.iter().any(|name| mentions(argument.text(), name));
                if self.depth == 0 && is_cleared {
                    self.file.facts.cleared.push((node.line() as usize, danger.category));
                }
                continue;
            };
            let has_host = way.has_host || self.has_host(argument);
            let is_safe = match danger.category {
                SecurityCategory::PathTraversal => way.is_file_name,
                // port: src/extractors/plugins/shared/handler-taint.ts#HOST_CATEGORIES@3792fbbf1d54
                SecurityCategory::OpenRedirect | SecurityCategory::Ssrf => has_host,
                _ => false,
            };
            if is_safe {
                continue;
            }
            let line = node.line();
            let flow = with_step(&way.path, line, &format!("reaches {} of {}()", danger.what, call.callee));
            let snippet = cut_text(trim(node.text().split('\n').next().unwrap_or_default()), 100).to_string();
            let (callee, from) = (call.callee.clone(), way.line);
            self.summary.reached.push(Reached { category: danger.category, cwe: danger.cwe, what: danger.what, callee, from, line, snippet, flow });
            return;
        }
    }

    /// A call that is given a value and is not dangerous itself: what a function of the file does with it, or that one of
    /// another file has it.
    fn handed_on(&mut self, node: Part<'a>, call: &Call<'a>) {
        if let Some(summary) = self.helper(call, node.line()) {
            self.summary.reached.extend(summary.reached.iter().cloned());
            return;
        }
        if self.depth > 0 || self.target(call).is_some() || self.spec.propagator().test(&*call.callee) || self.spec.sanitizer().test(node.text()) {
            return;
        }
        let mut arguments = Vec::new();
        for (index, argument) in call.arguments.iter().enumerate() {
            if self.spec.sanitizer().test(argument.text()) || self.leaves_file_name(argument.text()) {
                continue;
            }
            let text = self.code(*argument, false);
            if let Some(way) = self.way_of(&text, Some(argument.text())) {
                arguments.push(TaintedArgument { index: index as u32, from: way.line, path: way.path });
            }
        }
        if !arguments.is_empty() {
            self.file.facts.calls.push(TaintedCall { line: node.line(), column: Some(node.column()), callee: Cow::Owned(call.callee.clone()), arguments });
        }
    }
}

/// The parts that the value of an expression is one of. None: it is all of it.
fn worth<'a>(spec: &dyn TaintSpec, part: Part<'a>) -> Option<Vec<Part<'a>>> {
    let own = spec.worths().iter().filter(|(kind, _)| *kind == part.kind());
    for (_, worth) in own {
        match worth {
            Worth::Nothing(operators) => {
                let operator = part.field("operator").map_or("", Part::text);
                if operators.as_ref().is_none_or(|operators| operators.test(operator)) {
                    return Some(Vec::new());
                }
            }
            Worth::Fields(fields) => return Some(fields.iter().filter_map(|field| part.field(field)).collect()),
            Worth::Children => return Some(part.named()),
            Worth::Arms { body, arm, value } => {
                let arms = part.field(body).into_iter().flat_map(Part::named).filter(|child| child.is(arm));
                return Some(arms.filter_map(|arm| arm.field(value)).collect());
            }
        }
    }
    None
}

/// Whether two pieces of code would be one word side by side. PHP's `$` is a piece of its own before a name.
fn would_join(before: &str, behind: &str) -> bool {
    let in_name = |byte: &u8| is_word_byte(*byte) || *byte == b'$';
    let is_sigil = match before.as_bytes() {
        [b'$'] => true,
        [.., last, b'$'] => !in_name(last),
        _ => false,
    };
    before.as_bytes().last().is_some_and(in_name) && !is_sigil && behind.as_bytes().first().is_some_and(in_name)
}

/// What is read of a request, with one kind of quotes and no white space.
///
// port: src/extractors/plugins/shared/handler-taint.ts#readKey@275ae6a7f83b
fn read_key(read: &str) -> String {
    read.chars().filter(|c| !is_space(*c)).map(|c| if matches!(c, '"' | '`') { '\'' } else { c }).collect()
}
