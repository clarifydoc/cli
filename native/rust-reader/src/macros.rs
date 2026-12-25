//! What the grammar leaves as tokens: calls in a macro's arguments that are no expressions, and the text a
//! `macro_rules!` arm writes out (`macroCalls` and `expandTemplate` of `antlr.ts`).

use crate::arena::{Arena, F, K};
use crate::lexer::{closing, Tok, T};
use crate::text::{is_ident, unraw, upper};
use reader_core::names::Named;

/// A macro whose body is code to emit (proc-macro `quote`), whatever the path it is named by (`quote::quote!`).
pub fn generates(a: &Arena, n: u32) -> bool {
    let Some(path) = a.field(n, F::Macro) else { return false };
    matches!(a.text(path).rsplit("::").next().unwrap_or("").trim(), "quote" | "quote_spanned" | "parse_quote" | "parse_quote_spanned")
}

/// `name! { … }` where a statement stands: no expression, whatever it is.
pub fn is_statement_macro(a: &Arena, n: u32) -> bool {
    let up = a.parent(n);
    let in_block = up != crate::arena::NONE && (a.kind(up) == K::Block || a.kind(up) == K::ExprStatement);
    in_block && a.token_tree(n).is_some_and(|g| a.text(g).starts_with('{'))
}

/// The index of the `<` the `>` at `from` closes; -1 when none does.
fn opening(tokens: &[Tok], from: isize) -> isize {
    let mut depth = 0;
    let mut j = from;
    while j >= 0 {
        match tokens[j as usize].t {
            T::Gt => depth += 1,
            T::Lt => {
                depth -= 1;
                if depth == 0 {
                    break;
                }
            }
            _ => {}
        }
        j -= 1;
    }
    j
}

/// Calls in a macro's tokens (`format!("{}", user.name())`), by the call patterns' rules; `nearer` reads a call on a plain name.
pub fn token_calls(a: &Arena, tokens: &[Tok], owner: &mut Vec<Named>, nearer: &dyn Fn(&mut Named)) {
    let kind = |i: isize| usize::try_from(i).ok().and_then(|i| tokens.get(i)).map(|t| t.t);
    let text = |i: isize| a.slice(tokens[i as usize].start, tokens[i as usize].end);
    let named = |name: String, leaf: &str, at: isize| {
        let (line, col) = a.lines.at(tokens[at as usize].start);
        Named { name: unraw(&name), leaf: unraw(leaf), line, col, ..Default::default() }
    };
    for i in 1..tokens.len() as isize {
        if kind(i) != Some(T::Open(b'(')) {
            continue;
        }
        // A turbofish before the arguments (`parse::<u32>(`) is skipped.
        let mut j = i - 1;
        if kind(j) == Some(T::Gt) {
            j = opening(tokens, j) - 2;
            if j < 0 || kind(j + 1) != Some(T::PathSep) {
                continue;
            }
        }
        if kind(j) != Some(T::Name) {
            continue;
        }
        let name = text(j);
        let sep = kind(j - 1);
        if sep == Some(T::PathSep) && j >= 2 {
            let mut of = j - 2;
            if kind(of) == Some(T::Gt) {
                // `Vec::<u8>::new(`: the type before the turbofish.
                let k = opening(tokens, of);
                of = if kind(k - 1) == Some(T::PathSep) { k - 2 } else { -1 };
            }
            if of >= 0 {
                if matches!(kind(of), Some(T::Name | T::SelfType)) && upper(text(of)) {
                    let mut path = vec![text(of)];
                    let mut k = of;
                    while k >= 2 && kind(k - 1) == Some(T::PathSep) && is_ident(text(k - 2)) {
                        k -= 2;
                        path.push(text(k));
                    }
                    path.reverse();
                    owner.push(Named { receiver_type: Some(path.join("::")), ..named(format!("{}.{name}", text(of)), name, of) });
                } else {
                    owner.push(named(name.to_string(), name, j));
                }
                continue;
            }
        }
        if sep == Some(T::Dot) && j >= 2 {
            match kind(j - 2) {
                Some(T::Name | T::SelfValue) => {
                    let mut call = named(format!("{}.{name}", text(j - 2)), name, j - 2);
                    if kind(j - 3) != Some(T::Dot) {
                        nearer(&mut call);
                    }
                    owner.push(call);
                }
                Some(T::Question | T::Await | T::Close(b'}') | T::Str | T::Char | T::Int | T::Float) => owner.push(named(name.to_string(), name, j)),
                _ => {}
            }
        } else if sep != Some(T::Not) {
            owner.push(named(name.to_string(), name, j));
        }
    }
}

