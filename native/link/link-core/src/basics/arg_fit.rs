//! How well the kind of an argument fits the key of a parameter. The language folds the types that it writes to keys; here
//! two keys are only compared.

use super::names::{before_generics, is_deferred_kind, is_value_key, pointer_parts};
use super::type_hierarchy::{Ancestors, ProjectTypes};
use link_api::{LibrarySupertypes, Run, ValueSupertypes};
use model::{CallFacts, Str};
use std::rc::Rc;

/// How well an argument fits. The TypeScript counts in whole numbers, but for a variable whose type a test narrows, which
/// lies between two of them: here a one is four.
pub(crate) type Fitness = u8;
/// It cannot be passed.
pub(crate) const NEVER: Fitness = 0;
/// One of the two is not known, or the parameter takes everything.
pub(crate) const UNKNOWN: Fitness = 4;
/// It is taken as something wider. Where a language ranks what it converts, this is a conversion, the lowest that fits.
pub(crate) const ASSIGNABLE: Fitness = 8;
/// The type that the variable is declared with, where a test says a narrower one.
const DECLARED: Fitness = 10;
/// A type between those two.
const BETWEEN: Fitness = 11;
/// The same type. Where a language ranks what it converts, a promotion, or a class above the argument's.
pub(crate) const EXACT: Fitness = 12;
/// The same type, where a language ranks what it converts.
pub(crate) const RANKED_EXACT: Fitness = 16;

/// A list in braces: what it is says the parameter that it fills.
pub(crate) const BRACED_LIST: &str = "{}";
/// A constant of a library (`#Kit`), whose type nobody states. It is no array, unless the project declares its owner.
pub(crate) const CONSTANT: char = '#';
/// A number whose width the expression does not say. It has at least that of an `int`.
pub(crate) const NUMERIC: &str = "0";
const NUMERIC_TARGETS: [&str; 4] = ["int", "long", "float", "double"];
/// A collection that is spread over the parameters behind it. It fits none that takes one argument.
pub(crate) const SPREAD: &str = "*";
/// What stands between the type of a variable and the one that a test says it has (`Player as Keeper`).
const CAST: &str = " as ";
/// A parameter that no list in braces reaches, one that no closure fits, and one that a temporary value cannot reach.
pub(crate) const NOT_FROM_BRACED_LIST: &str = "!{}";
pub(crate) const NOT_A_LAMBDA_TARGET: &str = "!->";
pub(crate) const NOT_FROM_TEMPORARY: &str = "!&&";

/// What each key of a number widens to.
fn widens_to(key: &str) -> &'static [&'static str] {
    match key {
        "byte" => &["short", "int", "long", "float", "double"],
        "short" | "char" => &["int", "long", "float", "double"],
        "int" => &["long", "float", "double"],
        "long" => &["float", "double"],
        "float" => &["double"],
        _ => &[],
    }
}

/// `EXACT` where the key is promoted to the other one, which is more than a conversion.
// port: src/core/overload-args.ts#promoteOrConvert@429be7e8e249
fn promote_or_convert(arg: &str, param: &str) -> Fitness {
    let promotes = match arg {
        "byte" | "short" | "char" | "boolean" => param == "int",
        "float" => param == "double",
        _ => false,
    };
    if promotes {
        EXACT
    } else {
        ASSIGNABLE
    }
}

/// How a language ranks what an argument is converted to.
#[derive(Clone, Copy, Default)]
pub(crate) struct Ranking<'m> {
    /// The same type comes before a promotion, and that before a conversion.
    ranks: bool,
    /// What the language states that it converts, beside the ranks.
    stated: Option<&'m CallFacts>,
    /// A value is not converted to another one only because the language converts them among themselves (`withoutNarrowing`).
    keeps_width: bool,
}

impl<'m> Ranking<'m> {
    // port: src/core/overload-args.ts#rankingOf@36af100c4883
    pub(crate) fn of(calls: Option<&'m CallFacts>) -> Self {
        let Some(calls) = calls.filter(|calls| calls.conversion_ranks == Some(true)) else { return Ranking::default() };
        Ranking { ranks: true, stated: (calls.converts_to.is_some() || calls.converts_among.is_some()).then_some(calls), keeps_width: false }
    }

