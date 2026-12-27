import { SHARED_TYPES, USES } from "../../link-plugins/tests/written-types.mjs";

/** Sequences, effects and holders of one value, with packages; near misses of each. */
const TYPES = [
  ...["Option", "Some", "Future", "Try", "F", "IO", "Task", "ConnectionIO", "IndexedSeq", "LazyList", "Iterator", "NonEmptyList", "Nel", "Chain", "Array", "Buffer", "ListBuffer", "ArrayBuffer", "G", "Vector", "Either", "FF"].map((holder) => `${holder}[Club]`),
  ...["scala.concurrent.Future[Club]", "scala . util . Try [Club]", "Cats.Chain[Club]", "Option[league.Club]", "Option[List[Club]]", "Option[(Club, Boot)]", "Future<Club>", "Option", "Option[]", "Option[ Club ]", " Option[Club] ", "Map[Boot, Club]", "Option[Club] | Null", "Option[Club, Boot]", "Option [Club]?"],
];

export const worlds = [{ files: [{ path: "Kits.scala" }], ask: [["collectionElementOf", ["scala"], [...SHARED_TYPES, ...TYPES], USES]] }];
