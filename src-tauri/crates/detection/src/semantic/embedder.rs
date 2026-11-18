use crate::error::DetectionError;

/// Turns text into a dense vector.
pub trait TextEmbedder: Send + Sync {
    fn embed(&self, text: &str) -> Result<Vec<f32>, DetectionError>;

    fn dimension(&self) -> usize;
}

/// Returns zero vectors. The app uses it when no ONNX model is loaded.
#[derive(Debug)]
pub struct StubEmbedder {
    dim: usize,
}

impl StubEmbedder {
    pub fn new(dim: usize) -> Self {
        Self { dim }
    }
}

impl TextEmbedder for StubEmbedder {
    fn embed(&self, _text: &str) -> Result<Vec<f32>, DetectionError> {
        Ok(vec![0.0; self.dim])
    }

    fn dimension(&self) -> usize {
        self.dim
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_stub_embedder_dimension() {
        let embedder = StubEmbedder::new(1024);
        assert_eq!(embedder.dimension(), 1024);
    }

    #[test]
    fn test_stub_embedder_returns_zeros() {
        let embedder = StubEmbedder::new(128);
        let result = embedder.embed("hello world").unwrap();
        assert_eq!(result.len(), 128);
        assert!(result.iter().all(|&v| v == 0.0));
    }
}
