//! A minimal, safe ZIP reader (read-only; for CBZ).
//!
//! Why our own reader: the `zip` crate was unavailable under the offline lock and CBZ's needs are
//! narrow (central directory + single-entry reading). This module carries the security rules
//! directly:
//!
//! - Nothing is extracted to disk; entries are read in memory, **one at a time**
//!   (so path traversal/zip-slip is neutralized; name safety is additionally
//!   checked in the CBZ layer).
//! - The entry count, central directory size, per-entry and total uncompressed size,
//!   and compression ratio are bounded; the limits are applied **during parsing** (before
//!   allocating memory).
//! - While extracting, `Read::take(declared + 1)` keeps the declared size from being exceeded;
//!   CRC-32 is verified; the local header name must match the central directory.
//! - Encrypted entries, ZIP64, multi-part archives and methods other than DEFLATE/STORE
//!   give `UnsupportedArchive` (not skipped silently).

use std::io::{Read, Seek, SeekFrom};

use crc32fast::Hasher;
use flate2::read::DeflateDecoder;

use crate::AdapterError;

/// Maximum entries in an archive (10,000).
pub const MAX_ENTRIES: usize = 10_000;
/// Maximum byte size of the central directory.
pub const MAX_CENTRAL_DIRECTORY_BYTES: u64 = 16 * 1024 * 1024;
/// Maximum uncompressed size of a single entry (the page-image limit).
pub const MAX_ENTRY_BYTES: u64 = 64 * 1024 * 1024;
/// Upper bound on the sum of declared uncompressed sizes.
pub const MAX_TOTAL_BYTES: u64 = 8 * 1024 * 1024 * 1024;
/// Upper bound on the uncompressed/compressed ratio for a DEFLATE entry (the DEFLATE ceiling is ~1032:1;
/// image entries are already compressed, a legitimate ratio does not exceed a few).
pub const MAX_RATIO: u64 = 250;
/// The ratio check does not apply to entries below this size (small texts).
pub const RATIO_FLOOR_BYTES: u64 = 1024 * 1024;

const EOCD_SIGNATURE: [u8; 4] = *b"PK\x05\x06";
const CENTRAL_SIGNATURE: [u8; 4] = *b"PK\x01\x02";
const LOCAL_SIGNATURE: [u8; 4] = *b"PK\x03\x04";
const EOCD_LEN: usize = 22;
const CENTRAL_FIXED_LEN: usize = 46;
const LOCAL_FIXED_LEN: usize = 30;
const METHOD_STORE: u16 = 0;
const METHOD_DEFLATE: u16 = 8;
const FLAG_ENCRYPTED: u16 = 0x0001;

/// Central directory entry.
#[derive(Debug, Clone)]
pub struct ZipEntry {
    /// Display name (UTF-8; decoded lossily if not). Not used for matching.
    pub name: String,
    raw_name: Vec<u8>,
    flags: u16,
    method: u16,
    crc32: u32,
    compressed_size: u64,
    /// Declared uncompressed size.
    pub size: u64,
    header_offset: u64,
}

impl ZipEntry {
    /// If the name ends with `/` it is a folder entry.
    pub fn is_dir(&self) -> bool {
        self.raw_name.last().is_some_and(|byte| *byte == b'/')
    }

    /// Is it encrypted (bit 0)?
    pub fn is_encrypted(&self) -> bool {
        self.flags & FLAG_ENCRYPTED != 0
    }

    /// Declared compressed size.
    pub fn compressed_size(&self) -> u64 {
        self.compressed_size
    }

    /// Checks this entry's size/ratio limits (before reading; allocates no memory).
    pub fn check_limits(&self, max_bytes: u64) -> Result<(), AdapterError> {
        if self.is_encrypted() {
            return Err(AdapterError::UnsupportedArchive("encrypted entry"));
        }
        if self.method != METHOD_STORE && self.method != METHOD_DEFLATE {
            return Err(AdapterError::UnsupportedArchive("compression method"));
        }
        if self.size > max_bytes {
            return Err(AdapterError::LimitExceeded("entry too large"));
        }
        if self.method == METHOD_STORE && self.compressed_size != self.size {
            return Err(AdapterError::InvalidArchive("stored size mismatch"));
        }
        if self.method == METHOD_DEFLATE {
            if self.compressed_size == 0 && self.size > 0 {
                return Err(AdapterError::InvalidArchive("empty compressed data"));
            }
            if self.size > RATIO_FLOOR_BYTES && self.size / self.compressed_size.max(1) > MAX_RATIO
            {
                return Err(AdapterError::LimitExceeded("compression ratio"));
            }
        }
        Ok(())
    }
}

