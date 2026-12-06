import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "../../../core/scan-testkit.js";

/**
 * A Scala def's type parameters (`def send[A <: Command](command: A)`): the names are stated, and a parameter typed by a
 * bounded one is its bound, so an overload pick reads `command` as a `Command`, never as a list (real-repo FP).
 */
describe("Scala def type parameters", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "src/main/scala/league/Queue.scala": `package league

import cats.data.NonEmptyList

sealed trait Command
final case class Transfer(id: Int) extends Command

class Queue {
  def insertParams(cmds: NonEmptyList[Command]): List[String] = Nil
  def insertParams(cmd: Command): String = ""

  def send[A <: Command](command: A): String = insertParams(command)
  def sendAll(commands: NonEmptyList[Command]): List[String] = insertParams(commands)
  def echo[+B, C <: B: Ordering](value: C, other: B): String = ""
}
`,
    });
  });
  afterAll(() => scan.done());

  const target = (caller: string) =>
    scan.summary.symbolLinks.find((l) => l.sourceSymbol.startsWith(`Queue.${caller}`) && l.callName === "insertParams")?.targetSymbol;

  it("reads a parameter typed by a bounded type parameter as its bound", () => {
    expect(target("send")).toBe("Queue.insertParams(Command)");
    expect(target("sendAll")).toBe("Queue.insertParams(NonEmptyList[Command])");
  });
});
