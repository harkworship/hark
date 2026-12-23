//! Finds the nearest verses by comparing the query with every one. A full scan of about
//! 31K verses at 768 dims takes about 8 ms on a 2.5 GHz server core (34 ms with plain sums and
//! a full sort), so an approximate graph isn't worth it.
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
pub struct FlatVectorIndex {
    storage: VectorStorage,
    verse_ids: Vec<i64>,
    dimension: usize,
}

#[cfg(feature = "vector-search")]
impl FlatVectorIndex {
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
                let embeddings = read_f32s(&emb_bytes)?;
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

        let verse_ids = read_ids(&ids_bytes)?;

        if verse_ids.len() != num_vectors {
            return Err(DetectionError::Internal(format!(
                "vector count mismatch: {} embeddings vs {} ids",
                num_vectors,
                verse_ids.len()
            )));
        }

        log::info!(
            "FlatVectorIndex loaded: {num_vectors} vectors, dim={dim}, format={format:?}",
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
        if embeddings.len() != verse_ids.len() || embeddings.iter().any(|row| row.len() != dim) {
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
fn read_f32s(bytes: &[u8]) -> Result<Vec<f32>, DetectionError> {
    let (values, []) = bytes.as_chunks() else {
        return Err(DetectionError::Internal("embeddings file size is not a multiple of 4".into()));
    };
    Ok(values.iter().copied().map(f32::from_ne_bytes).collect())
}

#[cfg(feature = "vector-search")]
fn read_ids(bytes: &[u8]) -> Result<Vec<i64>, DetectionError> {
    let (ids, []) = bytes.as_chunks() else {
        return Err(DetectionError::Internal("ids file size is not a multiple of 8".into()));
    };
    Ok(ids.iter().copied().map(i64::from_ne_bytes).collect())
}

/// Sums added side by side. A single running sum must be added in order, which keeps the
/// compiler from using the processor's wide registers.
#[cfg(feature = "vector-search")]
const LANES: usize = 16;

#[cfg(feature = "vector-search")]
fn dot<T: Copy + Into<f32>>(query: &[f32], stored: &[T]) -> f32 {
    let (query, query_rest) = query.as_chunks::<LANES>();
    let (stored, stored_rest) = stored.as_chunks::<LANES>();
    let mut sums = [0.0; LANES];
    for (query, stored) in query.iter().zip(stored) {
        for ((sum, &a), &b) in sums.iter_mut().zip(query).zip(stored) {
            *sum += a * b.into();
        }
    }
    let rest: f32 = query_rest.iter().zip(stored_rest).map(|(&a, &b)| a * b.into()).sum();
    sums.iter().sum::<f32>() + rest
}

/// The `k` highest scores and their places, best first. Equal scores keep their order. Few
/// scores beat the ones held, so this costs next to nothing, where sorting 31K takes about 1 ms.
#[cfg(feature = "vector-search")]
fn best(scores: impl Iterator<Item = f32>, k: usize) -> Vec<(usize, f32)> {
    let mut held: Vec<(usize, f32)> = Vec::new();
    for (place, score) in scores.enumerate().filter(|(_, score)| !score.is_nan()) {
        if held.len() >= k && held.last().is_none_or(|&(_, lowest)| score <= lowest) {
            continue;
        }
        held.insert(held.partition_point(|&(_, other)| other >= score), (place, score));
        held.truncate(k);
    }
    held
}

#[cfg(feature = "vector-search")]
impl VectorIndex for FlatVectorIndex {
    fn search(&self, query: &[f32], k: usize) -> Result<Vec<SearchResult>, DetectionError> {
        if query.len() != self.dimension {
            return Err(DetectionError::Internal(format!(
                "query dim {} != index dim {}",
                query.len(),
                self.dimension
            )));
        }

        if self.verse_ids.is_empty() {
            return Ok(vec![]);
        }

        let found = match &self.storage {
            VectorStorage::F32(embeddings) => {
                let rows = embeddings.chunks_exact(self.dimension);
                best(rows.map(|row| dot(query, row)), k)
            }
            VectorStorage::I8 { data, scales } => {
                let rows = data.chunks_exact(self.dimension).zip(scales);
                best(rows.map(|(row, scale)| dot(query, row) * scale), k)
            }
        };

        Ok(found
            .into_iter()
            .map(|(place, score)| SearchResult {
                verse_id: self.verse_ids[place],
                similarity: f64::from(score),
            })
            .collect())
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

        let index = FlatVectorIndex::from_vecs(embeddings, ids, dim).unwrap();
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
        let index = FlatVectorIndex::from_vecs(vec![], vec![], 4).unwrap();
        assert!(index.is_empty());
        let results = index.search(&[0.0; 4], 5).unwrap();
        assert!(results.is_empty());
    }

    #[test]
    fn test_dimension_mismatch() {
        let index =
            FlatVectorIndex::from_vecs(vec![vec![1.0, 0.0]], vec![1], 2).unwrap();
        let err = index.search(&[1.0, 0.0, 0.0], 1);
        assert!(err.is_err());
    }

    /// Whole numbers from -127 to 127, the same ones every run.
    fn random_i8s(count: usize, seed: u64) -> Vec<i8> {
        let mut state = seed;
        std::iter::repeat_with(|| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 56).to_le_bytes()[0].cast_signed().max(-127)
        })
        .take(count)
        .collect()
    }

    /// The scan with nothing clever in it: every sum in order, then every score sorted. Equal
    /// scores keep the order of the verses.
    fn plain_search(query: &[f32], rows: &[Vec<f32>], ids: &[i64], k: usize) -> Vec<SearchResult> {
        let mut scored: Vec<SearchResult> = rows
            .iter()
            .zip(ids)
            .map(|(row, &verse_id)| {
                let score: f32 = query.iter().zip(row).map(|(a, b)| a * b).sum();
                SearchResult { verse_id, similarity: f64::from(score) }
            })
            .collect();
        scored.sort_by(|a, b| b.similarity.partial_cmp(&a.similarity).unwrap());
        scored.truncate(k);
        scored
    }

    /// Whole numbers this size add up exactly in any order, so the scores must match to the
    /// last bit and equal ones are truly equal.
    #[test]
    fn the_scan_finds_what_a_plain_one_does_ties_included() {
        for dim in [1, 5, 16, 37, 768] {
            let count = 400;
            let query: Vec<f32> = random_i8s(dim, 0x9E37_79B9_7F4A_7C15).into_iter().map(f32::from).collect();
            let mut data = random_i8s(count * dim, 0xD1B5_4A32_D192_ED03);
            // Every third verse says the same as the one before it.
            for row in (1..count).step_by(3) {
                data.copy_within((row - 1) * dim..row * dim, row * dim);
            }
            let scales: Vec<f32> = (0..count).map(|row| if row % 3 == 2 { 0.25 } else { 0.5 }).collect();
            let ids: Vec<i64> = (1_000..).take(count).collect();
            let rows: Vec<Vec<f32>> = data
                .chunks_exact(dim)
                .zip(&scales)
                .map(|(row, scale)| row.iter().map(|&value| f32::from(value) * scale).collect())
                .collect();
            let floats = FlatVectorIndex::from_vecs(rows.clone(), ids.clone(), dim).unwrap();
            let bytes = FlatVectorIndex {
                storage: VectorStorage::I8 { data, scales },
                verse_ids: ids.clone(),
                dimension: dim,
            };
            for k in [0, 1, 10, count, count + 5] {
                let plain = plain_search(&query, &rows, &ids, k);
                assert_eq!(floats.search(&query, k).unwrap(), plain, "f32, dim {dim}, k {k}");
                assert_eq!(bytes.search(&query, k).unwrap(), plain, "i8, dim {dim}, k {k}");
            }
        }
    }

    #[test]
    fn a_score_that_is_not_a_number_is_never_a_match() {
        let rows = vec![vec![f32::NAN, 0.0], vec![0.6, 0.8], vec![0.8, 0.6]];
        let index = FlatVectorIndex::from_vecs(rows, vec![1, 2, 3], 2).unwrap();
        let found = index.search(&[1.0, 0.0], 3).unwrap();
        assert_eq!(found.iter().map(|hit| hit.verse_id).collect::<Vec<_>>(), [3, 2]);
    }

    /// A file's bytes may sit at any address.
    #[test]
    fn numbers_are_read_from_bytes_at_any_address() {
        for skip in 0..8 {
            let ids: Vec<u8> = [vec![0; skip], [7i64, -9].map(i64::to_ne_bytes).concat()].concat();
            assert_eq!(read_ids(&ids[skip..]).unwrap(), [7, -9]);
            let values: Vec<u8> = [vec![0; skip], [0.5f32, -2.0].map(f32::to_ne_bytes).concat()].concat();
            assert_eq!(read_f32s(&values[skip..]).unwrap(), [0.5, -2.0]);
        }
        assert!(read_ids(&[0; 9]).is_err());
        assert!(read_f32s(&[0; 9]).is_err());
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

        let idx_f32 = FlatVectorIndex::load(&f32_path, &ids_path, dim, VectorFormat::F32).unwrap();
        let idx_i8 = FlatVectorIndex::load(&i8_path, &ids_path, dim, VectorFormat::I8).unwrap();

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
        assert!(FlatVectorIndex::load(&i8_path, &ids_path, dim, VectorFormat::I8).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
