// The cases of the regex module. Each is run by JavaScript's own engine, and what that gives is what the module must
// give: `node native/js-regex/tests/cases.mjs` writes cases.json, which tests/cases.rs reads. A case where the module
// answers otherwise on purpose carries its own answer in `module`.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("cases.json", import.meta.url));

const exec = (re, text, from = 0) => ({ op: "exec", re, text, from });
const test = (re, text) => ({ op: "test", re, text });
const all = (re, text) => ({ op: "matchAll", re, text });
const replace = (re, text, replacement) => ({ op: "replace", re, text, with: replacement });
const call = (re, text) => ({ op: "replaceWith", re, text });
const split = (re, text, limit) => ({ op: "split", re, text, ...(limit === undefined ? {} : { limit }) });
const mask = (text) => ({ op: "mask", re: /[^\n]/g, text });

const SQUAD = "goalkeeper: Ayla\nstriker: Deniz\r\nstriker: Can\n";
const NESTED = "Club(Match(Referee('x'), 2), \"y\")";
// Every character JavaScript counts as white space, and some that look like it.
const SPACES = "\t\n\v\f\r \u00a0\u1680\u2000\u2005\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
const NEARLY = "\u0085\u180e\u200b\u200c\u2060";

const cases = [
  // exec: the first match, its place and its groups
  exec(/striker: (\w+)/, SQUAD),
  exec(/striker: (\w+)/g, SQUAD, 18),
  exec(/striker: (\w+)/g, SQUAD, 40),
  exec(/striker/g, SQUAD, 1000),
  exec(/^striker: (\w+)$/m, SQUAD),
  exec(/^striker: (\w+)$/gm, SQUAD, 20),
  exec(/^goalkeeper/g, SQUAD, 1),
  exec(/(?<role>goal(?:keeper)?|striker)(?:: (?<name>\w+))?/, "a striker"),
  exec(/(home)|(away)/, "the away club"),
  exec(/(?:(home)|(away))+/, "homeaway"),
  exec(/((?:car|bus),?)+/, "car,bus,car"),
  exec(/(['"`])(?:\\.|(?!\1).)*\1/, "goal('it\\'s \"in\"') "),
  exec(/(['"`])(?:\\.|(?!\1).)*\1/, "goal('it) "),
  exec(/(?<![\w.])Match\s*\(/, "a.Match( rematch( xMatch( Match ("),
  exec(/(?<=new\s+)[A-Z]\w*/, "return new   Garage()"),
  exec(/\bnew\b(?!\s+Car\b)\s+(\w+)/, "new Car, new Garage"),
  exec(/^\s*(?:public\s+)?(?:static\s+)?(\w+)\s+(\w+)\s*\(/m, "\n  public static Club transfer (Player p)"),
  exec(/<(\w+)(?:\s[^>]*)?>[\s\S]*?<\/\1>/, "<Bay><Car id='1'>x</Car></Bay>"),
  exec(/\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/, NESTED),
  exec(/a{2}b{1,3}?c{0}d{2,}/, "aabbbddd aabdd"),
  exec(/(a+)+b/, "aaaaaaaaaaaaac aab"),
  exec(/x*/g, "bus", 3),
  exec(/$/g, "bus"),
  exec(/^$/m, "a\n\nb"),
  exec(/[]/, "bay"),
  exec(/[^]/, "\n"),
  exec(/a.c/s, "a\nc"),
  exec(/a.c/, "a\nc a\rc a\u2028c abc"),
  exec(/\x41\u0042[\x43-\x45]\.\/\-\[/, "ABD./-["),
  exec(/[\]\\^-]+/, "a]\\^-b"),
  exec(/[a-c-e]+/, "xb-e"),
  exec(/[\w-]+/, "  left-back"),
  // a class with every character of ASCII and some of the others
  exec(/[^\x00-\xff]/, "gol ş"),
  all(/[\x00-\xff]+/g, "gol ş é"),
  exec(/^[\x00-\x7fé]*$/, "é golş"),
  all(/[^\0-\x7fé]/g, "éş"),
  all(/[\t-\r \S]/g, "\u2028\u00a0a \n"),
  all(/[^\t-\r \S]/g, "\u2028\u00a0a \n"),
  all(/[\d\D]|[^\w\W]/g, "1é "),
  all(/[\x80-\uffff]/g, "aéş\uffff"),
  exec(/{home}|a{,2}|\{(\d)\}/, "a{,2}"),
  exec(/\0/, "a\0"),

  // a count counts UTF-16 units
  test(/'[^']{4,}'/, "'🏆🏆'"),
  test(/'[^']{4,}'/, "'🏆a'"),
  exec(/'([^']{4,})'/, "'🏆' 'é🏆c'"),
  exec(/=\s*(\S{3})@/, "é = a🏆@"),
  exec(/([^\s@]{3,})@/i, "Bay:🏆Ş@"),
  exec(/"(.{0,4})"/, '"🏆🏆🏆" "🏆🏆"'),
  exec(/"([\s\S]{2,3}?)"/, '"🏆🏆" "🏆"'),
  exec(/(?:\\.|[^"]){4}"/, "é🏆🏆\""),
  exec(/^(?:[^,]*,){2}(.)/, "🏆,🏆,c"),
  exec(/(?<=[^,]{3})b/, "🏆b 🏆ab"),
  exec(/[^,]+[^,]{2}b/, "🏆gb"),
  exec(/🏆[^a-z]{2}a/, "🏆🏆a"),
  exec(/([^,]{2,}),\1/, "a🏆,a🏆"),
  exec(/[^🏆]{2}/, "🏆ab"),
  exec(/'[^']{3,}'/u, "'🏆🏆' '🏆🏆🏆'"),
  exec(/[^,]{4}/y, "a🏆🏆🏆", 3),
  exec(/\s{2,}\w{1,2}/, "🏆\u2003\u2003cup"),
  all(/[^,]{2,},/g, "🏆,é,a,🏆🏆,ab,"),
  all(/([^,]{1,2})(,)?/g, "🏆,é,🏆🏆"),
  replace(/[^,]{4,}/g, "🏆🏆,a🏆,b🏆c", "<$&>"),
  split(/[^a-z]{2}/, "ab🏆🏆cd"),
  split(/([^a-z]{4,})/, "ab🏆🏆cd"),

  // choices the next character does not decide: more, fewer, or another way
  exec(/^\s*([\w\s]+?)\s*=(?!=)/, "  goals per match == 2; goals per match = 3"),
  exec(/^\s*([\w\s]+?)\s*=(?!=)/, "  goals per match = 3"),
  exec(/^([\w.]+)\.(\w+)$/, "league.match.referee"),
  exec(/^([^:]*):([\s\S]*):(\w+)$/, "bay: ş🏆: car:door"),
  exec(/\.(ts|tsx|t|car|cars)$/, "garage.cars"),
  exec(/\.(ts|tsx|t|car|cars)$/i, "garage.TSX"),
  exec(/^(?:(\w+)\s+)?(\w+)$/, "striker"),
  exec(/^(?:(\w+)\s+)??(\w+)(?:\s+(\w+))?$/, "own striker"),
  exec(/^(\w*)(\d{2,})(\w?)$/, "player1988"),
  exec(/^(.*)(.{2})é$/, "maç: ağé"),
  exec(/^(?:car|carport)(port)?$/, "carport"),
  exec(/^(?:[a-z]+(?:\s*,\s*)?)+;/, "car, bus, bay"),
  exec(/^(?:g|go)*al/, "goal"),
  exec(/^.*?(?:(\w+),)*bus/, "car,x bus"),
  // an arm that can take nothing, before a place that asks what stands in front of it
  exec(/f(?:|t-)\b\w/, "left-back"),
  exec(/f(?:x?|t-)\b\w/, "left-back"),
  exec(/(\w+)(?:\s*|k-)\bto/, "back-to back"),
  exec(/\w(?:|r\n)^bus/m, "car\nbus"),
  // a round that takes nothing is no round: the next arm is tried
  all(/goal(?:|s)?/g, "goals goal"),
  all(/car(?:|s|\.)?/g, "cars car. car"),
  all(/car(?:|s|\.)??/g, "cars car. car"),
  all(/(?:s||\.)?car/g, "scar .car car"),
  // as few characters as will do, in one arm of a choice, in a round and in a lookahead
  all(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:[^"\\]|\\.)*"/g, "/* goal */ kick('ş'); // \"own\" /*\n\"/* no */\" /* open"),
  all(/"""([\s\S]*?)"""|'([^'\n]*?)'/g, "\"\"\"gol\n\"ş\" 🏆\"\"\" 'car' '"),
  exec(/^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*(\w+)/, " /* own */ // goal\n/* é */ striker"),
  exec(/^(?:\/\*[\s\S]*?\*\/)+;/, "/* car */ */;"),
  exec(/^(?:<!--(.*?)-->|\s)*<(\w+)/, "<!-- a --> --> <!-- b --><bay>"),
  exec(/car(?=[\s\S]*?\bgarage\b)(?![\s\S]*?closed)/, "car, bus closed\ncar garage"),
  exec(/^(?:(\w*?)(\d+)|(\w+?)-)+$/, "bay12car-bus7"),

  // where a match can begin: at the start or after a text, near a text, after a character
  all(/(?:^|[;{}])\s*(\w+)\s*=/g, "car = 1; bus = 2 }bay= 3"),
  exec(/(?:^|,)goal/g, "goal,goal", 1),
  exec(/(?:^|,)(?:\s*)(own|goal)/, "é, ağ, goal"),
  all(/(\w+)\.(?:score|assist)\(/g, "player.score(1); (keeper.assist(2)); score(3)"),
  all(/(?<!\w)[A-Z]\w*(?=::)/g, "Club::Match, aClub::Match Ş::Car::Bay"),
  all(/(?:home|away|draw)/g, "homeaway withdrawn home"),
  all(/car|ca|c/gi, "Car CA c cart"),
  all(/[;,()]/g, "(ş, é); 🏆"),
  exec(/(?<side>['"])(?<name>.*?)\k<side>/, "f(\"it's\", 'goal')"),
  exec(/(?<side>['x])\w+\k<side>/i, "XgoalxX"),
  exec(/ş\s*\(/i, "maş (Ş ("),
  exec(/a|b|/, "xa"),

  // the y flag: only at the given place
  exec(/striker/y, SQUAD, 17),
  exec(/striker/y, SQUAD, 16),
  exec(/^striker/my, SQUAD, 17),
  exec(/^striker/y, SQUAD, 17),
  exec(/\bCar\b/y, "aCar Car", 1),
  exec(/\bCar\b/y, "aCar Car", 5),
  exec(/(?<=a)Car/y, "aCar", 1),
  exec(/\s*(\w+)(?=(\s*))\2;/y, "  goal  ;", 0),
  exec(/x?/y, "bus", 3),
  exec(/x?/y, "bus", 4),
  exec(/Kaleci|é/y, "éKaleci", 1),
  all(/\w+\s*/gy, "one two  three-four"),
  replace(/\w/y, "ab", "-"),

  // test
  test(/\bgoal\b/, "own goal!"),
  test(/\bgoal\b/, "own goals"),
  test(/^(?:Car|Bus)$/, "Car\n"),
  test(/^(?:Car|Bus)$/m, "Car\n"),
  test(/(?!)/, "anything"),
  test(/(?:)/, ""),

  // matchAll: from the end of each match, one further after an empty one
  all(/(\w+): (\w+)/g, SQUAD),
  all(/\b/g, "own goal"),
  all(/a*/g, "baac"),
  all(/(?=(\w{2}))/g, "goal"),
  all(/^/gm, SQUAD),
  all(/$/gm, "a\r\nb\u2028c"),
  all(/\s+$/gm, "goal  \n own \t\n"),
  all(/(?<=(\w))-(?=(\w))/g, "left-back right-back"),
  all(/(?:&\s*(?:mut\s+)?)+(\w+)/g, "& mut car, &&bus, &  mut & bay"),
  all(/(?:(?:b|a|a)??){2,3}$/g, "baba"),
  all(/(?:(?:c|b|b)?,?){2}x/g, "bbcx"),
  all(/(?:b?(?:c|a|a)??,?){1,2}c/g, "baa,ac,,"),

  // replace: the forms of the replacement text
  replace(/(\w+): (\w+)/g, SQUAD, "$2 ($1)"),
  replace(/(\w+): (\w+)/, SQUAD, "$2 ($1)"),
  replace(/l/g, "goal line", "[$&|$`|$'|$$]"),
  replace(/(?<first>\w)(?<second>\w)/g, "goal", "$<second>$<first>$<third>"),
  replace(/(\w)(\w)/g, "goal", "$<second>$2"),
  replace(/(?<first>\w)/g, "ab", "$<first"),
  replace(/(home)|(away)/g, "home away", "<$1|$2>"),
  replace(/(o)/g, "goal", "$0$01$1$10$2$$1"),
  replace(/()()()()()()()()()()(\w)/g, "ab", "$11-$12-$1"),
  replace(/x*/g, "bus", "-"),
  replace(/(?:)/g, "éşa", "-"),
  replace(/\/\*[\s\S]*?\*\//g, "a /* goal */ b /*\n*/ c", ""),
  replace(/\s+/g, "  own \n goal ", " "),
  replace(/z/g, "own goal", "$&"),
  call(/(?<role>\w+): (\w+)|(\n)/g, SQUAD),
  call(/(a)|(b)/, "cab"),

  // split: the groups go in, an empty match splits characters, the limit cuts
  split(/\s*,\s*/, "car , bus,bay ,"),
  split(/\s*(,)\s*|(;)/, "car , bus;bay"),
  split(/\s*(,)\s*/, "car , bus,bay", 3),
  split(/,/, "car,bus", 0),
  split(/,/, "", 5),
  split(/x*/, ""),
  split(/(?:)/, "goal"),
  split(/(?=[A-Z])/, "LeagueMatchReport"),
  split(/(?<=[a-z])(?=[A-Z])|_/, "leagueMatch_report"),
  split(/^/m, SQUAD),
  split(/\r?\n/, SQUAD),
  split(/,/y, "car,bus"),
  split(/a*?/, "baab"),
  split(/b/, "b"),
  split(/(b)/g, "abcb"),

  // characters outside ASCII: in comments, strings and names, and before a call on the same line
  exec(/\bkick\s*\(/, "/* çok güzel */ kick(ball)"),
  exec(/\bkick\s*\(/, "const s = \"ağır top\"; kick (ball)"),
  exec(/kick\s*\(/, "// 🏆 the cup\n  '🚗🚗'; kick()"),
  exec(/\bkick\b/, "éakick kické kick"),
  exec(/\w+/g, "éşya", 0),
  exec(/[\wğüşıöçĞÜŞİÖÇ]+\(/, "x = maçıBaşlat(1)"),
  exec(/[\p{L}_$][\p{L}\p{N}_$]*(?=\()/u, "x = maçıBaşlat1(𝒢)"),
  exec(/\p{Lu}\p{Ll}+/u, "çok Şut Ödül"),
  exec(/.(?=\))/u, "(🏆)"),
  exec(/[^()]+/, "(🏆🚗)"),
  exec(/"([^"]*)"/, "log(\"gol ⚽ — 90′\", \"🏆\")"),
  exec(/(['"])(.*?)\1/, "f('Beşiktaş 🏆') "),
  exec(/^\s*(\w+)/gm, "é\n  ş\n  goal", 0),
  exec(/a$/m, "ça\u2028b"),
  exec(/\S+/g, "é \u00a0🏆x", 1),
  exec(/é/y, "aéé", 1),
  exec(/é/y, "aéé", 0),
  all(/\b\w+\b/g, "maç sonucu: 3–1 (uzatma)"),
  all(/[^\x00-\x7f]+/g, "gol ⚽ — ağ 🏆🚗!"),
  all(/\s/g, SPACES),
  all(/\s/g, NEARLY),
  all(/\S/g, SPACES + NEARLY),
  all(/[^\S\n]+/g, SPACES),
  all(/^.*$/gm, "a\r\nb\u2028c\u2029\u0085d"),
  replace(/(\w)(ş)/g, "aş beş", "$2$1"),
  replace(/🏆/g, "a🏆b🏆", "[$`|$']"),
  replace(/🏆|\w/gu, "a🏆b", "<$&>"),
  call(/(ç)|(🏆)/g, "aç🏆ç"),
  split(/,/, "maç,🏆,gol"),
  split(/\s*[—,]\s*/, "ağ — top , 🏆"),
  split(/(?:)/u, "a🏆ş"),
  // half a pair, as a cut in the middle of an emoji leaves it: one U+FFFD in the module, one unit long like the half
  exec(/\bkick\(/, "'🏆🏆".slice(0, -1) + "'; kick()"),
  { ...mask("// 🏆".slice(0, -1) + "\nkick()"), module: " ".repeat(6) + "\n" + " ".repeat(6) },

  // the i flag folds as JavaScript folds: no character outside ASCII to one inside
  all(/CLUB|garage/gi, "Club GARAGE cLuB"),
  all(/[a-z]+/gi, "Kapı ſtadyum K-LİG"),
  all(/[^a-z]+/gi, "Kapı ſtadyum K-LİG"),
  all(/\w+/gi, "Kapı ſtadyum"),
  all(/\W/gi, "ıſK"),
  all(/striker/gi, "ſtriker strıker STRIKER"),
  all(/k/gi, "kKK"),
  all(/[\wà-ü]+/gi, "ÀLA Üst ß ẞ ÿŸ"),
  all(/[^À-Ö]/gi, "àÀöÖøØ"),
  all(/şut|ÖDÜL/gi, "Şut ŞUT ödül"),
  all(/σ/gi, "Σσς"),
  all(/[α-ω]/gi, "ΣσςΆά"),
  all(/µ/gi, "µμΜ"),
  all(/ß/gi, "ßẞ"),
  all(/ı|ſ/gi, "ıIiſsS"),
  all(/\x61\u00e9/gi, "aÉ Aé"),
  // a range that begins or ends with a control character
  all(/[\t-\r]/gi, "own-goal\n\r"),
  all(/[\0-\x1f]car/gi, "-car\nCar"),
  exec(/(['"])goal\1[\t-\r]/i, "'Goal'- 'Goal'\n"),
  exec(/(\w+\s*)+[\t-\r ]club/i, "own goal\n\nClub"),
  all(/[\n-\u2028]+/gi, "é\tCar\n"),
  all(/[\b\t\f\v-]+/gi, "a\b-\f\vA"),
  all(/(?<side>left|right)-\w/gi, "Left-B RIGHT-b"),
  all(/(['`]|goal)x\1/gi, "goalxGOAL 'x'"),
  // the text of a group once more, in another case
  all(/(<(car|bus)\b[^>]*>)([\s\S]*?)(?=<\/\2>)/gi, "<Car id='1'><bus></BUS></cAR> <bus>ş</bus"),
  all(/(\w+|ş)-\1/gi, "Goal-goAL ş-Ş ş-ş İ-i k-\u212a"),
  all(/(\w)\1/giu, "kK sS \u212ak"),
  all(/(own|ş)(?:(?!\1).)*\1/gi, "own goal OWN ş goal Ş own"),
  all(/k|s/giu, "kKKsSſ"),
  all(/[a-z]+/giu, "Kapı ſtadyum K"),
  all(/\b\w+\b/giu, "Kapı ſtadyum K"),
  replace(/(own) GOAL/gi, "OWN goal", "$1"),

  // masking: the module writes one space for each byte, so its answer has the offsets of the original
  mask("/* gol\n   at */"),
  { ...mask("// maç 🏆\n'ş'"), module: " ".repeat(12) + "\n" + " ".repeat(4) },

  // where the module answers otherwise: a character past U+FFFF is one character to a pattern without `u`
  { ...all(/[^\n]/g, "a🏆"), module: [{ at: 0, end: 1, groups: [] }, { at: 1, end: 3, groups: [] }] },
  // and a match that ends in the middle of one reaches over it
  { ...exec(/\b[^,]{2}/, "🏆, b🏆"), module: { at: 4, end: 7, groups: [] } },
  { ...exec(/'(?:\\.|[^\\'\n])'/, "card = '🏆'"), module: { at: 7, end: 11, groups: [] } },
  { ...exec(/^.$/, "🏆"), module: { at: 0, end: 2, groups: [] } },
  { ...split(/(?:)/, "a🏆"), module: ["a", "🏆"] },
  // `\1` compares by `regress`'s own folding, which takes the two for a letter of ASCII
  { ...exec(/(ſ)\1/i, "ſs"), module: { at: 0, end: 2, groups: ["ſ"] } },
  // `\W` inside a class: with `iu` it holds `ſ` and the Kelvin sign, and `regress` adds the `s` and `k` they fold to
  { ...all(/[^\W]/giu, "a ks"), module: [{ at: 0, end: 1, groups: [] }] },
];

const found = (m) => m && { at: m.index, end: m.index + m[0].length, groups: m.slice(1).map((group) => group ?? null) };

const run = ({ op, re, text, from = 0, with: replacement, limit }) => {
  const own = new RegExp(re.source, re.flags);
  own.lastIndex = from;
  switch (op) {
    case "exec": return found(own.exec(text));
    case "test": return own.test(text);
    case "matchAll": return [...text.matchAll(own)].map(found);
    case "replace": return text.replace(own, replacement);
    case "replaceWith": return text.replace(own, (...args) => {
      const at = args.findIndex((a) => typeof a === "number");
      return `<${args.slice(0, at).map((group) => group ?? "-").join("|")}@${args[at]}>`;
    });
    case "split": return text.split(own, limit).map((piece) => piece ?? null);
    case "mask": return text.replace(own, " ");
  }
};

/** cases.json as JavaScript's engine gives it today. */
export const written = () => {
  const lines = cases.map((one) => {
    const { re, module, ...rest } = one;
    // Through TextEncoder, as a text reaches the module: half a pair becomes U+FFFD.
    const text = new TextDecoder().decode(new TextEncoder().encode(rest.text));
    const v8 = run({ ...one, text });
    if (JSON.stringify(v8) !== JSON.stringify(run(one))) throw new Error(`a half changes the answer: ${re}`);
    const whole = JSON.stringify(v8, (_, value) => (typeof value === "string" ? value.toWellFormed() : value));
    if (module === undefined && whole !== JSON.stringify(v8)) throw new Error(`the result has half a pair: ${re}`);
    return JSON.stringify({ ...rest, text, source: re.source, flags: re.flags, v8: JSON.parse(whole), ...(module === undefined ? {} : { module }) });
  });
  return `[\n${lines.join(",\n")}\n]\n`;
};

export const committed = () => readFileSync(FILE, "utf8");

if (process.argv[1] === fileURLToPath(import.meta.url)) writeFileSync(FILE, written());
