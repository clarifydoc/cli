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
};

/** `typeName`'s library superclasses, nearest first; undefined for a type this table does not hold. */
export function swiftLibrarySupertypes(typeName: string): readonly string[] | undefined {
  if (!Object.prototype.hasOwnProperty.call(DIRECT_SUPERCLASS, typeName)) return undefined;
  const out: string[] = [];
  for (let at = DIRECT_SUPERCLASS[typeName]; at && !out.includes(at); at = DIRECT_SUPERCLASS[at]) out.push(at);
  return out;
}
