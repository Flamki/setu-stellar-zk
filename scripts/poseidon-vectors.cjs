// Poseidon255 parity vectors: generate / check the fixed vectors that pin the
// Circom Poseidon255 template (circuits/poseidon255.circom) against the Rust
// `soroban-poseidon` implementation used by coinutils and the contract.
//
// The committed fixture is circuits/test/poseidon_vectors.json. The Rust side
// asserts it in cli/coinutils/tests/poseidon_parity.rs.
//
// Two evaluators produce Circom-side values:
//
//   reference  A direct transcription of the Poseidon255(nInputs) template,
//              using the round constants and MDS matrix parsed out of
//              circuits/poseidon255_constants.circom: state[0] = 0 capacity,
//              inputs in state[1..], 8 full rounds (4 + 4) around N_P partial
//              rounds, x^5 S-box, ark before every S-box layer, MDS after every
//              round, out = state[0]. Needs only Node.
//   circom     Compiles a tiny wrapper around the real poseidon255.circom with
//              the circom compiler and runs the generated wasm witness
//              calculator on every vector. Needs `circom` on PATH (or
//              CIRCOM=/path/to/circom).
//
// The vectors are deterministic: the inputs are a fixed list below, so
// regenerating never changes the file unless the circuit or constants change.
// Every run also checks the reference evaluator against outputs the real
// circom witness calculator produced earlier (CIRCOM_ANCHORS below).
//
// Usage:
//   node scripts/poseidon-vectors.cjs            regenerate the fixture (reference)
//   node scripts/poseidon-vectors.cjs --check    fail if the fixture is stale
//   node scripts/poseidon-vectors.cjs --circom   also run the real circom witness
//                                                calculator and fail on any mismatch
//                                                (combine with --check in CI that
//                                                has circom installed)

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const root = path.join(__dirname, "..");
const CONSTANTS_FILE = path.join(root, "circuits", "poseidon255_constants.circom");
const POSEIDON_FILE = path.join(root, "circuits", "poseidon255.circom");
const FIXTURE = path.join(root, "circuits", "test", "poseidon_vectors.json");

// BLS12-381 scalar field modulus (the circom --prime bls12381 field).
const P = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;

// Same table as Poseidon255 in circuits/poseidon255.circom.
const N_P_ARRAY = [56, 56, 56, 56, 57, 57, 57, 57, 57, 57, 57, 57, 57, 57, 57, 57];
const N_F = 8;

// Arities used by the Setu circuits: nullifierHash (1), precommitment and
// Merkle nodes (2), commitment / discloseHash / auditorTag (3).
const ARITIES = [1, 2, 3];

// ---------------------------------------------------------------------------
// Fixed inputs. Keep this list append-only so existing vector ids are stable.
// All inputs are canonical field elements (< p); non-canonical encodings are
// deliberately out of scope (see the fixture's "scope" note).
// ---------------------------------------------------------------------------
const EDGE = {
  zero: 0n,
  one: 1n,
  two: 2n,
  u32_max: (1n << 32n) - 1n,
  u64_max: (1n << 64n) - 1n,
  two_pow_64: 1n << 64n,
  u128_max: (1n << 128n) - 1n,
  two_pow_128: 1n << 128n,
  two_pow_253: 1n << 253n,
  two_pow_254: 1n << 254n, // largest power of two below p
  half_p: (P - 1n) / 2n,
  p_minus_2: P - 2n,
  p_minus_1: P - 1n, // largest canonical field element
};

const NAMED = {
  readme_sample: 123456789n,
  denomination: 1000000000n,
  viewing_key: 99999n,
  receipt_nonce: 31337n,
  // nullifierHash from the committed disclosure sample (libs/zk/testdata).
  sample_nullifier_hash:
    50965195888132986870075188991270610090721666015373119467878104864524153103363n,
};

// Outputs previously produced by the real circom witness calculator and
// recorded elsewhere in the repo. The reference evaluator must reproduce them
// on every run, so it cannot silently drift from the circuit even when circom
// is not installed.
const CIRCOM_ANCHORS = [
  {
    source: "circuits/test/README.md (test_poseidon witness, out1)",
    inputs: [123456789n],
    output: 49771379518533783451081444171936304251693849153677701053778138403868110038125n,
  },
  {
    source: "circuits/test/README.md (test_poseidon witness, out2)",
    inputs: [123456789n, 0n],
    output: 2595333311380081774082696984545715941782212075692277571540746075566179600420n,
  },
  {
    source: "libs/zk/testdata/receipt_tags.json (legacyAuditorTag)",
    inputs: [99999n, NAMED.sample_nullifier_hash],
    output: 3785741437786175175007704804125457510124005247752304189622097515118393276679n,
  },
  {
    source: "libs/zk/testdata/receipt_tags.json (cases[0].auditorTag)",
    inputs: [99999n, NAMED.sample_nullifier_hash, 31337n],
    output: 48504087352648101872232104541849549896624195243212218591472176225635135984236n,
  },
];

