/** Texts that go to a module once each. Everywhere else a text is its number: its place among them, in the order in which they come. */
export class Numbered {
  readonly texts: string[] = [];
  readonly #numbers = new Map<string, number>();

  /** With the files of the project in front, so a number says whether a path is one of them. */
  constructor(files: Iterable<string> = []) {
    let count = 0;
    for (const file of files) if (this.of(file) !== count++) throw new Error("a file is there twice");
  }

  of(text: string): number {
    let number = this.#numbers.get(text);
    if (number === undefined) {
      number = this.texts.push(text) - 1;
      this.#numbers.set(text, number);
    }
    return number;
  }

  /** The texts behind the first `count`, those that are there when they are asked for. */
  *behind(count: number): Generator<string> {
    for (let at = count; at < this.texts.length; at++) yield this.texts[at]!;
  }
}

/** Adds a graph as numbers: of each row its file, how many files the row has, and those. */
export function addGraph(add: (number: number) => void, paths: Numbered, graph: Readonly<Record<string, readonly string[]>>): void {
  for (const [source, targets] of Object.entries(graph)) {
    add(paths.of(source));
    add(targets.length);
    for (const target of targets) add(paths.of(target));
  }
}
