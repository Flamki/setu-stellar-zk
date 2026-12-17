//! Poseidon255 parity: Circom vs Rust.
//!
//! `circuits/test/poseidon_vectors.json` holds fixed vectors for the
//! `Poseidon255(n)` template in `circuits/poseidon255.circom` (arities 1-3, the
//! ones the Setu circuits use), including zero, one, u64/u128 boundaries,
//! 2^253, 2^254, (p-1)/2, p-2 and p-1. Regenerate or check it with
//! `node scripts/poseidon-vectors.cjs [--check] [--circom]`.
//!
//! These tests push every vector through coinutils' own decimal parsing and
//! `poseidon_hash` (which wraps `soroban-poseidon`) and fail on any mismatch.
//! The vectors cover canonical field elements only; see the fixture's `scope`.

use coinutils::{bls_scalar_to_decimal_string, decimal_string_to_bls_scalar, poseidon_hash};
use serde_json::Value;
use soroban_sdk::Env;

const VECTORS_JSON: &str = include_str!("../../../circuits/test/poseidon_vectors.json");

/// BLS12-381 scalar field modulus, as decimal.
const BLS12_381_FR_MODULUS: &str =
    "52435875175126190479447740508185965837690552500527637822603658699938581184513";

struct Vector {
    id: String,
    inputs: Vec<String>,
    output: String,
}

fn parse_list(v: &Value, key: &str) -> Vec<Vector> {
    v[key]
        .as_array()
        .unwrap_or_else(|| panic!("fixture is missing `{key}`"))
        .iter()
        .enumerate()
        .map(|(i, e)| Vector {
            id: e["id"]
                .as_str()
                .or_else(|| e["source"].as_str())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("{key}[{i}]")),
            inputs: e["inputs"]
                .as_array()
                .expect("inputs array")
                .iter()
                .map(|x| x.as_str().expect("decimal string input").to_owned())
                .collect(),
            output: e["output"]
                .as_str()
                .expect("decimal string output")
                .to_owned(),
        })
        .collect()
}

fn fixture() -> Value {
    serde_json::from_str(VECTORS_JSON).expect("poseidon_vectors.json parses")
}

/// Hash `inputs` with the Rust implementation and return the decimal output.
fn rust_poseidon(env: &Env, inputs: &[String]) -> String {
    let scalars: Vec<_> = inputs
        .iter()
        .map(|s| decimal_string_to_bls_scalar(env, s).expect("decimal input converts to Fr"))
        .collect();
    bls_scalar_to_decimal_string(&poseidon_hash(env, &scalars))
}

/// Returns every vector whose Rust output differs from the Circom output.
fn mismatches(env: &Env, vectors: &[Vector]) -> Vec<String> {
    vectors
        .iter()
        .filter_map(|v| {
            let got = rust_poseidon(env, &v.inputs);
            (got != v.output).then(|| {
                format!(
                    "{}: inputs={:?}\n    circom={}\n    rust  ={}",
                    v.id, v.inputs, v.output, got
                )
            })
        })
        .collect()
}

#[test]
fn rust_matches_circom_poseidon_vectors() {
    let env = Env::default();
    let vectors = parse_list(&fixture(), "vectors");
    let bad = mismatches(&env, &vectors);
    assert!(
        bad.is_empty(),
        "Poseidon255 parity mismatch on {} of {} vectors:\n{}",
        bad.len(),
        vectors.len(),
        bad.join("\n")
    );
}

#[test]
fn rust_matches_recorded_circom_witness_outputs() {
    let env = Env::default();
    let anchors = parse_list(&fixture(), "circomAnchors");
    let bad = mismatches(&env, &anchors);
    assert!(
        bad.is_empty(),
        "circom anchor mismatch:\n{}",
        bad.join("\n")
    );
}

#[test]
fn vectors_cover_every_arity_and_field_edges() {
    let fx = fixture();
    assert_eq!(fx["modulus"].as_str(), Some(BLS12_381_FR_MODULUS));
    let vectors = parse_list(&fx, "vectors");

    for arity in 1..=3 {
        assert!(
            vectors.iter().any(|v| v.inputs.len() == arity),
            "no vectors for arity {arity}"
        );
    }

    let p_minus_1 = "52435875175126190479447740508185965837690552500527637822603658699938581184512";
    for edge in ["0", "1", p_minus_1] {
        for arity in 1..=3 {
            assert!(
                vectors
                    .iter()
                    .any(|v| v.inputs.len() == arity && v.inputs.iter().any(|x| x == edge)),
                "arity {arity} has no vector with input {edge}"
            );
        }
    }
}

#[test]
fn parity_check_detects_a_mismatch() {
    // Guard against the parity test passing vacuously: corrupting one output
    // (or reordering inputs) must be reported.
    let env = Env::default();
    let mut vectors = parse_list(&fixture(), "vectors");
    vectors.truncate(1);
    vectors[0].output = "1".to_owned();
    assert_eq!(mismatches(&env, &vectors).len(), 1);

    let mut swapped = parse_list(&fixture(), "vectors")
        .into_iter()
        .find(|v| v.id == "a2_zero_one")
        .expect("a2_zero_one vector");
    swapped.inputs.reverse();
    assert_eq!(mismatches(&env, &[swapped]).len(), 1);
}