function buildCases() {
  const cases = [];
  const edgeNames = Object.keys(EDGE);
  // Arity 1: every edge value and named value.
  for (const name of [...edgeNames, ...Object.keys(NAMED)]) {
    cases.push({ id: `a1_${name}`, inputs: [valueOf(name)] });
  }
  // Arity 2: all-equal edges, mixed zero/max placements, and ordering checks.
  for (const name of edgeNames) {
    cases.push({ id: `a2_${name}_${name}`, inputs: [EDGE[name], EDGE[name]] });
  }
  const pairs = [
    ["zero", "one"],
    ["one", "zero"],
    ["zero", "p_minus_1"],
    ["p_minus_1", "zero"],
    ["one", "p_minus_1"],
    ["u64_max", "two_pow_128"],
    ["two_pow_254", "half_p"],
    ["readme_sample", "zero"],
  ];
  for (const [a, b] of pairs) {
    cases.push({ id: `a2_${a}_${b}`, inputs: [valueOf(a), valueOf(b)] });
  }
  // Arity 3: all-equal edges plus single-hot positions and named samples.
  for (const name of edgeNames) {
    cases.push({ id: `a3_${name}_x3`, inputs: [EDGE[name], EDGE[name], EDGE[name]] });
  }
  const triples = [
    ["p_minus_1", "zero", "zero"],
    ["zero", "p_minus_1", "zero"],
    ["zero", "zero", "p_minus_1"],
    ["one", "two", "p_minus_1"],
    ["p_minus_1", "p_minus_2", "half_p"],
    ["u128_max", "two_pow_253", "u32_max"],
    ["viewing_key", "sample_nullifier_hash", "receipt_nonce"],
  ];
  for (const [a, b, c] of triples) {
    cases.push({ id: `a3_${a}_${b}_${c}`, inputs: [valueOf(a), valueOf(b), valueOf(c)] });
  }
  return cases;
}

function valueOf(name) {
  if (name in EDGE) return EDGE[name];
  if (name in NAMED) return NAMED[name];
  throw new Error(`unknown vector input name: ${name}`);
}

// ---------------------------------------------------------------------------
// Reference evaluator (transcription of the Poseidon255 template).
// ---------------------------------------------------------------------------
const mod = (x) => ((x % P) + P) % P;

// Extract the bracketed literal returned by `function NAME(t)` for t.
function parseConstantsFunction(src, fnName, t) {
  const fnStart = src.indexOf(`function ${fnName}(t)`);
  if (fnStart < 0) throw new Error(`${fnName} not found in constants file`);
  const branch = src.indexOf(`(t == ${t})`, fnStart);
  if (branch < 0) throw new Error(`${fnName}: no branch for t=${t}`);
  const ret = src.indexOf("return", branch);
  const open = src.indexOf("[", ret);
  let depth = 0;
  let end = open;
  for (; end < src.length; end++) {
    if (src[end] === "[") depth++;
    else if (src[end] === "]" && --depth === 0) break;
  }
  return src.slice(open, end + 1);
}

function hexList(literal) {
  return (literal.match(/0x[0-9a-fA-F]+/g) || []).map((h) => BigInt(h));
}

const paramsCache = new Map();
function params(t, src) {
  if (paramsCache.has(t)) return paramsCache.get(t);
  const nP = N_P_ARRAY[t - 2];
  const C = hexList(parseConstantsFunction(src, "CONSTANTS", t));
  const flatM = hexList(parseConstantsFunction(src, "MATRIX", t));
  if (C.length !== t * (nP + N_F)) {
    throw new Error(`t=${t}: expected ${t * (nP + N_F)} round constants, got ${C.length}`);
  }
  if (flatM.length !== t * t) throw new Error(`t=${t}: expected ${t * t} matrix entries`);
  const M = [];
  for (let i = 0; i < t; i++) M.push(flatM.slice(i * t, (i + 1) * t));
  const p = { nP, C, M };
  paramsCache.set(t, p);
  return p;
}

const pow5 = (x) => {
  const x2 = mod(x * x);
  return mod(mod(x2 * x2) * x);
};

function poseidonReference(inputs, src) {
  const t = inputs.length + 1;
  const { nP, C, M } = params(t, src);
  let state = [0n, ...inputs.map(mod)];
  for (let i = 0; i < N_F + nP; i++) {
    state = state.map((s, j) => mod(s + C[i * t + j]));
    const full = i < N_F / 2 || i >= N_F / 2 + nP;
    if (full) state = state.map(pow5);
    else state[0] = pow5(state[0]);
    state = M.map((row) => mod(row.reduce((acc, m, j) => acc + m * state[j], 0n)));
  }
  return state[0];
}