    /// The same without the conversions of the values that the language only converts among themselves (`int` to `uint8_t`).
    pub(crate) fn without_narrowing(self) -> Self {
        Ranking { keeps_width: true, ..self }
    }

    /// Whether the language ranks at all: `false` is `undefined` in the TypeScript.
    pub(crate) fn ranks(self) -> bool {
        self.ranks
    }

    /// The keys of values that the language converts to one another.
    pub(crate) fn among(self, run: &Run<'m>) -> &'m [Str] {
        self.stated.and_then(|calls| calls.converts_among).map_or(&[], |among| among.of(run.model()))
    }

    /// The key with a sign that is ranked as this one without a sign is.
    pub(crate) fn signed_twin(self, run: &Run<'m>, key: &str) -> Option<&'m str> {
        let twins = self.stated?.signed_twin?;
        let twin = twins.rows(run.model()).iter().find(|row| run.text(row.key) == key).map(|row| run.text(row.value));
        twin.filter(|twin| !twin.is_empty())
    }

    /// Whether the language states that it converts the key, or something to it.
    pub(crate) fn is_converted(self, run: &Run<'m>, key: &str) -> bool {
        let Some(converts) = self.stated.and_then(|calls| calls.converts_to) else { return false };
        let model = run.model();
        converts.rows(model).iter().any(|row| run.text(row.key) == key || row.value.of(model).iter().any(|to| run.text(*to) == key))
    }

    /// Whether the language states that it converts the one key to the other.
    fn converts(self, run: &Run<'m>, arg: &str, param: &str) -> bool {
        let Some(converts) = self.stated.and_then(|calls| calls.converts_to) else { return false };
        let model = run.model();
        let row = converts.rows(model).iter().find(|row| run.text(row.key) == arg);
        row.is_some_and(|row| row.value.of(model).iter().any(|to| run.text(*to) == param))
    }
}

/// What is known of types beside their keys.
#[derive(Clone, Copy)]
pub(crate) struct TypeFacts<'r, 'm> {
    pub run: &'r Run<'m>,
    pub project: &'r ProjectTypes,
    /// Whether an argument that a constructor of a class takes may fit the class.
    pub builds: bool,
    /// The types of the library that a value may be passed as.
    pub value_supertypes: Option<ValueSupertypes>,
    /// The classes of the library above one of its classes.
    pub library_ancestors: Option<LibrarySupertypes>,
    /// The language whose word counts for what a type takes without a constructor (`valueConformances`,
    /// `undeclaredTypesUnknown`).
    pub stated: Option<&'m CallFacts>,
}

impl<'r, 'm> TypeFacts<'r, 'm> {
    /// What the project alone says.
    pub(crate) fn of(run: &'r Run<'m>, project: &'r ProjectTypes) -> Self {
        TypeFacts { run, project, builds: true, value_supertypes: None, library_ancestors: None, stated: None }
    }

    pub(crate) fn ancestors(&self, key: &str) -> Option<Rc<Ancestors>> {
        self.project.ancestors(self.run, key)
    }

    pub(crate) fn declares(&self, key: &str) -> bool {
        self.ancestors(key).is_some()
    }

    pub(crate) fn names(&self, names: &Ancestors, key: &str) -> bool {
        names.names.has_text(&self.run.texts, key)
    }

    pub(crate) fn values(&self, key: &str) -> Option<&'static [&'static str]> {
        self.value_supertypes.and_then(|of| of(key))
    }

    pub(crate) fn above(&self, key: &str) -> Option<Vec<&'static str>> {
        self.library_ancestors.and_then(|of| of(key))
    }

    /// Whether a value of the key is none of the type of the library, as far as the language lists what it may be.
    fn value_fit(&self, key: &str, param: &str) -> Fitness {
        if self.values(key).is_some_and(|takes| !takes.contains(&param)) {
            NEVER
        } else {
            UNKNOWN
        }
    }

