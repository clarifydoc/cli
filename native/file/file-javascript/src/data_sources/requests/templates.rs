//! Templates put together again from their parts.

use file_tree::Node;
use js_regex::{js_regex, units};

use super::urls::one_line;
use crate::records::Text;
use crate::shared::node_helpers::strip_quotes;
use crate::syntax::{kinds, Steps};

mod parts {
    file_tree::kinds! {
        crate::family();
        kinds: escape_sequence;
        fields: ;
    }
}

/// How many templates are read that stand one within the other.
const MOST_NESTED: u32 = 4;

/// A template as an address: a name in a hole is its value, a template or a text in one stands without the hole.
pub fn filled<'t>(template: Node<'t>, value: &dyn Fn(&'t str) -> Option<Text<'t>>) -> String {
    let mut url = String::new();
    fill(template, value, 0, &mut url);
    url
}

// port: src/extractors/plugins/javascript/data-sources.ts#resolveTemplateUrl@dbe9b1c8eb12
fn fill<'t>(template: Node<'t>, value: &dyn Fn(&'t str) -> Option<Text<'t>>, depth: u32, url: &mut String) {
    let k = kinds();
    for part in template.children().filter(|part| !part.is_word("`")) {
        let hole = Some(part).filter(|part| part.is(k.template_substitution)).and_then(|part| part.named_child(0));
        match hole {
            Some(inner) if inner.is(k.template_string) && depth < MOST_NESTED => fill(inner, value, depth + 1, url),
            Some(inner) if inner.is(k.string) => url.push_str(strip_quotes(inner.text())),
            Some(name) if name.is(k.identifier) => url.push_str(value(name.text()).as_deref().unwrap_or(part.text())),
            _ => url.push_str(part.text()),
        }
    }
}

/// What an escape in a template stands for, in units. Nothing for one that is no plain one.
///
// port: src/extractors/plugins/javascript/data-sources.ts#decodeEscape@1225055efb5f
// port: src/extractors/plugins/javascript/data-sources.ts#SIMPLE_ESCAPES@87d1ff52f139
fn escaped(escape: &str) -> Option<Vec<u16>> {
    let body = escape.get(1..)?;
    let plain = match body {
        "\n" | "\r\n" => "",
        "n" => "\n",
        "r" => "\r",
        "t" => "\t",
        "b" => "\u{8}",
        "f" => "\u{c}",
        "v" => "\u{b}",
        "0" => "\0",
        _ => {
            if let Some(code) = js_regex!(r"^(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|u\{([0-9a-fA-F]{1,6})\})$").exec(body, 0) {
                let code = u32::from_str_radix(code.first_of(1..=3)?, 16).ok()?;
                // Half of a pair is a unit of its own.
                return match char::from_u32(code) {
                    Some(sign) => Some(sign.encode_utf16(&mut [0; 2]).to_vec()),
                    None => Some(vec![u16::try_from(code).ok()?]),
                };
            }
            // A sign of two units is no escape.
            Some(body).filter(|body| units(body) == 1 && js_regex!(r"^[^0-9a-zA-Z\r\n]$").test(*body))?
        }
    };
    Some(plain.encode_utf16().collect())
}

/// Whether a text cannot stand in a template as it is: `/[\n`]|\$\{/`.
fn breaks_template(text: &[u16]) -> bool {
    let unit = |sign: char| sign as u16;
    text.contains(&unit('\n')) || text.contains(&unit('`')) || text.windows(2).any(|pair| pair == [unit('$'), unit('{')])
}

/// A template as it can be written into another call: its escapes read, a template or a text in a hole in place of the hole.
pub fn rebuilt(template: Node) -> Option<Vec<u16>> {
    let mut inner = Vec::new();
    rebuild(template, 0, &mut inner)?;
    let quote = '`' as u16;
    Some(std::iter::once(quote).chain(inner).chain([quote]).collect())
}

// port: src/extractors/plugins/javascript/data-sources.ts#rebuiltTemplate@3e4e813b576f
fn rebuild(template: Node, depth: u32, out: &mut Vec<u16>) -> Option<()> {
    if depth > MOST_NESTED {
        return None;
    }
    let k = kinds();
    // What stands since the last hole is looked at as a whole: `\$` before `{id}` is no hole.
    let mut literal: Vec<u16> = Vec::new();
    let flush = |literal: &mut Vec<u16>, out: &mut Vec<u16>| (!breaks_template(literal)).then(|| out.append(literal));
    for part in template.children().filter(|part| !part.is_word("`")) {
        if !part.is(k.template_substitution) {
            literal.extend(if part.is(parts::kinds().escape_sequence) { escaped(part.text())? } else { part.text().encode_utf16().collect() });
            continue;
        }
        let inner = part.named_child(0);
        if let Some(nested) = inner.filter(|inner| inner.is(k.template_string)) {
            let mut text = Vec::new();
            rebuild(nested, depth + 1, &mut text)?;
            flush(&mut literal, out)?;
            out.append(&mut text);
        } else if let Some(text) = inner.filter(|inner| inner.is(k.string)) {
            let text: Vec<u16> = strip_quotes(text.text()).encode_utf16().collect();
            if breaks_template(&text) {
                return None;
            }
            flush(&mut literal, out)?;
            literal.extend(text);
        } else {
            let mut held = part.text().chars();
            held.nth(1);
            held.next_back();
            let held = held.as_str();
            if held.contains('`') {
                return None;
            }
            flush(&mut literal, out)?;
            out.extend(format!("${{{}}}", one_line(held)).encode_utf16());
        }
    }
    flush(&mut literal, out)
}

/// A call on one line, with values in place of some of the names that it is given.
pub fn with_values_spliced<'t>(call: Node<'t>, values: impl Iterator<Item = (Node<'t>, String)>) -> Text<'t> {
    let text = call.text();
    let (mut spliced, mut from) = (String::new(), 0);
    for (name, value) in values {
        spliced.push_str(&text[from..name.start() - call.start()]);
        spliced.push_str(&value);
        from = name.end() - call.start();
    }
    if from == 0 {
        return one_line(text);
    }
    spliced.push_str(&text[from..]);
    one_line(&spliced).into_owned().into()
}
