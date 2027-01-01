//! A DunneLens book, described by the backend as a small neutral document, written as a DunneNote
//! notebook with the `dunnenote-format` library (docs/DUNNENOTE_EXPORT.md).
//!
//! The backend decides what the notebook says: which sections and pages, which sentences link to
//! which source page, what is muted. This module only turns that into DunneNote's payloads,
//! within the format's rules, and checks the result with the library's own `verify`.

use std::collections::HashMap;
use std::path::Path;

use dunnenote_format::{payload, verify, At, Frame, MetaValue, Notebook, Settings, VerifyLevel};
use serde::Deserialize;
use serde_json::{json, Value};

/// The input document's version; the backend writes the same number (notebookExportService.js).
pub const DOC_VERSION: u32 = 1;

/// The muted colour for derived text without a source and for the Lens notice (§8: lowercase hex).
const MUTED: &str = "#6b7280";
/// Monospace font for code and mathematics (one of §8's font keys).
const MONO: &str = "jetbrains-mono";
/// DunneNote's default text box (`Frame::PAGE_TEXT`) is 720 px wide at (40, 40).
const TEXT_WIDTH: i64 = 720;
const MAX_META_CHARS: usize = 1000;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Doc {
    pub version: u32,
    pub notebook: NotebookSpec,
    /// `item_meta.source` for every value written (for example `enrich:dunnelens`).
    #[serde(rename = "metaSource")]
    pub meta_source: String,
    pub sections: Vec<SectionSpec>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NotebookSpec {
    pub name: String,
    #[serde(default)]
    pub meta: Vec<(String, String)>,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SectionSpec {
    pub name: String,
    pub pages: Vec<PageSpec>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PageSpec {
    /// The backend's key for the page, used by links (`{"link": {"page": key}}`).
    pub key: String,
    pub name: String,
    #[serde(default)]
    pub meta: Vec<(String, String)>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub blocks: Vec<Block>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Block {
    Heading { level: u8, spans: Vec<Span> },
    Paragraph {
        #[serde(default)]
        align: Option<String>,
        spans: Vec<Span>,
    },
    List {
        #[serde(default)]
        ordered: bool,
        /// First number of an ordered list (a list continuing after a nested run).
        #[serde(default)]
        start: Option<u32>,
        items: Vec<Item>,
    },
}

/// A list item: its text, or its text and the lists nested under it.
#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum Item {
    Spans(Vec<Span>),
    Nested {
        spans: Vec<Span>,
        /// Only `list` blocks.
        lists: Vec<Block>,
    },
}

impl Item {
    fn spans(&self) -> &[Span] {
        match self {
            Item::Spans(s) | Item::Nested { spans: s, .. } => s,
        }
    }

    fn lists(&self) -> &[Block] {
        match self {
            Item::Spans(_) => &[],
            Item::Nested { lists, .. } => lists,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum Span {
    Link { link: LinkTarget, label: String },
    Text {
        text: String,
        #[serde(default)]
        marks: Vec<String>,
        /// A web link on the text: `http`, `https` or `mailto` only.
        #[serde(default)]
        href: Option<String>,
    },
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LinkTarget {
    pub page: String,
}

/// What `write_notebook` did, printed as JSON for the backend.
#[derive(Debug, serde::Serialize)]
pub struct Summary {
    pub notebook_id: String,
    pub sections: usize,
    pub pages: usize,
    pub links: usize,
    pub checks_run: Vec<&'static str>,
    pub findings: Vec<String>,
}

pub type Fallible<T> = Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Section, page and notebook names (§5): 1–255 bytes, no NUL, CR or LF. Whitespace runs become
/// one space; a longer name is cut at a character boundary.
pub fn clean_name(raw: &str) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let collapsed: String = collapsed.chars().filter(|c| *c != '\0').collect();
    let mut end = collapsed.len().min(dunnenote_format::write::MAX_NAME_BYTES);
    while !collapsed.is_char_boundary(end) {
        end -= 1;
    }
    let cut = collapsed[..end].trim_end().to_string();
    if cut.is_empty() {
        "Untitled".into()
    } else {
        cut
    }
}

/// Text node content: control characters become spaces (a text box is not a code editor).
fn clean_text(raw: &str) -> String {
    raw.chars().map(|c| if c.is_control() { ' ' } else { c }).collect()
}

fn marks_json(marks: &[String], href: Option<&str>) -> Fallible<Vec<Value>> {
    // §8: each mark at most once, in rank order strong, em, underline, strike, link, font_family,
    // font_size, text_color, highlight.
    let has = |m: &str| marks.iter().any(|x| x == m);
    for m in marks {
        if !matches!(m.as_str(), "strong" | "em" | "underline" | "strike" | "mono" | "muted") {
            return Err(format!("unknown mark {m:?}"));
        }
    }
    let mut out = vec![];
    if has("strong") {
        out.push(json!({"type": "strong"}));
    }
    if has("em") {
        out.push(json!({"type": "em"}));
    }
    if has("underline") {
        out.push(json!({"type": "underline"}));
    }
    if has("strike") {
        out.push(json!({"type": "strike"}));
    }
    if let Some(h) = href {
        out.push(json!({"type": "link", "attrs": {"href": web_href(h)?, "title": null}}));
    }
    if has("mono") {
        out.push(json!({"type": "font_family", "attrs": {"key": MONO}}));
    }
    if has("muted") {
        out.push(json!({"type": "text_color", "attrs": {"color": MUTED}}));
    }
    Ok(out)
}

/// §8 refuses `javascript:`, `data:`, `vbscript:` and `blob:`; this is stricter and allows only
/// the schemes a book's own links use.
fn web_href(raw: &str) -> Fallible<String> {
    let h = raw.trim();
    let lower = h.to_ascii_lowercase();
    let ok = (lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:"))
        && !h.chars().any(|c| c.is_control() || c.is_whitespace());
    if ok {
        Ok(h.to_string())
    } else {
        Err(format!("not a web link: {raw:?}"))
    }
}

struct Linker<'a> {
    canvases: &'a HashMap<String, (String, String)>,
    links: usize,
}

impl Linker<'_> {
    fn inline(&mut self, spans: &[Span]) -> Fallible<Vec<Value>> {
        let mut out = vec![];
        for span in spans {
            match span {
                Span::Text { text, marks, href } => {
                    let t = clean_text(text);
                    if !t.is_empty() {
                        out.push(payload::text(&t, marks_json(marks, href.as_deref())?));
                    }
                }
                Span::Link { link, label } => {
                    let (canvas, _) = self
                        .canvases
                        .get(&link.page)
                        .ok_or_else(|| format!("a link points at page {:?}, which is not in the document", link.page))?;
                    out.push(json!({
                        "type": "notebook_link",
                        "attrs": {
                            "canvasId": canvas,
                            "labelSnapshot": clean_text(label),
                            "notebookId": "",
                            "notebookLabelSnapshot": "",
                        }
                    }));
                    self.links += 1;
                }
            }
        }
        Ok(out)
    }

    fn block(&mut self, block: &Block) -> Fallible<Value> {
        Ok(match block {
            Block::Heading { level, spans } => payload::heading((*level).clamp(1, 3), self.inline(spans)?),
            Block::Paragraph { align, spans } => {
                let content = self.inline(spans)?;
                let mut p = json!({"type": "paragraph"});
                if let Some(a) = align {
                    if !matches!(a.as_str(), "left" | "center" | "right" | "justify") {
                        return Err(format!("unknown alignment {a:?}"));
                    }
                    p["attrs"] = json!({"align": a});
                }
                if !content.is_empty() {
                    p["content"] = Value::Array(content);
                }
                p
            }
            Block::List { ordered, start, items } => {
                let mut list_items = vec![];
                for item in items {
                    let content = self.inline(item.spans())?;
                    let para = if content.is_empty() {
                        json!({"type": "paragraph"})
                    } else {
                        json!({"type": "paragraph", "content": content})
                    };
                    let mut children = vec![para];
                    for list in item.lists() {
                        if !matches!(list, Block::List { .. }) {
                            return Err("only lists can be nested in a list item".into());
                        }
                        children.push(self.block(list)?);
                    }
                    list_items.push(json!({"type": "list_item", "content": children}));
                }
                if list_items.is_empty() {
                    list_items.push(json!({"type": "list_item", "content": [{"type": "paragraph"}]}));
                }
                match (ordered, start) {
                    (true, Some(n)) if *n > 1 => {
                        json!({"type": "ordered_list", "attrs": {"order": n}, "content": list_items})
                    }
                    (true, _) => json!({"type": "ordered_list", "content": list_items}),
                    _ => json!({"type": "bullet_list", "content": list_items}),
                }
            }
        })
    }
}

fn span_chars(spans: &[Span]) -> usize {
    spans
        .iter()
        .map(|s| match s {
            Span::Text { text, .. } => text.chars().count(),
            Span::Link { label, .. } => label.chars().count() + 2,
        })
        .sum()
}

/// A text box tall enough for its content at DunneNote's default size (about 95 characters a line
/// at 720 px, 26 px a line). DunneNote does not size boxes to their content when it opens a
/// notebook, so a box that is too short would hide text behind a scroll.
pub fn frame_for(blocks: &[Block]) -> Frame {
    fn height(b: &Block, indent: usize) -> i64 {
        let lines_for = |chars: usize| (chars.max(1) as i64 + 94) / 95;
        match b {
            Block::Heading { level, spans } => lines_for(span_chars(spans) * if *level == 1 { 2 } else { 1 }) * 40 + 16,
            Block::Paragraph { spans, .. } => lines_for(span_chars(spans)) * 26 + 14,
            // Each level of nesting indents about four characters more.
            Block::List { items, .. } => {
                items
                    .iter()
                    .map(|i| {
                        lines_for(span_chars(i.spans()) + 4 * (indent + 1)) * 26
                            + 6
                            + i.lists().iter().map(|l| height(l, indent + 1) - 14).sum::<i64>()
                    })
                    .sum::<i64>()
                    + 14
            }
        }
    }
    let height = 40 + blocks.iter().map(|b| height(b, 0)).sum::<i64>();
    Frame::new(Frame::PAGE_TEXT.x, Frame::PAGE_TEXT.y, TEXT_WIDTH, height.max(Frame::PAGE_TEXT.height))
}

fn meta_text(v: &str) -> Option<MetaValue> {
    let t: String = v.trim().chars().filter(|c| *c != '\0').take(MAX_META_CHARS).collect();
    let t = t.trim().to_string();
    (!t.is_empty()).then_some(MetaValue::Text(t))
}

/// Writes `doc` as a new notebook at `out` (which must not exist and must end in `.dunnenote`).
/// On any failure the folder this call created is removed, so nothing half-written is left.
pub fn write_notebook(doc: &Doc, out: &Path) -> Fallible<Summary> {
    if doc.version != DOC_VERSION {
        return Err(format!("unsupported document version {} (this exporter reads {DOC_VERSION})", doc.version));
    }
    if out.exists() {
        return Err(format!("{} already exists", out.display()));
    }
    let result = write_inner(doc, out);
    if result.is_err() && out.exists() {
        let _ = std::fs::remove_dir_all(out);
    }
    result
}

fn write_inner(doc: &Doc, out: &Path) -> Fallible<Summary> {
    let mut nb = Notebook::create(out, Some(&clean_name(&doc.notebook.name))).map_err(err)?;
    let root = nb.notebook_node().map_err(err)?.id;
    let source = doc.meta_source.as_str();

    let (pages, links) = nb
        .write(|w| {
            let wrap = |e: String| dunnenote_format::Error::Invalid(e);
            // Pass 1: every section, page and (empty) text box, so links can name any page.
            let mut canvases: HashMap<String, (String, String)> = HashMap::new();
            let mut order: Vec<(&PageSpec, String, String)> = vec![];
            for section in &doc.sections {
                let sid = w.add_section(&root, &clean_name(&section.name), At::End)?;
                for page in &section.pages {
                    let pid = w.add_page(&sid, &clean_name(&page.name), At::End)?;
                    let cid = w.add_rich_text(&pid, frame_for(&page.blocks), None, &Settings::new())?;
                    if canvases.insert(page.key.clone(), (cid.clone(), pid.clone())).is_some() {
                        return Err(wrap(format!("two pages share the key {:?}", page.key)));
                    }
                    order.push((page, pid, cid));
                }
            }
            // Pass 2: the documents, tags and metadata.
            let mut linker = Linker { canvases: &canvases, links: 0 };
            for (page, pid, cid) in &order {
                let mut blocks = vec![];
                for b in &page.blocks {
                    blocks.push(linker.block(b).map_err(wrap)?);
                }
                if blocks.is_empty() {
                    blocks.push(json!({"type": "paragraph"}));
                }
                w.set_rich_text(cid, &payload::doc(blocks))?;
                for (k, v) in &page.meta {
                    if let Some(val) = meta_text(v) {
                        w.set_meta("node", pid, k, &val, source)?;
                    }
                }
                for t in &page.tags {
                    let tag = w.tag(t)?;
                    w.apply_tag(&tag, "node", pid)?;
                }
            }
            for (k, v) in &doc.notebook.meta {
                if let Some(val) = meta_text(v) {
                    w.set_meta("node", &root, k, &val, source)?;
                }
            }
            for t in &doc.notebook.tags {
                let tag = w.tag(t)?;
                w.apply_tag(&tag, "node", &root)?;
            }
            Ok((order.len(), linker.links))
        })
        .map_err(err)?;

    let report = verify(&nb, VerifyLevel::Full).map_err(err)?;
    let findings: Vec<String> = report
        .findings
        .iter()
        .filter(|f| f.severity != dunnenote_format::Severity::Info)
        .map(|f| format!("{:?} {}: {}", f.severity, f.check, f.detail))
        .collect();
    if !findings.is_empty() {
        return Err(format!("the written notebook did not pass its check: {}", findings.join("; ")));
    }
    Ok(Summary {
        notebook_id: nb.manifest().notebook_id.clone(),
        sections: doc.sections.len(),
        pages,
        links,
        checks_run: report.checks_run,
        findings,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Doc {
        serde_json::from_value(json!({
            "version": 1,
            "metaSource": "enrich:dunnelens",
            "notebook": {"name": "A Book\nTitle", "meta": [["author", "Ana Ñúñez"], ["generator", "DunneLens 1.2.0"]], "tags": ["DunneLens"]},
            "sections": [
                {"name": "Lens Reading", "pages": [{
                    "key": "lens:1", "name": "One", "tags": ["DunneLens/Lens Reading"], "meta": [["generator", "DunneLens 1.2.0"]],
                    "blocks": [
                        {"type": "heading", "level": 1, "spans": [{"text": "One"}]},
                        {"type": "paragraph", "spans": [{"text": "A notice.", "marks": ["em", "muted"]}]},
                        {"type": "paragraph", "spans": [
                            {"text": "A sourced sentence."}, {"text": " "}, {"link": {"page": "src:1"}, "label": "Source: I ¶1"},
                            {"text": " An unsourced one.", "marks": ["muted"]}
                        ]}
                    ]
                }]},
                {"name": "Original text", "pages": [{
                    "key": "src:1", "name": "I",
                    "blocks": [
                        {"type": "heading", "level": 4, "spans": [{"text": "I"}]},
                        {"type": "paragraph", "spans": [{"text": "Bold", "marks": ["strong"]}, {"text": " and x\u{7} = 1", "marks": ["mono"]}]},
                        {"type": "paragraph", "spans": [{"text": "Driscoll 2007", "marks": ["em"], "href": "https://example.org/a?b=1"}]},
                        {"type": "list", "ordered": true, "items": [
                            {"spans": [{"text": "first"}], "lists": [{"type": "list", "items": [[{"text": "nested"}]]}]},
                            []
                        ]},
                        {"type": "list", "ordered": true, "start": 3, "items": [[{"text": "third"}]]},
                        {"type": "paragraph", "align": "center", "spans": [{"text": "* * *"}]},
                        {"type": "paragraph", "spans": []}
                    ]
                }]}
            ]
        }))
        .unwrap()
    }

    #[test]
    fn writes_a_notebook_that_passes_the_full_check() {
        let dir = tempfile_dir();
        let out = dir.join("Book.dunnenote");
        let s = write_notebook(&sample(), &out).unwrap();
        assert_eq!((s.sections, s.pages, s.links), (2, 2, 1));
        assert!(s.findings.is_empty());

        let nb = Notebook::open(&out).unwrap();
        assert_eq!(nb.notebook_node().unwrap().name, "A Book Title");
        let lens = nb.pages().unwrap().into_iter().find(|p| p.name == "One").unwrap();
        let canvas = &nb.canvases(&lens.id).unwrap()[0];
        let text = nb.rich_text(&canvas.id).unwrap().unwrap();
        let data = serde_json::to_string(&text.doc).unwrap();
        assert!(data.contains("notebook_link"), "{data}");
        assert!(data.contains(MUTED));

        // A nested list sits inside the item it belongs to, after the item's paragraph.
        let src = nb.pages().unwrap().into_iter().find(|p| p.name == "I").unwrap();
        let canvas = &nb.canvases(&src.id).unwrap()[0];
        let doc = nb.rich_text(&canvas.id).unwrap().unwrap().doc;
        let list = doc["content"].as_array().unwrap().iter().find(|b| b["type"] == "ordered_list").unwrap();
        let first = &list["content"][0]["content"];
        assert_eq!(first[0]["content"][0]["text"], "first");
        assert_eq!(first[1]["type"], "bullet_list");
        assert_eq!(first[1]["content"][0]["content"][0]["content"][0]["text"], "nested");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn web_links_carry_a_link_mark_and_only_web_schemes_pass() {
        let marks = marks_json(&["em".into(), "strong".into()], Some("https://example.org/x")).unwrap();
        assert_eq!(
            marks,
            vec![json!({"type": "strong"}), json!({"type": "em"}), json!({"type": "link", "attrs": {"href": "https://example.org/x", "title": null}})],
            "rank order: strong, em, link"
        );
        for bad in ["javascript:alert(1)", "data:text/html,x", "assets/fig.png", "https://a b", ""] {
            assert!(marks_json(&[], Some(bad)).is_err(), "{bad:?} must be refused");
        }
        assert!(marks_json(&[], Some("MAILTO:a@example.org")).is_ok());
    }

    #[test]
    fn underline_marks_the_readers_words_in_rank_order() {
        let marks = marks_json(&["strike".into(), "underline".into(), "em".into()], None).unwrap();
        assert_eq!(
            marks,
            vec![json!({"type": "em"}), json!({"type": "underline"}), json!({"type": "strike"})],
            "rank order: em, underline, strike"
        );
        assert!(marks_json(&["ins".into()], None).is_err(), "the model's 'ins' is mapped by Node, never passed");
    }

    #[test]
    fn a_link_to_a_missing_page_fails_and_leaves_nothing() {
        let mut doc = sample();
        doc.sections[1].pages[0].key = "src:other".into();
        let dir = tempfile_dir();
        let out = dir.join("Bad.dunnenote");
        let e = write_notebook(&doc, &out).unwrap_err();
        assert!(e.contains("src:1"), "{e}");
        assert!(!out.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn refuses_an_existing_folder_and_another_version() {
        let dir = tempfile_dir();
        let out = dir.join("Here.dunnenote");
        std::fs::create_dir(&out).unwrap();
        assert!(write_notebook(&sample(), &out).unwrap_err().contains("already exists"));
        assert!(out.exists(), "an existing folder is never removed");
        let mut doc = sample();
        doc.version = 2;
        assert!(write_notebook(&doc, &dir.join("V.dunnenote")).unwrap_err().contains("version"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn names_follow_the_format_rules() {
        assert_eq!(clean_name("  a\r\nb\0c  "), "a bc");
        assert_eq!(clean_name("\n"), "Untitled");
        let long = "é".repeat(200);
        let cut = clean_name(&long);
        assert!(cut.len() <= 255 && cut.chars().all(|c| c == 'é'));
    }

    #[test]
    fn frames_grow_with_their_text() {
        let short = frame_for(&sample().sections[0].pages[0].blocks);
        let long_doc: Vec<Block> = (0..200)
            .map(|_| Block::Paragraph { align: None, spans: vec![Span::Text { text: "word ".repeat(60), marks: vec![], href: None }] })
            .collect();
        let long = frame_for(&long_doc);
        assert_eq!(short.width, 720);
        assert!(long.height > short.height * 10);
    }

    fn tempfile_dir() -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("dl-notebook-test-{}-{}", std::process::id(), uuid_like()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn uuid_like() -> u128 {
        use std::time::{SystemTime, UNIX_EPOCH};
        SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
    }
}
