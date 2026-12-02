//! A small, safe XML tree reader (ComicInfo, EPUB container/OPF/nav/NCX).
//!
//! **Security boundary:** the DOCTYPE internal subset and external entities are ignored; no entity
//! expansion is done. Only the five standard XML entities (`amp`, `lt`, `gt`,
//! `quot`, `apos`) and numeric character references are resolved. An undefined entity
//! (`&foo;`) stays as text; its definition is never executed. Comments, processing
//! instructions and `<!...>` declarations are skipped; CDATA is taken as raw text.
//!
//! This is not a full XML validator: namespace prefixes are kept, matching
//! is done by local name (`dc:title` -> `title`). The goal is to read the small control
//! documents of an untrusted archive in a memory-safe way; a malformed document
//! returns `None` (the caller produces a stable adapter error).

/// An XML element. Names are kept raw (prefixed); matching is via [`XmlElement::local_name`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XmlElement {
    pub name: String,
    pub attributes: Vec<(String, String)>,
    pub children: Vec<XmlNode>,
}

/// An element or text node.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum XmlNode {
    Element(XmlElement),
    Text(String),
}

impl XmlElement {
    /// The name with the namespace prefix dropped (`opf:item` -> `item`).
    pub fn local_name(&self) -> &str {
        local_name(&self.name)
    }

    /// Attribute value; name comparison is by local name and ASCII-insensitive.
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attributes
            .iter()
            .find(|(key, _)| local_name(key).eq_ignore_ascii_case(name))
            .map(|(_, value)| value.as_str())
    }

    /// Direct child elements (local name, ASCII-insensitive).
    pub fn child_elements<'a>(
        &'a self,
        name: &'a str,
    ) -> impl Iterator<Item = &'a XmlElement> + 'a {
        self.children.iter().filter_map(move |node| match node {
            XmlNode::Element(element) if element.local_name().eq_ignore_ascii_case(name) => {
                Some(element)
            }
            _ => None,
        })
    }

    /// The first direct child element (local name).
    pub fn child(&self, name: &str) -> Option<&XmlElement> {
        self.children.iter().find_map(|node| match node {
            XmlNode::Element(element) if element.local_name().eq_ignore_ascii_case(name) => {
                Some(element)
            }
            _ => None,
        })
    }

    /// The visible text of this element and its descendants (whitespace collapses to a single space).
    pub fn text_content(&self) -> String {
        let mut out = String::new();
        collect_text(self, &mut out);
        let collapsed: String = out
            .chars()
            .map(|ch| if ch.is_control() { ' ' } else { ch })
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        collapsed
    }

    /// The first descendant (including itself) whose local name matches; depth-first.
    pub fn find(&self, name: &str) -> Option<&XmlElement> {
        if self.local_name().eq_ignore_ascii_case(name) {
            return Some(self);
        }
        for node in &self.children {
            if let XmlNode::Element(child) = node
                && let Some(found) = child.find(name)
            {
                return Some(found);
            }
        }
        None
    }

    /// All descendants whose local name matches (including itself), in document order.
    pub fn descendants<'a>(&'a self, name: &'a str) -> Vec<&'a XmlElement> {
        let mut out = Vec::new();
        collect_elements(self, name, &mut out);
        out
    }
}

fn collect_text(element: &XmlElement, out: &mut String) {
    for node in &element.children {
        match node {
            XmlNode::Text(text) => out.push_str(text),
            XmlNode::Element(child) => {
                collect_text(child, out);
                if child.local_name().eq_ignore_ascii_case("br") {
                    out.push(' ');
                }
            }
        }
    }
}

fn collect_elements<'a>(element: &'a XmlElement, name: &str, out: &mut Vec<&'a XmlElement>) {
    if element.local_name().eq_ignore_ascii_case(name) {
        out.push(element);
    }
    for node in &element.children {
        if let XmlNode::Element(child) = node {
            collect_elements(child, name, out);
        }
    }
}

/// The local name after the prefix (`dc:title` -> `title`).
pub fn local_name(name: &str) -> &str {
    name.rsplit_once(':').map_or(name, |(_, local)| local)
}

