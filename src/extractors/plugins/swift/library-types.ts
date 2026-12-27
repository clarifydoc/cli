import { ownValue } from "../../shared/own-value.js";

/**
 * The superclasses of the Foundation and UIKit classes a project most often extends (`extension NSAttributedString`,
 * `extension UIView`), nearest first: a member a project `extension` of a superclass declares is a member of every
 * subclass, so `NSMutableAttributedString(string: s).trimmed()` reaches `extension NSAttributedString { func trimmed() }`.
 * Classes only — a protocol a library type conforms to is not listed, and neither is `NSObject`, which every one of
 * them reaches and which an `extension NSObject` would make a member of everything. A type not listed has no supertypes.
 */
const DIRECT_SUPERCLASS: Readonly<Record<string, string>> = {
  // Foundation's mutable class clusters.
  NSMutableAttributedString: "NSAttributedString",
  NSMutableString: "NSString",
  NSMutableArray: "NSArray",
  NSMutableDictionary: "NSDictionary",
  NSMutableSet: "NSSet",
  NSMutableOrderedSet: "NSOrderedSet",
  NSMutableData: "NSData",
  NSMutableURLRequest: "NSURLRequest",
  NSMutableParagraphStyle: "NSParagraphStyle",
  NSMutableCharacterSet: "NSCharacterSet",
  NSMutableIndexSet: "NSIndexSet",
  NSTextStorage: "NSMutableAttributedString",
  // UIKit views and controls.
  UIResponder: "",
  UIView: "UIResponder",
  UIViewController: "UIResponder",
  UIControl: "UIView",
  UIButton: "UIControl",
  UITextField: "UIControl",
  UISwitch: "UIControl",
  UISlider: "UIControl",
  UIStepper: "UIControl",
  UISegmentedControl: "UIControl",
  UIDatePicker: "UIControl",
  UIPageControl: "UIControl",
  UIRefreshControl: "UIControl",
  UILabel: "UIView",
  UIImageView: "UIView",
  UIStackView: "UIView",
  UIActivityIndicatorView: "UIView",
  UIProgressView: "UIView",
  UIVisualEffectView: "UIView",
  UINavigationBar: "UIView",
  UIToolbar: "UIView",
  UITabBar: "UIView",
  UISearchBar: "UIView",
  UIWindow: "UIView",
  UIScrollView: "UIView",
  UITableView: "UIScrollView",
  UICollectionView: "UIScrollView",
  UITextView: "UIScrollView",
  UITableViewCell: "UIView",
  UITableViewHeaderFooterView: "UIView",
  UICollectionReusableView: "UIView",
  UICollectionViewCell: "UICollectionReusableView",
  UINavigationController: "UIViewController",
  UITabBarController: "UIViewController",
  UITableViewController: "UIViewController",
  UICollectionViewController: "UIViewController",
  UIPageViewController: "UIViewController",
  UISplitViewController: "UIViewController",
  UIAlertController: "UIViewController",
  UISearchController: "UIViewController",
  UIActivityViewController: "UIViewController",
  UIImagePickerController: "UINavigationController",
  UIHostingController: "UIViewController",
  // AppKit.
  NSResponder: "",
  NSView: "NSResponder",
  NSViewController: "NSResponder",
};

/** `typeName`'s library superclasses, nearest first; undefined for a type this table does not hold. */
export function swiftLibrarySupertypes(typeName: string): readonly string[] | undefined {
  if (!Object.prototype.hasOwnProperty.call(DIRECT_SUPERCLASS, typeName)) return undefined;
  const out: string[] = [];
  for (let at = ownValue(DIRECT_SUPERCLASS, typeName); at && !out.includes(at); at = ownValue(DIRECT_SUPERCLASS, at)) out.push(at);
  return out;
}

/** What the views and view controllers of the table above hand every subclass, by the class declaring the property. */
const PROPERTIES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  UIViewController: { view: "UIView" },
  UITableViewController: { tableView: "UITableView" },
  UICollectionViewController: { collectionView: "UICollectionView" },
  UITableViewCell: { contentView: "UIView" },
  UITableViewHeaderFooterView: { contentView: "UIView" },
  UICollectionViewCell: { contentView: "UIView" },
  UIVisualEffectView: { contentView: "UIView" },
  NSViewController: { view: "NSView" },
};

/** The type of `property` on the library class `typeName` or the nearest superclass of it that states one. */
export function swiftLibraryPropertyType(typeName: string, property: string): string | undefined {
  for (const at of [typeName, ...(swiftLibrarySupertypes(typeName) ?? [])]) {
    const type = ownValue(ownValue(PROPERTIES, at), property);
    if (type) return type;
  }
  return undefined;
}

const PROPERTY_NAMES: ReadonlySet<string> = new Set(Object.values(PROPERTIES).flatMap((p) => Object.keys(p)));

/** Whether some library class hands its subclasses a property `name`: in a type's body the bare name may be that property. */
export const isSwiftLibraryProperty = (name: string): boolean => PROPERTY_NAMES.has(name);
