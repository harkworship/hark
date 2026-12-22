//! Brute-force cosine similarity index. Despite the name it doesn't build
//! an HNSW graph. A full scan of about 31K verses at 1024 dims takes a few
//! milliseconds, so approximate search isn't worth it yet.
//!
//! Only built with the `vector-search` feature.

#[cfg(feature = "vector-search")]
use std::path::Path;

#[cfg(feature = "vector-search")]
use crate::error::DetectionError;
#[cfg(feature = "vector-search")]
use super::index::{SearchResult, VectorIndex};
#[cfg(feature = "vector-search")]
use super::profile::VectorFormat;

#[cfg(feature = "vector-search")]
enum VectorStorage {
    F32(Vec<f32>),
    I8 {
        /// `data[i * dim .. (i+1) * dim]` holds quantized values for verse `i`.
        data: Vec<i8>,
        /// `scales[i]` multiplies the dot product for verse `i`.
        scales: Vec<f32>,
    },
}

/// Flat array of precomputed embeddings, searched by a full scan.
///
/// All stored and query vectors are L2-normalised, so the dot product is
/// the cosine similarity.
#[cfg(feature = "vector-search")]
pub struct HnswVectorIndex {
    storage: VectorStorage,
    verse_ids: Vec<i64>,
    dimension: usize,
}

#[cfg(feature = "vector-search")]
impl HnswVectorIndex {
    /// Loads the files written by `precompute_embeddings`. The ids file holds
    /// one native-endian `i64` per vector. The embeddings layout follows
    /// `format` (read from `verses.bin.json`).
    pub fn load(
        embeddings_path: &Path,
        ids_path: &Path,
        dim: usize,
        format: VectorFormat,
    ) -> Result<Self, DetectionError> {
        let emb_bytes = std::fs::read(embeddings_path).map_err(|e| {
            DetectionError::Internal(format!(
                "read embeddings {}: {e}",
                embeddings_path.display()
            ))
        })?;

        let (storage, num_vectors) = match format {
            VectorFormat::F32 => {
                if !emb_bytes.len().is_multiple_of(std::mem::size_of::<f32>()) {
                    return Err(DetectionError::Internal(
                        "embeddings file size is not a multiple of 4".into(),
                    ));
                }
                let embeddings: Vec<f32> = bytemuck::cast_slice(&emb_bytes).to_vec();
                if !embeddings.len().is_multiple_of(dim) {
                    return Err(DetectionError::Internal(format!(
                        "embeddings length {} is not a multiple of dim {dim}",
                        embeddings.len(),
                    )));
                }
                let count = embeddings.len() / dim;
                (VectorStorage::F32(embeddings), count)
            }
            VectorFormat::I8 => {
                let stride = 4 + dim;
                if !emb_bytes.len().is_multiple_of(stride) {
                    return Err(DetectionError::Internal(format!(
                        "int8 embeddings size {} is not a multiple of stride {stride}",
                        emb_bytes.len(),
                    )));
                }
                let count = emb_bytes.len() / stride;
                let mut scales = Vec::with_capacity(count);
                let mut data = Vec::with_capacity(count * dim);
                for chunk in emb_bytes.chunks_exact(stride) {
                    let (scale_bytes, vec_bytes) = chunk.split_at(4);
                    let scale = f32::from_le_bytes([
                        scale_bytes[0],
                        scale_bytes[1],
                        scale_bytes[2],
                        scale_bytes[3],
                    ]);
                    scales.push(scale);
                    data.extend_from_slice(bytemuck::cast_slice::<u8, i8>(vec_bytes));
                }
                (VectorStorage::I8 { data, scales }, count)
            }
        };

        let ids_bytes = std::fs::read(ids_path).map_err(|e| {
            DetectionError::Internal(format!("read ids {}: {e}", ids_path.display()))
        })?;

        if !ids_bytes.len().is_multiple_of(std::mem::size_of::<i64>()) {
            return Err(DetectionError::Internal(
                "ids file size is not a multiple of 8".into(),
            ));
        }

        let verse_ids: Vec<i64> = bytemuck::cast_slice(&ids_bytes).to_vec();

        if verse_ids.len() != num_vectors {
            return Err(DetectionError::Internal(format!(
                "vector count mismatch: {} embeddings vs {} ids",
                num_vectors,
                verse_ids.len()
            )));
        }

        log::info!(
            "HnswVectorIndex loaded: {num_vectors} vectors, dim={dim}, format={format:?}",
        );

        Ok(Self {
            storage,
            verse_ids,
            dimension: dim,
        })
    }

    /// Builds an index from vectors already in memory.
    pub fn from_vecs(
        embeddings: Vec<Vec<f32>>,
        verse_ids: Vec<i64>,
        dim: usize,
    ) -> Result<Self, DetectionError> {
        if embeddings.len() != verse_ids.len() {
            return Err(DetectionError::Internal(
                "embeddings and verse_ids length mismatch".into(),
            ));
        }

        let flat: Vec<f32> = embeddings.into_iter().flatten().collect();

        Ok(Self {
            storage: VectorStorage::F32(flat),
            verse_ids,
            dimension: dim,
        })
    }
}

