//! Tests only: a small in-memory ZIP writer (synthetic archives; no files).
//!
//! It is not a real archive writer: the aim is to produce **deliberately corrupt**
//! archives (lying sizes, fake flags, hostile names) alongside legitimate files.

use std::io::Write;

use flate2::Compression;
use flate2::write::DeflateEncoder;

struct Pending {
    name: Vec<u8>,
    flags: u16,
    method: u16,
    crc32: u32,
    compressed_size: u32,
    size: u32,
    data: Vec<u8>,
}

/// In-memory ZIP builder.
#[derive(Default)]
pub struct ZipBuilder {
    entries: Vec<Pending>,
}

fn crc(data: &[u8]) -> u32 {
    let mut hasher = crc32fast::Hasher::new();
    hasher.update(data);
    hasher.finalize()
}

fn deflate(data: &[u8]) -> Vec<u8> {
    let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
    encoder.write_all(data).expect("deflate write");
    encoder.finish().expect("deflate finish")
}

impl ZipBuilder {
    pub fn new() -> Self {
        Self::default()
    }

    /// STORE entry.
    pub fn stored(&mut self, name: &str, data: &[u8]) {
        self.raw(name, 0, 0, data);
    }

    /// DEFLATE entry.
    pub fn deflated(&mut self, name: &str, data: &[u8]) {
        let compressed = deflate(data);
        self.entries.push(Pending {
            name: name.as_bytes().to_vec(),
            flags: 0,
            method: 8,
            crc32: crc(data),
            compressed_size: compressed.len() as u32,
            size: data.len() as u32,
            data: compressed,
        });
    }

    /// Raw entry with the given flag/method (data is written as is; CRC from the data).
    pub fn raw(&mut self, name: &str, flags: u16, method: u16, data: &[u8]) {
        self.entries.push(Pending {
            name: name.as_bytes().to_vec(),
            flags,
            method,
            crc32: crc(data),
            compressed_size: data.len() as u32,
            size: data.len() as u32,
            data: data.to_vec(),
        });
    }

    /// DEFLATE entry whose real stream is `real` but which declares `declared` size in the central directory.
    pub fn lying_deflate(&mut self, name: &str, real: &[u8], declared: u32) {
        let compressed = deflate(real);
        self.entries.push(Pending {
            name: name.as_bytes().to_vec(),
            flags: 0,
            method: 8,
            crc32: crc(real),
            compressed_size: compressed.len() as u32,
            size: declared,
            data: compressed,
        });
    }

    /// STORE entry that carries no data and only declares `size` (for directory-reading limits).
    pub fn forged_size(&mut self, name: &str, size: u32) {
        self.entries.push(Pending {
            name: name.as_bytes().to_vec(),
            flags: 0,
            method: 0,
            crc32: 0,
            compressed_size: size,
            size,
            data: Vec::new(),
        });
    }

