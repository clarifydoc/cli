//! The result as the JSON `src/extractors/plugins/shared/native-reader.ts` parses.

use crate::names::{Named, Nearer};
use crate::records::{Cell, Fact, Span};
use std::fmt::Write;

/// A file's reading: `f` functions, `t` the calls outside them, `m` the module's value flow. `e` counts syntax errors.
pub fn structure(functions: &[Span], top: &[Named], module: &[Fact], capacity: usize) -> String {
    let mut out = String::with_capacity(capacity);
    out.push_str("{\"e\":0,\"f\":[");
    for (i, f) in functions.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"n\":");
        json_str(&mut out, &f.name);
        let _ = write!(out, ",\"l\":{},\"el\":{},\"c\":", f.line, f.end_line);
        named_list(&mut out, &f.found);
        out.push_str(",\"p\":");
        named_list(&mut out, &f.passed);
        out.push_str(",\"v\":");
        facts_json(&mut out, &f.flow);
        out.push('}');
    }
    out.push_str("],\"t\":");
    named_list(&mut out, top);
    out.push_str(",\"m\":");
    facts_json(&mut out, module);
    out.push('}');
    out
}

fn json_str(out: &mut String, s: &str) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

fn named_list(out: &mut String, list: &[Named]) {
    out.push('[');
    for (i, n) in list.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str("{\"name\":");
        json_str(out, &n.name);
        out.push_str(",\"leafName\":");
        json_str(out, &n.leaf);
        let _ = write!(out, ",\"line\":{},\"column\":{}", n.line, n.col);
        text_field(out, "receiverType", &n.receiver_type);
        flag(out, "keepNoise", n.keep_noise);
        text_field(out, "fallbackTrait", &n.fallback_trait);
        text_field(out, "fallbackName", &n.fallback);
        text_field(out, "fallbackReceiverType", &n.fallback_receiver_type);
        flag(out, "receiverCut", n.cut);
        if let Some(nearer) = &n.nearer {
            out.push_str(",\"nearer\":");
            nearer_json(out, nearer);
        }
        out.push('}');
    }
    out.push(']');
}

fn text_field(out: &mut String, key: &str, value: &Option<String>) {
    if let Some(v) = value {
        let _ = write!(out, ",\"{key}\":");
        json_str(out, v);
    }
}

fn flag(out: &mut String, key: &str, on: bool) {
    if on {
        let _ = write!(out, ",\"{key}\":true");
    }
}

fn nearer_json(out: &mut String, n: &Nearer) {
    let mut fields = String::new();
    text_field(&mut fields, "type", &n.type_name);
    text_field(&mut fields, "from", &n.from);
    if let Some((line, arg, param)) = n.handed {
        let _ = write!(fields, ",\"handed\":{{\"line\":{line},\"arg\":{arg},\"param\":{param}}}");
    }
    flag(&mut fields, "element", n.element);
    if n.dereferenced {
        fields.push_str(",\"iterator\":\"dereferenced\"");
    }
    flag(&mut fields, "awaited", n.awaited);
    flag(&mut fields, "member", n.member);
    out.push('{');
    out.push_str(fields.strip_prefix(',').unwrap_or(""));
    out.push('}');
}

fn cell_json(out: &mut String, c: &Cell) {
    out.push_str("{\"name\":");
    json_str(out, &c.name);
    if let Some(m) = &c.member {
        out.push_str(",\"member\":");
        json_str(out, m);
    }
    if c.package {
        out.push_str(",\"package\":true");
    }
    if c.module {
        out.push_str(",\"module\":true");
    }
    out.push('}');
}

fn facts_json(out: &mut String, facts: &[Fact]) {
    out.push('[');
    for (i, f) in facts.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        match f {
            Fact::Copy(from, to, line) => {
                out.push_str("{\"kind\":\"copy\",\"from\":");
                cell_json(out, from);
                out.push_str(",\"to\":");
                cell_json(out, to);
                let _ = write!(out, ",\"line\":{line}}}");
            }
            Fact::Seed(to, func, line) => {
                out.push_str("{\"kind\":\"seed\",\"to\":");
                cell_json(out, to);
                out.push_str(",\"fn\":");
                json_str(out, func);
                let _ = write!(out, ",\"line\":{line}}}");
            }
            Fact::Result(call, line, to) => {
                out.push_str("{\"kind\":\"result\",\"call\":");
                json_str(out, call);
                let _ = write!(out, ",\"line\":{line},\"to\":");
                cell_json(out, to);
                out.push('}');
            }
            Fact::Return(from, line) => {
                out.push_str("{\"kind\":\"return\",\"from\":");
                cell_json(out, from);
                let _ = write!(out, ",\"line\":{line}}}");
            }
            Fact::Arg(call, line, index, from) => {
                out.push_str("{\"kind\":\"arg\",\"call\":");
                json_str(out, call);
                let _ = write!(out, ",\"line\":{line},\"index\":{index},\"from\":");
                cell_json(out, from);
                out.push('}');
            }
            Fact::Invoke(cell, call, line) => {
                out.push_str("{\"kind\":\"invoke\",\"cell\":");
                cell_json(out, cell);
                out.push_str(",\"call\":");
                json_str(out, call);
                let _ = write!(out, ",\"line\":{line}}}");
            }
        }
    }
    out.push(']');
}