// ---------------------------------------------------------------------------
// Real circom evaluator.
// ---------------------------------------------------------------------------
async function poseidonCircom(cases) {
  const circom = process.env.CIRCOM || "circom";
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "setu-poseidon-vectors-"));
  const out = new Map();
  let version = "";
  try {
    version = execFileSync(circom, ["--version"], { encoding: "utf8" }).trim();
    for (const n of ARITIES) {
      const name = `poseidon_vec_${n}`;
      const file = path.join(work, `${name}.circom`);
      fs.writeFileSync(
        file,
        [
          "pragma circom 2.0.0;",
          `include "${POSEIDON_FILE.replace(/\\/g, "/")}";`,
          "template Wrap(n) {",
          "    signal input in[n];",
          "    signal output out;",
          "    component h = Poseidon255(n);",
          "    for (var i = 0; i < n; i++) { h.in[i] <== in[i]; }",
          "    out <== h.out;",
          "}",
          `component main = Wrap(${n});`,
          "",
        ].join("\n"),
      );
      execFileSync(circom, [file, "--wasm", "--prime", "bls12381", "-o", work], {
        stdio: ["ignore", "ignore", "inherit"],
      });
      const jsDir = path.join(work, `${name}_js`);
      const builder = require(path.join(jsDir, "witness_calculator.js"));
      const calc = await builder(fs.readFileSync(path.join(jsDir, `${name}.wasm`)));
      for (const c of cases.filter((c) => c.inputs.length === n)) {
        const w = await calc.calculateWitness({ in: c.inputs.map(String) }, true);
        out.set(c.id, BigInt(w[1])); // witness[0] = 1, witness[1] = main.out
      }
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  return { version, out };
}

// ---------------------------------------------------------------------------

function render(cases, outputs) {
  const fixture = {
    description:
      "Poseidon255 parity vectors: Circom circuits/poseidon255.circom vs Rust soroban-poseidon (BLS12-381 Fr).",
    generator: "node scripts/poseidon-vectors.cjs",
    rustTest: "cli/coinutils/tests/poseidon_parity.rs",
    field: "BLS12-381 scalar field",
    modulus: P.toString(),
    construction:
      "state = [0, in...]; t = n+1; 8 full + N_P partial rounds (N_P = 56 for t<=5); x^5 S-box; out = state[0]",
    scope:
      "Canonical inputs only (0 <= x < p). Non-canonical encodings (x >= p) are out of scope: circom reduces them mod p, while Rust Fr::from_u256 / from_bytes behavior on such inputs is not pinned here. Prototype test fixture, not an audit of the Poseidon parameters.",
    circomAnchors: CIRCOM_ANCHORS.map((a) => ({
      source: a.source,
      inputs: a.inputs.map(String),
      output: a.output.toString(),
    })),
    vectors: cases.map((c) => ({
      id: c.id,
      arity: c.inputs.length,
      inputs: c.inputs.map(String),
      output: outputs.get(c.id).toString(),
    })),
  };
  return JSON.stringify(fixture, null, 2) + "\n";
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const src = fs.readFileSync(CONSTANTS_FILE, "utf8");
  const cases = buildCases();

  const ids = new Set();
  for (const c of cases) {
    if (ids.has(c.id)) throw new Error(`duplicate vector id ${c.id}`);
    ids.add(c.id);
    for (const x of c.inputs) if (x < 0n || x >= P) throw new Error(`${c.id}: non-canonical input`);
  }

  const failures = [];
  for (const a of CIRCOM_ANCHORS) {
    const got = poseidonReference(a.inputs, src);
    if (got !== a.output) failures.push(`reference disagrees with circom anchor ${a.source}: ${got}`);
  }
  if (!failures.length) console.log(`ok   reference matches ${CIRCOM_ANCHORS.length} recorded circom outputs`);

  const reference = new Map(cases.map((c) => [c.id, poseidonReference(c.inputs, src)]));

  if (args.has("--circom")) {
    const { version, out } = await poseidonCircom(cases);
    for (const c of cases) {
      if (out.get(c.id) !== reference.get(c.id)) {
        failures.push(`${c.id}: circom=${out.get(c.id)} reference=${reference.get(c.id)}`);
      }
    }
    console.log(`circom (${version}) witness outputs checked on ${cases.length} vectors`);
  }

  const rendered = render(cases, reference);
  if (args.has("--check")) {
    const committed = fs.existsSync(FIXTURE) ? fs.readFileSync(FIXTURE, "utf8") : "";
    if (committed !== rendered) {
      failures.push(`${path.relative(root, FIXTURE)} is stale; run: node scripts/poseidon-vectors.cjs`);
    }
  } else {
    fs.writeFileSync(FIXTURE, rendered);
    console.log(`wrote ${path.relative(root, FIXTURE)} (${cases.length} vectors)`);
  }

  if (failures.length) {
    for (const f of failures) console.error(`FAIL ${f}`);
    process.exit(1);
  }
  console.log("ok   poseidon vectors");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
