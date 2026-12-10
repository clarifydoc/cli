import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/**
 * A method reference written inside its class (`ClubConfig::getLineup`) may name a private overload: the class sees it.
 * Where the value is called in another file (`getter.apply(config, name)`), the link reaches the function through the
 * value, so the private overload stays a candidate there, and the one taking the call's arguments is chosen. A reference
 * written outside the class (`LineupHelper::parseLineup` in `LineupChecks`) never names its private overload: the
 * visible one is the value. (real-repo FP)
 */
const FILES: Record<string, string> = {
  "src/main/java/com/example/league/LineupHelper.java": `package com.example.league;

import java.util.List;
import java.util.function.BiFunction;

public final class LineupHelper {
  private LineupHelper() {}

  public static <C, T> T overrideOrFallback(final C config, final BiFunction<? super C, String, T> getter, final String override, final String fallback) {
    String key = override.isEmpty() ? fallback : override;
    return getter.apply(config, key);
  }

  public static List<String> parseLineup(final String text) {
    return parseLineup(text, new IllegalStateException("lineup"));
  }

  private static List<String> parseLineup(final String text, final RuntimeException failure) {
    if (text.isEmpty()) throw failure;
    return List.of(text);
  }
}
`,
  "src/main/java/com/example/league/LineupChecks.java": `package com.example.league;

import java.util.function.Consumer;

public final class LineupChecks {
  private LineupChecks() {}

  public static void check(final Object value, final Consumer<String> consumer) {
    consumer.accept((String) value);
  }

  public static void lineup(final Object value) {
    check(value, LineupHelper::parseLineup);
  }
}
`,
  "src/main/java/com/example/league/ClubConfig.java": `package com.example.league;

import java.util.List;

public class ClubConfig {
  public List<String> getLineup() {
    return getLineup("lineup");
  }

  private List<String> getLineup(final String key) {
    return List.of(key);
  }

  public List<String> startingLineup() {
    return LineupHelper.overrideOrFallback(this, ClubConfig::getLineup, "starting.lineup", "lineup");
  }
}
`,
};

describe("a private overload reached through a method reference", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  }, 180_000);
  afterAll(async () => {
    await scan.done();
  });

  it("links the overload taking the value's arguments", () => {
    const links = (scan.summary.symbolLinks ?? [])
      .filter((l) => l.sourceSymbol === "LineupHelper.overrideOrFallback" && l.callName === "getter.apply")
      .map((l) => `${l.targetSymbol}:${l.targetLine}`);
    expect(links).toEqual(["ClubConfig.getLineup(String):10"]);
  });

  it("links the visible overload of a reference written outside its class", () => {
    const links = (scan.summary.symbolLinks ?? [])
      .filter((l) => l.sourceSymbol === "LineupChecks.check" && l.callName === "consumer.accept")
      .map((l) => `${l.targetSymbol}:${l.targetLine}`);
    expect(links).toEqual(["LineupHelper.parseLineup(String):14"]);
  });
});