    /// Archive bytes (local headers + central directory + EOCD).
    pub fn finish(&self) -> Vec<u8> {
        let mut out = Vec::new();
        let mut offsets = Vec::new();
        for entry in &self.entries {
            offsets.push(out.len() as u32);
            out.extend_from_slice(b"PK\x03\x04");
            out.extend_from_slice(&20u16.to_le_bytes()); // version
            out.extend_from_slice(&entry.flags.to_le_bytes());
            out.extend_from_slice(&entry.method.to_le_bytes());
            out.extend_from_slice(&[0u8; 4]); // time/date
            out.extend_from_slice(&entry.crc32.to_le_bytes());
            out.extend_from_slice(&entry.compressed_size.to_le_bytes());
            out.extend_from_slice(&entry.size.to_le_bytes());
            out.extend_from_slice(&(entry.name.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes()); // extra field
            out.extend_from_slice(&entry.name);
            out.extend_from_slice(&entry.data);
        }
        let central_start = out.len() as u32;
        for (entry, offset) in self.entries.iter().zip(&offsets) {
            out.extend_from_slice(b"PK\x01\x02");
            out.extend_from_slice(&20u16.to_le_bytes()); // made by
            out.extend_from_slice(&20u16.to_le_bytes()); // needed
            out.extend_from_slice(&entry.flags.to_le_bytes());
            out.extend_from_slice(&entry.method.to_le_bytes());
            out.extend_from_slice(&[0u8; 4]);
            out.extend_from_slice(&entry.crc32.to_le_bytes());
            out.extend_from_slice(&entry.compressed_size.to_le_bytes());
            out.extend_from_slice(&entry.size.to_le_bytes());
            out.extend_from_slice(&(entry.name.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes()); // extra
            out.extend_from_slice(&0u16.to_le_bytes()); // comment
            out.extend_from_slice(&0u16.to_le_bytes()); // disk
            out.extend_from_slice(&0u16.to_le_bytes()); // internal attributes
            out.extend_from_slice(&0u32.to_le_bytes()); // external attributes
            out.extend_from_slice(&offset.to_le_bytes());
            out.extend_from_slice(&entry.name);
        }
        let central_size = out.len() as u32 - central_start;
        out.extend_from_slice(b"PK\x05\x06");
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&(self.entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&(self.entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&central_size.to_le_bytes());
        out.extend_from_slice(&central_start.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }
}

/// An archive whose single entry declares `size` bytes (carrying no data).
pub fn hostile_zip_with_declared_size(size: u64) -> Vec<u8> {
    let mut builder = ZipBuilder::new();
    builder.forged_size("huge.png", size as u32);
    builder.finish()
}

/// Smallest valid PNG (1×1) — fake page image.
pub fn tiny_png() -> Vec<u8> {
    // Canonical 1×1 opaque red PNG.
    vec![
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
        0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90,
        0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63, 0xf8,
        0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00,
        0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]
}

// ------------------------------------------------------------------ RAR (tests only)

/// RAR format version (`finish`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RarVersion {
    /// RAR 1.5–4.x format (`Rar!\x1A\x07\x00`).
    Rar4,
    /// RAR 5.0 format (`Rar!\x1A\x07\x01\x00`).
    Rar5,
}

struct RarEntry {
    name: String,
    data: Vec<u8>,
    directory: bool,
    encrypted: bool,
    declared: Option<u64>,
}

/// In-memory **STORE** (uncompressed) RAR writer: produces test archives only.
///
/// It is not a real RAR archiver and does not contain the RAR compression algorithm (the UnRAR
/// license forbids it); it only builds the header layout from bytes. The layout was hand-written
/// from RARLAB's published "RAR 4.x / RAR 5.0 archive format" technical notes:
///
/// - RAR5: signature, then consecutive blocks `CRC32 | size(vint) | type | flags | …`; main header (1),
///   file header (2; data area = packed size), end of archive (5). The CRC32 is computed from the header's
///   size field to its end.
/// - RAR4: signature, main header (0x73), file header (0x74; method 0x30 = store), end of
///   archive (0x7B). The header CRC is the low 16 bits of the CRC32 from the type byte to the end of the header.
///
/// For deliberately corrupt inputs: [`RarBuilder::encrypted_file`], [`RarBuilder::volume`],
/// [`RarBuilder::declare_size`].
#[derive(Default)]
pub struct RarBuilder {
    entries: Vec<RarEntry>,
    volume: bool,
}

fn rar5_vint(mut value: u64) -> Vec<u8> {
    let mut out = Vec::new();
    loop {
        let byte = (value & 0x7F) as u8;
        value >>= 7;
        if value == 0 {
            out.push(byte);
            return out;
        }
        out.push(byte | 0x80);
    }
}

/// RAR5 block: `CRC32 | size | type | flags | [extra size] | [data size] | body | extra area | data`.
fn rar5_block(header_type: u64, body: &[u8], extra: Option<&[u8]>, data: Option<&[u8]>) -> Vec<u8> {
    let mut flags = 0u64;
    if extra.is_some() {
        flags |= 0x1;
    }
    if data.is_some() {
        flags |= 0x2;
    }
    let mut content = rar5_vint(header_type);
    content.extend(rar5_vint(flags));
    if let Some(extra) = extra {
        content.extend(rar5_vint(extra.len() as u64));
    }
    if let Some(data) = data {
        content.extend(rar5_vint(data.len() as u64));
    }
    content.extend_from_slice(body);
    if let Some(extra) = extra {
        content.extend_from_slice(extra);
    }
    let mut covered = rar5_vint(content.len() as u64);
    covered.extend_from_slice(&content);
    let mut out = crc(&covered).to_le_bytes().to_vec();
    out.extend(covered);
    if let Some(data) = data {
        out.extend_from_slice(data);
    }
    out
}

/// RAR4 block: `CRC16 | type | flags | size | body` (size = this block's header length).
fn rar4_block(header_type: u8, flags: u16, body: &[u8]) -> Vec<u8> {
    let size = (7 + body.len()) as u16;
    let mut covered = vec![header_type];
    covered.extend_from_slice(&flags.to_le_bytes());
    covered.extend_from_slice(&size.to_le_bytes());
    covered.extend_from_slice(body);
    let mut out = ((crc(&covered) & 0xFFFF) as u16).to_le_bytes().to_vec();
    out.extend(covered);
    out
}

impl RarBuilder {
    pub fn new() -> Self {
        Self::default()
    }

    /// Uncompressed file entry.
    pub fn file(&mut self, name: &str, data: &[u8]) {
        self.entries.push(RarEntry {
            name: name.to_owned(),
            data: data.to_vec(),
            directory: false,
            encrypted: false,
            declared: None,
        });
    }

    /// Directory entry.
    pub fn directory(&mut self, name: &str) {
        self.entries.push(RarEntry {
            name: name.to_owned(),
            data: Vec::new(),
            directory: true,
            encrypted: false,
            declared: None,
        });
    }

    /// File marked encrypted (needs a password; data cannot be opened, only the header is read).
    pub fn encrypted_file(&mut self, name: &str, data: &[u8]) {
        self.entries.push(RarEntry {
            name: name.to_owned(),
            data: data.to_vec(),
            directory: false,
            encrypted: true,
            declared: None,
        });
    }

    /// Marks it as multi-volume (first volume).
    pub fn volume(&mut self) {
        self.volume = true;
    }

    /// Changes the uncompressed size declared in the header of entry `name` (limit tests).
    pub fn declare_size(&mut self, name: &str, size: u64) {
        for entry in self.entries.iter_mut().filter(|entry| entry.name == name) {
            entry.declared = Some(size);
        }
    }

    /// Archive bytes.
    pub fn finish(&self, version: RarVersion) -> Vec<u8> {
        match version {
            RarVersion::Rar4 => self.finish_rar4(),
            RarVersion::Rar5 => self.finish_rar5(),
        }
    }

    fn finish_rar5(&self) -> Vec<u8> {
        let mut out = b"Rar!\x1A\x07\x01\x00".to_vec();
        // Main header: archive flags (0x1 = volume).
        out.extend(rar5_block(
            1,
            &rar5_vint(u64::from(self.volume)),
            None,
            None,
        ));
        for entry in &self.entries {
            let unpacked = entry.declared.unwrap_or(entry.data.len() as u64);
            let mut body = Vec::new();
            // File flags: 0x1 directory, 0x4 has CRC32.
            let file_flags: u64 = if entry.directory { 0x1 } else { 0x4 };
            body.extend(rar5_vint(file_flags));
            body.extend(rar5_vint(if entry.directory { 0 } else { unpacked }));
            body.extend(rar5_vint(0)); // attributes
            if !entry.directory {
                body.extend_from_slice(&crc(&entry.data).to_le_bytes());
            }
            body.extend(rar5_vint(0)); // compression: version 0, method 0 (store)
            body.extend(rar5_vint(1)); // host OS: Unix (separator `/`)
            body.extend(rar5_vint(entry.name.len() as u64));
            body.extend_from_slice(entry.name.as_bytes());
            let extra = entry.encrypted.then(|| {
                // Type 1 = file encryption record: version 0, flags 0, KDF count, salt, IV.
                let mut record = rar5_vint(1);
                record.extend(rar5_vint(0));
                record.extend(rar5_vint(0));
                record.push(15);
                record.extend_from_slice(&[7u8; 16]);
                record.extend_from_slice(&[9u8; 16]);
                let mut with_size = rar5_vint(record.len() as u64);
                with_size.extend(record);
                with_size
            });
            let data = (!entry.directory).then_some(entry.data.as_slice());
            out.extend(rar5_block(2, &body, extra.as_deref(), data));
        }
        // End of archive: flag 0x1 = a next volume exists.
        out.extend(rar5_block(
            5,
            &rar5_vint(u64::from(self.volume)),
            None,
            None,
        ));
        out
    }

    fn finish_rar4(&self) -> Vec<u8> {
        let mut out = b"Rar!\x1A\x07\x00".to_vec();
        // Main header: 0x0001 volume, 0x0100 first volume; body = 2 + 4 reserved bytes.
        let main_flags: u16 = if self.volume { 0x0101 } else { 0 };
        out.extend(rar4_block(0x73, main_flags, &[0u8; 6]));
        for entry in &self.entries {
            let unpacked = entry.declared.unwrap_or(entry.data.len() as u64) as u32;
            let packed = if entry.directory {
                0
            } else {
                entry.data.len() as u32
            };
            // 0x8000: has extra size field; 0x04: encrypted; dictionary bits 0xE0: directory.
            let mut flags: u16 = 0x8000;
            if entry.encrypted {
                flags |= 0x0004;
            }
            if entry.directory {
                flags |= 0x00E0;
            }
            let mut body = Vec::new();
            body.extend_from_slice(&packed.to_le_bytes());
            body.extend_from_slice(&(if entry.directory { 0 } else { unpacked }).to_le_bytes());
            body.push(3); // host OS: Unix
            body.extend_from_slice(&crc(&entry.data).to_le_bytes());
            body.extend_from_slice(&0u32.to_le_bytes()); // DOS time
            body.push(29); // version needed to extract
            body.push(0x30); // method: store
            body.extend_from_slice(&(entry.name.len() as u16).to_le_bytes());
            body.extend_from_slice(&0u32.to_le_bytes()); // attributes
            body.extend_from_slice(entry.name.as_bytes());
            out.extend(rar4_block(0x74, flags, &body));
            if !entry.directory {
                out.extend_from_slice(&entry.data);
            }
        }
        out.extend(rar4_block(0x7B, 0x4000, &[]));
        out
    }
}

// ------------------------------------------------------------------ DOCX (tests only)

/// Minimal valid DOCX: `[Content_Types].xml`, `_rels/.rels`, `word/document.xml` (the body is placed
/// inside `body`) and `extra` additional parts (`(path, content)`; e.g. styles, footnotes).
pub fn docx_bytes(body: &str, extra: &[(&str, &str)]) -> Vec<u8> {
    let mut builder = ZipBuilder::new();
    builder.deflated(
        "[Content_Types].xml",
        br#"<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>"#,
    );
    builder.deflated(
        "_rels/.rels",
        br#"<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#,
    );
    let document = format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>{body}</w:body></w:document>"#
    );
    builder.deflated("word/document.xml", document.as_bytes());
    for (name, content) in extra {
        builder.deflated(name, content.as_bytes());
    }
    builder.finish()
}
