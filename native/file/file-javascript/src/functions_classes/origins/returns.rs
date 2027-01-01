//! What a function returns: each `return` that its conditions lead to, and what its names hold on the way there.

use file_tree::Node;
use js_regex::{dynamic, js_regex};
use lookup::{LookupMap, LookupSet};
use model::without_space;

use super::{own_kinds, MAX_URL_TEMPLATES};
use crate::index::{Index, Names};
use crate::records::Text;
use crate::shared::node_helpers::unwrap_parenthesized;
use crate::shared::value_resolver::ValueExpr;
use crate::syntax::{fields, kinds, Steps};
use crate::value_capture::ast_to_value_expr;

/// How many conditions deep a `return` is looked for.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#MAX_RETURN_DEPTH@90af6c723988
const MAX_RETURN_DEPTH: usize = 4;

/// How many groups deep a value is folded. What stands deeper is never read.
pub const DEEPEST_GROUP: usize = 16;

/// On how many conditions of its own, and of `switch` statements, the addresses of one name are told apart.
const MOST_CONDITIONS: usize = 3;
const MOST_SWITCHES: usize = 2;

/// What a statement stands under.
#[derive(Debug, Clone, PartialEq)]
pub enum Guard<'t> {
    /// A parameter that is tested, `?` and a condition on anything else, or `?` alone for an `else`.
    When(Text<'t>),
    /// One arm of a `switch`. No two arms of one hold together.
    Arm { of: usize, arm: usize },
}

/// A value that a statement gives a name, and the innermost condition that it stands under.
pub struct Given<'t> {
    guard: Option<Guard<'t>>,
    value: Node<'t>,
}

/// The names of a body.
#[derive(Default)]
pub struct Locals<'t> {
    /// The first value of each.
    pub values: LookupMap<&'t str, Node<'t>>,
    /// The same names in their order.
    pub named: Vec<&'t str>,
    /// What `+=` adds to a name.
    pub appends: LookupMap<&'t str, Vec<Given<'t>>>,
    /// The values that are built on the one before.
    pub reassigns: LookupMap<&'t str, Vec<Given<'t>>>,
    /// The names that are declared without a value.
    unset: LookupSet<&'t str>,
    /// The values that such a name is given, whatever they stand under.
    pub assigned: Vec<(&'t str, Vec<Node<'t>>)>,
    /// The names whose value is replaced by one that is not built on it.
    pub rewritten: LookupSet<&'t str>,
}

impl<'t> Locals<'t> {
    fn set(&mut self, name: &'t str, value: Node<'t>) {
        self.values.insert(name, value);
        self.named.push(name);
    }

    /// The names of `const base = …, url;`.
    fn declare(&mut self, declaration: Node<'t>) {
        let f = fields();
        for declarator in declaration.named_children().filter(|child| child.is(kinds().variable_declarator)) {
            let Some(name) = declarator.child_of(f.name, kinds().identifier).map(Node::text) else { continue };
            match declarator.child(f.value) {
                Some(value) if !self.values.contains_key(name) => self.set(name, value),
                Some(_) => {}
                None => {
                    self.unset.insert(name);
                }
            }
        }
    }

    /// What a statement of its own gives a name.
    fn assign(&mut self, statement: Node<'t>, guard: Option<&Guard<'t>>, params: &Names<'t>) {
        let (k, f) = (kinds(), fields());
        let Some(expression) = statement.named_child(0) else { return };
        let Some(name) = expression.child_of(f.left, k.identifier).map(Node::text) else { return };
        let Some(value) = expression.child(f.right) else { return };
        let given = Given { guard: guard.cloned(), value };
        if expression.is(k.assignment_expression) {
            if self.values.contains_key(name) && reads(value.text(), name) {
                self.reassigns.entry(name).or_default().push(given);
            } else if self.values.contains_key(name) && !params.contains(name) {
                self.rewritten.insert(name);
            } else if self.unset.contains(name) {
                self.assign_unset(name, value);
            }
        } else if expression.is(k.augmented_assignment_expression) && expression.text_of(f.operator) == Some("+=") {
            // `path += "/clubs"` for a parameter begins with what the caller hands in.
            if params.contains(name) && !self.values.contains_key(name) {
                self.values.insert(name, expression.child(f.left).unwrap_or(value));
                self.named.push(name);
            }
            if self.values.contains_key(name) {
                self.appends.entry(name).or_default().push(given);
            }
        }
    }

    fn assign_unset(&mut self, name: &'t str, value: Node<'t>) {
        let at = self.assigned.iter().position(|(known, _)| *known == name).unwrap_or_else(|| {
            self.assigned.push((name, Vec::new()));
            self.assigned.len() - 1
        });
        let values = &mut self.assigned[at].1;
        if values.len() < MAX_URL_TEMPLATES {
            values.push(value);
        }
    }
}

