/**
 * The lines of the TypeScript that the Rust sources state where a branch is not ported (a stop), and whether they still
 * hold: what `scripts/ported-functions.mjs` says about them and writes.
 *
 *   outside!(1204)    never!(car.bay > 9, 1204)    outside!("garage", 88)    never!(test, "types/car", 12)
 *
 * The text names a file of `src/core/` or else of `src/`; without one it is the call linker. A number alone says nothing
 * once the TypeScript has moved, so `stops.txt` in the folder of the Rust sources holds, for the number as it is written,
 * the function around the line, that function's hash and which of its tokens is the first of the line. While the hash
 * holds, the token gives the line, also where a comment came into the function or its layout changed.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { posixFrom } from "./files.mjs";
import { isTestFile, rustFiles, rustTokens, split } from "./rust-source.mjs";

/** The file of a stop that names none, as the macros have it. */
const DEFAULT_PLACE = "symbol-linker";
const HEADER = "# Where the stops of the Rust sources stand in the TypeScript. Written by `node scripts/ported-functions.mjs --fix-lines`.\n";
const ROW = /^(\S+) (\S+) (\d+) (\S+)@([0-9a-f]+)\+(\d+)(?: x(\d+))?$/;
const NUMBER = /^\d[\d_]*$/;
/** A number that stands alone, in a test or a comment, is taken for a line from four digits on. */
const LONE = /(?<![\w.])\d{4,}(?![\w.]*\w)/g;

/**
 * What a Rust text states: `stops`, each `{ place, line, at, start, end }` (`at` its own line, `start` and `end` around the
 * number); `odd`, the stops whose line cannot be read; and `echoes`, the numbers of tests and comments that may repeat one.
 */
async function statedIn(path, text) {
  const tokens = await rustTokens(text);
  const [stops, odd, echoes] = [[], [], []];
  const taken = new Set();
  const stated = (place, token) => ({ place, line: Number(token.text.replaceAll("_", "")), at: token.line, start: token.start, end: token.end });
  tokens.forEach((token, i) => {
    const open = tokens[i + 2];
    if (!/^(?:outside|never)$/.test(token.text) || tokens[i + 1]?.text !== "!" || !open?.mate) return;
    const parts = split(tokens, i + 3, open.mate, ",");
    const only = (part) => (part && part.to - part.from === 1 ? tokens[part.from] : undefined);
    const [file, line] = [only(parts.at(-2)), only(parts.at(-1))];
    // One macro hands its line to the other.
    if (line?.text.startsWith("$")) return;
    if (!NUMBER.test(line?.text)) odd.push({ at: token.line, text: text.slice(token.start, tokens[open.mate].end).replace(/\s+/g, " ") });
    else {
      stops.push(stated(file?.kind === "string" ? file.value : DEFAULT_PLACE, line));
      taken.add(line.start);
    }
  });
  const builds = tokens.some((t, i) => t.text === "Stop" && tokens[i + 1]?.text === "::" && tokens[i + 2]?.text === "Outside");
  if (stops.length === 0 && !builds) return { stops, odd, echoes };
  const own = new Set(stops.filter((s) => s.place === DEFAULT_PLACE).map((s) => s.line));
  let end = 0;
  tokens.forEach((token, i) => {
    // Comments are what stands between the tokens. One speaks of the stops of its own file.
    for (const m of text.slice(end, token.start).matchAll(LONE)) {
      const start = end + m.index;
      if (own.has(Number(m[0]))) echoes.push({ place: DEFAULT_PLACE, line: Number(m[0]), at: text.slice(0, start).split("\n").length, start, end: start + m[0].length });
    }
    end = token.end;
    if (token.kind !== "number" || taken.has(token.start) || !NUMBER.test(token.text)) return;
    const file = tokens[i - 1]?.text === "," && tokens[i - 2].kind === "string" ? tokens[i - 2].value : undefined;
    if (!token.inTest && !isTestFile(path)) {
      if (file !== undefined && tokens[i - 5]?.text === "Outside") odd.push({ at: token.line, text: `Stop::Outside(("${file}", ${token.text})), without outside! or never!` });
    } else echoes.push({ ...stated(file ?? DEFAULT_PLACE, token), named: file !== undefined });
  });
  return { stops, odd, echoes };
}

