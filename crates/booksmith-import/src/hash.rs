//! Quick hash: size + first 64 KB + last 64 KB.
//!
//! The full BLAKE3 hash is computed in the background (`content_hash`); the `quick_hash`, which
//! is ready instantly on import, is produced here. SHA-256 is used as the cryptographic
//! digest (`sha2`): the blake3 dependency is not added in this task, SHA-256
//! meets the same contract (deterministic, collision-free in practice) under an MIT/Apache license
//! and is already in the build tree.
//!
//! Format: `q:` + lowercase hex SHA-256. The hash input **also** includes the size
//! (two files of different sizes with the same 128 KB prefix are told apart). For files of 64 KB or less
//! the first and last parts are the same, so the file is read once.
//! Between 64-128 KB the two parts partially overlap; as required, the first and last
//! 64 KB enter the hash separately. This is a deliberate limit: only the middle bytes
//! (those outside the first/last 64 KB in files larger than 128 KB) do not enter the quick
//! hash; detecting a content change reliably relies on the full hash.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use sha2::{Digest, Sha256};

use crate::error::ImportError;

/// The part size the quick hash reads (the first/last 64 KB).
pub const QUICK_HASH_CHUNK: u64 = 64 * 1024;

/// The file's quick hash (`q:` + hex SHA-256).
pub fn quick_hash(path: &Path) -> Result<String, ImportError> {
    let size = std::fs::metadata(path)?.len();
    quick_hash_with_size(path, size)
}

/// Quick hash with an already-read size; `register_file` reads the metadata once.
pub(crate) fn quick_hash_with_size(path: &Path, size: u64) -> Result<String, ImportError> {
    let mut hasher = Sha256::new();
    hasher.update(size.to_le_bytes());

    let mut file = File::open(path)?;
    if size <= QUICK_HASH_CHUNK {
        let mut whole = Vec::new();
        file.read_to_end(&mut whole)?;
        hasher.update(&whole);
    } else {
        let mut first = vec![0u8; QUICK_HASH_CHUNK as usize];
        file.read_exact(&mut first)?;
        file.seek(SeekFrom::Start(size - QUICK_HASH_CHUNK))?;
        let mut last = vec![0u8; QUICK_HASH_CHUNK as usize];
        file.read_exact(&mut last)?;
        hasher.update(&first);
        hasher.update(&last);
    }

    Ok(format!("q:{}", hex(&hasher.finalize())))
}