    /// Whether a value of the key may be the type by what the language states: the type of such a value is below this one, this
    /// one is made of its literals, or the project does not declare it and it may then be anything.
    fn may_be_value_of(&self, param: &str, key: &str) -> bool {
        let Some(stated) = self.stated else { return false };
        if stated.undeclared_types_unknown == Some(true) && !self.project.declares(self.run, param) {
            return true;
        }
        let model = self.run.model();
        let Some(value) =
            stated.value_conformances.and_then(|values| values.rows(model).iter().find(|row| self.run.text(row.key) == key)).map(|row| &row.value)
        else {
            return false;
        };
        let is_above = |above: Rc<Ancestors>| self.names(&above, param);
        self.ancestors(self.run.text(value.r#type)).is_some_and(is_above)
            || self.ancestors(param).is_some_and(|own| value.literals.of(model).iter().any(|literal| own.names.contains(link_api::Text::from(*literal))))
    }

    /// How an argument that is none of the project's class fits it: a constructor of the class may take it.
    // port: src/core/overload-args.ts#converts@90b4a1a99f43
    fn converts(&self, param: &str, arg: &str) -> Fitness {
        if self.builds && (self.project.builds_from(self.run, param, arg) || self.may_be_value_of(param, arg)) {
            UNKNOWN
        } else {
            NEVER
        }
    }

    /// Whether a class with these supertypes is one of the library's class `param`, by what the language states of its own
    /// classes. A class of the library is never below one of the project.
    // port: src/core/overload-args.ts#reachesThroughLibrary@36bd270be1bc
    pub(crate) fn reaches_through_library(&self, names: &Ancestors, param: &str) -> bool {
        if self.library_ancestors.is_none() || self.declares(param) {
            return false;
        }
        names
            .names
            .iter()
            .map(|name| self.run.texts.get(*name))
            .any(|name| !self.declares(name) && self.above(name).is_some_and(|above| above.contains(&param)))
    }
}

/// What the key of a function type says: how many parameters it has, whether it gives something back, and whether it may
/// throw. What it leaves open is `None`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct LambdaShape<'k> {
    pub arity: Option<f64>,
    result: Option<&'k str>,
    throws: bool,
}

/// `->2!:void`, or less of it. An empty key names no parameter's type.
// port: src/core/overload-args.ts#lambdaShape@100acef917b7
pub(crate) fn lambda_shape(key: &str) -> Option<LambdaShape<'_>> {
    let rest = key.strip_prefix("->")?;
    let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
    let arity = rest[..digits].parse().ok();
    let marked = rest[digits..].strip_prefix('!').filter(|_| digits > 0);
    let behind = marked.unwrap_or(&rest[digits..]);
    let result = behind.strip_prefix(':');
    let known = behind.is_empty() || result.is_some_and(|result| matches!(result, "void" | "value"));
    known.then_some(LambdaShape { arity, result, throws: marked.is_some() })
}

/// How well an argument of the kind fits a parameter of the key. An empty key is that of a parameter without a type.
// port: src/core/overload-args.ts#argFit@5b8e01636b7b
pub(crate) fn arg_fit<'m>(arg: &str, param: &str, types: &TypeFacts<'_, 'm>, ranking: Ranking<'m>) -> Fitness {
    let run = types.run;
    let extra = ranking.among(run);
    let fit = plain_fit(arg, param, types, extra);
    if !ranking.ranks {
        return fit;
    }
    if fit == NEVER && !param.is_empty() && arg != param {
        let twins = [arg, param].map(|key| ranking.signed_twin(run, key));
        if twins.iter().any(Option::is_some) {
            // A number without a sign fits as the one with a sign does, and never exactly.
            let [arg, param] = [twins[0].unwrap_or(arg), twins[1].unwrap_or(param)];
            match plain_fit(arg, param, types, extra) {
                EXACT => return ASSIGNABLE,
                ASSIGNABLE => return promote_or_convert(arg, param),
                NEVER => {}
                fit => return fit,
            }
        }
    }
    if fit == EXACT {
        return RANKED_EXACT;
    }
    if !param.is_empty() && ranking.converts(run, arg, param) {
        return EXACT;
    }
    let among = |key: &str| extra.iter().any(|own| run.text(*own) == key);
    if fit == NEVER && !ranking.keeps_width && !param.is_empty() && among(arg) && among(param) {
        return promote_or_convert(arg, param);
    }
    if fit != ASSIGNABLE {
        return fit;
    }
    if is_value_key(run, arg, extra) && is_value_key(run, param, extra) {
        promote_or_convert(arg, param)
    } else {
        EXACT
    }
}

