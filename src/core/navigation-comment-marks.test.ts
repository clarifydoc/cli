import { describe, expect, it } from "vitest";
import { scanFiles } from "./scan-testkit.js";

describe("a page's links beside text that holds comment marks", () => {
  it("keeps the links after a MIME type, and never a link commented out", async () => {
    const page = (name: string, body: string) => `import { Link } from "react-router-dom";\nexport function ${name}() {\n  return <div>${body}</div>;\n}\n`;
    const s = await scanFiles({
      "package.json": JSON.stringify({ name: "league", dependencies: { react: "18.0.0", "react-router-dom": "6.0.0" } }),
      "src/App.tsx": [
        'import { Routes, Route } from "react-router-dom";',
        'import { Clubs } from "./pages/Clubs";',
        'import { Players } from "./pages/Players";',
        'import { Glued } from "./pages/Glued";',
        'export const App = () => <Routes><Route path="/clubs" element={<Clubs />} /><Route path="/players" element={<Players />} /><Route path="/glued" element={<Glued />} /></Routes>;',
        "",
      ].join("\n"),
      "src/pages/Clubs.tsx": page("Clubs", '\n    <input type="file" accept="image/*" />\n    <Link to="/players">Players</Link>\n    {/* <Link to="/clubs">Clubs</Link> */}\n  '),
      // A real comment glued to a word, a string or another comment, and an opener that is text of a line comment.
      "src/pages/Glued.tsx": 'import { useNavigate } from "react-router-dom";\nexport function Glued() {\n  const navigate = useNavigate();\n  const kit = "a"/* navigate("/clubs") */;\n  // the pages of src/*\n  const go = () => navigate("/players");\n  if (kit) return/* navigate("/clubs") */ <b onClick={go}>It\'s here</b>;\n  return <i>{/* moved *//* navigate("/clubs") */}</i>;\n}\n',
      "src/pages/Players.tsx": page("Players", '{/* <Link to="/players">Players</Link> */}<Link to="/clubs">Clubs</Link>{/* the end */}'),
    });
    try {
      const screens = s.summary.screens as Array<{ filePath: string; navigatesTo: string[] }>;
      const of = (file: string) => screens.find((x) => x.filePath === file)?.navigatesTo;
      expect(of("src/pages/Clubs.tsx")).toEqual(["/players"]);
      expect(of("src/pages/Players.tsx")).toEqual(["/clubs"]);
      expect(of("src/pages/Glued.tsx")).toEqual(["/players"]);
    } finally {
      await s.done();
    }
  });
});
