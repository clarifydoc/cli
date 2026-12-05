import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";

const files: Record<string, string> = {
  "contracts/src/ClubToken.sol": [
    "pragma solidity ^0.8.20;",
    "contract ClubToken {",
    "  mapping(address => uint256) public balanceOf;",
    "  function mint(address to, uint256 n) external { balanceOf[to] += n; }",
    "  function kickOff() external {}",
    "  function approve(address spender, uint256 n) external {}",
    "  function approve(address spender) external {}",
    "  function _mint(address to) internal {}",
    "}",
  ].join("\n"),
  "contracts/src/LeagueTicket.sol": [
    "pragma solidity ^0.8.20;",
    "contract LeagueTicket {",
    "  function mint(uint256 seat) external {}",
    "  function buy(uint256 seat) external payable {}",
    "  function seatOf(uint256 seat) external view returns (address) { return address(0); }",
    "}",
  ].join("\n"),
  "contracts/src/Transfers.sol": [
    "pragma solidity ^0.8.20;",
    "interface ILeagueTransfer {",
    "  function sign(uint256 player) external;",
    "}",
    "contract Transfers is ILeagueTransfer {",
    "  function sign(uint256 player) external override {}",
    "}",
  ].join("\n"),
  "contracts/src/Base.sol": ["pragma solidity ^0.8.20;", "abstract contract Squad {", "  function dismiss(uint256 player) public virtual {}", "}", "contract Reserves is Squad {}"].join("\n"),
  "contracts/test/MockClubToken.sol": ["pragma solidity ^0.8.20;", "contract MockClubToken {", "  function mint(address to) external {}", "  function kickOff() external {}", "}"].join("\n"),
  "web/Shop.tsx": [
    "import { Contract } from 'ethers';",
    "import { clubTokenAbi, leagueTicketAbi, squadAbi } from './abi';",
    "const league = { address: '0x1', abi: leagueTicketAbi } as const;",
    "export function Shop() {",
    "  const { writeContract } = useWriteContract();",
    "  const { data } = useReadContract({ ...league, functionName: 'seatOf', args: [1n] });",
    "  const mintToken = () => writeContract({ address: '0x2', abi: clubTokenAbi, functionName: 'mint', args: [] });",
    "  const buyTicket = () => writeContract({ ...league, functionName: 'buy' });",
    "  const dismiss = () => writeContract({ address: '0x3', abi: squadAbi, functionName: 'dismiss' });",
    "  const sign = () => send({ functionName: 'sign', args: [1] });",
    "  const anyMint = () => send({ functionName: 'mint', args: [1] });",
    "  const track = () => logger.info({ functionName: 'mint', where: 'Shop' });",
    "  const direct = () => { const token = new Contract('0x2', clubTokenAbi, signer); return token.kickOff(); };",
    "  const approveOther = () => writeContract({ address: '0x4', abi: erc20Abi, functionName: 'approve', args: [] });",
    "  const approveToken = () => writeContract({ address: '0x2', abi: clubTokenAbi, functionName: 'approve', args: ['0x9'] });",
    "  const odd = () => writeContract({ abi: 1, functionName: 'kickOff', args: [] });",
    "  const unknown = () => writeContract({ abi: clubTokenAbi, functionName: 'burn' });",
    "  return null;",
    "}",
  ].join("\n"),
  "web/Shop.test.tsx": ["export function check() {", "  return writeContract({ abi: clubTokenAbi, functionName: 'kickOff' });", "}"].join("\n"),
};

