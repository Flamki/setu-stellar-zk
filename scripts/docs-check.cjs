// Docs check: keeps the privacy & compliance limitations doc linked, present,
// and honest. Mirrors site/smoke-check.cjs (ok/fail helpers, failure list,
// non-zero exit) so the repo has one recognizable assertion style.
//
// It pins the acceptance criteria for the limitations-doc work:
//   1. The doc exists and is linked from the README near the product story.
//   2. The doc covers what the proof proves, what it does not prove, the
//      anchor/off-ramp mock status, and the legal caveats.
//   3. Claims stay conservative: the doc keeps the prototype markers that make
//      overclaiming impossible to miss.
//   4. The README (Integration Boundaries) and the site landing page stay
//      honest about prototype limits.
//   5. The submission evidence page keeps its live / local / mock labels and
//      its limits, and everything it cites (files, anchors, functions, tests,
//      contract and transaction IDs) still exists. Offline: it never contacts
//      testnet.
//
// Run: node scripts/docs-check.cjs

const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const failures = [];

function ok(message) {
  console.log(`ok   ${message}`);
}

function fail(message) {
  failures.push(message);
  console.error(`FAIL ${message}`);
}

const DOC_REL = "docs/privacy-compliance-limitations.md";
const EVIDENCE_REL = "docs/evidence/README.md";
const README_REL = "README.md";
const SITE_REL = "site/index.html";

function read(rel) {
  const filePath = path.join(root, rel);
  if (!fs.existsSync(filePath)) {
    return null;
  }
  return fs.readFileSync(filePath, "utf8");
}

// Scope sections the doc must cover (from the issue: what the proof proves,
// what it does not prove, anchor/off-ramp mock status, legal caveats).
const requiredSections = [
  "What the Proof Proves",
  "What the Proof Does Not Prove",
  "Anchor and Off-Ramp Status",
  "Legal Caveats",
];

// Conservative-claim markers. Each is a claim the doc makes about what Setu is
// NOT; if one disappears, the doc is overclaiming and the check fails.
const conservativeMarkers = [
  "not audited",
  "not legal",
  "prototype",
  "stub",
  "trusted setup",
  "testnet",
  "prover-asserted",
];

function checkDocExists() {
  if (read(DOC_REL)) {
    ok(`file exists: ${DOC_REL}`);
  } else {
    fail(`missing file: ${DOC_REL}`);
  }
}

function checkReadmeLinksDoc() {
  const readme = read(README_REL);
  if (!readme) {
    fail(`missing file: ${README_REL}`);
    return;
  }
  if (readme.includes(DOC_REL)) {
    ok(`README links ${DOC_REL}`);
  } else {
    fail(`README does not link ${DOC_REL}`);
  }
}

// Acceptance criterion: "Doc is linked near the product story". The product
// story lives in the README intro, which ends at the first heading
// ("## Live Testnet Deployment"), so the link must appear before it.
function checkLinkNearProductStory() {
  const readme = read(README_REL);
  if (!readme) {
    return;
  }
  const linkAt = readme.indexOf(DOC_REL);
  const storyEndsAt = readme.indexOf("## Live Testnet Deployment");
  if (linkAt === -1) {
    return; // already reported by checkReadmeLinksDoc
  }
  if (storyEndsAt === -1) {
    fail(
      "README lost the 'Live Testnet Deployment' heading; cannot verify the doc link sits near the product story"
    );
    return;
  }
  if (linkAt < storyEndsAt) {
    ok("doc link appears near the product story (before 'Live Testnet Deployment')");
  } else {
    fail("doc link is not near the product story; move it into the README intro");
  }
}

function checkDocSections() {
  const doc = read(DOC_REL);
  if (!doc) {
    return;
  }
  for (const section of requiredSections) {
    if (doc.includes(section)) {
      ok(`doc covers: ${section}`);
    } else {
      fail(`doc missing section: ${section}`);
    }
  }
}

function checkDocConservative() {
  const doc = read(DOC_REL);
  if (!doc) {
    return;
  }
  const lower = doc.toLowerCase();
  for (const marker of conservativeMarkers) {
    if (lower.includes(marker)) {
      ok(`doc stays conservative: mentions '${marker}'`);
    } else {
      fail(`doc may overclaim: no '${marker}' anywhere`);
    }
  }
}

// Acceptance criterion: "README or comments stay honest about prototype
// limits". The Integration Boundaries section must keep its two sharpest
// prototype admissions.
function checkReadmeHonest() {
  const readme = read(README_REL);
  if (!readme) {
    return;
  }
  const lower = readme.toLowerCase();
  for (const marker of ["stub", "not production-secure"]) {
    if (lower.includes(marker)) {
      ok(`README stays honest: '${marker}'`);
    } else {
      fail(`README prototype limit removed: '${marker}'`);
    }
  }
}

