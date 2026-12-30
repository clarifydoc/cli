//! The texts that constants of a file hold.

use js_regex::js_regex;
use lookup::LookupMap;

/// The constants with a text, by their names. One that is declared again with another text is left out.
///
// port: src/extractors/plugins/go/routes.ts#stringConstants@0e71d77505c0
#[cfg_attr(not(test), expect(dead_code, reason = "what the path of a route and the address of a request are made of"))]
pub fn constants<'t>(lines: impl Iterator<Item = &'t str>) -> LookupMap<&'t str, &'t str> {
    let mut all = LookupMap::new();
    let mut unclear = Vec::new();
    let mut in_group = false;
    for line in lines {
        if js_regex!(r"^\s*const\s*\(\s*$").test(line) {
            in_group = true;
            continue;
        }
        if in_group && js_regex!(r"^\s*\)").test(line) {
            in_group = false;
            continue;
        }
        let pattern = if in_group {
            // port: src/extractors/plugins/go/routes.ts#CONST_IN_BLOCK_RE@337249e498bd
            js_regex!(r#"^\s*([A-Za-z_]\w*)(?:\s+string)?\s*=\s*"([^"\\]*)"\s*(?:\/\/.*)?$"#)
        } else {
            // port: src/extractors/plugins/go/routes.ts#CONST_SINGLE_RE@f70fa45e40ac
            js_regex!(r#"^\s*const\s+([A-Za-z_]\w*)(?:\s+string)?\s*=\s*"([^"\\]*)"\s*(?:\/\/.*)?$"#)
        };
        let Some(found) = pattern.exec(line, 0) else { continue };
        let (Some(name), Some(held)) = (found.get(1), found.get(2)) else { continue };
        if all.insert(name, held).is_some_and(|before| before != held) {
            unclear.push(name);
        }
    }
    for name in unclear {
        all.remove(name);
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_constant_holds_its_text() {
        let source = "const base = \"/league\" // all\nconst (\n\tclubs string = \"/clubs\"\n\tn = 1\n)\n\tcars = \"/cars\"\nconst cup = \"a\"\nconst cup = \"b\"\nconst bay = \"c\"\nconst bay = \"c\"";
        let all = constants(source.lines());
        assert_eq!(
            ["base", "clubs", "n", "cars", "cup", "bay"].map(|name| all.get(name).copied()),
            [Some("/league"), Some("/clubs"), None, None, None, Some("c")]
        );
    }
}
