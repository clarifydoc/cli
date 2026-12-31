//! What is read from an expression's text: the patterns of `locals.ts`, `qualified-self.ts` and `regex-base.ts`
//! (`blankStringLiterals`), written out by hand.

use std::borrow::Cow;

pub fn upper(s: &str) -> bool {
    s.as_bytes().first().is_some_and(u8::is_ascii_uppercase)
}

/// `^[a-z_]`
pub fn lower(s: &str) -> bool {
    s.as_bytes().first().is_some_and(|&c| c.is_ascii_lowercase() || c == b'_')
}

fn word_byte(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'_'
}

/// The end of the `[A-Za-z_]\w*` at `i`, or none.
fn ident_end(b: &[u8], i: usize) -> Option<usize> {
    let first = *b.get(i)?;
    if !word_byte(first) || first.is_ascii_digit() {
        return None;
    }
    Some(i + b[i..].iter().take_while(|&&c| word_byte(c)).count())
}

/// `^[A-Za-z_]\w*$`
pub fn is_ident(s: &str) -> bool {
    ident_end(s.as_bytes(), 0) == Some(s.len())
}

/// `^[a-z_]\w*$`
pub fn is_lower_ident(s: &str) -> bool {
    lower(s) && is_ident(s)
}

/// `^[A-Z]\w*$`
pub fn is_type_name(s: &str) -> bool {
    upper(s) && is_ident(s)
}

/// `^[a-z_]\w*(?:\.[a-z_]\w*)*$`
pub fn is_field_path(s: &str) -> bool {
    s.split('.').all(is_lower_ident)
}

/// A static or constant's name: held by the module, not by a local.
pub fn is_static_name(s: &str) -> bool {
    s.len() > 1 && upper(s) && s.bytes().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'_')
}

/// `r#try` → `try`: a raw identifier names what it spells.
pub fn unraw(name: &str) -> String {
    if !name.contains("r#") {
        return name.to_string();
    }
    let mut out = String::with_capacity(name.len());
    let mut rest = name;
    while let Some(i) = rest.find("r#") {
        let before = if i > 0 { rest.as_bytes()[i - 1] } else { out.bytes().last().unwrap_or(b'.') };
        out.push_str(&rest[..i]);
        if !matches!(before, b'.' | b':') {
            out.push_str("r#");
        }
        rest = &rest[i + 2..];
    }
    out.push_str(rest);
    out
}

/// The text inside string literals blanked, the code of an interpolation kept (`blankStringLiterals`).
pub fn blank_strings(text: &str) -> Cow<'_, str> {
    if !text.contains(['"', '\'']) {
        return text.into();
    }
    let b = text.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let (mut from, mut i) = (0, 0);
    while i < b.len() {
        let c = b[i];
        if !(c == b'"' || c == b'\'' && !(i > 0 && (word_byte(b[i - 1]) || b"&<'\"".contains(&b[i - 1])))) {
            i += 1;
            continue;
        }
        let mut k = i + 1;
        while k < b.len() && b[k] != c {
            k += if b[k] == b'\\' { 2 } else { 1 };
        }
        if k >= b.len() {
            break;
        }
        out.extend_from_slice(&b[from..=i]);
        keep_interpolations(&b[i + 1..k], &mut out);
        out.push(c);
        i = k + 1;
        from = i;
    }
    out.extend_from_slice(&b[from..]);
    // Whole characters only are dropped: a literal's inside goes as one, but for its interpolations.
    String::from_utf8_lossy(&out).into_owned().into()
}

