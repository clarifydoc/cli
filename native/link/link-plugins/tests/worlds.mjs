/** What the worlds of the crates are built from (`answers.mjs` says what a world is). `rest` are more fields of the facts, or others in the place of these. */

/** A function or a method of four lines. */
export const method = (name, line, calls = [], rest = {}) => ({ name, line, endLine: line + 3, calls, ...rest });

/** A class of forty-one lines. */
export const klass = (name, line, methods = [], rest = {}) => ({ name, extends: null, implements: [], line, endLine: line + 40, methods, ...rest });

/** A route of an API. */
export const route = (httpMethod, path, handler, rest = {}) => ({ path, httpMethod, kind: "api", handler, calls: [], middleware: [], line: 3, ...rest });

/** The builders of a world in which everything has a line of its own, the next one behind `line`. */
export const numbered = (line = 0) => {
  const next = () => ++line;
  const method = (name, rest = {}) => ({ name, isExported: true, line: next(), ...rest });
  const type = (name, methods, rest = {}) => ({ name, kind: "class", line: next(), methods: methods.map((own) => method(own)), ...rest });
  return { next, last: () => line, method, type };
};
