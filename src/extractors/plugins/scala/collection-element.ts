import { collectionElementText } from "../../shared/collection-element.js";

/**
 * Library types of one argument that hand it to a lambda or a generator run over them, besides the shared sequence names:
 * `Option[Club]`, `Future[Club]` and the effect parameter `F[Club]` give a `Club` as `List[Club]` does.
 */
const HOLDERS = /^(?:[a-z]\w*\s*\.\s*)*(?:Option|Some|Future|Try|F|IO|Task|ConnectionIO|IndexedSeq|LazyList|Iterator|NonEmptyList|Nel|Chain|Array|Buffer|ListBuffer|ArrayBuffer)\s*(?=\[)/;

/** What a lambda or a generator over a value of `type` is handed (`List[Club]` and `Future[Club]` → `Club`); null for a pair, a map or a type the reader does not know. */
export function scalaCollectionElement(type: string): string | null {
  return collectionElementText(type.trim().replace(HOLDERS, "Seq"));
}