/** The rows of `stops.txt` by the Rust file, the place and the number they are about. */
function rowsOf(path) {
  const rows = new Map();
  const odd = [];
  for (const text of existsSync(path) ? readFileSync(path, "utf8").split("\n") : []) {
    if (text === "" || text.startsWith("#")) continue;
    const m = ROW.exec(text);
    if (!m) {
      odd.push(text);
      continue;
    }
    const key = `${m[1]} ${m[2]} ${m[3]}`;
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key).push({ row: text.replace(/ x\d+$/, ""), name: m[4], hash: m[5], token: Number(m[6]), count: Number(m[7] ?? 1) });
  }
  return { rows, odd };
}

/** Where a line stands: `{ name, hash, token }`, or why it stands nowhere. */
function anchorOf(functions, line) {
  for (const f of functions.values()) {
    const token = f.tokens.indexOf(line);
    if (token >= 0) return { name: f.name, hash: f.hash, token };
  }
  const around = [...functions.values()].find((f) => f.line <= line && line <= f.end.line);
  return { why: around ? `no code begins on this line of ${around.name}` : "outside every function" };
}

/**
 * Holds every stop against the TypeScript. `functionsAt(path)` gives the outer functions of a file by name, or null where
 * there is no such file; `stale` has the `<file>#<function>` whose Rust partner is behind; `take` those whose stops were
 * read again, so that their numbers count as they stand.
 *
 * `moved` have another line now (`now`), `changed` stand in a function that is another one than when they were recorded,
 * `unclear` have more than one answer, `unknown` stand in no function, and `added` are not recorded yet. `echoes` counts
 * the moved numbers of tests and comments. `writes` are the new texts of the files, by path.
 */
export async function stopLines({ root, rust, functionsAt, stale = new Set(), take = new Set() }) {
  const folder = join(root, rust);
  const tablePath = join(folder, "stops.txt");
  const { rows, odd: oddRows } = rowsOf(tablePath);
  const result = { count: 0, moved: [], changed: [], unclear: [], unknown: [], added: [], echoes: 0, writes: new Map() };
  for (const text of oddRows) result.unknown.push({ rust: posixFrom(root, tablePath), why: `cannot read the row ${text}` });

  const files = [];
  for (const path of rustFiles(folder)) {
    const text = readFileSync(path, "utf8");
    if (/\b(?:outside|never)\s*!|\bOutside\b/.test(text)) files.push({ path, name: posixFrom(folder, path), shown: posixFrom(root, path), text, ...(await statedIn(posixFrom(folder, path), text)), edits: [] });
  }

  /** The rows to have, with how many stops each is about. */
  const table = new Map();
  /** What became of the numbers, for those that repeat them: by place and number, the lines they have now (null: not known). */
  const answers = new Map();
  for (const file of files) {
    for (const { at, text } of file.odd) result.unknown.push({ rust: `${file.shown}:${at}`, why: `cannot read the line of ${text}` });
    for (const [key, same] of Map.groupBy(file.stops, (s) => `${file.name} ${s.place} ${s.line}`)) {
      const [{ place, line }] = same;
      result.count += same.length;
      const path = [`src/core/${place}.ts`, `src/${place}.ts`].find((p) => existsSync(join(root, p)));
      const functions = path && (await functionsAt(path));
      const recorded = rows.get(key) ?? [];
      const say = (list, more) => {
        for (const s of same) result[list].push({ rust: `${file.shown}:${s.at}`, file: path ?? place, line, ...more });
      };
      const answer = settle({ path, line, functions, recorded, count: same.length, stale, take });
      if (answer.list) say(answer.list, answer.more);
      const now = answer.anchor ? answer.now : null;
      if (answer.anchor) {
        const { name, hash, token } = answer.anchor;
        // Two numbers of one file can come to stand on one line, when the layout changes.
        const row = `${file.name} ${place} ${now} ${name}@${hash}+${token}`;
        table.set(row, (table.get(row) ?? 0) + same.length);
      } else for (const r of recorded) table.set(r.row, r.count);
      if (now !== null && now !== line) for (const s of same) file.edits.push({ ...s, now });
      const given = `${place} ${line}`;
      if (!answers.has(given)) answers.set(given, new Set());
      answers.get(given).add(now);
    }
  }
  const places = new Set(files.flatMap((file) => file.stops.map((s) => s.place)));
  for (const file of files) {
    for (const echo of file.echoes) {
      // The text before a number need not be a file: `of("bay", 1204)`.
      const named = places.has(echo.place) && echo.named;
      if (!named && echo.line < 1000) continue;
      const given = [...(answers.get(`${named ? echo.place : DEFAULT_PLACE} ${echo.line}`) ?? [])];
      if (!given.some((now) => now !== null && now !== echo.line)) continue;
      if (given.length > 1) result.unclear.push({ rust: `${file.shown}:${echo.at}`, file: echo.place, line: echo.line, why: "repeats the line of stops that went different ways" });
      else {
        file.edits.push({ ...echo, now: given[0] });
        result.echoes++;
      }
    }
    if (file.edits.length === 0) continue;
    let text = file.text;
    for (const { start, end, now } of file.edits.sort((a, b) => b.start - a.start)) text = text.slice(0, start) + now + text.slice(end);
    result.writes.set(file.path, text);
  }
  const sorted = [...table].map(([row, count]) => (count > 1 ? `${row} x${count}` : row)).sort((a, b) => {
    const [x, y] = [a.split(" "), b.split(" ")];
    return x[0] !== y[0] ? (x[0] < y[0] ? -1 : 1) : x[1] !== y[1] ? (x[1] < y[1] ? -1 : 1) : x[2] - y[2] || (a < b ? -1 : 1);
  });
  const text = HEADER + sorted.map((row) => `${row}\n`).join("");
  if ((existsSync(tablePath) ? readFileSync(tablePath, "utf8") : HEADER) !== text) result.writes.set(tablePath, text);
  return result;
}

