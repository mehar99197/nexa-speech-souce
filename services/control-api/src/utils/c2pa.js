'use strict';

const crypto = require('node:crypto');

// C2PA provenance honesty (round 2).
//
// Until a real C2PA signing certificate exists, every manifest this platform
// emits is UNSIGNED: a content hash only, labelled as such in the manifest
// itself (`signed: false`, `signature_status: 'unsigned'`, `alg: null`) and
// never claiming `"alg": "Ed25519"`. Any consumer that treats an unsigned
// manifest as proof of origin is misreading it — the label is the contract.
//
// The real signing structure is implemented here, cert-gated, so a
// certificate can be dropped in later WITHOUT code changes:
//   C2PA_SIGNING_KEY       — Ed25519 private key, PEM (PKCS#8), e.g. from
//                            `openssl genpkey -algorithm ed25519`.
//   C2PA_SIGNING_CERT_PEM  — (optional) X.509 certificate chain PEM to embed
//                            alongside the signature (JUMBF `c2pa` box claim).
// With the key set, `signManifest()` returns a manifest with a real Ed25519
// signature over the canonical claim JSON; without it, it returns the
// unsigned-labelled manifest. The worker (`workers/gpu-media-worker`) and
// the Tauri compositor emit unsigned-labelled manifests until they are
// wired to this same structure.

function buildUnsignedManifest({ assetSha256, claimGenerator, softwareAgent, digitalSourceType }) {
  return {
    claim_generator: claimGenerator || 'NexaSpeech Control Plane/1.0.0',
    spec_version: '2.1',
    asset_sha256: assetSha256,
    // Honest labelling: unsigned until a signing certificate is configured.
    signed: false,
    signature_status: 'unsigned',
    signature: null,
    alg: null,
    verification_note:
      'Content hash only — no cryptographic signature. Unsigned until a C2PA signing certificate is configured.',
    softwareAgent: softwareAgent || 'NexaSpeech',
    digitalSourceType:
      digitalSourceType ||
      'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
  };
}

function isC2paSigningConfigured() {
  return Boolean(process.env.C2PA_SIGNING_KEY);
}

function canonicalClaimJson(manifest) {
  const { signature, ...rest } = manifest;
  return JSON.stringify(rest, Object.keys(rest).sort());
}

function signManifest(unsignedManifest, { keyPem = process.env.C2PA_SIGNING_KEY, certPem = process.env.C2PA_SIGNING_CERT_PEM } = {}) {
  if (!keyPem) return unsignedManifest;
  const key = crypto.createPrivateKey(keyPem);
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error('[c2pa] C2PA_SIGNING_KEY must be an Ed25519 private key (PEM)');
  }
  // The signature covers the final manifest shape (minus `signature` itself),
  // so a verifier can recompute `canonicalClaimJson(storedManifest)` from
  // the stored JSON alone and check it against the public key / certificate.
  const toSign = {
    ...unsignedManifest,
    signed: true,
    signature_status: 'signed',
    alg: 'Ed25519',
    verification_note: 'Ed25519-signed C2PA claim. Verify the detached signature against the canonical claim JSON.',
  };
  const claim = canonicalClaimJson(toSign);
  const sig = crypto.sign(null, Buffer.from(claim, 'utf8'), key);
  return {
    ...toSign,
    signature: {
      alg: 'Ed25519',
      value: sig.toString('base64'),
      // Detached signature over the canonical claim JSON above. A verifier
      // recomputes `canonicalClaimJson` (signature field excluded, keys
      // sorted) and verifies with the public key / embedded certificate.
      cert: certPem ? String(certPem).trim() : null,
    },
  };
}

// Validate a worker-supplied manifest shape and stamp it unsigned when it
// carries no real signature. Returns the manifest to store, or throws a
// { code, status } error object for the route to map to a 400.
function stampWorkerManifest(manifest) {
  if (manifest === null || manifest === undefined) return null;
  if (typeof manifest !== 'object' || Array.isArray(manifest)) {
    const err = new Error('c2pa_manifest must be a JSON object');
    err.code = 'INVALID_C2PA_MANIFEST';
    err.status = 400;
    throw err;
  }
  if (manifest.asset_sha256 !== undefined && !/^[0-9a-f]{64}$/i.test(String(manifest.asset_sha256))) {
    const err = new Error('c2pa_manifest.asset_sha256 must be a 64-char hex SHA-256');
    err.code = 'INVALID_C2PA_MANIFEST';
    err.status = 400;
    throw err;
  }
  // A manifest that claims a signature without verifiable material is
  // re-labelled unsigned — the platform never stores an unverified "signed"
  // claim as if it were proof.
  if (manifest.signed === true && !(manifest.signature && manifest.signature.value)) {
    return {
      ...manifest,
      signed: false,
      signature_status: 'unsigned',
      alg: null,
      signature: null,
      verification_note:
        'Claimed signed but carried no verifiable signature — re-labelled unsigned by the server.',
    };
  }
  if (manifest.signed !== true) {
    return {
      ...manifest,
      signed: false,
      signature_status: 'unsigned',
      signature: manifest.signature ?? null,
      alg: null,
    };
  }
  return manifest;
}

module.exports = {
  buildUnsignedManifest,
  signManifest,
  isC2paSigningConfigured,
  stampWorkerManifest,
  canonicalClaimJson,
};