/// Full content hash (`books.content_hash`): the SHA-256 of the **entire** file, `c:` + lowercase
/// hex. It closes the quick hash's blind spot (bytes outside the first/last 64 KB); the duplicate and
/// moved-file decision is made with it. Streamed in 1 MiB chunks (constant memory) and `cancel`
/// is checked on each chunk: if cancelled it returns `Ok(None)`.
pub fn content_hash(path: &Path, cancel: &AtomicBool) -> Result<Option<String>, ImportError> {
    let mut file = File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Ok(None);
        }
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(Some(format!("c:{}", hex(&hasher.finalize()))))
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        // Writing to a `String` cannot fail; `let _` is deliberate (fmt::Write).
        let _ = write!(out, "{byte:02x}");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::path::PathBuf;

    fn write_file(dir: &Path, name: &str, data: &[u8]) -> PathBuf {
        let path = dir.join(name);
        let mut file = File::create(&path).expect("create file");
        file.write_all(data).expect("write file");
        path
    }

    /// Deterministic content: the byte value varies with position, there are no repeating
    /// prefixes (so the middle-change test is meaningful).
    fn content(len: usize) -> Vec<u8> {
        (0..len).map(|index| (index % 251) as u8).collect()
    }

    #[test]
    fn hash_is_q_prefixed_lowercase_hex() {
        let dir = tempfile::tempdir().expect("temp dir");
        let path = write_file(dir.path(), "a.pdf", b"%PDF-1.4\n");

        let hash = quick_hash(&path).expect("quick hash");
        assert!(hash.starts_with("q:"), "unexpected prefix: {hash}");
        let hex = &hash[2..];
        assert_eq!(hex.len(), 64, "SHA-256 hex uzunluğu");
        assert!(
            hex.bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)),
            "küçük harf hex beklenir: {hex}"
        );
    }

    #[test]
    fn same_content_at_different_paths_has_the_same_hash() {
        let dir = tempfile::tempdir().expect("temp dir");
        let data = content(4000);
        let a = write_file(dir.path(), "a.pdf", &data);
        let b = write_file(dir.path(), "b.pdf", &data);

        assert_eq!(
            quick_hash(&a).expect("hash a"),
            quick_hash(&b).expect("hash b"),
            "içerik aynıysa hash aynı"
        );
    }

    #[test]
    fn a_different_byte_at_the_tail_changes_the_hash() {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut data = content(4000);
        let a = write_file(dir.path(), "a.pdf", &data);
        let before = quick_hash(&a).expect("hash before");

        let last = data.len() - 1;
        data[last] ^= 0xFF;
        let b = write_file(dir.path(), "b.pdf", &data);
        assert_ne!(before, quick_hash(&b).expect("hash after"));
    }

    #[test]
    fn a_different_byte_in_the_head_changes_the_hash() {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut data = content(4000);
        let a = write_file(dir.path(), "a.pdf", &data);
        let before = quick_hash(&a).expect("hash before");

        data[3] ^= 0xFF;
        let b = write_file(dir.path(), "b.pdf", &data);
        assert_ne!(before, quick_hash(&b).expect("hash after"));
    }

    #[test]
    fn small_and_empty_files_are_deterministic() {
        let dir = tempfile::tempdir().expect("temp dir");
        let empty = write_file(dir.path(), "empty.pdf", b"");
        let empty_again = write_file(dir.path(), "empty2.pdf", b"");
        let one = write_file(dir.path(), "one.pdf", b"x");

        let empty_hash = quick_hash(&empty).expect("hash empty");
        assert_eq!(empty_hash, quick_hash(&empty_again).expect("hash empty 2"));
        assert_ne!(empty_hash, quick_hash(&one).expect("hash one"));
        assert_eq!(
            quick_hash(&empty).expect("hash empty tekrar"),
            empty_hash,
            "aynı dosya aynı hash"
        );
    }

    #[test]
    fn files_larger_than_128_kib_ignore_bytes_outside_head_and_tail() {
        let dir = tempfile::tempdir().expect("temp dir");
        // 200 KB: the first 64 KB and last 64 KB enter the hash; the byte at 100 KB does not.
        let mut data = content(200 * 1024);
        let a = write_file(dir.path(), "a.pdf", &data);
        let before = quick_hash(&a).expect("hash before");

        data[100 * 1024] ^= 0xFF;
        let b = write_file(dir.path(), "b.pdf", &data);
        assert_eq!(
            before,
            quick_hash(&b).expect("hash after"),
            "only the first/last 64 KB go into the quick hash"
        );

        // The hash changes when a byte within the last 64 KB changes.
        let tail = data.len() - 10;
        data[tail] ^= 0xFF;
        let c = write_file(dir.path(), "c.pdf", &data);
        assert_ne!(before, quick_hash(&c).expect("hash tail"));
    }

    #[test]
    fn a_missing_file_is_an_io_error() {
        let dir = tempfile::tempdir().expect("temp dir");
        let missing = dir.path().join("yok.pdf");
        assert!(quick_hash(&missing).is_err());
    }

    #[test]
    fn exactly_one_chunk_is_read_whole_and_the_last_byte_counts() {
        // At exactly 64 KiB the first and last parts are the same; the file is read once and
        // the last byte (inside the last part) enters the hash.
        let dir = tempfile::tempdir().expect("temp dir");
        let mut data = content(QUICK_HASH_CHUNK as usize);
        let a = write_file(dir.path(), "a.pdf", &data);
        let before = quick_hash(&a).expect("hash before");

        let last = data.len() - 1;
        data[last] ^= 0xFF;
        let b = write_file(dir.path(), "b.pdf", &data);
        assert_ne!(before, quick_hash(&b).expect("hash after"));
    }

    #[test]
    fn one_byte_gap_between_head_and_tail_starts_above_128_kib() {
        // 128 KiB + 1: the first 64 KiB [0, 65536) and the last 64 KiB [65537, 131073);
        // byte 65536 falls outside both parts (a deliberate limit).
        let dir = tempfile::tempdir().expect("temp dir");
        let size = (2 * QUICK_HASH_CHUNK + 1) as usize;
        let mut data = content(size);
        let a = write_file(dir.path(), "a.pdf", &data);
        let before = quick_hash(&a).expect("hash before");

        data[QUICK_HASH_CHUNK as usize] ^= 0xFF;
        let b = write_file(dir.path(), "b.pdf", &data);
        assert_eq!(
            before,
            quick_hash(&b).expect("hash gap"),
            "the single gap byte is outside both chunks"
        );

        data[QUICK_HASH_CHUNK as usize - 1] ^= 0xFF;
        let c = write_file(dir.path(), "c.pdf", &data);
        assert_ne!(
            before,
            quick_hash(&c).expect("hash head"),
            "the last head byte is inside the first chunk"
        );
    }

    #[test]
    fn file_size_participates_in_the_hash() {
        // The same first 64 KiB and the same last 64 KiB, different middle length: only the size
        // (part of the hash input) tells the two files apart.
        let dir = tempfile::tempdir().expect("temp dir");
        let chunk = QUICK_HASH_CHUNK as usize;
        let head = content(chunk);
        let tail = content(chunk);
        let mut short = head.clone();
        short.extend(std::iter::repeat_n(b'x', 100));
        short.extend_from_slice(&tail);
        let mut long = head;
        long.extend(std::iter::repeat_n(b'x', 101));
        long.extend_from_slice(&tail);

        let a = write_file(dir.path(), "short.pdf", &short);
        let b = write_file(dir.path(), "long.pdf", &long);
        assert_ne!(
            quick_hash(&a).expect("short"),
            quick_hash(&b).expect("long")
        );
    }
}
