import { describe, it, expect, afterAll, beforeAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * Scala brace imports: `import a.msg.{Kickoff, Whistle}` names the class its package declares at top level, never a
 * namesake another file nests in an object or declares in a package the file does not import (E-616).
 */
const FILES: Record<string, string> = {
  "build.sbt": `lazy val root = project.in(file("."))\n`,
  "src/main/scala/com/example/league/msg/Whistle.scala": `package com.example.league.msg

final case class Whistle(minute: Int)
object Whistle {
  val topic: String = "whistle"
}
`,
  "src/main/scala/com/example/league/msg/Kickoff.scala": `package com.example.league.msg

final case class Kickoff(minute: Int)
`,
  "src/main/scala/com/example/league/notify/Event.scala": `package com.example.league.notify

object Event {
  final case class Whistle(player: String)
  case object Whistle {
    def sample: String = "x"
  }
}
`,
  "src/main/scala/com/example/league/Referee.scala": `package com.example.league

import com.example.league.notify.Event
import com.example.league.msg.{Kickoff, Whistle}
import com.example.league._

class Referee {
  def blow(): Unit = {
    val a = Whistle(3)
    val b = Event.Whistle("p")
    val c = Kickoff(1)
  }
}
`,
  "src/test/scala/com/example/league/route/PitchDrill.scala": `package com.example.league.route

case class Player(name: String, pet: String)

class PitchDrill
`,
  "src/main/scala/com/example/league/membership/Player.scala": `package com.example.league.membership

case class Player(name: String, id: Int)
`,
  "src/test/scala/com/example/league/notify/TrainingDrill.scala": `package com.example.league.notify

import com.example.league.membership.{Club, Player, Staff}
import org.scalatest._

class TrainingDrill {
  def run(): Unit = {
    val p = Player("a", 1)
    println(p)
  }
}
`,
};

describe("Scala brace imports", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  const into = (caller: string, name: string): string[] =>
    scan.summary.symbolLinks!.filter((x) => x.sourceSymbol === caller && x.callName === name).map((x) => `${x.targetFile.split("/").pop()}:${x.targetSymbol}`);

  it("a listed class is the one its package declares", () => {
    expect(into("Referee.blow", "Whistle")).toEqual(["Whistle.scala:Whistle"]);
  });

  it("a listed class beats a test-only namesake of another file", () => {
    expect(into("TrainingDrill.run", "Player")).toEqual(["Player.scala:Player"]);
  });
});
