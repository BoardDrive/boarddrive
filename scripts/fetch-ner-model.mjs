/**
 * Downloads the in-process name-detection model (src/lib/privacy/bert-names.ts)
 * into models/distilbert-NER/ before `next build`. Run by `npm run build`.
 *
 * Not committed: 66 MB would sit in every clone's history forever. Pinned to
 * one Hugging Face revision and checked by SHA-256, so a changed upstream file
 * fails the build instead of silently changing what redaction does. Files
 * already present with the right hash are not downloaded again.
 *
 * Exits non-zero on any failure. A build without the model would still run —
 * the detector fails open to compromise and the name dictionary — but it
 * would quietly drop the strongest name pass, so a deploy must not get there
 * by accident.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const REPO = "onnx-community/distilbert-NER-ONNX";
const REVISION = "3a19fe9404a4469d91aa3d551558a97f68872f67";
const DEST = path.join(process.cwd(), "models", "distilbert-NER");

const FILES = {
  "config.json": "f109facddb205dac712adf5877e4315fae62041bc0916fe808d92abdb594d1fe",
  "tokenizer.json": "cb26b43c98e8266ae3e99c2a583cf8315d73b33a17e6b20b4df7ff1f22392d34",
  "tokenizer_config.json": "3c02f7e3bd40e2aca0235ca42256609fd0cd7d883226e17ddea667f1b1314665",
  "special_tokens_map.json": "5d5b662e421ea9fac075174bb0688ee0d9431699900b90662acd44b2a350503a",
  "onnx/model_int8.onnx": "9419a876387ff2bbe5f21ab7429c7bef93eac86c50353390d4d8fca6e4a210d8",
};

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

async function download(file) {
  const url = `https://huggingface.co/${REPO}/resolve/${REVISION}/${file}`;
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { redirect: "follow" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
  throw new Error(`${file}: ${lastError instanceof Error ? lastError.message : lastError}`);
}

async function main() {
  for (const [file, expected] of Object.entries(FILES)) {
    const target = path.join(DEST, file);
    if (fs.existsSync(target) && sha256(fs.readFileSync(target)) === expected) continue;

    const bytes = await download(file);
    const actual = sha256(bytes);
    if (actual !== expected) {
      throw new Error(`${file}: SHA-256 ${actual} does not match the pinned ${expected}`);
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
    console.log(`[fetch-ner-model] ${file} (${(bytes.length / 1024 / 1024).toFixed(1)} MB)`);
  }
  console.log(`[fetch-ner-model] model ready in ${path.relative(process.cwd(), DEST)}`);
}

main().catch((err) => {
  console.error("[fetch-ner-model] failed:", err.message);
  process.exit(1);
});
