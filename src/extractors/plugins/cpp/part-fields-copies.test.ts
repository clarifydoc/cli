/**
 * An out-of-line class part (`void pit::join() { engine_.work_finished(); }` in an `.ipp`) reads its fields from the
 * class's declaration in a header. A second copy of the whole tree (a mirror beside the original) declares the
 * class again: the part takes the declaration closest to it by directory, so its member calls through a field still
 * link, and to the copy beside it. (real-repo FP)
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const ENGINE = `#pragma once
namespace garage {
namespace detail {

class engine
{
public:
  void work_started()
  {
    ++outstanding_;
  }

  void work_finished()
  {
    --outstanding_;
  }

  void run();

private:
  long outstanding_;
};

} // namespace detail
} // namespace garage
`;
const PIT = `#pragma once
#include "garage/detail/engine.hpp"
namespace garage {

class pit
{
public:
  pit();
  void join();
  void start();

private:
  struct crew;
  detail::engine& engine_;
  int crews_;
};

} // namespace garage
#include "garage/impl/pit.ipp"
`;
const PIT_IPP = `#pragma once
namespace garage {

struct pit::crew
{
  detail::engine* engine_;

  void operator()()
  {
    engine_->run();
  }
};

pit::pit()
  : engine_(make_engine()),
    crews_(0)
{
}

void pit::start()
{
  engine_.work_started();
}

void pit::join()
{
  engine_.work_finished();
}

} // namespace garage
`;

describe("C++ out-of-line class parts in a tree copied twice", () => {
  it("read their fields from the declaration closest to them", async () => {
    const files: Record<string, string> = { "CMakeLists.txt": "project(garage)\n" };
    for (const root of ["include", "mirror/garage/include"]) {
      files[`${root}/garage/detail/engine.hpp`] = ENGINE;
      files[`${root}/garage/pit.hpp`] = PIT;
      files[`${root}/garage/impl/pit.ipp`] = PIT_IPP;
    }
    const scan = await scanFiles(files);
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile.endsWith("pit.ipp") && l.callName.startsWith("engine_.work"));
      expect(links.map((l) => `${l.sourceFile}:${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`).sort()).toEqual([
        "include/garage/impl/pit.ipp:pit.join engine_.work_finished -> include/garage/detail/engine.hpp:engine.work_finished",
        "include/garage/impl/pit.ipp:pit.start engine_.work_started -> include/garage/detail/engine.hpp:engine.work_started",
        "mirror/garage/include/garage/impl/pit.ipp:pit.join engine_.work_finished -> mirror/garage/include/garage/detail/engine.hpp:engine.work_finished",
        "mirror/garage/include/garage/impl/pit.ipp:pit.start engine_.work_started -> mirror/garage/include/garage/detail/engine.hpp:engine.work_started",
      ]);
    } finally {
      await scan.done();
    }
  });
});
