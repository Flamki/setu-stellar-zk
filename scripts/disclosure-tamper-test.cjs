// Negative test for circuits/disclosure.circom: the disclosed amount cannot be
// changed after the commitment was derived.
//
// The inputs and the tampered amount are in
// circuits/test/disclosure_tampered_value.json. The compute-only twin
// (circuits/disclosure_witness.circom) derives matching public signals, then:
//
//   witness  the untouched inputs are accepted; a tampered `value` is rejected,
//            including when either hash is recomputed to match it. Those two
//            cases leave one constraint each to catch the change.
//   proof    a real Groth16 proof verifies with its own public signals and is
//            rejected when discloseHash is replaced by the tampered amount's.
//
// Needs `circom` 2.2.x and `snarkjs` 0.7.x on PATH (or CIRCOM= / SNARKJS=).
// Runs offline: no testnet, wallet or Stellar CLI. The Groth16 setup is a
// throwaway single-contributor one in a temp directory, not a production setup.
//
// Run: node scripts/disclosure-tamper-test.cjs

"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");

const root = path.join(__dirname, "..");
const CIRCUITS = path.join(root, "circuits");
const FIXTURE = path.join(CIRCUITS, "test", "disclosure_tampered_value.json");
const CIRCOM = process.env.CIRCOM || "circom";
const SNARKJS = process.env.SNARKJS || "snarkjs";

const failures = [];

function check(passed, message) {
  if (passed) {
    console.log(`ok   ${message}`);
  } else {
    failures.push(message);
    console.error(`FAIL ${message}`);
  }
}

async function compile(name, work) {
  execFileSync(
    CIRCOM,
    [path.join(CIRCUITS, `${name}.circom`), "--r1cs", "--wasm", "--prime", "bls12381", "-o", work],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  const jsDir = path.join(work, `${name}_js`);
  const builder = require(path.join(jsDir, "witness_calculator.js"));
  const wasm = fs.readFileSync(path.join(jsDir, `${name}.wasm`));
  // A fresh calculator per call, so a rejected input cannot affect the next one.
  return async (method, input) => (await builder(wasm))[method](input, true);
}

// True if a constraint rejected the input. Any other error is rethrown, so a
// missing signal or a broken setup cannot pass as a rejection.
async function rejected(disclosure, input) {
  try {
    await disclosure("calculateWitness", input);
    return false;
  } catch (err) {
    if (/Assert Failed/.test(String(err.message))) return true;
    throw err;
  }
}

async function main() {
  const { inputs, tamperedValue } = JSON.parse(fs.readFileSync(FIXTURE, "utf8"));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "setu-disclosure-tamper-"));
  const file = (name) => path.join(work, name);
  const snarkjs = (...args) =>
    execFileSync(SNARKJS, args, { stdio: ["ignore", "ignore", "inherit"] });

  try {
    const twin = await compile("disclosure_witness", work);
    const disclosure = await compile("disclosure", work);

    // witness[0] = 1, then the twin's outputs in declaration order.
    const publicSignals = async (privateInputs) => {
      const w = await twin("calculateWitness", privateInputs);
      return {
        nullifierHash: String(w[1]),
        commitment: String(w[2]),
        discloseHash: String(w[3]),
        auditorTag: String(w[4]),
      };
    };
    const tamperedInputs = { ...inputs, value: tamperedValue };
    const honest = await publicSignals(inputs);
    const tampered = await publicSignals(tamperedInputs);

    check(!(await rejected(disclosure, { ...inputs, ...honest })), "untouched inputs are accepted");
    check(
      await rejected(disclosure, { ...tamperedInputs, ...honest }),
      "tampered value with the original public signals is rejected",
    );
    check(
      await rejected(disclosure, {
        ...tamperedInputs,
        ...honest,
        discloseHash: tampered.discloseHash,
      }),
      "tampered value with a matching discloseHash is rejected by the commitment",
    );
    check(
      await rejected(disclosure, {
        ...tamperedInputs,
        ...honest,
        commitment: tampered.commitment,
      }),
      "tampered value with a matching commitment is rejected by discloseHash",
    );

    snarkjs("powersoftau", "new", "bls12-381", "12", file("pot_0.ptau"));
    snarkjs("powersoftau", "contribute", file("pot_0.ptau"), file("pot_1.ptau"), "--name=test", "-e=test1");
    snarkjs("powersoftau", "prepare", "phase2", file("pot_1.ptau"), file("pot.ptau"));
    snarkjs("groth16", "setup", file("disclosure.r1cs"), file("pot.ptau"), file("disc_0.zkey"));
    snarkjs("zkey", "contribute", file("disc_0.zkey"), file("disc.zkey"), "--name=test", "-e=test2");
    snarkjs("zkey", "export", "verificationkey", file("disc.zkey"), file("vk.json"));

    fs.writeFileSync(
      file("disc.wtns"),
      await disclosure("calculateWTNSBin", { ...inputs, ...honest }),
    );
    snarkjs("groth16", "prove", file("disc.zkey"), file("disc.wtns"), file("proof.json"), file("public.json"));

    const verify = (signals) => {
      fs.writeFileSync(file("signals.json"), JSON.stringify(signals));
      const run = spawnSync(
        SNARKJS,
        ["groth16", "verify", file("vk.json"), file("signals.json"), file("proof.json")],
        { encoding: "utf8" },
      );
      if (run.error) throw run.error;
      if (run.status === 0 && /OK!/.test(run.stdout)) return true;
      if (run.status !== 0 && /Invalid proof/.test(run.stdout)) return false;
      throw new Error(`unexpected snarkjs verify result: ${run.stdout}${run.stderr}`);
    };

    // Order: nullifierHash, commitment, discloseHash, auditorTag, receiptNonce.
    const signals = JSON.parse(fs.readFileSync(file("public.json"), "utf8"));
    check(
      signals[1] === honest.commitment && signals[2] === honest.discloseHash,
      "proof carries the original commitment and discloseHash",
    );
    check(verify(signals), "proof verifies with its own public signals");
    const forged = [...signals];
    forged[2] = tampered.discloseHash;
    check(!verify(forged), "proof is rejected with the tampered amount's discloseHash");
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }

  if (failures.length) {
    console.error(`${failures.length} check(s) failed`);
    process.exitCode = 1;
    return;
  }
  console.log("ok   disclosure tamper test");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