/** What holds for the stops of one number in one file: `{ anchor, now }` where that is known, and the `list` to name them in. */
function settle({ path, line, functions, recorded, count, stale, take }) {
  if (!functions) return { list: "unknown", more: { why: "there is no such file" } };
  const here = anchorOf(functions, line);
  const taken = [here.name, ...recorded.map((r) => r.name)].find((name) => take.has(`${path}#${name}`));
  if (taken !== undefined) {
    const other = recorded.find((r) => !take.has(`${path}#${r.name}`));
    if (other) return { list: "unclear", more: { name: other.name, why: `stops.txt has it for ${other.name}: write the line of today where it means that, and delete the row` } };
    if (here.name === taken) return { anchor: here, now: line };
    return { list: "unknown", more: { name: taken, why: here.why ?? `stands in ${here.name}` } };
  }
  if (recorded.length === 0) {
    if (here.why) return { list: "unknown", more: { why: here.why } };
    // Nobody says whether the number is from before the change or from after it.
    if (stale.has(`${path}#${here.name}`)) return { list: "changed", more: { name: here.name } };
    return { list: "added", more: { name: here.name }, anchor: here, now: line };
  }
  const changed = recorded.find((r) => functions.get(r.name)?.hash !== r.hash);
  if (changed) return { list: "changed", more: { name: changed.name } };
  const lines = [...new Set(recorded.map((r) => functions.get(r.name).tokens[r.token]))];
  if (lines.length > 1) return { list: "unclear", more: { name: recorded[0].name, why: `delete the wrong row of stops.txt: ${recorded.map((r) => `${r.name}@${r.hash}+${r.token} is now ${functions.get(r.name).tokens[r.token]}`).join(", ")}` } };
  const [now] = lines;
  const [{ name, hash, token, count: before }] = recorded;
  if (now === line) return { anchor: { name, hash, token }, now };
  if (count > before) return { list: "unclear", more: { name, why: `one was added after ${name} moved, where line ${line} is now ${now}: write the lines of today and run with --take-lines` } };
  return { list: "moved", more: { name, now }, anchor: { name, hash, token }, now };
}

/** Writes what `stopLines` found. */
export function writeStops({ writes }) {
  for (const [path, text] of writes) writeFileSync(path, text);
}
