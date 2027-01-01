//! `dunnelens-notebook`: writes one DunneLens book as a DunneNote notebook.
//!
//!     dunnelens-notebook --out <Book.dunnenote>  < document.json
//!
//! The backend (`backend/services/export/notebookExportService.js`) builds the document and runs
//! this program; docs/DUNNENOTE_EXPORT.md describes the document. On success it prints one line of
//! JSON (`{"ok":true,...}`) and exits 0. On failure it prints `{"ok":false,"error":...}`, exits 1,
//! and leaves no notebook behind.

mod export;

use std::io::Read;
use std::path::PathBuf;

/// Largest document read from stdin. A long book's text is a few MiB; DunneNote's own payload
/// limit is 8 MiB per text box.
const MAX_INPUT: u64 = 256 * 1024 * 1024;

fn run() -> Result<export::Summary, String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let out = match args.as_slice() {
        [flag, path] if flag == "--out" => PathBuf::from(path),
        [flag] if flag == "--version" => {
            println!("dunnelens-notebook {} (DunneNote Format 0.{})", env!("CARGO_PKG_VERSION"), dunnenote_format::SCHEMA_VERSION);
            std::process::exit(0);
        }
        _ => return Err("usage: dunnelens-notebook --out <Book.dunnenote> < document.json".into()),
    };
    let mut input = String::new();
    std::io::stdin()
        .take(MAX_INPUT + 1)
        .read_to_string(&mut input)
        .map_err(|e| format!("could not read the document: {e}"))?;
    if input.len() as u64 > MAX_INPUT {
        return Err("the document is too large".into());
    }
    let doc: export::Doc = serde_json::from_str(&input).map_err(|e| format!("not a valid document: {e}"))?;
    export::write_notebook(&doc, &out)
}

fn main() {
    match run() {
        Ok(summary) => {
            let mut v = serde_json::to_value(&summary).unwrap_or_default();
            v["ok"] = serde_json::Value::Bool(true);
            println!("{v}");
        }
        Err(e) => {
            println!("{}", serde_json::json!({ "ok": false, "error": e }));
            std::process::exit(1);
        }
    }
}