/// Whether a value is built on a name. The name is read as a pattern, in which `$` is the end of the text.
fn reads(value: &str, name: &str) -> bool {
    dynamic(&["\\b", name, "\\b"].concat(), "").is_ok_and(|pattern| pattern.test(value))
}

/// Every `return` with a value that statements reach through `if`, `else` and `switch`, in the order of the text, and what the
/// names hold on the way. A loop and a `try` are not entered: what is put together there is no branch of the function.
///
/// It calls itself for each condition, at most [`MAX_RETURN_DEPTH`] deep.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#collectReturns@5bfd2a72acbf
pub fn collect_returns<'t>(
    statements: &mut dyn Iterator<Item = Node<'t>>,
    locals: &mut Locals<'t>,
    found: &mut Vec<Node<'t>>,
    depth: usize,
    guard: Option<&Guard<'t>>,
    params: &Names<'t>,
) {
    let (k, f) = (kinds(), fields());
    if depth > MAX_RETURN_DEPTH {
        return;
    }
    for statement in statements {
        if statement.is_one_of(&[k.lexical_declaration, k.variable_declaration]) {
            locals.declare(statement);
        } else if statement.is(k.expression_statement) {
            locals.assign(statement, guard, params);
        } else if statement.is(k.return_statement) {
            found.extend(statement.named_child(0));
        } else if statement.is(k.if_statement) {
            let guard = Guard::When(statement.child(f.condition).map_or("?".into(), |condition| tested(condition, params)));
            if let Some(then) = statement.child(f.consequence) {
                collect_returns(&mut branch_statements(then), locals, found, depth + 1, Some(&guard), params);
            }
            if let Some(other) = statement.child(f.alternative).and_then(|other| other.named_child(0)) {
                collect_returns(&mut branch_statements(other), locals, found, depth + 1, Some(&Guard::When("?".into())), params);
            }
        } else if statement.is(own_kinds::kinds().switch_statement) {
            let arms = statement.child(f.body).into_iter().flat_map(Node::named_children);
            for (arm, case) in arms.filter(|case| case.is_one_of(&[k.switch_case, k.switch_default])).enumerate() {
                let guard = Guard::Arm { of: statement.index(), arm };
                collect_returns(&mut case.children_of(f.body), locals, found, depth + 1, Some(&guard), params);
            }
        }
    }
}

/// What a condition is told apart by: the parameter that it tests, or its text. Two conditions on other things are two.
fn tested<'t>(condition: Node<'t>, params: &Names<'t>) -> Text<'t> {
    guard_param(condition, params).unwrap_or_else(|| ["?", &without_space(condition.text())].concat().into())
}

/// The parameter that `(id)`, `(!!id)`, `(id !== null)` or `(undefined != id)` tests.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#guardParam@941119c616c2
fn guard_param<'t>(condition: Node<'t>, params: &Names<'t>) -> Option<Text<'t>> {
    let text = without_space(unwrap_parenthesized(condition)?.text());
    let name = js_regex!(r"^(?:!!)?([A-Za-z_$][\w$]*)(?:!==?(?:null|undefined))?$").first_group(&*text);
    let name = name.or_else(|| js_regex!(r"^(?:null|undefined)!==?([A-Za-z_$][\w$]*)$").first_group(&*text))?;
    params.contains(name).then(|| name.to_string().into())
}

/// The statements of a branch: those of its block, or the one that stands there alone.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#branchStatements@599b4025e8e2
fn branch_statements<'t>(branch: Node<'t>) -> impl Iterator<Item = Node<'t>> {
    let is_block = branch.is(kinds().statement_block);
    branch.named_children().filter(move |_| is_block).chain((!is_block).then_some(branch))
}

/// The arms of a conditional value, those of an arm that is one too in its place, or the expression itself.
///
/// It calls itself for each arm, at most [`MAX_RETURN_DEPTH`] deep.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#ternaryArms@bb9cdc1811a2
pub fn ternary_arms<'t>(expression: Node<'t>, depth: usize) -> Vec<Node<'t>> {
    let (k, f) = (kinds(), fields());
    if depth <= MAX_RETURN_DEPTH && expression.is(k.ternary_expression) {
        let arms = [expression.child(f.consequence), expression.child(f.alternative)];
        return arms.into_iter().flatten().flat_map(|arm| ternary_arms(arm, depth + 1)).collect();
    }
    match expression.named_child(0) {
        Some(inner) if depth <= MAX_RETURN_DEPTH && expression.is(k.parenthesized_expression) => ternary_arms(inner, depth + 1),
        _ => vec![expression],
    }
}

/// The conditions that hold in one reading of a body.
#[derive(Clone, Copy, Default)]
struct Holding {
    /// One bit for each of the first conditions.
    conditions: usize,
    /// The arms of `switch` statements, by their places in the list of guards.
    arms: [Option<usize>; MOST_SWITCHES],
}

impl Holding {
    fn count(self) -> usize {
        self.conditions.count_ones() as usize + self.arms.iter().flatten().count()
    }
}

