import { IntStream, Token, type CharStream, type Interval } from "antlr4ng";

const isHigh = (unit: number): boolean => (unit & 0xfc00) === 0xd800;
const isLow = (unit: number): boolean => (unit & 0xfc00) === 0xdc00;

/**
 * A source as an ANTLR lexer reads it, whole characters at a time, at the offsets a JavaScript string has. antlr4ng's
 * own stream counts an emoji as one place where the string counts two, so past the first one a token's `start` and
 * `stop` cut the wrong text out of the source. A token's column counts characters, as with that stream.
 */
export class SourceStream implements CharStream {
  name = "";
  index = 0;

  constructor(private readonly text: string) {}

  get size(): number {
    return this.text.length;
  }

  reset(): void {
    this.index = 0;
  }

  consume(): void {
    if (this.index >= this.text.length) throw new Error("cannot consume EOF");
    this.index = this.after(this.index);
  }

  LA(offset: number): number {
    if (offset === 0) return 0;
    let at = this.index;
    if (offset > 0) for (let i = 1; i < offset && at < this.text.length; i++) at = this.after(at);
    else {
      for (let i = offset; i < 0; i++) {
        if (at === 0) return Token.EOF;
        at = this.before(at);
      }
    }
    if (at >= this.text.length) return Token.EOF;
    const unit = this.text.charCodeAt(at);
    return isHigh(unit) ? this.text.codePointAt(at)! : unit;
  }

  mark(): number {
    return -1;
  }

  release(): void {}

  seek(index: number): void {
    this.index = Math.min(index, this.text.length);
  }

  getTextFromRange(start: number, stop = this.text.length - 1): string {
    return this.text.slice(start, stop + 1);
  }

  getTextFromInterval(interval: Interval): string {
    return this.getTextFromRange(interval.start, interval.stop);
  }

  toString(): string {
    return this.text;
  }

  getSourceName(): string {
    return this.name || IntStream.UNKNOWN_SOURCE_NAME;
  }

  /** The offset after the character at `at`. */
  private after(at: number): number {
    return isHigh(this.text.charCodeAt(at)) && isLow(this.text.charCodeAt(at + 1)) ? at + 2 : at + 1;
  }

  /** The offset of the character that ends before `at`. */
  private before(at: number): number {
    return at > 1 && isLow(this.text.charCodeAt(at - 1)) && isHigh(this.text.charCodeAt(at - 2)) ? at - 2 : at - 1;
  }
}