/// The parsed central directory.
#[derive(Debug, Clone)]
pub struct ZipIndex {
    entries: Vec<ZipEntry>,
    /// Start offset of the central directory: entry data must end before it.
    central_offset: u64,
}

fn u16_at(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
}

/// Finds the EOCD record at the end of the file: the comment length must fit exactly to the end of the file.
fn find_eocd(tail: &[u8]) -> Option<usize> {
    if tail.len() < EOCD_LEN {
        return None;
    }
    (0..=tail.len() - EOCD_LEN).rev().find(|&at| {
        tail[at..at + 4] == EOCD_SIGNATURE
            && at + EOCD_LEN + usize::from(u16_at(tail, at + 20)) == tail.len()
    })
}

impl ZipIndex {
    /// Reads the central directory and applies the limits.
    pub fn read<R: Read + Seek>(reader: &mut R) -> Result<Self, AdapterError> {
        let length = reader.seek(SeekFrom::End(0))?;
        if length < EOCD_LEN as u64 {
            return Err(AdapterError::InvalidArchive("file too small"));
        }
        let tail_len = length.min(EOCD_LEN as u64 + u64::from(u16::MAX));
        reader.seek(SeekFrom::Start(length - tail_len))?;
        let mut tail = vec![0u8; tail_len as usize];
        reader.read_exact(&mut tail)?;
        let at =
            find_eocd(&tail).ok_or(AdapterError::InvalidArchive("no end of central directory"))?;
        let eocd_offset = length - tail_len + at as u64;
        let record = &tail[at..];

        let disk = u16_at(record, 4);
        let central_disk = u16_at(record, 6);
        let entries_on_disk = u16_at(record, 8);
        let total = u16_at(record, 10);
        let central_size = u32_at(record, 12);
        let central_offset = u32_at(record, 16);
        if disk != 0 || central_disk != 0 || entries_on_disk != total {
            return Err(AdapterError::UnsupportedArchive("multi-volume archive"));
        }
        if total == u16::MAX || central_size == u32::MAX || central_offset == u32::MAX {
            return Err(AdapterError::UnsupportedArchive("zip64"));
        }
        let total = usize::from(total);
        if total > MAX_ENTRIES {
            return Err(AdapterError::LimitExceeded("too many entries"));
        }
        let central_size = u64::from(central_size);
        if central_size > MAX_CENTRAL_DIRECTORY_BYTES {
            return Err(AdapterError::LimitExceeded("central directory too large"));
        }
        let central_offset = u64::from(central_offset);
        if central_offset + central_size > eocd_offset {
            return Err(AdapterError::InvalidArchive(
                "central directory out of range",
            ));
        }

        reader.seek(SeekFrom::Start(central_offset))?;
        let mut directory = vec![0u8; central_size as usize];
        reader.read_exact(&mut directory)?;

        let mut entries = Vec::with_capacity(total);
        let mut position = 0usize;
        let mut declared_total: u64 = 0;
        for _ in 0..total {
            if position + CENTRAL_FIXED_LEN > directory.len() {
                return Err(AdapterError::InvalidArchive("truncated central directory"));
            }
            let head = &directory[position..];
            if head[..4] != CENTRAL_SIGNATURE {
                return Err(AdapterError::InvalidArchive("bad central directory entry"));
            }
            let flags = u16_at(head, 8);
            let method = u16_at(head, 10);
            let crc32 = u32_at(head, 16);
            let compressed_size = u32_at(head, 20);
            let size = u32_at(head, 24);
            let name_len = usize::from(u16_at(head, 28));
            let extra_len = usize::from(u16_at(head, 30));
            let comment_len = usize::from(u16_at(head, 32));
            let header_offset = u32_at(head, 42);
            let end = position + CENTRAL_FIXED_LEN + name_len + extra_len + comment_len;
            if end > directory.len() {
                return Err(AdapterError::InvalidArchive("truncated central directory"));
            }
            if compressed_size == u32::MAX || size == u32::MAX || header_offset == u32::MAX {
                return Err(AdapterError::UnsupportedArchive("zip64 entry"));
            }
            let name_start = position + CENTRAL_FIXED_LEN;
            let raw_name = directory[name_start..name_start + name_len].to_vec();
            // The name is for display only; matching is done with raw bytes.
            let name = String::from_utf8_lossy(&raw_name).into_owned();
            declared_total = declared_total.saturating_add(u64::from(size));
            if declared_total > MAX_TOTAL_BYTES {
                return Err(AdapterError::LimitExceeded("total uncompressed size"));
            }
            if u64::from(header_offset) + LOCAL_FIXED_LEN as u64 > central_offset {
                return Err(AdapterError::InvalidArchive("entry offset out of range"));
            }
            entries.push(ZipEntry {
                name,
                raw_name,
                flags,
                method,
                crc32,
                compressed_size: u64::from(compressed_size),
                size: u64::from(size),
                header_offset: u64::from(header_offset),
            });
            position = end;
        }
        Ok(Self {
            entries,
            central_offset,
        })
    }

