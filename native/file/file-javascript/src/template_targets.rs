//! What a statement of a template writes, by the name that it begins with.
//!
//! No text of a statement is left in the text of the scripts, only these names in a comment: what searches the text for calls and
//! for addresses would read it there too.

use js_regex::{js_regex, mask};
use lookup::LookupSet;

use crate::records::Text;

/// A name that a statement of a template changes, and the members below it.
#[derive(Debug, Clone, PartialEq)]
pub struct TemplateTarget<'t> {
    pub root: Text<'t>,
    /// A step that only the running program knows has no name.
    pub steps: Vec<Option<Text<'t>>>,
    pub mutated: bool,
    pub falsy: bool,
}

/// Methods that change what they are called on.
// port: src/extractors/plugins/javascript/template-targets.ts#MUTATORS@baff4d3d707a
const MUTATORS: [&str; 13] = ["push", "pop", "shift", "unshift", "splice", "sort", "reverse", "fill", "copyWithin", "set", "add", "delete", "clear"];

/// The names that an expression writes, but for those that the template binds around it and the parameters of its own functions.
// port: src/extractors/plugins/javascript/template-targets.ts#templateTargets@596910016c89
pub fn template_targets<'n>(expression: &str, bound: &LookupSet<&str>) -> Vec<TemplateTarget<'n>> {
    let plain = &*js_regex!(r"\?\.", "g").replace(expression, ".");
    let strings = js_regex!(r#"'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|"(?:[^"\\]|\\.)*""#, "g").match_all(plain).map(|string| string.range());
    let blank = &*mask(plain, strings);
    // The parameters of a function hold from its arrow on.
    let arrows = js_regex!(r"\(([^()]*)\)\s*=>|([A-Za-z_$][\w$]*)\s*=>", "g").match_all(blank);
    let shadows: Vec<(usize, Vec<&str>)> = arrows
        .map(|arrow| {
            let names = js_regex!(r"[A-Za-z_$][\w$]*", "g").match_all(arrow.first_of(1..=2).unwrap_or_default());
            (arrow.end(), names.map(|name| name.as_str()).collect())
        })
        .collect();
    let mut targets = Vec::new();
    for found in js_regex!(r"(?<![\w$.])([A-Za-z_$][\w$]*)((?:\s*\.\s*[A-Za-z_$][\w$]*|\[[^\]]*\])*)", "g").match_all(blank) {
        let root = found.get(1).unwrap_or_default();
        if bound.contains(root) || shadows.iter().any(|(from, names)| *from <= found.start() && names.contains(&root)) {
            continue;
        }
        let path = js_regex!(r"\.\s*([A-Za-z_$][\w$]*)|\[[^\]]*\]", "g").match_all(found.get(2).unwrap_or_default());
        let mut steps: Vec<Option<Text>> = path.map(|step| step.get(1).map(|name| name.to_string().into())).collect();
        let behind = &blank[found.end()..];
        let mut target = |steps, mutated, falsy| targets.push(TemplateTarget { root: root.to_string().into(), steps, mutated, falsy });
        if let Some(assign) = js_regex!(r"^\s*(?:[-+*/%&|^]|\*\*|<<|>>>?|&&|\|\||\?\?)?=(?![=>])").exec(behind, 0) {
            let right = model::trim(plain[found.end() + assign.end()..].split(';').next().unwrap_or_default());
            target(steps, false, js_regex!(r#"^(?:false|null|undefined|''|""|``|0)$"#).test(right));
        } else if js_regex!(r"^\s*(?:\+\+|--)").test(behind) || js_regex!(r"(?:^|[;,({=:?!&|])\s*(?:\+\+|--)\s*$").test(&blank[..found.start()]) {
            target(steps, false, false);
        } else if steps.last().is_some_and(|last| last.as_deref().is_some_and(|name| MUTATORS.contains(&name))) && js_regex!(r"^\s*\(").test(behind) {
            steps.pop();
            target(steps, true, false);
        }
    }
    targets
}

/// `f:open m:picked -:filters.league`: `m` for one that a method changes, `f` for one that is switched off, and `[]` for a step
/// without a name.
// port: src/extractors/plugins/javascript/template-targets.ts#encodeTargets@4d6cdfb9035f
pub fn encode_targets(targets: &[TemplateTarget]) -> String {
    let written = targets.iter().map(|target| {
        let sign = if target.mutated {
            "m"
        } else if target.falsy {
            "f"
        } else {
            "-"
        };
        let steps = target.steps.iter().map(|step| step.as_deref().unwrap_or("[]"));
        format!("{sign}:{}", std::iter::once(&*target.root).chain(steps).collect::<Vec<_>>().join("."))
    });
    written.collect::<Vec<_>>().join(" ")
}

// port: src/extractors/plugins/javascript/template-targets.ts#decodeTargets@466a8383da59
pub fn decode_targets<'t>(text: &'t str) -> Vec<TemplateTarget<'t>> {
    let tokens = text.split(model::is_space).filter_map(|token| js_regex!(r"^([mf-]):([A-Za-z_$][\w$]*(?:\.(?:[A-Za-z_$][\w$]*|\[\]))*)$").exec(token, 0));
    tokens
        .filter_map(|token| {
            let mut path = token.get(2)?.split('.');
            let root = path.next()?.into();
            let steps = path.map(|step| (step != "[]").then(|| step.into())).collect();
            Some(TemplateTarget { root, steps, mutated: token.get(1) == Some("m"), falsy: token.get(1) == Some("f") })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn targets(expression: &str) -> String {
        encode_targets(&template_targets(expression, &LookupSet::from_iter(["row"])))
    }

    #[test]
    fn a_statement_writes_names() {
        assert_eq!(targets("page = 2; filters?.league = ''; open = false"), "-:page f:filters.league f:open");
        assert_eq!(targets("count++; --goals; a - --b; x == 1; y => 2"), "-:count -:goals");
        assert_eq!(targets("picked.push(c); rows[0].name = 'a = b'; clubs[i].kits.clear()"), "m:picked -:rows.[].name m:clubs.[].kits");
        assert_eq!(targets("total += 2; found ??= x; é = 1"), "-:total -:found");
    }

    #[test]
    fn a_name_that_the_template_binds_is_none_of_the_component() {
        assert_eq!(targets("row.open = true; (club) => { club.kit = 1; all = club }; club = 2"), "-:all");
        assert_eq!(targets("club = 2; club => club = 3"), "-:club");
    }

    #[test]
    fn what_is_written_is_read_again() {
        let written = "f:open m:picked -:filters.[].league";
        let read = decode_targets(written);
        assert_eq!((read.len(), encode_targets(&read)), (3, written.to_string()));
        assert_eq!(decode_targets(" x:club  -:1 -:kit\n"), [TemplateTarget { root: "kit".into(), steps: Vec::new(), mutated: false, falsy: false }]);
    }
}
