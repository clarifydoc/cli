//! What the classes of Foundation, UIKit and AppKit that a project extends most often descend from, and which properties
//! their subclasses have from them. A protocol that such a class conforms to is not here, and neither is `NSObject`: every
//! one of them descends from it, so an `extension NSObject` would add to everything. What the boxed values of Foundation give
//! stands here too.

use model::trim;
use std::borrow::Cow;

/// The class right above; `""` for one that is known to have none here.
fn superclass(class: &str) -> Option<&'static str> {
    Some(match class {
        "NSMutableAttributedString" => "NSAttributedString",
        "NSMutableString" => "NSString",
        "NSMutableArray" => "NSArray",
        "NSMutableDictionary" => "NSDictionary",
        "NSMutableSet" => "NSSet",
        "NSMutableOrderedSet" => "NSOrderedSet",
        "NSMutableData" => "NSData",
        "NSMutableURLRequest" => "NSURLRequest",
        "NSMutableParagraphStyle" => "NSParagraphStyle",
        "NSMutableCharacterSet" => "NSCharacterSet",
        "NSMutableIndexSet" => "NSIndexSet",
        "NSTextStorage" => "NSMutableAttributedString",
        "UIResponder" | "NSResponder" => "",
        "UIView" | "UIViewController" => "UIResponder",
        "UIControl"
        | "UILabel"
        | "UIImageView"
        | "UIStackView"
        | "UIActivityIndicatorView"
        | "UIProgressView"
        | "UIVisualEffectView"
        | "UINavigationBar"
        | "UIToolbar"
        | "UITabBar"
        | "UISearchBar"
        | "UIWindow"
        | "UIScrollView"
        | "UITableViewCell"
        | "UITableViewHeaderFooterView"
        | "UICollectionReusableView" => "UIView",
        "UIButton" | "UITextField" | "UISwitch" | "UISlider" | "UIStepper" | "UISegmentedControl" | "UIDatePicker" | "UIPageControl" | "UIRefreshControl" => {
            "UIControl"
        }
        "UITableView" | "UICollectionView" | "UITextView" => "UIScrollView",
        "UICollectionViewCell" => "UICollectionReusableView",
        "UINavigationController"
        | "UITabBarController"
        | "UITableViewController"
        | "UICollectionViewController"
        | "UIPageViewController"
        | "UISplitViewController"
        | "UIAlertController"
        | "UISearchController"
        | "UIActivityViewController"
        | "UIHostingController" => "UIViewController",
        "UIImagePickerController" => "UINavigationController",
        "NSView" | "NSViewController" => "NSResponder",
        _ => return None,
    })
}

/// The superclasses, the nearest first. Nothing for a class that is not known here, which is not the same as none.
// port: src/extractors/plugins/swift/library-types.ts#swiftLibrarySupertypes@85afac31e35e
pub(crate) fn library_supertypes(class: &str) -> Option<Vec<&'static str>> {
    let above = |class: &str| superclass(class).filter(|above| !above.is_empty());
    superclass(class)?;
    Some(std::iter::successors(above(class), |class| above(class)).collect())
}

/// What a class itself declares.
fn property(class: &str, name: &str) -> Option<&'static str> {
    Some(match (class, name) {
        ("UIViewController", "view") => "UIView",
        ("UITableViewController", "tableView") => "UITableView",
        ("UICollectionViewController", "collectionView") => "UICollectionView",
        ("UITableViewCell" | "UITableViewHeaderFooterView" | "UICollectionViewCell" | "UIVisualEffectView", "contentView") => "UIView",
        ("NSViewController", "view") => "NSView",
        _ => return None,
    })
}

/// The type of a property that the class declares, or the nearest one above it that does.
// port: src/extractors/plugins/swift/library-types.ts#swiftLibraryPropertyType@27bb64cc303e
pub(crate) fn library_property_type(class: &str, name: &str) -> Option<&'static str> {
    property(class, name).or_else(|| library_supertypes(class)?.into_iter().find_map(|above| property(above, name)))
}

/// What a member of a boxed value of Foundation gives: `id.int64Value` of an `NSNumber` is an `Int64`.
// port: src/extractors/plugins/swift/arg-kinds.ts#swiftLibraryMemberResult@0924834e2768
pub(crate) fn library_member_result<'t>(written: &'t str, member: &str, _: Option<&'t str>) -> Option<Cow<'t, str>> {
    let name = trim(written).trim_end_matches(['?', '!']);
    let name = name.strip_prefix("Foundation.").unwrap_or(name);
    let result = match (name, member) {
        ("NSNumber" | "NSDecimalNumber" | "NSString", "doubleValue") => "Double",
        ("NSNumber" | "NSDecimalNumber" | "NSString", "floatValue") => "Float",
        ("NSNumber" | "NSDecimalNumber" | "NSString", "boolValue") => "Bool",
        ("NSNumber" | "NSDecimalNumber", _) => match member {
            "intValue" => "Int",
            "uintValue" => "UInt",
            "int8Value" => "Int8",
            "uint8Value" => "UInt8",
            "int16Value" => "Int16",
            "uint16Value" => "UInt16",
            "int32Value" => "Int32",
            "uint32Value" => "UInt32",
            "int64Value" => "Int64",
            "uint64Value" => "UInt64",
            "stringValue" => "String",
            "decimalValue" => "Decimal",
            _ => return None,
        },
        ("NSString", "length" | "integerValue") => "Int",
        ("NSString", "intValue") => "Int32",
        ("NSString", "longLongValue") => "Int64",
        _ => return None,
    };
    Some(Cow::Borrowed(result))
}
