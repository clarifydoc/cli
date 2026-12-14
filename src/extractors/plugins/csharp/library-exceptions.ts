/**
 * The .NET exception classes by simple name, each with its base class: C#'s `calls.libraryAncestors`, so a library
 * exception passed beside an `Exception` parameter fits it as a subtype, and a string never fits it (no value converts to
 * an exception). A name libraries commonly declare with another base is left out. Leaf data (the call hooks import it).
 */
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
  AuthenticationException: "SystemException",
  SerializationException: "SystemException",
  RegexMatchTimeoutException: "TimeoutException",
};

/**
 * The base classes of a .NET exception by simple name (`ArgumentNullException` → `ArgumentException`, `SystemException`,
 * `Exception`, `ISerializable`), `Exception`'s own included; undefined for a name the table does not hold.
 */
export function csharpLibraryAncestors(name: string): readonly string[] | undefined {
  if (name !== "Exception" && !Object.hasOwn(BASE, name)) return undefined;
  const out: string[] = [];
  for (let t: string | undefined = BASE[name]; t; t = Object.hasOwn(BASE, t) ? BASE[t] : undefined) out.push(t);
  out.push("ISerializable");
  return out;
}
