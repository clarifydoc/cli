/** What native/Cargo.toml and Cargo.lock say of the crates of native/, for the checks of their sources. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tomlValues } from "../native-readers.mjs";
import { posixFrom } from "./files.mjs";

/** The code of each language in `folder` (native/): the name of its plugin folder with the paths that belong to it. */
export function nativeLanguages(folder) {
  const values = tomlValues(readFileSync(join(folder, "Cargo.toml"), "utf8"));
  return new Map(
    values
      .filter(({ path }) => path.slice(0, 3).join(".") === "workspace.metadata.languages")
      .map(({ path, written }) => [path[3], [...written.matchAll(/"([^"]*)"/g)].map((m) => m[1])]),
  );
}

/** The language that the file at `path` (from native/) belongs to, or null for a core crate's. */
export function languageOf(path, languages) {
  for (const [language, places] of languages) if (places.some((place) => path === place || path.startsWith(`${place}/`))) return language;
  return null;
}

const plain = (written) => written.replace(/^["']|["']$/g, "");

/** The dependencies a manifest names: `{ name, of }`, `of` the package behind another name. */
function dependenciesOf(values) {
  return values.flatMap(({ path, written }) => {
    const at = path.findIndex((part) => /^(?:dev-|build-)?dependencies$/.test(part));
    if (at < 0) return [];
    // `[dependencies.reader]` and `reader = { … }` name the crate, `package = "…"` says what it is called elsewhere.
    const [name, key] = path.slice(at + 1);
    return [{ name, of: key === "package" ? plain(written) : /\bpackage\s*=\s*["']([^"']*)/.exec(written)?.[1] }];
  });
}

/** The lints a manifest turns off, those of Clippy and `warnings`, in `[lints]` or `[workspace.lints]`. */
function lintsAllowedIn(values) {
  return values.flatMap(({ path, written }) => {
    const at = path.indexOf("lints");
    if (at < 0) return [];
    const [tool, lint] = path.slice(at + 1);
    if (!/["']allow["']/.test(written)) return [];
    // `clippy = { ptr_arg = "allow" }` names them in its value.
    const lints = lint ? [lint] : [...written.matchAll(/([\w-]+)\s*=\s*(?:\{\s*level\s*=\s*)?["']allow["']/g)].map((m) => m[1]);
    return tool === "clippy" ? lints.map((name) => `clippy::${name}`) : lints.filter((name) => name === "warnings");
  });
}

/**
 * The manifests of `folder`, the workspace's own first: each with its path and folder there, its package
 * name, the packages it depends on, for tests and builds too, by every name they have, and the lints it allows.
 */
export function nativeManifests(folder) {
  // By its whole name, and not only a plain file: Cargo reads a manifest through a link too.
  const paths = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((e) => e.name === "Cargo.toml")
    .map((e) => posixFrom(folder, join(e.parentPath, e.name)))
    .filter((path) => !/(?:^|\/)(?:target|node_modules)\//.test(path) && path !== "Cargo.toml")
    .sort();
  // `reader = { workspace = true }` leaves it to the workspace to say what `reader` is.
  const shared = new Map();
  return ["Cargo.toml", ...paths].map((path) => {
    const values = tomlValues(readFileSync(join(folder, path), "utf8"));
    const dependencies = dependenciesOf(values);
    if (path === "Cargo.toml") for (const { name, of } of dependencies) if (of) shared.set(name, of);
    return {
      path,
      folder: path.slice(0, -"/Cargo.toml".length),
      name: plain(values.find((v) => v.path.join(".") === "package.name")?.written ?? ""),
      dependsOn: [...new Set(dependencies.flatMap(({ name, of }) => [name, of ?? shared.get(name)]))].filter((name) => name !== undefined),
      allows: lintsAllowedIn(values),
    };
  });
}
