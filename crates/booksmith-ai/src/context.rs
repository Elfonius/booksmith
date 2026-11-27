//! Context-gathering interface: **book + furthest-reached position bound**.
//!
//! Text extraction (chunk index) does not exist yet; this module only provides the **contract** and
//! the bound validation: whatever a [`ContextSource`] produces, the caller re-validates the bound
//! ([`collect_bounded`]) and a single chunk beyond `furthest_read` rejects the whole collection.
//! The real source (lazy `pageText` index) will plug into this interface when it arrives.

use booksmith_core::ai::{AiErrorCode, ContextChunk, MAX_CONTEXT_CHUNKS, check_context_bound};

/// Gathers chunks from a book, from the text up to the position **including `up_to_ord`**.
pub trait ContextSource: Send + Sync {
    /// Returns at most `limit` chunks; must return no chunk beyond `up_to_ord`
    /// (a non-conforming source is rejected by [`collect_bounded`]).
    fn collect(
        &self,
        book_id: &str,
        up_to_ord: i64,
        query: &str,
        limit: usize,
    ) -> Result<Vec<ContextChunk>, AiErrorCode>;
}

/// Until text extraction is ready: yields no chunks (the answer becomes "not found").
pub struct NoContextSource;

impl ContextSource for NoContextSource {
    fn collect(
        &self,
        _: &str,
        _: i64,
        _: &str,
        _: usize,
    ) -> Result<Vec<ContextChunk>, AiErrorCode> {
        Ok(Vec::new())
    }
}

/// Gathers from the source and validates the output **independently**: `SpoilerBound`/`InvalidArgument` if the source
/// leaks a chunk from another book, exceeds `furthest_read`, or crosses the bound.
/// If there is no progress record (`furthest` is `None`) the source is never consulted.
pub fn collect_bounded(
    source: &dyn ContextSource,
    book_id: &str,
    furthest: Option<i64>,
    query: &str,
    limit: usize,
) -> Result<Vec<ContextChunk>, AiErrorCode> {
    let Some(furthest) = furthest.filter(|f| *f >= 0) else {
        return Err(AiErrorCode::SpoilerBound);
    };
    let limit = limit.min(MAX_CONTEXT_CHUNKS);
    let chunks = source.collect(book_id, furthest, query, limit)?;
    if chunks.len() > limit {
        return Err(AiErrorCode::InvalidArgument);
    }
    if chunks.iter().any(|chunk| chunk.book_id != book_id) {
        // A different book's text cannot pass through this book's bound.
        return Err(AiErrorCode::SpoilerBound);
    }
    chunks.iter().try_for_each(ContextChunk::validate)?;
    check_context_bound(&chunks, |book| (book == book_id).then_some(furthest))?;
    Ok(chunks)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixed(Vec<ContextChunk>);

    impl ContextSource for Fixed {
        fn collect(
            &self,
            _: &str,
            _: i64,
            _: &str,
            _: usize,
        ) -> Result<Vec<ContextChunk>, AiErrorCode> {
            Ok(self.0.clone())
        }
    }

    fn chunk(book: &str, ord: i64) -> ContextChunk {
        ContextChunk {
            book_id: book.to_owned(),
            ord,
            locator: format!("p. {ord}"),
            text: "Some text.".to_owned(),
        }
    }

    #[test]
    fn stub_source_yields_nothing() {
        let chunks = collect_bounded(&NoContextSource, "b1", Some(10), "q", 5).expect("ok");
        assert!(chunks.is_empty());
    }

    #[test]
    fn honest_source_passes() {
        let source = Fixed(vec![chunk("b1", 2), chunk("b1", 10)]);
        let chunks = collect_bounded(&source, "b1", Some(10), "q", 5).expect("ok");
        assert_eq!(chunks.len(), 2);
    }

    #[test]
    fn a_source_cannot_exceed_furthest_read() {
        let source = Fixed(vec![chunk("b1", 2), chunk("b1", 11)]);
        assert_eq!(
            collect_bounded(&source, "b1", Some(10), "q", 5).err(),
            Some(AiErrorCode::SpoilerBound),
            "one chunk past the bound rejects the whole collection"
        );
    }

    #[test]
    fn no_reading_progress_means_no_text_and_the_source_is_not_even_asked() {
        struct Panics;
        impl ContextSource for Panics {
            fn collect(
                &self,
                _: &str,
                _: i64,
                _: &str,
                _: usize,
            ) -> Result<Vec<ContextChunk>, AiErrorCode> {
                unreachable!("must not be called without a furthest_read");
            }
        }
        assert_eq!(
            collect_bounded(&Panics, "b1", None, "q", 5).err(),
            Some(AiErrorCode::SpoilerBound)
        );
        assert_eq!(
            collect_bounded(&Panics, "b1", Some(-1), "q", 5).err(),
            Some(AiErrorCode::SpoilerBound)
        );
    }

    #[test]
    fn foreign_book_chunks_and_oversized_results_are_rejected() {
        let foreign = Fixed(vec![chunk("other-book", 1)]);
        assert_eq!(
            collect_bounded(&foreign, "b1", Some(10), "q", 5).err(),
            Some(AiErrorCode::SpoilerBound)
        );
        let many = Fixed(vec![chunk("b1", 1), chunk("b1", 2), chunk("b1", 3)]);
        assert_eq!(
            collect_bounded(&many, "b1", Some(10), "q", 2).err(),
            Some(AiErrorCode::InvalidArgument)
        );
    }
}
