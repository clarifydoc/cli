//! Rust's tokens, for what the grammar leaves as tokens (a macro's arguments, a `macro_rules!` template) and for a
//! node's text without its spaces. The tokens are those of `grammars/antlr/rust/RustLexer.g4`, shifts split (`>>` is two `>`).

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum T {
    Name,
    /// A keyword with no kind of its own here.
    Keyword,
    Fn,
    Crate,
    DollarCrate,
    SelfValue,
    SelfType,
    Super,
    Await,
    Str,
    ByteLit,
    Char,
    Lifetime,
    Int,
    Float,
    Open(u8),
    Close(u8),
    Lt,
    Gt,
    PathSep,
    Dot,
    Not,
    Question,
    Star,
    Plus,
    Dollar,
    Comma,
    Semi,
    Punct,
}

#[derive(Clone, Copy, Debug)]
pub struct Tok {
    pub t: T,
    pub start: u32,
    pub end: u32,
}

fn word(w: &str) -> T {
    match w {
        "fn" => T::Fn,
        "crate" => T::Crate,
        "self" => T::SelfValue,
        "Self" => T::SelfType,
        "super" => T::Super,
        "await" => T::Await,
        "as" | "break" | "const" | "continue" | "else" | "enum" | "extern" | "false" | "for" | "if" | "impl" | "in" | "let" | "loop" | "match" | "mod"
        | "move" | "mut" | "pub" | "ref" | "return" | "static" | "struct" | "trait" | "true" | "type" | "unsafe" | "use" | "where" | "while" | "async"
        | "dyn" | "abstract" | "become" | "box" | "do" | "final" | "macro" | "override" | "priv" | "typeof" | "unsized" | "virtual" | "yield" | "try" | "_" => {
            T::Keyword
        }
        _ => T::Name,
    }
}

/// Tokens after which `.` is a member access, so `x.0.1` is not the float `0.1`.
fn no_float_after(t: T) -> bool {
    use T::*;
    matches!(t, Char | Str | ByteLit | Int | Super | SelfValue | SelfType | Crate | DollarCrate | Gt | Close(_) | Await | Name)
}