    /// Central directory entries (in file order).
    pub fn entries(&self) -> &[ZipEntry] {
        &self.entries
    }

    /// Reads an entry in full (limits applied, CRC-32 verified).
    ///
    /// `max_bytes` is the uncompressed-size ceiling for this call (below [`MAX_ENTRY_BYTES`]).
    pub fn read_entry<R: Read + Seek>(
        &self,
        reader: &mut R,
        index: usize,
        max_bytes: u64,
    ) -> Result<Vec<u8>, AdapterError> {
        let entry = self
            .entries
            .get(index)
            .ok_or(AdapterError::PageOutOfRange)?;
        entry.check_limits(max_bytes.min(MAX_ENTRY_BYTES))?;

        reader.seek(SeekFrom::Start(entry.header_offset))?;
        let mut local = [0u8; LOCAL_FIXED_LEN];
        reader.read_exact(&mut local)?;
        if local[..4] != LOCAL_SIGNATURE {
            return Err(AdapterError::InvalidArchive("bad local header"));
        }
        let name_len = usize::from(u16_at(&local, 26));
        let extra_len = u64::from(u16_at(&local, 28));
        if name_len != entry.raw_name.len() {
            return Err(AdapterError::InvalidArchive("local header name mismatch"));
        }
        let mut local_name = vec![0u8; name_len];
        reader.read_exact(&mut local_name)?;
        if local_name != entry.raw_name {
            return Err(AdapterError::InvalidArchive("local header name mismatch"));
        }
        let data_start = entry.header_offset + LOCAL_FIXED_LEN as u64 + name_len as u64 + extra_len;
        let data_end = data_start
            .checked_add(entry.compressed_size)
            .ok_or(AdapterError::InvalidArchive("entry data out of range"))?;
        if data_end > self.central_offset {
            return Err(AdapterError::InvalidArchive("entry data out of range"));
        }
        reader.seek(SeekFrom::Start(data_start))?;

        let expected = entry.size;
        let mut data = Vec::with_capacity(expected.min(RATIO_FLOOR_BYTES) as usize);
        if entry.method == METHOD_STORE {
            (&mut *reader).take(expected).read_to_end(&mut data)?;
        } else {
            let compressed = (&mut *reader).take(entry.compressed_size);
            // `+ 1`: producing more bytes than declared is detected (zip bomb).
            DeflateDecoder::new(compressed)
                .take(expected + 1)
                .read_to_end(&mut data)
                .map_err(|_| AdapterError::InvalidArchive("corrupt compressed data"))?;
        }
        if data.len() as u64 != expected {
            return Err(AdapterError::InvalidArchive("entry size mismatch"));
        }
        let mut hasher = Hasher::new();
        hasher.update(&data);
        if hasher.finalize() != entry.crc32 {
            return Err(AdapterError::InvalidArchive("entry checksum mismatch"));
        }
        Ok(data)
    }
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;
    use crate::testutil::{ZipBuilder, hostile_zip_with_declared_size};

    #[test]
    fn reads_stored_and_deflated_entries() {
        let mut builder = ZipBuilder::new();
        builder.stored("a.txt", b"hello");
        builder.deflated("b.txt", &b"abc".repeat(500));
        let bytes = builder.finish();
        let mut reader = Cursor::new(bytes);
        let index = ZipIndex::read(&mut reader).expect("index");
        assert_eq!(index.entries().len(), 2);
        assert_eq!(
            index.read_entry(&mut reader, 0, MAX_ENTRY_BYTES).unwrap(),
            b"hello"
        );
        assert_eq!(
            index.read_entry(&mut reader, 1, MAX_ENTRY_BYTES).unwrap(),
            b"abc".repeat(500)
        );
    }

    #[test]
    fn rejects_garbage_and_truncated_files() {
        assert!(matches!(
            ZipIndex::read(&mut Cursor::new(b"not a zip at all, just text".to_vec())),
            Err(AdapterError::InvalidArchive(_))
        ));
        assert!(matches!(
            ZipIndex::read(&mut Cursor::new(Vec::new())),
            Err(AdapterError::InvalidArchive(_))
        ));
        let mut builder = ZipBuilder::new();
        builder.stored("a.txt", b"hello");
        let mut bytes = builder.finish();
        bytes.truncate(bytes.len() - 10);
        assert!(ZipIndex::read(&mut Cursor::new(bytes)).is_err());
    }