/// The same in a language that ranks nothing. `extra` are the keys of values that only this language has.
// port: src/core/overload-args.ts#plainFit@20fbb30e6ab0
// port: src/core/overload-args.ts#isLibraryConstant@dc0e8cefa0d8
fn plain_fit(arg: &str, param: &str, types: &TypeFacts, extra: &[Str]) -> Fitness {
    let is_value = |key: &str| is_value_key(types.run, key, extra);
    if param == NOT_FROM_TEMPORARY || arg == SPREAD {
        return NEVER;
    }
    if param.is_empty() || param == "?" || arg == "?" || is_deferred_kind(arg) {
        return UNKNOWN;
    }
    if arg == BRACED_LIST {
        return if param == NOT_FROM_BRACED_LIST { NEVER } else { UNKNOWN };
    }
    if let Some((declared, tested)) = declared_of_cast(arg) {
        return cast_fit(declared, tested, param, types, extra);
    }
    if let Some(owner) = arg.strip_prefix(CONSTANT) {
        let of_library = owner.is_empty() || !types.declares(owner);
        return if param.ends_with("[]") && of_library { NEVER } else { UNKNOWN };
    }
    // A type that a parameter of a template decides is known by its spelling alone.
    if let Some(spelled) = arg.strip_prefix('~') {
        return if spelled == param { EXACT } else { UNKNOWN };
    }
    if arg == NUMERIC {
        return numeric_fit(param, types, extra);
    }
    let taken = lambda_shape(param);
    let given = lambda_shape(arg);
    if param == NOT_A_LAMBDA_TARGET {
        return if given.is_some() { NEVER } else { UNKNOWN };
    }
    if let Some(given) = given {
        let Some(taken) = taken else { return if is_value(param) { NEVER } else { UNKNOWN } };
        return lambda_fit(given, taken);
    }
    if arg == param {
        return EXACT;
    }
    if param == "object" {
        return UNKNOWN;
    }
    if arg == "null" {
        return if is_value(param) && param != "string" { NEVER } else { UNKNOWN };
    }
    if let Some(pointed) = pointer_fit(arg, param, types, extra) {
        return pointed;
    }
    if is_value(arg) {
        if widens_to(arg).contains(&param) {
            return ASSIGNABLE;
        }
        if is_value(param) || taken.is_some() {
            return NEVER;
        }
        if types.declares(param) {
            return types.converts(param, arg);
        }
        // The language states what is above the class, and a value is not below it.
        if types.above(param).is_some() {
            return NEVER;
        }
        return types.value_fit(arg, param);
    }
    if is_value(param) {
        return NEVER;
    }
    if arg.ends_with("[]") && !param.ends_with("[]") && !types.declares(param) && types.values("[]").is_some() {
        return types.value_fit("[]", param);
    }
    if taken.is_some() {
        return UNKNOWN;
    }
    let Some(above) = types.ancestors(arg) else {
        // A class that the project does not declare is below none of the project's; one of these may be built from it.
        if types.declares(param) {
            return types.converts(param, arg);
        }
        return if types.above(arg).is_some_and(|above| above.contains(&param)) { ASSIGNABLE } else { UNKNOWN };
    };
    if types.names(&above, param) || types.names(&above, before_generics(param)) {
        return ASSIGNABLE;
    }
    if above.closed {
        return types.converts(param, arg);
    }
    if types.reaches_through_library(&above, param) {
        ASSIGNABLE
    } else {
        UNKNOWN
    }
}

