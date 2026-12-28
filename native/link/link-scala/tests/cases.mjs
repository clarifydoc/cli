import { SHARED_TYPES, USES } from "../../link-plugins/tests/written-types.mjs";

/** Sequences, effects and holders of one value, with packages; near misses of each. */
const TYPES = [
  ...["Option", "Some", "Future", "Try", "F", "IO", "Task", "ConnectionIO", "IndexedSeq", "LazyList", "Iterator", "NonEmptyList", "Nel", "Chain", "Array", "Buffer", "ListBuffer", "ArrayBuffer", "G", "Vector", "Either", "FF"].map((holder) => `${holder}[Club]`),
  ...["scala.concurrent.Future[Club]", "scala . util . Try [Club]", "Cats.Chain[Club]", "Option[league.Club]", "Option[List[Club]]", "Option[(Club, Boot)]", "Future<Club>", "Option", "Option[]", "Option[ Club ]", " Option[Club] ", "Map[Boot, Club]", "Option[Club] | Null", "Option[Club, Boot]", "Option [Club]?"],
];

const RECEIVERS = ["club", "clubGate", "c", "c1", "club2Gate", "Club", "club_gate", "_club", "", "club.gate", "clüb", "ümit", "2club", "club\n"];

/** Declared types: values, functions, those by name and repeated ones, and types with arguments. */
const DECLARED = [
  ...["", "->1", "->", "Int", "Long", "Short", "Byte", "Float", "Double", "Char", "Boolean", "String", "scala.Int", "java.lang.String", "Any", "AnyRef", "AnyVal", "Object", "Unit", "Nothing", "Null", "BigInt", "BigDecimal", "toString", "constructor", "Club", "league.Club", " Club ", "Club.type"],
  ...["=> Club", "=>Int", "=> => Int", "=> Club => Boot", "=>", "Club*", "Int*", "Int *", "Club**", "=> Unit", "Either[Throwable, _]", "Option[Club]", "List[Int => Unit]", "Map[Club, Boot]*", "scala.Option[Club]", "Array [Int]", "[Club]", "None", "Some[Club]", "Left[A, B]", "Right[A, B]", "Try[Club]", "Success[A]", "Failure[A]", "Future[Club]", "Iterator[Club]"],
  ...["Club => Boot", "Club=>Unit", "(Club, Boot) => Unit", "() => Unit", "( ) => Club", "((Club, Boot)) => Kit", "(Club => Boot) => Kit", "Club => Boot => Kit", "(Club, Boot,) => Kit", "(Club)(Boot) => Kit", "Option[Club] => Unit ", "(Map[Club, Boot], Int) => Boolean", "Club ⇒ Boot", "(Club => Unit)", "(Club, Boot)", "Club =", "Club =>", "] => Club", "(Club"],
  ...["Seq[Club]", "IndexedSeq[Club]", "LinearSeq[Club]", "List[Club]", "Vector[Club]", "Array[Club]", "ArraySeq[Club]", "ArrayBuffer[Club]", "ListBuffer[Club]", "LazyList[Club]", "Stream[Club]", "Range", "Set[Club]"],
];
const HOLDERS = ["Option", "Some", "List", "Vector", "Seq", "IndexedSeq", "LazyList", "Set", "Array", "Iterator", "Iterable", "NonEmptyList", "Nel", "Chain", "Either", "Try", "Future", "IO", "Task", "ConnectionIO", "Stream", "OptionT", "EitherT", "F", "f", "FF", "Map", "Squad", "CompileOps"];
const APPLIED = [...HOLDERS.flatMap((holder) => [`${holder}[Club]`, `${holder}[F, Club]`]), "Club", "Option", "[Club]", "Option[]", "OptionT[]", "CompileOps[]", "IO[]", "Option[Club", "Option[Club].x", "cats.data.OptionT[league.IO, Club]", "OptionT[F[_], Club]", "OptionT[_F, Club]", "Stream[Pure, Club]", "CompileOps[Pure, Club]", "cats.F[Club]", "scala . util . Try [ Club ]", "Stream[F, Club, Kit]", "OptionT[ , Club]"];
const MEMBERS = ["map", "as", "void", "collect", "filter", "filterNot", "flatMap", "flatTap", "handleErrorWith", "recoverWith", "take", "drop", "takeWhile", "dropWhile", "evalMap", "evalTap", "evalFilter", "through", "toList", "toVector", "to", "drain", "last", "lastOrError", "count", "foldMonoid", "onlyOrError", "string", "value", "getOrElse", "getOrElseF", "isDefined", "isEmpty", "compile", "attempt", "traverse", "constructor", ""];

export const worlds = [{ files: [{ path: "Kits.scala" }], ask: [["typeNamedByReceiver", ["scala"], RECEIVERS], ["collectionElementOf", ["scala"], [...SHARED_TYPES, ...TYPES], USES], ["overloadTypeKey", ["scala"], DECLARED], ["neverApplied", ["scala"], DECLARED, [[]]], ["resultTakes", ["scala"], DECLARED], ["handedArguments", ["scala"], [...SHARED_TYPES, ...APPLIED]], ["libraryAncestors", ["scala"], ["Throwable", "SQLWarning", "Club"]], ["libraryMemberResult", ["scala"], APPLIED, MEMBERS, [null]], ["libraryMemberResult", ["scala"], ["List[Club]", "Club"], ["traverse", "map"], ["", "IO[Club]", "Club", "Option[Kit]"]]] }];