#[cfg(feature = "vector-search")]
impl VectorIndex for HnswVectorIndex {
    fn search(&self, query: &[f32], k: usize) -> Result<Vec<SearchResult>, DetectionError> {
        if query.len() != self.dimension {
            return Err(DetectionError::Internal(format!(
                "query dim {} != index dim {}",
                query.len(),
                self.dimension
            )));
        }

        let n = self.verse_ids.len();
        if n == 0 {
            return Ok(vec![]);
        }

        let mut scores: Vec<(usize, f64)> = Vec::with_capacity(n);

        match &self.storage {
            VectorStorage::F32(embeddings) => {
                for i in 0..n {
                    let start = i * self.dimension;
                    let end = start + self.dimension;
                    let stored = &embeddings[start..end];

                    let dot: f32 = query
                        .iter()
                        .zip(stored.iter())
                        .map(|(a, b)| a * b)
                        .sum();

                    scores.push((i, f64::from(dot)));
                }
            }
            VectorStorage::I8 { data, scales } => {
                for (i, &scale) in scales.iter().enumerate() {
                    let start = i * self.dimension;
                    let end = start + self.dimension;
                    let stored = &data[start..end];

                    let raw_dot: f32 = query
                        .iter()
                        .zip(stored.iter())
                        .map(|(&a, &b)| a * f32::from(b))
                        .sum();

                    scores.push((i, f64::from(raw_dot * scale)));
                }
            }
        }

        // A full sort of 31K scores takes about 0.1 ms, so a partial sort
        // for the top k isn't worth it.
        scores.sort_unstable_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

        let results: Vec<SearchResult> = scores
            .into_iter()
            .take(k)
            .map(|(idx, sim)| SearchResult {
                verse_id: self.verse_ids[idx],
                similarity: sim,
            })
            .collect();

        Ok(results)
    }

    fn len(&self) -> usize {
        self.verse_ids.len()
    }
}

#[cfg(all(test, feature = "vector-search"))]
mod tests {
    use super::*;

    fn make_unit_vec(dim: usize, hot: usize) -> Vec<f32> {
        let mut v = vec![0.0f32; dim];
        v[hot] = 1.0;
        v
    }

    #[test]
    fn test_brute_force_search() {
        let dim = 4;
        let embeddings = vec![
            make_unit_vec(dim, 0), // id 10
            make_unit_vec(dim, 1), // id 20
            make_unit_vec(dim, 2), // id 30
        ];
        let ids = vec![10, 20, 30];

        let index = HnswVectorIndex::from_vecs(embeddings, ids, dim).unwrap();
        assert_eq!(index.len(), 3);

        // Query closest to the second vector
        let query = make_unit_vec(dim, 1);
        let results = index.search(&query, 2).unwrap();

        assert_eq!(results.len(), 2);
        assert_eq!(results[0].verse_id, 20);
        assert!((results[0].similarity - 1.0).abs() < 1e-6);
    }

    #[test]
    fn test_empty_index() {
        let index = HnswVectorIndex::from_vecs(vec![], vec![], 4).unwrap();
        assert!(index.is_empty());
        let results = index.search(&[0.0; 4], 5).unwrap();
        assert!(results.is_empty());
    }

    #[test]
    fn test_dimension_mismatch() {
        let index =
            HnswVectorIndex::from_vecs(vec![vec![1.0, 0.0]], vec![1], 2).unwrap();
        let err = index.search(&[1.0, 0.0, 0.0], 1);
        assert!(err.is_err());
    }

    #[test]
    fn test_load_i8_and_f32_roundtrip() {
        use super::super::profile::encode_i8_vector;

        let dim = 4;
        let vecs = [
            [0.6f32, 0.8, 0.0, 0.0],
            [0.0, 0.0, -0.6, 0.8],
            [0.5, 0.5, 0.5, 0.5],
        ];
        let ids: [i64; 3] = [101, 202, 303];

        let dir = std::env::temp_dir().join(format!("hark-vec-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let ids_path = dir.join("ids.bin");
        let f32_path = dir.join("f32.bin");
        let i8_path = dir.join("i8.bin");

        std::fs::write(&ids_path, bytemuck::cast_slice(&ids)).unwrap();
        let flat_f32: Vec<f32> = vecs.iter().flatten().copied().collect();
        std::fs::write(&f32_path, bytemuck::cast_slice(&flat_f32)).unwrap();

        let mut i8_bytes = Vec::new();
        for v in &vecs {
            encode_i8_vector(v, &mut i8_bytes);
        }
        std::fs::write(&i8_path, &i8_bytes).unwrap();

        let idx_f32 = HnswVectorIndex::load(&f32_path, &ids_path, dim, VectorFormat::F32).unwrap();
        let idx_i8 = HnswVectorIndex::load(&i8_path, &ids_path, dim, VectorFormat::I8).unwrap();

        let query = [0.6f32, 0.8, 0.0, 0.0];
        let r_f32 = idx_f32.search(&query, 3).unwrap();
        let r_i8 = idx_i8.search(&query, 3).unwrap();

        assert_eq!(r_f32.len(), 3);
        assert_eq!(r_i8.len(), 3);
        assert_eq!(r_i8[0].verse_id, 101);
        assert!((r_i8[0].similarity - r_f32[0].similarity).abs() < 0.01);
        assert_eq!(r_i8[1].verse_id, r_f32[1].verse_id);
        assert_eq!(r_i8[2].verse_id, r_f32[2].verse_id);

        // Corrupt length is rejected for I8
        std::fs::write(&i8_path, &i8_bytes[..i8_bytes.len() - 1]).unwrap();
        assert!(HnswVectorIndex::load(&i8_path, &ids_path, dim, VectorFormat::I8).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