// The landing page makes KYC/AML-style claims; if it does, the limitations
// doc must be linked right there so the claim is paired with the caveats.
function checkSiteClaimsHonest() {
  const site = read(SITE_REL);
  if (!site) {
    return;
  }
  const claimsCompliance = /KYC\/AML|Regulatory Standards/i.test(site);
  if (!claimsCompliance) {
    ok("site makes no KYC/AML compliance claim; nothing to pair");
    return;
  }
  if (site.includes("privacy-compliance-limitations")) {
    ok("site KYC/AML claims are paired with the limitations doc link");
  } else {
    fail("site claims KYC/AML compliance without linking the limitations doc");
  }
}

// Sections that separate the three evidence tiers, and the admissions that stop
// the page from overclaiming.
const evidenceSections = ["## Live testnet", "## Local proof", "## Product mock"];
const evidenceLimits = [
  "unaudited testnet prototype",
  "older than the code on `main`",
  "No `verify_disclosure` transaction exists",
  "does not demonstrate privacy",
  "not\nproduction-secure",
];

// GitHub-style heading anchors.
function headingAnchors(markdown) {
  return new Set(
    [...markdown.matchAll(/^#+ (.+)$/gm)].map((match) =>
      match[1]
        .toLowerCase()
        .replace(/[^\w\- ]/g, "")
        .replace(/ /g, "-")
    )
  );
}

// Contract IDs plus the hashes of linked transactions.
function chainIds(text) {
  return new Set([
    ...(text.match(/\bC[A-Z2-7]{55}\b/g) || []),
    ...[...text.matchAll(/testnet\/tx\/([0-9a-f]{64})/g)].map((match) => match[1]),
  ]);
}

function checkEvidencePage() {
  const page = read(EVIDENCE_REL);
  const readme = read(README_REL);
  if (!page || !readme) {
    fail(`missing file: ${page ? README_REL : EVIDENCE_REL}`);
    return;
  }
  const before = failures.length;

  if (!readme.includes(`](${EVIDENCE_REL})`)) {
    fail(`README does not link ${EVIDENCE_REL}`);
  }
  for (const section of evidenceSections) {
    if (!page.includes(`\n${section}\n`)) fail(`evidence page missing section: ${section}`);
  }
  for (const limit of evidenceLimits) {
    if (!page.includes(limit)) {
      fail(`evidence page limit removed: '${limit.replace("\n", " ")}'`);
    }
  }

  // Relative links and images resolve, including #anchors into markdown.
  const pageDir = path.dirname(EVIDENCE_REL);
  for (const [, target] of page.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^https?:/.test(target)) continue;
    const [file, anchor] = target.split("#");
    const rel = file ? path.posix.join(pageDir, file) : EVIDENCE_REL;
    if (!fs.existsSync(path.join(root, rel))) {
      fail(`evidence page links a missing file: ${target}`);
    } else if (anchor && !headingAnchors(read(rel)).has(anchor)) {
      fail(`evidence page links a missing heading: ${target}`);
    }
  }

  // "`name` in [label](file)" must name something defined in that file.
  for (const [, name, target] of page.matchAll(/`(\w+)` in \[[^\]]+\]\(([^)]+)\)/g)) {
    const source = read(path.posix.join(pageDir, target)) || "";
    if (!new RegExp(`\\b(fn|function) ${name}\\b`).test(source)) {
      fail(`evidence page cites ${name}, which is not defined in ${target}`);
    }
  }

  // Tests cited in the "Local proof" table exist.
  const rustTests = [
    "contract/src/test.rs",
    "libs/zk/src/test.rs",
    "cli/circom2soroban/src/main.rs",
  ]
    .map((rel) => read(rel) || "")
    .join("\n");
  const localProof = page.split("\n## Local proof\n")[1]?.split("\n## ")[0] || "";
  const cited = localProof
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .flatMap((line) => [...(line.split("|")[2] || "").matchAll(/`(\w+)`/g)])
    .map((match) => match[1]);
  if (cited.length === 0) fail("evidence page cites no local tests");
  for (const name of cited) {
    if (!new RegExp(`#\\[test\\][^{}]*\\bfn ${name}\\b`).test(rustTests)) {
      fail(`evidence page cites a test that does not exist: ${name}`);
    }
  }

  // Same deployment on both pages, so neither goes stale alone.
  const onPage = chainIds(page);
  const inReadme = chainIds(readme);
  for (const id of new Set([...onPage, ...inReadme])) {
    if (!onPage.has(id)) fail(`evidence page is missing an ID from the README: ${id}`);
    if (!inReadme.has(id)) fail(`README is missing an ID from the evidence page: ${id}`);
  }

  if (failures.length === before) {
    ok(`evidence page: labels, limits, links, ${cited.length} tests and ${onPage.size} IDs check out`);
  }
}

function main() {
  checkDocExists();
  checkReadmeLinksDoc();
  checkLinkNearProductStory();
  checkDocSections();
  checkDocConservative();
  checkReadmeHonest();
  checkSiteClaimsHonest();
  checkEvidencePage();

  if (failures.length > 0) {
    console.error(`\ndocs check failed with ${failures.length} problem(s):`);
    for (const message of failures) {
      console.error(`- ${message.split("\n")[0]}`);
    }
    process.exit(1);
  }
  console.log("\ndocs check passed");
}

main();
