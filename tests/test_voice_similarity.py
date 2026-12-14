"""Cosine similarity of voices (app/services/voice_vector.py) in numpy: the API
process compares voices without scikit-learn, and gets what its
cosine_similarity gave."""
import numpy as np
from sklearn.metrics.pairwise import cosine_similarity as sklearn_cosine

from app.services.voice_vector import cosine_similarity


def test_matches_scikit_learn_on_random_voices():
    rng = np.random.default_rng(7)
    a = rng.normal(size=(5, 256)).astype(np.float32)
    b = rng.normal(size=(9, 256)).astype(np.float32)
    np.testing.assert_allclose(cosine_similarity(a, b), sklearn_cosine(a, b), rtol=1e-5, atol=1e-6)


def test_one_voice_against_many_profiles():
    rng = np.random.default_rng(3)
    voice = rng.normal(size=256)
    profiles = rng.normal(size=(4, 256))
    got = cosine_similarity(voice.reshape(1, -1), profiles)
    assert got.shape == (1, 4)
    np.testing.assert_allclose(got, sklearn_cosine(voice.reshape(1, -1), profiles), rtol=1e-6)


def test_a_zero_vector_is_similar_to_nothing():
    rng = np.random.default_rng(1)
    profiles = np.vstack([np.zeros(256), rng.normal(size=256)])
    voice = rng.normal(size=(1, 256))
    np.testing.assert_allclose(cosine_similarity(voice, profiles), sklearn_cosine(voice, profiles), atol=1e-7)
    assert cosine_similarity(voice, profiles)[0, 0] == 0.0
    zero = np.zeros((1, 256))
    np.testing.assert_array_equal(cosine_similarity(zero, profiles), sklearn_cosine(zero, profiles))


def test_identical_voices_score_one():
    voice = np.array([[0.3, -0.4, 1.2]])
    np.testing.assert_allclose(cosine_similarity(voice, voice), [[1.0]], rtol=1e-6)