describe("a frontend's contract calls reach the Solidity function they name", () => {
  it("joins by the function name and the ABI's name, never a decoy or a mock", async () => {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-contract-"));
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    const rows = summary.symbolLinks
      .filter((l) => l.strategy === "dispatch:contract-call")
      .map((l) => `${l.sourceFile}#${l.sourceSymbol}:${l.sourceLine} ${l.callName} -> ${l.targetFile}#${l.targetSymbol} ${l.confidence}`)
      .sort();
    expect(rows).toEqual([
      "web/Shop.test.tsx#check:2 clubTokenAbi.kickOff -> contracts/src/ClubToken.sol#ClubToken.kickOff INFERRED",
      "web/Shop.tsx#Shop.anyMint:11 mint -> contracts/src/ClubToken.sol#ClubToken.mint AMBIGUOUS",
      "web/Shop.tsx#Shop.anyMint:11 mint -> contracts/src/LeagueTicket.sol#LeagueTicket.mint AMBIGUOUS",
      "web/Shop.tsx#Shop.buyTicket:8 leagueTicketAbi.buy -> contracts/src/LeagueTicket.sol#LeagueTicket.buy INFERRED",
      "web/Shop.tsx#Shop.direct:13 clubTokenAbi.kickOff -> contracts/src/ClubToken.sol#ClubToken.kickOff INFERRED",
      "web/Shop.tsx#Shop.dismiss:9 squadAbi.dismiss -> contracts/src/Base.sol#Squad.dismiss INFERRED",
      "web/Shop.tsx#Shop.mintToken:7 clubTokenAbi.mint -> contracts/src/ClubToken.sol#ClubToken.mint INFERRED",
      "web/Shop.tsx#Shop.approveToken:15 clubTokenAbi.approve -> contracts/src/ClubToken.sol#ClubToken.approve INFERRED",
      "web/Shop.tsx#Shop.odd:16 kickOff -> contracts/src/ClubToken.sol#ClubToken.kickOff AMBIGUOUS",
      "web/Shop.tsx#Shop.sign:10 sign -> contracts/src/Transfers.sol#Transfers.sign AMBIGUOUS",
      "web/Shop.tsx#Shop:6 leagueTicketAbi.seatOf -> contracts/src/LeagueTicket.sol#LeagueTicket.seatOf INFERRED",
    ].sort());
    await rm(dir, { recursive: true, force: true });
  }, 120_000);

  it("takes an inherited function from the base the contract imports, by the linker's lookup, and a base listed after the first", async () => {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-contract-"));
    const project: Record<string, string> = {
      "contracts/src/a/Squad.sol": ["pragma solidity ^0.8.20;", "contract Squad {", "  function dismiss(uint256 player) public {}", "}"].join("\n"),
      "contracts/src/b/Squad.sol": ["pragma solidity ^0.8.20;", "contract Squad {", "  function dismiss(uint256 player) public {}", "  function bench(uint256 player) public {}", "}"].join("\n"),
      "contracts/src/b/Reserves.sol": ["pragma solidity ^0.8.20;", 'import "./Squad.sol";', "contract Reserves is Squad {", "}"].join("\n"),
      "contracts/src/Staff.sol": ["pragma solidity ^0.8.20;", "contract Staff {", "  function hire(uint256 who) public {}", "}"].join("\n"),
      "contracts/src/Academy.sol": ["pragma solidity ^0.8.20;", 'import "./b/Squad.sol";', 'import "./Staff.sol";', "contract Academy is Squad, Staff {", "}"].join("\n"),
      "web/Shop.tsx": [
        "export function Shop() {",
        "  const bench = () => writeContract({ abi: reservesAbi, functionName: 'bench', args: [1] });",
        "  const dismiss = () => writeContract({ abi: reservesAbi, functionName: 'dismiss', args: [1] });",
        "  const hire = () => writeContract({ abi: academyAbi, functionName: 'hire', args: [1] });",
        "  return null;",
        "}",
      ].join("\n"),
    };
    for (const [path, text] of Object.entries(project)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    const rows = summary.symbolLinks
      .filter((l) => l.strategy === "dispatch:contract-call")
      .map((l) => `${l.sourceSymbol}:${l.sourceLine} ${l.callName} -> ${l.targetFile}#${l.targetSymbol} ${l.confidence}`)
      .sort();
    // `dismiss` is declared by both `Squad` files; Reserves imports the one in `b/`, so the one in `a/` is no answer.
    expect(rows).toEqual([
      "Shop.bench:2 reservesAbi.bench -> contracts/src/b/Squad.sol#Squad.bench INFERRED",
      "Shop.dismiss:3 reservesAbi.dismiss -> contracts/src/b/Squad.sol#Squad.dismiss INFERRED",
      "Shop.hire:4 academyAbi.hire -> contracts/src/Staff.sol#Staff.hire INFERRED",
    ]);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);
});