/// How well a closure fits a function type. What one of the two leaves open does not refuse it.
fn lambda_fit(given: LambdaShape, taken: LambdaShape) -> Fitness {
    let differ = given.arity.zip(taken.arity).is_some_and(|(given, taken)| given != taken);
    // A function that may throw is none that may not. A type that states no number of parameters does not say which it is.
    let throws = given.throws && !taken.throws && taken.arity.is_some();
    let results = given.result.zip(taken.result);
    if differ || throws || results.is_some_and(|(given, taken)| given != taken) {
        NEVER
    } else if given.arity.is_some() && results.is_some() {
        EXACT
    } else {
        ASSIGNABLE
    }
}

/// The declared type of a variable and the one that a test says it has.
// port: src/core/overload-args.ts#declaredOfCast@1a2ff444e301
pub(crate) fn declared_of_cast(kind: &str) -> Option<(&str, &str)> {
    kind.split_once(CAST).filter(|(declared, _)| !declared.is_empty())
}

/// How well a variable fits that is declared as the one type and tested to be the other. The nearer a parameter comes to the
/// tested type the better, and it goes wherever either of the two does.
// port: src/core/overload-args.ts#castFit@2436b8acf2b9
fn cast_fit(declared: &str, tested: &str, param: &str, types: &TypeFacts, extra: &[Str]) -> Fitness {
    if tested.contains('|') {
        return tested.split('|').map(|one| cast_fit(declared, one, param, types, extra)).min().unwrap_or(NEVER);
    }
    let own = plain_fit(declared, param, types, extra);
    let between = types.ancestors(param).is_some_and(|above| types.names(&above, declared));
    if tested == "?" {
        // It may be any narrower type.
        return if own >= ASSIGNABLE && declared != "object" || between {
            ASSIGNABLE
        } else if is_value_key(types.run, param, extra) && types.declares(declared) {
            NEVER
        } else {
            UNKNOWN
        };
    }
    // A test for a type above the declared one says nothing new.
    if types.ancestors(declared).is_some_and(|above| types.names(&above, tested)) {
        return own;
    }
    let fit = plain_fit(tested, param, types, extra);
    if declared == "object" || fit == EXACT {
        fit
    } else if own == EXACT {
        DECLARED
    } else if fit == ASSIGNABLE && between {
        BETWEEN
    } else {
        fit.max(own)
    }
}

// port: src/core/overload-args.ts#numericFit@1b81bc18950b
fn numeric_fit(param: &str, types: &TypeFacts, extra: &[Str]) -> Fitness {
    if NUMERIC_TARGETS.contains(&param) || param == "object" {
        return UNKNOWN;
    }
    let is_known = is_value_key(types.run, param, extra) || lambda_shape(param).is_some() || pointer_parts(param).is_some();
    if is_known || types.declares(param) || types.above(param).is_some() {
        return NEVER;
    }
    types.value_fit("int", param)
}

