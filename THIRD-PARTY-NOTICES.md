# Third-party notices

The [Apache License 2.0](LICENSE) covers ClarifyDoc's own code. The components below belong to others, and each keeps its
own license.

| Component | Where its license is |
|---|---|
| Tree-sitter grammars | `dist/grammars/<package>.LICENSE` in the npm package |
| Rust crates linked into the WebAssembly modules | `dist/native/<crate>.*` in the npm package, [native/licences/](https://github.com/clarifydoc/cli/tree/main/native/licences) in the repository |
| ANTLR grammars for C, C++, Go, Lua and Rust, from [grammars-v4](https://github.com/antlr/grammars-v4), and the parsers generated from them | at the top of each grammar and generated file; listed in [grammars/antlr/README.md](https://github.com/clarifydoc/cli/blob/main/grammars/antlr/README.md) |
| npm dependencies (`antlr4ng`, `commander`, `tinyglobby`, `web-tree-sitter`) | in each package |
| Code ported from graphify | below |

## graphify

Parts of these files are ported from or modeled on graphify, from versions its author published under the MIT License:
`src/core/clarifydoc-ignore.ts`, `src/core/community-detector.ts`, `src/core/fileanalysis-validator.ts`,
`src/core/symbol-dedup.ts`, `src/core/topology-analyzer.ts` and `src/extractors/shared/tsconfig-aliases.ts`.

```text
MIT License

Copyright (c) 2026 Safi Shamsi

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