/// Decodes XML bytes according to the BOM: UTF-16 LE/BE, UTF-8 BOM; otherwise UTF-8.
pub(crate) fn decode_xml_bytes(bytes: &[u8]) -> String {
    if let Some(rest) = bytes.strip_prefix(&[0xFF, 0xFE]) {
        let (pairs, _) = rest.as_chunks::<2>();
        let units: Vec<u16> = pairs.iter().map(|pair| u16::from_le_bytes(*pair)).collect();
        return String::from_utf16_lossy(&units);
    }
    if let Some(rest) = bytes.strip_prefix(&[0xFE, 0xFF]) {
        let (pairs, _) = rest.as_chunks::<2>();
        let units: Vec<u16> = pairs.iter().map(|pair| u16::from_be_bytes(*pair)).collect();
        return String::from_utf16_lossy(&units);
    }
    let rest = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    String::from_utf8_lossy(rest).into_owned()
}

/// Only the five predefined entities and numeric character references; anything else
/// stays as is (no custom entity expansion).
pub(crate) fn decode_entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        let after = &rest[at + 1..];
        let Some(semi) = after.find(';').filter(|semi| *semi <= 10) else {
            out.push('&');
            rest = after;
            continue;
        };
        let entity = &after[..semi];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ => entity.strip_prefix('#').and_then(|number| {
                let code = match number.strip_prefix(['x', 'X']) {
                    Some(hex) => u32::from_str_radix(hex, 16).ok(),
                    None => number.parse::<u32>().ok(),
                };
                code.and_then(char::from_u32)
            }),
        };
        match decoded {
            Some(ch) => {
                out.push(ch);
                rest = &after[semi + 1..];
            }
            None => {
                out.push('&');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Deepest nested element count that prevents stack overflow on an untrusted document.
pub const MAX_DEPTH: usize = 512;

/// Turns XML bytes into a tree. A malformed/empty document gives `None`.
pub fn parse(bytes: &[u8]) -> Option<XmlElement> {
    parse_text(&decode_xml_bytes(bytes))
}

/// Turns already-decoded XML text into a tree (EPUB/HTML loose mode).
pub fn parse_text(xml: &str) -> Option<XmlElement> {
    parse_text_mode(xml, false)
}

/// Strict XML mode (DOCX): text nodes consisting only of whitespace are **kept**
/// (`<w:t xml:space="preserve"> </w:t>` is a single space between words) and HTML
/// "void" element names (`br`, `col`, `link`...) are not special: in XML `w:br`/`w:col`
/// expect a closing tag. The security properties are the same as in loose mode.
pub fn parse_strict(bytes: &[u8]) -> Option<XmlElement> {
    parse_text_mode(&decode_xml_bytes(bytes), true)
}

fn parse_text_mode(xml: &str, strict: bool) -> Option<XmlElement> {
    let mut root: Option<XmlElement> = None;
    let mut stack: Vec<XmlElement> = Vec::new();
    let mut rest = xml;
    while let Some(open) = rest.find('<') {
        append_text(&mut stack, &rest[..open], strict);
        rest = &rest[open..];
        if rest.starts_with("<!--") {
            let end = rest.find("-->")?;
            rest = &rest[end + 3..];
            continue;
        }
        if rest.starts_with("<![CDATA[") {
            let end = rest.find("]]>")?;
            append_raw_text(&mut stack, &rest[9..end]);
            rest = &rest[end + 3..];
            continue;
        }
        if rest.starts_with("<?") {
            let end = rest.find("?>")?;
            rest = &rest[end + 2..];
            continue;
        }
        if rest.starts_with("<!") {
            let end = skip_declaration(rest);
            if end == 0 {
                return None;
            }
            rest = &rest[end..];
            continue;
        }
        let end = tag_end(rest)?;
        let raw = &rest[1..end];
        rest = &rest[end + 1..];
        if let Some(close) = raw.strip_prefix('/') {
            let name = close.trim();
            // Ignore a close tag with no matching open element: in lenient mode a
            // void `<meta>`/`<link>` leaves its `</meta>` behind, which must not
            // unwind the stack (metadata, package) and orphan manifest/spine.
            if !stack.iter().any(|element| element.name == name) {
                continue;
            }
            while let Some(element) = stack.pop() {
                let matched = element.name == name;
                attach(&mut stack, &mut root, element);
                if matched {
                    break;
                }
            }
            continue;
        }
        let (name, attr_text, self_closing) = split_tag(raw)?;
        if name.is_empty() {
            return None;
        }
        if stack.len() >= MAX_DEPTH {
            return None;
        }
        let element = XmlElement {
            name,
            attributes: parse_attributes(attr_text),
            children: Vec::new(),
        };
        if self_closing || (!strict && is_void_element(&element.name)) {
            attach(&mut stack, &mut root, element);
        } else {
            stack.push(element);
        }
    }
    append_text(&mut stack, rest, strict);
    // Unclosed elements keep document order: they are closed from innermost outward.
    while let Some(element) = stack.pop() {
        attach(&mut stack, &mut root, element);
    }
    root
}

fn append_text(stack: &mut [XmlElement], text: &str, keep_whitespace: bool) {
    if text.is_empty() || (!keep_whitespace && text.trim().is_empty()) {
        return;
    }
    if let Some(parent) = stack.last_mut() {
        parent.children.push(XmlNode::Text(decode_entities(text)));
    }
}

fn append_raw_text(stack: &mut [XmlElement], text: &str) {
    if let Some(parent) = stack.last_mut() {
        parent.children.push(XmlNode::Text(text.to_owned()));
    }
}

fn attach(stack: &mut [XmlElement], root: &mut Option<XmlElement>, element: XmlElement) {
    if let Some(parent) = stack.last_mut() {
        parent.children.push(XmlNode::Element(element));
    } else if root.is_none() {
        *root = Some(element);
    }
}

/// Finds the '>' character outside `<...>` (those inside quotes are skipped).
fn tag_end(rest: &str) -> Option<usize> {
    let mut quote: Option<char> = None;
    for (index, ch) in rest.char_indices() {
        if let Some(active) = quote {
            if ch == active {
                quote = None;
            }
            continue;
        }
        match ch {
            '"' | '\'' => quote = Some(ch),
            '>' => return Some(index),
            _ => {}
        }
    }
    None
}

/// Closes a DOCTYPE/`<!...>` declaration; `[` `]` in the internal subset are counted.
fn skip_declaration(rest: &str) -> usize {
    let mut quote: Option<char> = None;
    let mut bracket = 0usize;
    for (index, ch) in rest.char_indices() {
        if let Some(active) = quote {
            if ch == active {
                quote = None;
            }
            continue;
        }
        match ch {
            '"' | '\'' => quote = Some(ch),
            '[' => bracket += 1,
            ']' => bracket = bracket.saturating_sub(1),
            '>' if bracket == 0 => return index + 1,
            _ => {}
        }
    }
    0
}

/// Splits a start tag into name + attribute text + self-closing.
fn split_tag(raw: &str) -> Option<(String, &str, bool)> {
    let trimmed = raw.trim_end();
    let self_closing = trimmed.ends_with('/');
    let body = trimmed.strip_suffix('/').unwrap_or(trimmed);
    let name_end = body
        .find(|ch: char| ch.is_whitespace())
        .unwrap_or(body.len());
    if name_end == 0 {
        return None;
    }
    Some((body[..name_end].to_owned(), &body[name_end..], self_closing))
}

fn parse_attributes(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut rest = text;
    loop {
        rest = rest.trim_start();
        if rest.is_empty() {
            break;
        }
        let name_end = rest
            .find(|ch: char| ch.is_whitespace() || ch == '=')
            .unwrap_or(rest.len());
        if name_end == 0 {
            break;
        }
        let name = rest[..name_end].to_owned();
        rest = rest[name_end..].trim_start();
        if !rest.starts_with('=') {
            out.push((name, String::new()));
            continue;
        }
        rest = rest[1..].trim_start();
        let Some(quote) = rest.chars().next().filter(|ch| *ch == '"' || *ch == '\'') else {
            let value_end = rest
                .find(|ch: char| ch.is_whitespace())
                .unwrap_or(rest.len());
            out.push((name, decode_entities(&rest[..value_end])));
            rest = &rest[value_end..];
            continue;
        };
        rest = &rest[quote.len_utf8()..];
        let Some(end) = rest.find(quote) else {
            break;
        };
        out.push((name, decode_entities(&rest[..end])));
        rest = &rest[end + quote.len_utf8()..];
    }
    out
}

fn is_void_element(name: &str) -> bool {
    matches!(
        local_name(name),
        "area"
            | "base"
            | "br"
            | "col"
            | "embed"
            | "hr"
            | "img"
            | "input"
            | "link"
            | "meta"
            | "param"
            | "source"
            | "track"
            | "wbr"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_elements_attributes_and_text() {
        let doc = parse(
            r#"<?xml version="1.0"?><package xmlns="x"><metadata><dc:title>I&#351;ık &amp; G&#246;lge</dc:title><dc:creator>A &amp; B</dc:creator></metadata><!-- yok --><item id="a" href="a.xhtml"/></package>"#
                .as_bytes(),
        )
        .expect("xml");
        assert_eq!(doc.local_name(), "package");
        let title = doc.find("title").expect("title");
        assert_eq!(title.text_content(), "Işık & Gölge");
        assert_eq!(
            doc.find("creator").expect("creator").text_content(),
            "A & B"
        );
        assert_eq!(
            doc.find("item").expect("item").attr("href"),
            Some("a.xhtml")
        );
    }

    #[test]
    fn doctype_entities_are_ignored_and_undefined_entities_stay_text() {
        let doc = parse(
            b"<!DOCTYPE x [<!ENTITY b \"aaaa\"><!ENTITY c \"&b;&b;\">]><x><t>&b;</t><u>&amp; &#x130;</u></x>",
        )
        .expect("xml");
        assert_eq!(doc.find("t").expect("t").text_content(), "&b;");
        assert_eq!(doc.find("u").expect("u").text_content(), "& İ");
    }

    #[test]
    fn empty_and_truncated_documents_are_rejected() {
        assert!(parse(b"").is_none());
        assert!(parse(b"<").is_none());
    }

    #[test]
    fn mismatched_close_tags_are_recovered_best_effort() {
        let doc = parse(b"<a><b></a>").expect("best effort");
        assert_eq!(doc.local_name(), "a");
        assert!(doc.find("b").is_some());
    }

    #[test]
    fn stray_close_tag_after_void_meta_keeps_tree() {
        let doc = parse_text(
            r#"<package><metadata><meta property="dcterms:modified">2024</meta><dc:title>T</dc:title></metadata><manifest><item id="a" href="a.xhtml"/></manifest><spine><itemref idref="a"/></spine></package>"#,
        )
        .expect("xml");
        assert_eq!(doc.local_name(), "package");
        assert!(doc.child("manifest").is_some());
        assert!(doc.child("spine").is_some());
        assert_eq!(
            doc.child("metadata")
                .expect("metadata")
                .child("title")
                .expect("title")
                .text_content(),
            "T"
        );
    }

    #[test]
    fn unmatched_close_tag_is_ignored() {
        let doc = parse_text("<a><b>x</c></b><d/></a>").expect("xml");
        let names: Vec<&str> = doc
            .children
            .iter()
            .filter_map(|node| match node {
                XmlNode::Element(element) => Some(element.local_name()),
                XmlNode::Text(_) => None,
            })
            .collect();
        assert_eq!(names, ["b", "d"]);
        assert_eq!(doc.child("b").expect("b").text_content(), "x");
    }

    #[test]
    fn strict_mode_keeps_whitespace_only_text_and_does_not_treat_br_as_void() {
        let xml = b"<p><t xml:space=\"preserve\">a</t><t xml:space=\"preserve\"> </t><t>b</t><br>x</br></p>";
        let strict = parse_strict(xml).expect("strict");
        let texts: Vec<String> = strict
            .descendants("t")
            .iter()
            .map(|element| match element.children.first() {
                Some(XmlNode::Text(text)) => text.clone(),
                _ => String::new(),
            })
            .collect();
        assert_eq!(texts, ["a", " ", "b"]);
        assert_eq!(strict.find("br").expect("br").text_content(), "x");
        // Loose mode: a whitespace node is dropped, `br` counts as void (its content becomes a sibling).
        let loose = parse(xml).expect("loose");
        assert!(loose.find("br").expect("br").children.is_empty());
    }

    #[test]
    fn cdata_is_raw_text_and_comments_are_skipped() {
        let doc = parse(b"<x><!-- <t>yok</t> --><t><![CDATA[a & b < c]]></t></x>").expect("xml");
        assert_eq!(doc.find("t").expect("t").text_content(), "a & b < c");
    }
}
