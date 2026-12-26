/**
 * Says what a name of a Rust file stands for at one place: which `let`, constant, parameter, pattern or import gives it its
 * value there, in this file or another. Read from the tokens of scripts/lib/rust-source.mjs, inside macros too. What it
 * cannot read gives a name no value, so a check that asks for a text reports it as unread and never takes another one's.
 */
import { ahead, split } from "./rust-source.mjs";

const known = new WeakMap();

/**
 * What a file binds. `names` holds the bindings by name, each `{ from, to, value, path, item, own }`: the name means this
 * in `tokens[from, to)`. `value` is the part after `=` of a constant, a `static` or a plain `let`, and the body of a macro
 * without parameters (named `club!`); null for what a pattern, a parameter or a `let mut` binds. `path` is what an import
 * names. `item` marks what is no local variable, and `own` a constant of an `impl` or a `trait` (it says which), named
 * through its type. `binders` are the tokens that bind a local, `mods` the blocks of the inline modules and `globs` the
 * `use a::*`, each with the part of the file it holds for.
 */
function scopesOf(tokens) {
  const found = known.get(tokens) ?? { names: new Map(), binders: new Set(), mods: [], globs: [] };
  if (known.has(tokens)) return found;
  known.set(tokens, found);
  const bind = (at, name, from, to, value = null, more = {}) => {
    if (!found.names.has(name)) found.names.set(name, []);
    found.names.get(name).push({ from, to, value, item: false, ...more });
    if (!more.item) found.binders.add(at);
  };
  /** Binds what the `use` tree `tokens[from, to)` brings, behind the path `front`. */
  const bring = (from, to, front, start, end) => {
    for (const part of split(tokens, from, to, ",")) {
      const steps = split(tokens, part.from, part.to, "::").filter((step) => step.from < step.to);
      if (steps.length === 0) continue;
      const { from: at } = steps.pop();
      const path = [...front, ...steps.map((step) => tokens[step.from].text)];
      if (tokens[at].text === "{") bring(at + 1, tokens[at].mate, path, start, end);
      else if (tokens[at].text === "*") found.globs.push({ from: start, to: end, path });
      else {
        if (tokens[at].text !== "self" || path.length === 0) path.push(tokens[at].text);
        bind(at, at + 2 < part.to ? tokens[at + 2].text : path.at(-1), start, end, null, { item: true, path });
      }
    }
  };
  /** Binds the names of the pattern `tokens[from, to)`, or of several between commas, each up to its type. */
  const bindAll = (from, to, scope, end) => {
    for (const part of split(tokens, from, to, ",")) {
      const type = ahead(tokens, part.from, /^:$/, part.to);
      // Not the field in `Club { goals: count }`, and no path or call.
      for (let i = part.from; i < type; i++) if (/^[a-z_]\w*$/.test(tokens[i].text) && (i + 1 === type || !/^(?:::|[:({!])$/.test(tokens[i + 1].text))) bind(i, tokens[i].text, scope, end);
    }
  };
  /** The end of the block that follows a condition: not of one inside it, as in `if let Some(x) = match y { … } {`. */
  const blockAfter = (from) => {
    let open = ahead(tokens, from, /^\{$/);
    while (tokens[open]?.text === "{" && /^(?:[{.?]|&&)$/.test(tokens[tokens[open].mate + 1]?.text)) open = ahead(tokens, tokens[open].mate + 1, /^\{$/);
    return tokens[open]?.mate ?? open;
  };
  const opened = [];
  /** Which of `impl` and `trait` opens a block. */
  const types = new Map();
  let closed = -1;
  tokens.forEach((token, i) => {
    if (token.mate > i) opened.push(i);
    if (token.mate < i) opened.pop();
    const [before, next] = [tokens[i - 1]?.text ?? ";", tokens[i + 1]];
    const [start, end] = opened.length > 0 ? [opened.at(-1) + 1, tokens[opened.at(-1)].mate] : [0, tokens.length];
    if (token.text === "let") {
      const equals = ahead(tokens, i + 1, /^[=;]$/);
      if (/^(?:if|while|&&|\|\||\()$/.test(before)) bindAll(i + 1, equals, ahead(tokens, equals + 1, /^(?:\{|&&)$/), blockAfter(equals + 1));
      else {
        const stop = ahead(tokens, equals, /^;$/);
        // Its own value still sees the one before: `let club = format!("^{club}")`.
        if (/^[:=]$/.test(tokens[i + 2]?.text)) bind(i + 1, next.text, stop, end, tokens[equals]?.text === "=" ? { tokens, from: equals + 1, to: stop } : null);
        else bindAll(i + 1, equals, stop, end);
      }
    } else if (token.text === "for") {
      const within = ahead(tokens, i + 1, /^(?:in|[{;])$/);
      if (tokens[within]?.text === "in") bindAll(i + 1, within, ahead(tokens, within + 1, /^\{$/), blockAfter(within + 1));
    } else if (token.text === "|" && i > closed && /^(?:[(,=[{;:&!]|=>|&&|\|\||move|return|async|static|else|in)$/.test(before)) {
      closed = ahead(tokens, i + 1, /^\|$/);
      const block = tokens[closed + 1]?.text === "->" ? tokens[ahead(tokens, closed + 1, /^\{$/)]?.mate : undefined;
      if (tokens[closed]?.text === "|") bindAll(i + 1, closed, closed + 1, block ?? ahead(tokens, closed + 1, /^[,;]$/));
    } else if (token.text === "=>") {
      let from = i;
      // Back to the arm before: a comma, or a block that needs none.
      while (from > start && !/^[,;]$/.test(tokens[from - 1].text) && !(tokens[from - 1].text === "}" && tokens[tokens[from - 1].mate - 1]?.text === "=>")) from = Math.min(from - 1, tokens[from - 1].mate ?? from);
      const guard = ahead(tokens, from, /^(?:if|=>)$/);
      bindAll(from, guard, guard, next?.text === "{" ? next.mate : ahead(tokens, i + 1, /^[,;]$/));
    } else if (token.text === "fn" && next?.kind === "word") {
      let open = i + 2;
      for (let depth = 0; open < tokens.length; open++) {
        depth += { "<": 1, ">": -1, ">>": -2 }[tokens[open].text] ?? 0;
        if (depth <= 0 && tokens[open].text !== ">" && tokens[open].text !== ">>") break;
      }
      const body = ahead(tokens, (tokens[open]?.mate ?? open) + 1, /^[{;]$/);
      if (tokens[open]?.text === "(" && tokens[body]?.text === "{") bindAll(open + 1, tokens[open].mate, body, tokens[body].mate);
    } else if (/^(?:impl|trait)$/.test(token.text) && /^(?:[;{}\]]|pub|unsafe)$/.test(before)) types.set(ahead(tokens, i + 1, /^[{;]$/), token.text);
    else if (token.text === "mod" && tokens[i + 2]?.text === "{") found.mods.push({ from: i + 3, to: tokens[i + 2].mate ?? end, name: next.text });
    // `impl Goals + use<'a>` is no import.
    else if (token.text === "use" && next?.text !== "<") bring(i + 1, ahead(tokens, i + 1, /^;$/), [], start, end);
    else if (/^(?:const|static)$/.test(token.text) && !/^[<,]$/.test(before)) {
      const at = next?.text === "mut" ? i + 2 : i + 1;
      const equals = ahead(tokens, at, /^[=;]$/);
      const value = at === i + 1 && tokens[equals]?.text === "=" ? { tokens, from: equals + 1, to: ahead(tokens, equals, /^;$/) } : null;
      if (tokens[at + 1]?.text === ":") bind(at, tokens[at].text, start, end, value, { item: true, own: types.get(start - 1) });
    } else if (token.text === "macro_rules!" && tokens[i + 3]?.mate === i + 4 && tokens[i + 6]?.mate > i) {
      // `macro_rules! club { () => { "…" } }`
      bind(i + 1, `${next.text}!`, start, end, { tokens, from: i + 7, to: tokens[i + 6].mate }, { item: true });
    }
  });
  return found;
}

/** The innermost of `blocks` around `tokens[at]`. */
const around = (blocks, at) => blocks.filter((b) => b.from <= at && at < b.to).reduce((best, b) => (best && best.from > b.from ? best : b), undefined);

/**
 * The binding that `name` has at `tokens[at]`, or undefined where the file shows none: then a `use a::*` may bring it. `own`
 * asks for `Self::NAME`, which in a trait means what each implementation gives it.
 */
export function boundAt(tokens, at, name, own = false) {
  const { names, mods, globs } = scopesOf(tokens);
  const home = around(mods, at);
  // A module does not see the names around it, but for the macros.
  const inside = (b) => b.from <= at && at < b.to && (b.from >= (home?.from ?? 0) || name.endsWith("!"));
  const seen = (names.get(name) ?? []).filter((b) => inside(b) && (own ? b.own === "impl" : !b.own));
  const nearest = around(seen, at);
  const nearer = own || nearest?.item === false ? [] : globs.filter((g) => inside(g) && g.from > (nearest?.from ?? -1));
  if (nearer.length > 0) return home && nearer.some((g) => g.path.join() === "super") ? boundAt(tokens, home.from - 3, name) : undefined;
  // Two of one block, as under `#[cfg(…)]`: it is not known which.
  return nearest && seen.filter((b) => b.from === nearest.from).length > 1 ? { ...nearest, value: null, path: undefined } : nearest;
}

/** Whether `tokens[at]` is where a local variable gets its name. */
export const isBinder = (tokens, at) => scopesOf(tokens).binders.has(at);

/**
 * The constants, `static`s, macros without parameters and renamed imports of `files` (`{ path, tokens }` each) for
 * `valueAt`: `names` with the bindings of a name, each with its module, and `modules` with what a path can start with.
 */
export function constantsOf(files) {
  const [names, modules] = [new Map(), new Set(["crate", "$crate", "self", "super"])];
  for (const { path, tokens } of files) {
    const places = path.slice(0, -".rs".length).replaceAll("-", "_").split("/").filter((place) => place !== "src");
    const file = places.findLast((place) => !/^(?:lib|main|mod)$/.test(place));
    const scopes = scopesOf(tokens);
    for (const name of [...places, ...scopes.mods.map((m) => m.name)]) modules.add(name);
    for (const [name, bindings] of scopes.names)
      for (const b of bindings) {
        if (!b.item || b.path?.at(-1) === name) continue;
        if (!names.has(name)) names.set(name, []);
        const mod = around(scopes.mods, b.from);
        // One in a function is not reached by a path, one in a macro may be.
        names.get(name).push({ ...b, tokens, module: b.from === (mod?.from ?? 0) ? mod?.name ?? file : undefined });
      }
  }
  return { names, modules };
}

/**
 * The value of what `path` names at `tokens[at]` (`["CLUB"]`, `["Self", "CLUB"]`, `["crate", "clubs", "CLUB"]`):
 * `{ tokens, from, to }`, or null where it has none, or where it is not known which of several is meant.
 */
export function valueAt(tokens, at, path, constants, depth = 0) {
  if (depth > 8) return null;
  const valueOf = (b, own) => (b.path ? valueAt(own, b.from, b.path, constants, depth + 1) : b.value);
  const [first, name, of] = [path[0], path.at(-1), path.at(-2)];
  const home = around(scopesOf(tokens).mods, at);
  const place = path.length === 1 || first === "Self" ? at : path.length === 2 && home ? { self: home.from, super: home.from - 3 }[first] : undefined;
  const bound = place === undefined ? undefined : boundAt(tokens, place, name, first === "Self");
  if (bound) return valueOf(bound, tokens);
  const brought = path.length > 1 ? boundAt(tokens, at, first)?.path : undefined;
  if (brought && brought[0] !== first) return valueAt(tokens, at, [...brought, ...path.slice(1)], constants, depth + 1);
  const ofType = /^[A-Z]/.test(of ?? "");
  const all = (constants.names.get(name) ?? []).filter((b) => Boolean(b.own) === ofType);
  // A path into a crate from outside.
  if (of !== undefined && !ofType && !constants.modules.has(first)) return null;
  const there = all.filter((b) => b.module === of);
  const meant = there.length > 0 ? there : all;
  return meant.length === 1 ? valueOf(meant[0], meant[0].tokens) : null;
}
