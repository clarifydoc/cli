//! The columns that a condition compares, and the fields that a literal fills.

use std::borrow::Cow;

use js_regex::js_regex;
use model::trim;

use crate::scope::{close_at, is_name, split_args, string_literal, Scope};

/// A column or a field, and the value that stands at it.
#[derive(Debug, Clone, PartialEq)]
pub struct Pair<'t> {
    pub field: Cow<'t, str>,
    pub value: &'t str,
    /// The type whose field it is, where a literal of a type is a condition.
    pub owner: Option<&'t str>,
}

fn without_quotes<'t>(column: &'t str, is_quote: impl Fn(char) -> bool + Copy) -> Cow<'t, str> {
    if column.contains(is_quote) {
        column.replace(is_quote, "").into()
    } else {
        column.into()
    }
}

/// The entries of a literal: `"id": x` of a map, `ID: x` of a struct.
///
// port: src/extractors/plugins/go/arg-origins.ts#pairsOf@bc1b673089c5
pub fn pairs_of<'t>(body: &'t str, has_quoted_keys: bool, owner: Option<&'t str>) -> Vec<Pair<'t>> {
    let of_entry = |entry: &'t str| {
        let found = if has_quoted_keys {
            js_regex!(r#"^"([\w.`"]+)"\s*:\s*([\s\S]+)$"#).exec(entry, 0)?
        } else {
            js_regex!(r"^([A-Z]\w*)\s*:\s*([\s\S]+)$").exec(entry, 0)?
        };
        Some(Pair { field: without_quotes(found.get(1)?, |c| c == '`' || c == '"'), value: trim(found.get(2)?), owner })
    };
    split_args(body).into_iter().filter_map(of_entry).collect()
}

/// The columns that stand before the placeholders of a condition: `repo_id = ? AND name LIKE ?`.
///
// port: src/extractors/plugins/go/arg-origins.ts#CONDITION@cc7a1510d7a1
pub fn compared(condition: &str) -> Vec<Cow<'_, str>> {
    let all = js_regex!(r#"([`"]?[A-Za-z_][\w`".]*)\s*(?:=|==|<>|!=|>=|<=|>|<|\bLIKE\b|\bILIKE\b|\bIN\b)\s*\(?\s*\?"#, "gi").match_all(condition);
    all.filter_map(|found| found.get(1)).map(|column| without_quotes(column, |c| c == '`' || c == '"')).collect()
}

/// The columns that a condition of xorm's builder compares, each with its value. A name stands for what it is given before a
/// line. None where the value is no condition.
///
// port: src/extractors/plugins/go/arg-origins.ts#conditionPairs@714bc2aad1f9
pub fn condition<'t>(value: &'t str, scope: &Scope<'_, 't>, row: usize) -> Option<Vec<Pair<'t>>> {
    condition_within(value, scope, row, 0)
}

fn condition_within<'t>(value: &'t str, scope: &Scope<'_, 't>, row: usize, depth: usize) -> Option<Vec<Pair<'t>>> {
    let value = trim(value);
    let value = value.strip_suffix("...").unwrap_or(value);
    if depth > 4 || value.is_empty() {
        return None;
    }
    if is_name(value) {
        // What a parameter holds is known to the caller.
        if !scope.has_conditions || Some(value) == scope.receiver || scope.param(value).is_some() {
            return None;
        }
        let found: Vec<_> = scope.values_before(value, row).into_iter().map(|value| condition_within(value, scope, row, depth + 1)).collect();
        return found.iter().any(Option::is_some).then(|| found.into_iter().flatten().flatten().collect());
    }
    if !value.starts_with("builder.") && !value.starts_with("append") && !value.starts_with("[]builder.") {
        return None;
    }
    let within = |open: usize| (close_at(value, open) == Some(value.len() - 1)).then(|| &value[open + 1..value.len() - 1]);
    if js_regex!(r"^builder\.(?:Eq|Neq|Lt|Lte|Gt|Gte)\s*\{").test(value) {
        return Some(pairs_of(within(value.find('{')?)?, true, None));
    }
    if js_regex!(r"^\[\]builder\.Cond\s*\{").test(value) {
        let all = split_args(within(value.find('{')?)?).into_iter().filter_map(|value| condition_within(value, scope, row, depth + 1));
        return Some(all.flatten().collect());
    }
    if let Some(like) = js_regex!(r#"^builder\.Like\s*\{\s*"([\w.`]+)"\s*,\s*([\s\S]+?)\s*\}$"#).exec(value, 0) {
        return Some(vec![Pair { field: without_quotes(like.get(1)?, |c| c == '`'), value: like.get(2)?, owner: None }]);
    }
    let call = js_regex!(r"^(builder\.(?:In|NotIn|Expr|And|Or)|append)\s*\(").exec(value, 0)?;
    let arguments = split_args(within(call.end() - 1)?);
    match call.get(1)? {
        "builder.In" | "builder.NotIn" => {
            let column = string_literal(arguments.first()?)?;
            let value = arguments.get(1).filter(|value| !value.is_empty())?;
            Some(vec![Pair { field: without_quotes(column, |c| c == '`'), value, owner: None }])
        }
        "builder.Expr" => {
            let columns = compared(string_literal(arguments.first()?)?).into_iter().zip(&arguments[1..]);
            Some(columns.filter(|(_, value)| !value.is_empty()).map(|(field, value)| Pair { field, value, owner: None }).collect())
        }
        by => {
            // What a list held before it got more is read where that was given to it.
            let is_append = by == "append";
            let parts = arguments.into_iter().skip(usize::from(is_append));
            let found: Vec<_> = parts.map(|value| condition_within(value, scope, row, depth + 1)).collect();
            (!is_append || found.iter().any(Option::is_some)).then(|| found.into_iter().flatten().flatten().collect())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::functions::functions;
    use crate::testkit::with_text;

    #[test]
    fn a_condition_compares_columns() {
        let source = "func Kick(cond builder.Cond) {\n\tall := []builder.Cond{builder.Eq{\"`a`.id\": x, \"b\": f(y, z)}}\n\tall = append(all, builder.In(\"c\", ids))\n\tuse(all)\n}";
        with_text(source, |text| {
            let all = functions(text);
            let scope = Scope::new(text, &all[0]);
            let read =
                |value| condition(value, &scope, 3).map(|pairs| pairs.iter().map(|pair| [&pair.field, "=", pair.value].concat()).collect::<Vec<_>>().join(" "));
            for (value, told) in [
                ("builder.And(all...)", Some("a.id=x b=f(y, z) c=ids")),
                ("builder.Expr(\"id = ? AND name LIKE ? AND c > 1\", x, y)", Some("id=x name=y")),
                ("builder.Like{\"name\", q}", Some("name=q")),
                ("builder.Or(x, builder.Neq{\"a\": 1})", Some("a=1")),
                ("append(all, x)", None),
                ("cond", None),
                ("builder.Eq{\"a\": 1}.And(b)", None),
                ("builder.And(x)", Some("")),
            ] {
                assert_eq!(read(value).as_deref(), told, "{value}");
            }
        });
    }
}
