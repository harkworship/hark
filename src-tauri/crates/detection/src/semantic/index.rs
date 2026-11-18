use crate::error::DetectionError;

/// A single search result from the vector index.
#[derive(Debug, Clone, PartialEq)]
pub struct SearchResult {
    /// Row id of the verse in the database.
    pub verse_id: i64,
    /// Similarity between the query and the verse embedding. Higher is
    /// closer.
    pub similarity: f64,
}

/// Nearest-neighbour search over precomputed verse embeddings.
pub trait VectorIndex: Send + Sync {
    /// Returns the `k` nearest neighbours of `query`.
    fn search(&self, query: &[f32], k: usize) -> Result<Vec<SearchResult>, DetectionError>;

    fn len(&self) -> usize;

    fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Always returns nothing. Used when no precomputed index exists.
#[derive(Debug)]
pub struct StubIndex;

impl VectorIndex for StubIndex {
    fn search(&self, _query: &[f32], _k: usize) -> Result<Vec<SearchResult>, DetectionError> {
        Ok(vec![])
    }

    fn len(&self) -> usize {
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_stub_index_is_empty() {
        let index = StubIndex;
        assert!(index.is_empty());
        assert_eq!(index.len(), 0);
    }

    #[test]
    fn test_stub_index_returns_empty() {
        let index = StubIndex;
        let results = index.search(&[0.0; 128], 5).unwrap();
        assert!(results.is_empty());
    }
}
