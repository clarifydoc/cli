import { FILES } from "../../link-plugins/tests/answers.mjs";

const files = [
  { path: "top.sv", classes: ["door_pkg"] },
  { path: "rtl/car/door.sv", classes: ["Door", "lock_pkg"] },
  { path: "rtl/car/include/axle.svh" },
  { path: "rtl/include/axle.svh" },
  { path: "rtl/wheel.svh" },
  { path: "include/engine.svh" },
  { path: "include/kit/pad.svh" },
  { path: "vendor/include/kit/tire.svh" },
  { path: "vendor/one/brake.svh", classes: ["brake_pkg", "lock_pkg"] },
  { path: "vendor/two/brake.svh" },
  { path: "vendor/two/my_brake.svh", functions: ["brake"] },
  { path: "vendor/two/gear.vh", language: "systemverilog" },
  { path: "vendor/two/defs", language: "systemverilog" },
];

/** Files beside the importing one, above it, in an `include/` and by the end of a path; packages by who declares them. */
const SOURCES = [
  ...["axle.svh", "./axle.svh", "././axle.svh", "../wheel.svh", "wheel.svh", "engine.svh", "include/engine.svh", "car/door.sv", "door.sv", "kit/pad.svh", "kit/tire.svh", "tire.svh", "ire.svh", "brake.svh", "one/brake.svh", "two/brake.svh", "my_brake.svh"],
  ...["gear.vh", "gear.v", "Gear.VH", "defs", "two/defs", "./defs", "none.svh", "a/none", "/engine.svh", "/", "./", "", ".sv"],
  ...["door_pkg", "Door", "lock_pkg", "brake_pkg", "brake", "none_pkg", "door_pkg.sv", "door_pkg.svx"],
];

export const worlds = [{ files, ask: [["resolveImport", FILES, SOURCES, [null, "*"]]] }];