/// The tokens of `text[from..to]`, their offsets moved by `base`.
pub fn lex(text: &str, from: u32, to: u32, base: u32) -> Vec<Tok> {
    let b = &text.as_bytes()[..to as usize];
    let mut out: Vec<Tok> = Vec::new();
    let mut i = from as usize;
    let at = |i: usize| b.get(i).copied().unwrap_or(0);
    let ident_byte = |c: u8| c.is_ascii_alphanumeric() || c == b'_' || c >= 0x80;
    let ident_end = |mut i: usize| {
        while ident_byte(at(i)) {
            i += 1;
        }
        i
    };
    // The end of a quoted literal whose opening quote is at `i`.
    let quoted = |i: usize| {
        let q = at(i);
        let mut k = i + 1;
        while k < b.len() && b[k] != q {
            k += if b[k] == b'\\' { 2 } else { 1 };
        }
        (k + 1).min(b.len())
    };
    // The end of a raw string whose `#`s or quote start at `i`, none when no quote follows them.
    let raw = |i: usize| -> Option<usize> {
        let hashes = b[i..].iter().take_while(|&&c| c == b'#').count();
        if at(i + hashes) != b'"' {
            return None;
        }
        let mut k = i + hashes + 1;
        while k < b.len() {
            if b[k] == b'"' && b[k + 1..].iter().take(hashes).filter(|&&c| c == b'#').count() == hashes {
                return Some(k + 1 + hashes);
            }
            k += 1;
        }
        Some(b.len())
    };
    while i < b.len() {
        let c = b[i];
        let start = i;
        if c.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        if c == b'/' && at(i + 1) == b'/' {
            while i < b.len() && b[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if c == b'/' && at(i + 1) == b'*' {
            let mut depth = 0;
            while i < b.len() {
                if b[i] == b'/' && at(i + 1) == b'*' {
                    depth += 1;
                    i += 2;
                } else if b[i] == b'*' && at(i + 1) == b'/' {
                    depth -= 1;
                    i += 2;
                    if depth == 0 {
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            i = i.min(b.len());
            continue;
        }
        let literal = match (c, at(i + 1), at(i + 2)) {
            (b'"', ..) => Some((T::Str, quoted(i))),
            (b'c', b'"', _) => Some((T::Str, quoted(i + 1))),
            (b'b', b'"', _) => Some((T::ByteLit, quoted(i + 1))),
            (b'b', b'\'', _) => Some((T::ByteLit, quoted(i + 1))),
            (b'r', b'"' | b'#', _) => raw(i + 1).map(|e| (T::Str, e)),
            (b'c', b'r', b'"' | b'#') => raw(i + 2).map(|e| (T::Str, e)),
            (b'b', b'r', b'"' | b'#') => raw(i + 2).map(|e| (T::ByteLit, e)),
            _ => None,
        };
        let t = if let Some((t, end)) = literal {
            i = end;
            t
        } else if c == b'r' && at(i + 1) == b'#' && ident_byte(at(i + 2)) {
            i = ident_end(i + 2);
            T::Name
        } else if c.is_ascii_digit() {
            let after_member = matches!(out.last(), Some(Tok { t: T::Dot, .. })) && out.len() >= 2 && no_float_after(out[out.len() - 2].t);
            let based = c == b'0' && matches!(at(i + 1), b'x' | b'o' | b'b');
            let exponent = |e: usize| !based && matches!(at(e - 1), b'e' | b'E') && matches!(at(e), b'+' | b'-') && at(e + 1).is_ascii_digit();
            i = ident_end(i);
            let mut float = false;
            if after_member {
                T::Int
            } else {
                if exponent(i) {
                    float = true;
                    i = ident_end(i + 1);
                } else if !based && at(i) == b'.' {
                    let next = at(i + 1);
                    let suffixed = text[i + 1..b.len()].starts_with("f32") || text[i + 1..b.len()].starts_with("f64");
                    if next.is_ascii_digit() {
                        float = true;
                        i = ident_end(i + 1);
                        if exponent(i) {
                            i = ident_end(i + 1);
                        }
                    } else if suffixed || !(next == b'.' || next == b'_' || next.is_ascii_alphabetic()) {
                        float = true;
                        i += 1;
                    }
                }
                if float {
                    T::Float
                } else {
                    T::Int
                }
            }
        } else if ident_byte(c) {
            // A character that is no letter (a stray `…`) is a token of its own kind, but names nothing either way.
            i = ident_end(i);
            word(&text[start..i])
        } else if c == b'\'' {
            let ch = text[i + 1..b.len()].chars().next();
            let width = ch.map_or(1, char::len_utf8);
            if ch == Some('\\') {
                i = quoted(i);
                T::Char
            } else if at(i + 1 + width) == b'\'' {
                i += width + 2;
                T::Char
            } else {
                i = ident_end(i + 1).max(i + 1);
                T::Lifetime
            }
        } else if c == b'$' {
            if text[i + 1..b.len()].starts_with("crate") && !ident_byte(at(i + 6)) {
                i += 6;
                T::DollarCrate
            } else {
                i += 1;
                T::Dollar
            }
        } else {
            const LONG: [&[u8]; 27] = [
                b"<<=", b">>=", b"...", b"..=", b"&&", b"||", b"+=", b"-=", b"*=", b"/=", b"%=", b"^=", b"&=", b"|=", b"==", b"!=", b">=", b"<=", b"..", b"::",
                b"->", b"=>", b"~", b"@", b"#", b"^", b"%",
            ];
            let len = LONG.iter().find(|p| b[i..].starts_with(p)).map_or(1, |p| p.len());
            i += len;
            match (c, len) {
                (b'(' | b'[' | b'{', 1) => T::Open(c),
                (b')' | b']' | b'}', 1) => T::Close(c),
                (b'<', 1) => T::Lt,
                (b'>', 1) => T::Gt,
                (b':', 2) => T::PathSep,
                (b'.', 1) => T::Dot,
                (b'!', 1) => T::Not,
                (b'?', 1) => T::Question,
                (b'*', 1) => T::Star,
                (b'+', 1) => T::Plus,
                (b',', 1) => T::Comma,
                (b';', 1) => T::Semi,
                _ => T::Punct,
            }
        };
        i = i.min(b.len());
        out.push(Tok { t, start: start as u32 + base, end: i as u32 + base });
    }
    out
}

/// The index of the token closing the bracket opened at `open`.
pub fn closing(tokens: &[Tok], open: usize) -> usize {
    let mut depth = 0;
    for (k, tok) in tokens.iter().enumerate().skip(open) {
        match tok.t {
            T::Open(_) => depth += 1,
            T::Close(_) => {
                depth -= 1;
                if depth == 0 {
                    return k;
                }
            }
            _ => {}
        }
    }
    tokens.len() - 1
}

/// The tokens of the arena's text between two offsets of the file.
pub fn lex_at(a: &crate::arena::Arena, from: u32, to: u32) -> Vec<Tok> {
    let text = a.slice(from, to);
    lex(text, 0, text.len() as u32, from)
}