    #[test]
    fn rejects_a_corrupted_checksum() {
        let mut builder = ZipBuilder::new();
        builder.stored("a.txt", b"hello");
        let mut bytes = builder.finish();
        // Corrupts the first byte of the data (after local header 30 + name 5).
        bytes[30 + 5] ^= 0xff;
        let mut reader = Cursor::new(bytes);
        let index = ZipIndex::read(&mut reader).expect("index");
        assert!(matches!(
            index.read_entry(&mut reader, 0, MAX_ENTRY_BYTES),
            Err(AdapterError::InvalidArchive("entry checksum mismatch"))
        ));
    }

    #[test]
    fn rejects_encrypted_and_unknown_methods() {
        let mut builder = ZipBuilder::new();
        builder.raw("e.bin", 0x0001, METHOD_STORE, b"xx");
        builder.raw("m.bin", 0, 14, b"xx");
        let mut reader = Cursor::new(builder.finish());
        let index = ZipIndex::read(&mut reader).expect("index");
        assert!(matches!(
            index.read_entry(&mut reader, 0, MAX_ENTRY_BYTES),
            Err(AdapterError::UnsupportedArchive("encrypted entry"))
        ));
        assert!(matches!(
            index.read_entry(&mut reader, 1, MAX_ENTRY_BYTES),
            Err(AdapterError::UnsupportedArchive("compression method"))
        ));
    }

    #[test]
    fn rejects_an_oversized_declared_entry_before_reading() {
        let bytes = hostile_zip_with_declared_size(MAX_ENTRY_BYTES + 1);
        let mut reader = Cursor::new(bytes);
        let index = ZipIndex::read(&mut reader).expect("index");
        assert!(matches!(
            index.read_entry(&mut reader, 0, MAX_ENTRY_BYTES),
            Err(AdapterError::LimitExceeded("entry too large"))
        ));
    }

    #[test]
    fn a_deflate_bomb_hits_the_ratio_limit_without_inflating() {
        // 8 MiB of zeros compresses to ~8 KiB with DEFLATE: ratio > 1000.
        let mut builder = ZipBuilder::new();
        builder.deflated("zeros.png", &vec![0u8; 8 * 1024 * 1024]);
        let mut reader = Cursor::new(builder.finish());
        let index = ZipIndex::read(&mut reader).expect("index");
        assert!(matches!(
            index.read_entry(&mut reader, 0, MAX_ENTRY_BYTES),
            Err(AdapterError::LimitExceeded("compression ratio"))
        ));
    }

    #[test]
    fn a_lying_size_cannot_inflate_past_the_declared_size() {
        // The declared size is 10, the real stream produces 5000 bytes: `take(10 + 1)` stops it.
        let mut builder = ZipBuilder::new();
        builder.lying_deflate("lie.bin", &vec![7u8; 5000], 10);
        let mut reader = Cursor::new(builder.finish());
        let index = ZipIndex::read(&mut reader).expect("index");
        assert!(matches!(
            index.read_entry(&mut reader, 0, MAX_ENTRY_BYTES),
            Err(AdapterError::InvalidArchive("entry size mismatch"))
        ));
    }

    #[test]
    fn too_many_entries_and_total_size_are_rejected_at_index_time() {
        let mut builder = ZipBuilder::new();
        for index in 0..=MAX_ENTRIES {
            builder.stored(&format!("{index}.txt"), b"");
        }
        let error = ZipIndex::read(&mut Cursor::new(builder.finish())).unwrap_err();
        // 10,001 entries: a 16-bit counter does not overflow; the limit kicks in.
        assert!(matches!(
            error,
            AdapterError::LimitExceeded("too many entries")
        ));

        let mut big = ZipBuilder::new();
        for index in 0..200 {
            big.forged_size(&format!("{index}.bin"), 60 * 1024 * 1024);
        }
        let error = ZipIndex::read(&mut Cursor::new(big.finish())).unwrap_err();
        assert!(matches!(
            error,
            AdapterError::LimitExceeded("total uncompressed size")
        ));
    }

    #[test]
    fn local_header_name_must_match_the_central_directory() {
        let mut builder = ZipBuilder::new();
        builder.stored("good.txt", b"data");
        let mut bytes = builder.finish();
        // Changes the first byte of the name in the local header (offset 30).
        bytes[30] = b'X';
        let mut reader = Cursor::new(bytes);
        let index = ZipIndex::read(&mut reader).expect("index");
        assert!(matches!(
            index.read_entry(&mut reader, 0, MAX_ENTRY_BYTES),
            Err(AdapterError::InvalidArchive("local header name mismatch"))
        ));
    }
}