/// How well the two fit where one is the key of a pointer: two pointers as what they point at, a value never. The key of a
/// class may have lost its star, so a class beside a pointer is at best unknown.
// port: src/core/overload-args.ts#pointerFit@08b340efb8e9
fn pointer_fit(arg: &str, param: &str, types: &TypeFacts, extra: &[Str]) -> Option<Fitness> {
    let is_value = |key: &str| is_value_key(types.run, key, extra);
    Some(match (pointer_parts(arg), pointer_parts(param)) {
        (None, None) => return None,
        (Some((arg, stars)), Some((param, depth))) if stars == depth => plain_fit(arg, param, types, extra),
        (Some(_), Some(_)) => NEVER,
        (Some(_), None) if param != "boolean" && is_value(param) => NEVER,
        (Some(_), None) => UNKNOWN,
        (None, Some(_)) if is_value(arg) => NEVER,
        (None, Some((param, _))) => plain_fit(arg, param, types, extra).min(UNKNOWN),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, classes, function, params, typed, with_run, Given, TYPE_KEYS};
    use crate::Cx;
    use link_api::Hooks;
    use model::Language;

    const HOOKS: Hooks = Hooks { calls: &TYPE_KEYS, ..Hooks::NONE };
    const FACTS: &str = r#""calls":{"convertingConstructors":true,"conversionRanks":true,"has":{"overloadTypeKey":true},
        "convertsTo":{"char":["wide"],"char*":["string"]},"signedTwin":{"uint":"int","ulong":"long"},
        "convertsAmong":["int","uint","long","ulong","double","wide","char","boolean"]}"#;

    /// Asks in a project where a `Table` is built from an `int`, a `long` or a `Lib`.
    fn asking<T>(ask: impl FnOnce(Cx, &ProjectTypes) -> T) -> T {
        let above = |name, extends: &str| class(name, [1, 1], &[], extends);
        let building = |from| function("Table", [1, 1], &params(&[typed("from", from)]));
        let club = classes(&[
            above("Keeper", r#""extends":"Player""#),
            above("Player", r#""extends":"Person""#),
            above("Person", ""),
            above("Winger", r#""extends":"Player","implements":["Runnable"]"#),
            above("Coach", r#""extends":"LibBase""#),
            above("List", r#""extends":"LibList""#),
            above("Car", r#""extends":"Table""#),
            class("Table", [2, 9], &[building("int"), building("long"), building("Lib")], ""),
        ]);
        with_run(Given { hooks: &HOOKS, loaded: FACTS, files: &[("club.go", &club)], ..Given::default() }, |cx| ask(cx, &ProjectTypes::of(cx.run).unwrap()))
    }

    /// How well each kind fits each key: where the language ranks nothing, where it ranks, and where it states what it
    /// converts too.
    type Rows = &'static [([Fitness; 3], &'static [(&'static str, &'static str)])];

    fn check(rows: Rows, of_library: bool) {
        asking(|cx, project| {
            let plain = TypeFacts { builds: false, ..TypeFacts::of(cx.run, project) };
            let whole = TypeFacts { builds: true, value_supertypes: Some(value_supertypes), library_ancestors: Some(library_ancestors), ..plain };
            let types = if of_library { whole } else { plain };
            let rankings = [Ranking::default(), Ranking { ranks: true, ..Ranking::default() }, Ranking::of(cx.run.call_facts(Language::Go))];
            for (expected, pairs) in rows {
                for (arg, param) in *pairs {
                    assert_eq!(rankings.map(|ranking| arg_fit(arg, param, &types, ranking)), *expected, "{arg} for {param}");
                }
            }
        });
    }

    fn value_supertypes(key: &str) -> Option<&'static [&'static str]> {
        match key {
            "int" => Some(&["Number", "Comparable"]),
            "string" => Some(&["CharSequence"]),
            "[]" => Some(&["Cloneable"]),
            _ => None,
        }
    }

    fn library_ancestors(key: &str) -> Option<Vec<&'static str>> {
        match key {
            "ArrayList" => Some(vec!["LibList", "Collection"]),
            "LibBase" => Some(vec!["LibTop"]),
            "LibList" => Some(vec!["Collection"]),
            "Collection" => Some(vec![]),
            _ => None,
        }
    }

    const OF_KEYS: Rows = &[
        ([4, 4, 4], &[("int", ""), ("Player", "")]),
        (
            [0, 0, 0],
            &[
                ("int", "!&&"),
                ("*", "int"),
                ("{}", "!{}"),
                ("#", "int[]"),
                ("#Kit", "Player[]"),
                ("0", "string"),
                ("0", "->"),
                ("0", "int*"),
                ("0", "Table"),
                ("->", "!->"),
                ("->1", "int"),
                ("->1", "->2"),
                ("->:void", "->1:value"),
                ("->1!:void", "->1:void"),
                ("null", "int"),
                ("int", "short"),
                ("int", "->"),
                ("int", "string"),
                ("int", "Table"),
                ("boolean", "Table"),
                ("string", "Player"),
                ("Player", "int"),
                ("Lib", "Player"),
                ("Lib", "Table"),
                ("Person", "Keeper"),
                ("Keeper", "List<Player>"),
                ("Player**", "Player*"),
                ("Player*", "int"),
                ("int", "int*"),
                ("Person", "Keeper*"),
                ("uint", "short"),
                ("uint", "Player"),
            ],
        ),
        (
            [4, 4, 4],
            &[
                ("?", "int"),
                ("int", "?"),
                ("@club", "int"),
                ("{}", "int"),
                ("#", "int"),
                ("#Player", "int[]"),
                ("~T", "int"),
                ("0", "int"),
                ("0", "double"),
                ("0", "object"),
                ("0", "Lib"),
                ("int", "!->"),
                ("->1", "Player"),
                ("->1!:void", "->!"),
                ("int", "object"),
                ("null", "string"),
                ("null", "Player"),
                ("null", "int*"),
                ("int", "Lib"),
                ("int[]", "Lib"),
                ("Player", "->"),
                ("Lib", "T"),
                ("Coach", "LibTop"),
                ("Coach", "Number"),
                ("Player*", "boolean"),
                ("Player*", "Player"),
                ("Player", "Player*"),
                ("Keeper", "Player*"),
            ],
        ),
        ([12, 16, 16], &[("~T", "T"), ("->1:void", "->1:void"), ("->1!:void", "->:void"), ("int", "int"), ("Player", "Player"), ("Player*", "Player*")]),
        (
            [8, 12, 12],
            &[
                ("->1", "->1"),
                ("->1", "->"),
                ("byte", "int"),
                ("float", "double"),
                ("Keeper", "Person"),
                ("Winger", "Runnable"),
                ("Coach", "LibBase"),
                ("Keeper*", "Player*"),
            ],
        ),
        ([8, 8, 8], &[("int", "long")]),
        ([0, 0, 8], &[("uint", "int"), ("uint", "long"), ("uint", "float"), ("wide", "char"), ("double", "int")]),
        ([4, 4, 8], &[("int", "ulong"), ("uint", "ulong")]),
        ([4, 4, 12], &[("char", "wide")]),
        ([0, 0, 12], &[("char*", "string")]),
    ];

    /// With a class that is built from a value, and with what a language states of its library.
    const OF_LIBRARY: Rows = &[
        (
            [4, 4, 4],
            &[
                ("int", "Number"),
                ("long", "Number"),
                ("Lib[]", "Cloneable"),
                ("Coach", "Collection"),
                ("ArrayList", "LibTop"),
                ("List", "LibBase"),
                ("0", "Number"),
                ("int", "Table"),
                ("boolean", "Table"),
                ("Lib", "Table"),
            ],
        ),
        (
            [0, 0, 0],
            &[
                ("int", "CharSequence"),
                ("int", "LibList"),
                ("int", "Collection"),
                ("string", "Number"),
                ("Lib[]", "Number"),
                ("Player[]", "Player"),
                ("Keeper", "LibList"),
                ("0", "LibList"),
                ("0", "CharSequence"),
                ("string", "Table"),
                ("Person", "Table"),
                ("Lib", "Player"),
            ],
        ),
        ([8, 12, 12], &[("Coach", "LibTop"), ("ArrayList", "LibList"), ("List", "Collection")]),
    ];

    #[test]
    fn a_kind_fits_a_key_as_the_language_ranks_what_it_converts() {
        check(OF_KEYS, false);
    }

    #[test]
    fn what_a_language_states_of_its_library_decides_where_the_project_says_nothing() {
        check(OF_LIBRARY, true);
    }

    #[test]
    fn a_variable_goes_where_its_declared_or_its_tested_type_does() {
        let params = ["Player", "Keeper", "Person", "Winger", "object", "int", "Lib", "Car"];
        let rows = [
            ("Player as Keeper", [10, 12, 8, 0, 4, 0, 0, 0]),
            ("Player as Person", [12, 0, 8, 0, 4, 0, 0, 0]),
            ("Player as ?", [8, 8, 8, 8, 4, 0, 4, 4]),
            ("object as Keeper", [8, 12, 8, 0, 4, 0, 0, 0]),
            ("object as ?", [4, 4, 4, 4, 4, 4, 4, 4]),
            ("Person as Keeper", [11, 12, 10, 0, 4, 0, 0, 0]),
            ("Person as Keeper|Winger", [11, 4, 10, 0, 4, 0, 0, 0]),
            ("Lib as Keeper", [8, 12, 8, 0, 4, 0, 10, 0]),
            (" as Player", [0, 0, 0, 0, 4, 0, 4, 0]),
        ];
        asking(|cx, project| {
            let types = TypeFacts { builds: false, ..TypeFacts::of(cx.run, project) };
            for (kind, expected) in rows {
                assert_eq!(params.map(|param| arg_fit(kind, param, &types, Ranking::default())), expected, "{kind}");
            }
        });
    }

    #[test]
    fn the_key_of_a_function_says_how_many_it_takes_what_it_returns_and_whether_it_throws() {
        let shape = |arity, result, throws| Some(LambdaShape { arity, result, throws });
        assert_eq!([lambda_shape("->"), lambda_shape("->2")], [shape(None, None, false), shape(Some(2.0), None, false)]);
        assert_eq!([lambda_shape("->0!:void"), lambda_shape("->:value")], [shape(Some(0.0), Some("void"), true), shape(None, Some("value"), false)]);
        assert_eq!(["->!", "->x", "->2:int", "-", "->2:", "a->"].map(lambda_shape), [None; 6]);
    }

    #[test]
    fn a_language_that_ranks_nothing_states_no_ranking() {
        let ranking = |facts: &str| {
            with_run(Given { loaded: facts, ..Given::default() }, |cx| {
                let ranking = Ranking::of(cx.run.call_facts(Language::Go));
                (ranking.ranks, ranking.stated.is_some())
            })
        };
        assert_eq!(ranking(""), (false, false));
        assert_eq!(ranking(r#""calls":{"has":{},"convertsAmong":["int"]}"#), (false, false));
        assert_eq!(ranking(r#""calls":{"has":{},"conversionRanks":true}"#), (true, false));
        assert_eq!(ranking(r#""calls":{"has":{},"conversionRanks":true,"convertsAmong":["int"]}"#), (true, true));
        assert_eq!(ranking(r#""calls":{"has":{},"conversionRanks":true,"convertsTo":{}}"#), (true, true));
    }

    /// Whether a value of each key may be the type by what the language states with these facts.
    fn values_of(facts: &str, pairs: &[(&str, &str)]) -> Vec<bool> {
        let of = |name, more| class(name, [1, 1], &[], more);
        let added = of("Showable", r#""extension":true"#);
        let file = classes(&[added, of("Text", r#""extends":"Showable""#), of("Rank", r#""extends":"FromNumber""#), of("Club", "")]);
        let loaded = format!(r#""calls":{{"has":{{"overloadTypeKey":true}},{facts}}}"#);
        with_run(Given { hooks: &HOOKS, loaded: &loaded, files: &[("club.go", &file)], ..Given::default() }, |cx| {
            let project = ProjectTypes::of(cx.run).unwrap();
            let types = TypeFacts { stated: cx.run.call_facts(Language::Go), ..TypeFacts::of(cx.run, &project) };
            pairs.iter().map(|(arg, param)| arg_fit(arg, param, &types, Ranking::default()) > NEVER).collect()
        })
    }

    #[test]
    fn a_value_fits_what_the_language_states_of_it() {
        let pairs = [("string", "Showable"), ("int", "Rank"), ("string", "Rank"), ("int", "Club"), ("boolean", "Showable")];
        let stated = r#""valueConformances":{"string":{"type":"Text","literals":["FromText"]},"int":{"type":"Number","literals":["FromNumber"]}}"#;
        assert_eq!(values_of(stated, &pairs), [true, true, false, false, false]);
        assert_eq!(values_of(r#""conversionRanks":false"#, &pairs), [false; 5]);
        // A type that the project only adds to may be anything.
        assert_eq!(values_of(r#""undeclaredTypesUnknown":true"#, &pairs), [true, false, false, false, true]);
    }
}