/// An arm's text with its macro syntax taken out, offsets kept: `$( … ),*` is its body once, a repetition of
/// metavariables alone (`$($t)*`, code the caller splices in) is dropped, and a metavariable is renamed (`$R` → `_R`)
/// or, without `rename`, dropped. `tokens` are those between the brackets, `text` starts at `base`.
pub fn expand_template(text: &str, base: u32, tokens: &[Tok], rename: bool) -> String {
    let mut out = text.as_bytes().to_vec();
    expand_level(&mut out, base, tokens, rename);
    // What a dropped metavariable leaves of a generic list: `Club<  >`.
    let mut i = 0;
    while i < out.len() {
        if out[i] == b'<' {
            let close = i + 1 + out[i + 1..].iter().take_while(|b| b.is_ascii_whitespace()).count();
            if out.get(close) == Some(&b'>') {
                out[i] = b' ';
                out[close] = b' ';
            }
        }
        i += 1;
    }
    String::from_utf8(out).unwrap_or_default()
}

fn expand_level(out: &mut [u8], base: u32, tokens: &[Tok], rename: bool) {
    let clear = |out: &mut [u8], from: u32, to: u32| out[(from - base) as usize..(to - base) as usize].fill(b' ');
    let is_op = |i: usize| tokens.get(i).is_some_and(|t| matches!(t.t, T::Star | T::Plus | T::Question));
    let mut k = 0;
    while k < tokens.len() {
        match tokens[k].t {
            T::Open(_) => {
                let close = closing(tokens, k);
                expand_level(out, base, &tokens[k + 1..close.max(k + 1)], rename);
                k = close + 1;
            }
            T::Dollar => match tokens.get(k + 1).map(|t| t.t) {
                Some(T::Open(b'(')) => {
                    let close = closing(tokens, k + 1);
                    let body = &tokens[k + 2..close.max(k + 2)];
                    let metavariables =
                        body.iter().enumerate().all(|(i, t)| matches!(t.t, T::Dollar | T::Comma | T::Semi) || i > 0 && body[i - 1].t == T::Dollar);
                    let after = close + 1;
                    let separated = after < tokens.len() && !matches!(tokens[after].t, T::Open(_) | T::Close(_)) && !is_op(after) && is_op(after + 1);
                    let op = if separated { Some(after + 1) } else { Some(after).filter(|&o| is_op(o)) };
                    if metavariables {
                        clear(out, tokens[k].start, tokens[close].end);
                    } else {
                        for one in [k, k + 1, close] {
                            clear(out, tokens[one].start, tokens[one].end);
                        }
                        expand_level(out, base, body, rename);
                    }
                    if separated {
                        clear(out, tokens[after].start, tokens[after].end);
                    }
                    if let Some(op) = op {
                        clear(out, tokens[op].start, tokens[op].end);
                    }
                    k = op.map_or(after, |o| o + 1);
                }
                next => {
                    if rename {
                        out[(tokens[k].start - base) as usize] = b'_';
                    } else if next.is_some_and(|t| !matches!(t, T::Open(_))) {
                        clear(out, tokens[k].start, tokens[k + 1].end);
                    } else {
                        clear(out, tokens[k].start, tokens[k].end);
                    }
                    k += 1;
                }
            },
            _ => k += 1,
        }
    }
}