fn keep_interpolations(body: &[u8], out: &mut Vec<u8>) {
    let mut i = 0;
    while i < body.len() {
        let next = body.get(i + 1).copied().unwrap_or(0);
        let open = matches!(body[i], b'$' | b'#') && next == b'{' || body[i] == b'\\' && next == b'(';
        if !open {
            // One space for each UTF-16 unit: two for a character of four bytes, which starts with 0xF0 or more.
            match body[i] {
                0x80..=0xBF => {}
                0xF0.. => out.extend_from_slice(b"  "),
                _ => out.push(b' '),
            }
            i += 1;
            continue;
        }
        let close = if next == b'{' { b'}' } else { b')' };
        let mut depth = 0;
        let mut k = i + 1;
        while k < body.len() {
            if body[k] == next {
                depth += 1;
            } else if body[k] == close {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            k += 1;
        }
        out.extend_from_slice(&body[i..(k + 1).min(body.len())]);
        i = k + 1;
    }
}

fn statement_text(rhs: &str) -> &str {
    let text = rhs.trim();
    text.strip_suffix(';').map_or(text, str::trim_end)
}

/// `(?:\?|\.unwrap\(\)|\.expect\([^()]*\))$` taken off, and whether it was there.
fn unwrapped(text: &str) -> (&str, bool) {
    if let Some(rest) = text.strip_suffix('?').or_else(|| text.strip_suffix(".unwrap()")) {
        return (rest.trim(), true);
    }
    if let Some(inner) = text.strip_suffix(')') {
        if let Some(open) = inner.rfind(['(', ')']) {
            if let Some(rest) = inner[..=open].strip_suffix(".expect(") {
                return (rest.trim(), true);
            }
        }
    }
    (text, false)
}

/// `text` follows an opening bracket: true when that bracket closes at its very end, or not at all.
fn closes_at_end_or_never(text: &str, open: u8, close: u8) -> bool {
    let mut depth = 1;
    for (i, c) in text.bytes().enumerate() {
        if c == open {
            depth += 1;
        } else if c == close {
            depth -= 1;
            if depth == 0 {
                return text[i + 1..].trim().is_empty();
            }
        }
    }
    true
}

/// `Arc::new(x)`, `std::boxed::Box::new(x)` → `x`: wrappers whose value is one of x's type as far as member calls go.
fn deref_wrapped(text: &str) -> Option<&str> {
    let rest = ["std::sync::", "std::rc::", "std::boxed::"].iter().find_map(|p| text.strip_prefix(p)).unwrap_or(text);
    ["Arc::new(", "Rc::new(", "Box::new("].iter().find_map(|p| rest.strip_prefix(p))?.strip_suffix(')')
}

fn after_space(text: &str, open: char) -> Option<&str> {
    text.trim_start().strip_prefix(open)
}

/// The type an initializer constructs, or none when it does not plainly construct one (`initializerType`).
pub fn initializer_type(rhs: &str) -> Option<&str> {
    let (mut text, _) = unwrapped(statement_text(rhs));
    if let Some(inner) = deref_wrapped(text) {
        text = inner.trim();
    }
    let b = text.as_bytes();
    // The ends of the names of the path the text starts with.
    let mut path: Vec<(usize, usize)> = Vec::new();
    let mut at = 0;
    while let Some(end) = ident_end(b, at) {
        path.push((at, end));
        if !text[end..].starts_with("::") {
            break;
        }
        at = end + 2;
    }
    let is_type = |k: usize| b[path[k].0].is_ascii_uppercase();
    for k in (0..path.len()).rev().filter(|&k| is_type(k)) {
        let end = path[k].1;
        let made = |rest: &str| -> bool {
            ["::new", "::default"].iter().filter_map(|m| after_space(rest.strip_prefix(m)?, '(')).any(|args| closes_at_end_or_never(args, b'(', b')'))
        };
        let rest = &text[end..];
        let past_generics = rest.strip_prefix("::<").and_then(|r| r.find('>').map(|i| &r[i + 1..]));
        if past_generics.is_some_and(made) || made(rest) {
            return Some(&text[..end]);
        }
    }
    let (last, whole) = (path.len().checked_sub(1)?, path.last()?.1);
    if is_type(last) && after_space(&text[whole..], '{').is_some_and(|body| closes_at_end_or_never(body, b'{', b'}')) {
        return Some(&text[..whole]);
    }
    let modules = |k: usize| path[..k].iter().all(|&(s, _)| lower(&text[s..]));
    if is_type(last) && modules(last) {
        if after_space(&text[whole..], '(').is_some_and(|args| closes_at_end_or_never(args, b'(', b')')) {
            return Some(&text[..whole]);
        }
        if whole == text.len() {
            return Some(text);
        }
    }
    // An enum variant: `Status::Active` is a `Status`.
    if last > 0 && whole == text.len() && is_type(last) && is_type(last - 1) && modules(last - 1) {
        return Some(&text[..path[last - 1].1]);
    }
    None
}

/// An initializer that is a call, spelled with its arguments (`initializerCall`).
pub fn initializer_call(rhs: &str) -> Option<String> {
    let (mut text, _) = unwrapped(statement_text(rhs));
    text = text.strip_suffix(".await").unwrap_or(text).trim();
    let b = text.as_bytes();
    let mut end = ident_end(b, 0)?;
    loop {
        let mut next = end;
        if text[next..].starts_with("::<") {
            next += 3 + text[next + 3..].find('>')? + 1;
        }
        let rest = &text[next..];
        let sep = if rest.starts_with("::") {
            2
        } else if rest.starts_with('.') {
            1
        } else {
            0
        };
        if sep == 0 {
            break;
        }
        match ident_end(b, next + sep) {
            Some(e) => end = e,
            None => break,
        }
    }
    let head = &text[..end];
    let args = after_space(&text[end..], '(')?.strip_suffix(')')?;
    // The bracket the pattern takes last closes the call.
    if !closes_at_end_or_never(&text[text.len() - args.len() - 1..], b'(', b')') {
        return None;
    }
    if upper(head) && !head.contains("::") && !head.contains('.') {
        return None;
    }
    let mut out = format!("{head}(");
    let mut rest = args;
    while let Some(i) = rest.find('"') {
        out.push_str(&rest[..=i]);
        rest = &rest[i + 1..];
        // `"\s*"` is written `""`.
        if let Some(after) = rest.trim_start().strip_prefix('"') {
            out.push('"');
            rest = after;
        }
    }
    out.push_str(rest);
    out.push(')');
    Some(out)
}

/// `Vec<u8>` → `Vec`: generic arguments (any nesting) are no part of the owner's name; nor is a leading `::`.
fn clean(text: &str) -> String {
    let mut depth = 0usize;
    let mut out = String::with_capacity(text.len());
    let mut before = ' ';
    for c in text.chars() {
        match c {
            '<' => depth += 1,
            // The `>` of an arrow (`Box<fn() -> u8>`) closes nothing.
            '>' if before != '-' => depth = depth.saturating_sub(1),
            c if depth == 0 && !c.is_whitespace() => out.push(c),
            _ => {}
        }
        before = c;
    }
    out.strip_prefix("::").map(str::to_string).unwrap_or(out)
}

pub fn is_library_root(name: &str) -> bool {
    matches!(name, "std" | "core" | "alloc")
}

#[derive(Default)]
pub struct QualifiedSelf {
    pub name: String,
    pub receiver_type: Option<String>,
    pub fallback: Option<(String, String)>,
    pub fallback_trait: Option<String>,
    pub keep_noise: bool,
}

/// `<Club as Ranked>::rank(` / `<Club>::rank(` as a call of the trait's or the type's member (`qualifiedSelfCall`).
pub fn qualified_self(self_type: &str, trait_path: Option<&str>, leaf: &str) -> Option<QualifiedSelf> {
    let owner_path = |p: &str| {
        let mut parts = p.split("::").collect::<Vec<_>>();
        parts.pop().is_some_and(is_type_name) && parts.iter().all(|s| is_ident(s))
    };
    let owner_of = |p: &str| p.rsplit(':').next().unwrap_or(p).to_string();
    let self_path = clean(self_type);
    let path = trait_path.map_or_else(|| self_path.clone(), clean);
    if !owner_path(&path) {
        return None;
    }
    let segments: Vec<&str> = path.split("::").collect();
    let library = segments.len() > 2 && is_library_root(segments[0]) && lower(segments[1]);
    let mut call = if library {
        QualifiedSelf { name: format!("{path}::{leaf}"), keep_noise: true, ..Default::default() }
    } else {
        QualifiedSelf { name: format!("{}.{leaf}", owner_of(&path)), receiver_type: Some(path.clone()), ..Default::default() }
    };
    if trait_path.is_some() {
        let generic = self_path.len() <= 2 && upper(&self_path) && self_path.bytes().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit());
        if self_path == "Self" {
            call.fallback_trait = Some(owner_of(&path));
        } else if owner_path(&self_path) && !generic {
            call.fallback = Some((format!("{}.{leaf}", owner_of(&self_path)), self_path));
        }
    }
    Some(call)
}

/// `\bSelf\b` written as `of`.
pub fn with_self(text: &str, of: Option<&str>) -> Option<String> {
    let b = text.as_bytes();
    let mut out = String::new();
    let mut from = 0;
    let mut search = 0;
    while let Some(i) = text[search..].find("Self").map(|i| i + search) {
        search = i + 4;
        if i > 0 && word_byte(b[i - 1]) || b.get(i + 4).is_some_and(|&c| word_byte(c)) {
            continue;
        }
        out.push_str(&text[from..i]);
        out.push_str(of?);
        from = i + 4;
    }
    out.push_str(&text[from..]);
    Some(out)
}