/// The conditions of what a name is given, each once.
struct Guards<'g, 't> {
    all: Vec<&'g Guard<'t>>,
    /// Those that are no arm of a `switch`, as many as are told apart.
    conditions: Vec<&'g Guard<'t>>,
}

impl<'g, 't> Guards<'g, 't> {
    fn of(given: &'g [Given<'t>]) -> Self {
        let mut all: Vec<&Guard> = Vec::new();
        for guard in given.iter().filter_map(|given| given.guard.as_ref()) {
            if !all.contains(&guard) {
                all.push(guard);
            }
        }
        let conditions = all.iter().copied().filter(|guard| matches!(guard, Guard::When(_))).take(MOST_CONDITIONS).collect();
        Guards { all, conditions }
    }

    /// Every combination of the conditions, those with the fewest first.
    fn combinations(&self) -> Vec<Holding> {
        let mut all: Vec<Holding> = (0..1 << self.conditions.len()).map(|conditions| Holding { conditions, ..Holding::default() }).collect();
        for (slot, arms) in self.switches().into_iter().enumerate() {
            let with = |holding: Holding, arm| {
                let mut with = holding;
                with.arms[slot] = Some(arm);
                with
            };
            all = all.into_iter().flat_map(|holding| std::iter::once(holding).chain(arms.iter().map(move |arm| with(holding, *arm)))).collect();
        }
        all.sort_by_key(|holding| holding.count());
        all
    }

    /// The arms of the first `switch` statements that give the name something.
    fn switches(&self) -> Vec<Vec<usize>> {
        let mut switches: Vec<(usize, Vec<usize>)> = Vec::new();
        for (at, guard) in self.all.iter().enumerate() {
            let Guard::Arm { of, .. } = guard else { continue };
            match switches.iter_mut().find(|(known, _)| known == of) {
                Some((_, arms)) => arms.push(at),
                None => switches.push((*of, vec![at])),
            }
        }
        switches.into_iter().take(MOST_SWITCHES).map(|(_, arms)| arms).collect()
    }

    fn holds(&self, holding: Holding, guard: Option<&Guard<'t>>) -> bool {
        let Some(guard) = guard else { return true };
        let condition = self.conditions.iter().position(|known| *known == guard);
        condition.is_some_and(|at| holding.conditions & 1 << at != 0) || holding.arms.iter().flatten().any(|at| self.all[*at] == guard)
    }
}

/// What is added to a name, for each combination of the conditions it is added under. At most one arm of a `switch` is in each.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#appendVariants@3d215fae425e
// port: src/extractors/plugins/javascript/functions-classes.ts#SWITCH_ARM@42dbd812b980
pub fn append_variants<'g, 't>(appends: &'g [Given<'t>]) -> impl Iterator<Item = Vec<Node<'t>>> + 'g {
    let guards = Guards::of(appends);
    guards.combinations().into_iter().map(move |holding| {
        let held = appends.iter().filter(|given| guards.holds(holding, given.guard.as_ref()));
        held.map(|given| given.value).collect()
    })
}

/// The values of a name that begins with `start` and is given others built on it, for each combination of their conditions.
/// The arms of a `switch` count as conditions of their own here.
pub fn reassigned_values<'g, 't: 'g>(
    index: &'g Index<'t>,
    name: &'g str,
    start: ValueExpr<'t>,
    given: &'g [Given<'t>],
) -> impl Iterator<Item = ValueExpr<'t>> + 'g {
    let mut guards = Guards::of(given);
    guards.conditions = guards.all.iter().copied().take(MOST_CONDITIONS).collect();
    guards.all.clear();
    guards.combinations().into_iter().map(move |holding| {
        let held = given.iter().filter(|given| guards.holds(holding, given.guard.as_ref()));
        held.fold(start.clone(), |before, given| replace_ref(&ast_to_value_expr(index, Some(given.value), false), Some((name, &before)), 0))
    })
}

/// A value with another one in the place of a name.
///
/// It calls itself for the parts of a group and leaves out what stands deeper than [`DEEPEST_GROUP`], for a value that is built
/// on itself again and again grows with every step.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#replaceRef@7298c5d83160
fn replace_ref<'t>(value: &ValueExpr<'t>, name: Option<(&str, &ValueExpr<'t>)>, depth: usize) -> ValueExpr<'t> {
    if depth > DEEPEST_GROUP {
        return ValueExpr::Literal("".into());
    }
    let parts = |parts: &[ValueExpr<'t>]| parts.iter().map(|part| replace_ref(part, name, depth + 1)).collect();
    match (value, name) {
        (ValueExpr::Name(own), Some((name, by))) if own == name => replace_ref(by, None, depth),
        (ValueExpr::Concat(all), _) => ValueExpr::Concat(parts(all)),
        (ValueExpr::Template(all), _) => ValueExpr::Template(parts(all)),
        (ValueExpr::Coalesce(all), _) => ValueExpr::Coalesce(parts(all)),
        _ => value.clone(),
    }
}
