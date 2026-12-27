/**
 * The .NET exception classes by simple name, each with its base class: C#'s `calls.libraryAncestors`, so a library
 * exception passed beside an `Exception` parameter fits it as a subtype, and a string never fits it (no value converts to
 * an exception). The type key drops the namespace, so a name libraries commonly declare with another base is left out
 * (`AuthenticationException`: a mail client's derives from `Exception`). Leaf data (the call hooks import it).
 */
import { ownValue } from "../../shared/own-value.js";

const BASE: Readonly<Record<string, string>> = {
  SystemException: "Exception",
  ApplicationException: "Exception",
  AggregateException: "Exception",
  // System
  ArgumentException: "SystemException",
  ArgumentNullException: "ArgumentException",
  ArgumentOutOfRangeException: "ArgumentException",
  InvalidOperationException: "SystemException",
  ObjectDisposedException: "InvalidOperationException",
  NotSupportedException: "SystemException",
  PlatformNotSupportedException: "NotSupportedException",
  NotImplementedException: "SystemException",
  NullReferenceException: "SystemException",
  IndexOutOfRangeException: "SystemException",
  FormatException: "SystemException",
  UriFormatException: "FormatException",
  InvalidCastException: "SystemException",
  ArithmeticException: "SystemException",
  OverflowException: "ArithmeticException",
  DivideByZeroException: "ArithmeticException",
  TimeoutException: "SystemException",
  OperationCanceledException: "SystemException",
  TaskCanceledException: "OperationCanceledException",
  UnauthorizedAccessException: "SystemException",
  OutOfMemoryException: "SystemException",
  StackOverflowException: "SystemException",
  InvalidProgramException: "SystemException",
  // System.Collections.Generic, System.Reflection, System.Threading
  KeyNotFoundException: "SystemException",
  TargetInvocationException: "ApplicationException",
  ThreadInterruptedException: "SystemException",
  // System.IO
  IOException: "SystemException",
  FileNotFoundException: "IOException",
  DirectoryNotFoundException: "IOException",
  PathTooLongException: "IOException",
  EndOfStreamException: "IOException",
  FileLoadException: "IOException",
  InvalidDataException: "SystemException",
  // System.Net, System.Runtime.InteropServices, System.ComponentModel
  HttpRequestException: "Exception",
  WebException: "InvalidOperationException",
  ExternalException: "SystemException",
  Win32Exception: "ExternalException",
  SocketException: "Win32Exception",
  InvalidEnumArgumentException: "ArgumentException",
  // System.Data, System.Xml, System.Security, System.Runtime.Serialization, System.Text.RegularExpressions
  DbException: "ExternalException",
  DataException: "SystemException",
  XmlException: "SystemException",
  SecurityException: "SystemException",
  CryptographicException: "SystemException",
  SerializationException: "SystemException",
  RegexMatchTimeoutException: "TimeoutException",
};

/** Each class's bases, nearest first: computed once, so the overload pass reads them without building a list per call. */
const ANCESTORS: ReadonlyMap<string, readonly string[]> = new Map(
  ["Exception", ...Object.keys(BASE)].map((name): [string, readonly string[]] => {
    const out: string[] = [];
    for (let t: string | undefined = ownValue(BASE, name); t; t = ownValue(BASE, t)) out.push(t);
    out.push("ISerializable");
    return [name, Object.freeze(out)];
  }),
);

/**
 * The base classes of a .NET exception by simple name, nearest first (`ArgumentNullException` → `ArgumentException`,
 * `SystemException`, `Exception`, `ISerializable`), `Exception`'s own included; undefined for a name the table does not hold.
 */
export function csharpLibraryAncestors(name: string): readonly string[] | undefined {
  return ANCESTORS.get(name);
}
