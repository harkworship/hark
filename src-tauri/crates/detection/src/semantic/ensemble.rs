use std::collections::HashMap;

use super::cache::EmbeddingCache;
use super::embedder::TextEmbedder;
use super::index::VectorIndex;
use super::synonyms::SynonymExpander;
use crate::error::DetectionError;

/// How much each strategy's similarity counts toward the combined score.
const ORIGINAL_WEIGHT: f64 = 0.7;
const SYNONYM_WEIGHT: f64 = 0.2;
const CONCEPT_WEIGHT: f64 = 0.1;

/// A strategy's hit counts only at or above its cutoff.
const ORIGINAL_CUTOFF: f64 = 0.50;
const SYNONYM_CUTOFF: f64 = 0.50;
const CONCEPT_CUTOFF: f64 = 0.45;

/// Minimum combined score for a verse to be returned.
const ENSEMBLE_THRESHOLD: f64 = 0.50;

#[derive(Debug, Clone)]
pub struct EnsembleResult {
    pub verse_id: i64,
    /// Weighted sum across strategies.
    pub score: f64,
    /// Highest similarity any single strategy found.
    pub best_similarity: f64,
    /// Names of the strategies that found this verse.
    pub sources: Vec<String>,
}

/// Searches the same text three ways and adds up weighted scores. The
/// original text has weight 0.7. Up to two synonym rewrites share 0.2. A
/// query built from biblical concept words in the text has weight 0.1.
pub struct EnsembleSearcher {
    synonym_expander: SynonymExpander,
    cache: EmbeddingCache,
}

impl EnsembleSearcher {
    pub fn new() -> Self {
        Self {
            synonym_expander: SynonymExpander::new(),
            cache: EmbeddingCache::new(128),
        }
    }

    /// Returns up to `k` verses, one entry each, best score first.
    pub fn search(
        &mut self,
        text: &str,
        embedder: &dyn TextEmbedder,
        index: &dyn VectorIndex,
        k: usize,
    ) -> Result<Vec<EnsembleResult>, DetectionError> {
        let mut combined: HashMap<i64, EnsembleResult> = HashMap::new();

        let original_results = self.run_strategy(
            text,
            embedder,
            index,
            k,
            "original",
        )?;
        for (verse_id, similarity) in &original_results {
            if *similarity >= ORIGINAL_CUTOFF {
                let entry = combined.entry(*verse_id).or_insert_with(|| EnsembleResult {
                    verse_id: *verse_id,
                    score: 0.0,
                    best_similarity: 0.0,
                    sources: Vec::new(),
                });
                entry.score += similarity * ORIGINAL_WEIGHT;
                entry.best_similarity = entry.best_similarity.max(*similarity);
                entry.sources.push("original".to_string());
            }
        }

        let variants = self.synonym_expander.expand(text);
        // The first variant is the original text, which was already searched.
        for variant in variants.iter().skip(1).take(2) {
            let synonym_results = self.run_strategy(
                variant,
                embedder,
                index,
                k,
                "synonym",
            )?;
            for (verse_id, similarity) in &synonym_results {
                if *similarity >= SYNONYM_CUTOFF {
                    let entry = combined.entry(*verse_id).or_insert_with(|| EnsembleResult {
                        verse_id: *verse_id,
                        score: 0.0,
                        best_similarity: 0.0,
                        sources: Vec::new(),
                    });
                    // Two variants split the weight so they don't count double.
                    entry.score += similarity * SYNONYM_WEIGHT / 2.0;
                    entry.best_similarity = entry.best_similarity.max(*similarity);
                    if !entry.sources.contains(&"synonym".to_string()) {
                        entry.sources.push("synonym".to_string());
                    }
                }
            }
        }

        let concepts = extract_concepts(text);
        if !concepts.is_empty() {
            let concept_query = concepts.join(" ");
            let concept_results = self.run_strategy(
                &concept_query,
                embedder,
                index,
                k,
                "concept",
            )?;
            for (verse_id, similarity) in &concept_results {
                if *similarity >= CONCEPT_CUTOFF {
                    let entry = combined.entry(*verse_id).or_insert_with(|| EnsembleResult {
                        verse_id: *verse_id,
                        score: 0.0,
                        best_similarity: 0.0,
                        sources: Vec::new(),
                    });
                    entry.score += similarity * CONCEPT_WEIGHT;
                    entry.best_similarity = entry.best_similarity.max(*similarity);
                    if !entry.sources.contains(&"concept".to_string()) {
                        entry.sources.push("concept".to_string());
                    }
                }
            }
        }

        let mut results: Vec<EnsembleResult> = combined
            .into_values()
            .filter(|r| r.score >= ENSEMBLE_THRESHOLD)
            .collect();

        results.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
        });

        results.truncate(k);

        Ok(results)
    }

    /// Embeds `text` and searches the index, using the cache when it can.
    fn run_strategy(
        &mut self,
        text: &str,
        embedder: &dyn TextEmbedder,
        index: &dyn VectorIndex,
        k: usize,
        _strategy_name: &str,
    ) -> Result<Vec<(i64, f64)>, DetectionError> {
        if let Some((_embedding, results)) = self.cache.get(text) {
            return Ok(results.iter().map(|r| (r.verse_id, r.similarity)).collect());
        }

        let embedding = embedder.embed(text)?;
        let results = index.search(&embedding, k)?;

        self.cache
            .insert(text.to_string(), (embedding, results.clone()));

        Ok(results.iter().map(|r| (r.verse_id, r.similarity)).collect())
    }
}

impl Default for EnsembleSearcher {
    fn default() -> Self {
        Self::new()
    }
}

/// Picks out words from a fixed list of biblical themes. These point at a
/// verse's topic even when the speaker words it differently. It's a crude
/// keyword match.
fn extract_concepts(text: &str) -> Vec<String> {
    const CONCEPT_WORDS: &[&str] = &[
        "love", "faith", "grace", "mercy", "sin", "salvation", "forgiveness",
        "righteousness", "holy", "spirit", "prayer", "worship", "heaven",
        "eternal", "life", "death", "resurrection", "cross", "blood",
        "covenant", "promise", "blessing", "curse", "judgment", "kingdom",
        "peace", "joy", "hope", "truth", "wisdom", "light", "darkness",
        "shepherd", "lamb", "sacrifice", "temple", "circumcision",
        "baptism", "communion", "apostle", "prophet", "priest",
        "repentance", "obedience", "commandment", "law", "gospel",
    ];

    let lower = text.to_lowercase();
    let words: Vec<&str> = lower.split_whitespace().collect();

    let mut concepts: Vec<String> = Vec::new();
    for &concept in CONCEPT_WORDS {
        if words.iter().any(|w| w.trim_matches(|c: char| !c.is_alphabetic()) == concept) {
            concepts.push(concept.to_string());
        }
    }

    concepts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_extract_concepts() {
        let concepts = extract_concepts("God's grace and love through faith in Jesus");
        assert!(concepts.contains(&"grace".to_string()));
        assert!(concepts.contains(&"love".to_string()));
        assert!(concepts.contains(&"faith".to_string()));
    }

    #[test]
    fn test_extract_concepts_empty() {
        let concepts = extract_concepts("the weather is nice today");
        assert!(concepts.is_empty());
    }

    #[test]
    fn test_ensemble_threshold() {
        const { assert!(ENSEMBLE_THRESHOLD > 0.0) };
        const { assert!(ORIGINAL_WEIGHT + SYNONYM_WEIGHT + CONCEPT_WEIGHT <= 1.01) };
    }
}
