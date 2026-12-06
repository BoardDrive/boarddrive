/** Attachment descriptions, file naming, and the background attachment summary. */
import OpenAI from "openai";
import { isAiEnabled } from "@/lib/ai-settings";
import { getPrompt } from "./prompts";
import { extractTextFromFile } from "./text-extractor";
import { redactPii } from "@/lib/privacy/redact";
import { redactBoardTexts } from "@/lib/board-context";
import { trimPdfForAi } from "@/lib/pdf/trim";
import { DEFAULT_FULL_EXTRACT_CHARS, DEFAULT_PDF_SUMMARY_PAGES } from "@/lib/constants";
import { fileLogLabel } from "@/lib/attachments/filename";
import {
  getClient,
  getModels,
  gatewayOptions,
  parseJsonObject,
  logUsage,
  NO_REASONING_PROVIDER_OPTIONS,
} from "./gateway";

interface FileAnalysis {
  fileName: string;
  description: string;
}

/**
 * Read the settings `generateFileDescription` needs — AI switch, models, the
 * `file_description` prompt — into this instance's settings cache ahead of an
 * upload. Makes no model call.
 */
export async function warmFileDescription(): Promise<void> {
  await Promise.all([isAiEnabled(), getModels(), getPrompt("file_description")]);
}

export async function generateFileDescription(
  fileBuffer: Buffer,
  mimeType: string,
  originalFileName: string,
  options?: {
    extractedText?: string;
    /**
     * Called once the request to the gateway has been started, before its
     * response is awaited. Lets a caller defer CPU-bound work (upload ingest's
     * full-text redaction) until the request is on its way, so that work fills
     * the wait instead of delaying the send. Must not throw.
     */
    onSend?: () => void;
    /**
     * The district this is for, when there is no request to read it from — a
     * background job. Without it the AI switch reads as on, the district's own
     * `file_description` prompt is silently replaced by the built-in one, and
     * the file name's staff-name allow-list comes back empty. Request routes
     * omit it.
     */
    tenantId?: string | null;
  }
): Promise<FileAnalysis | null> {
  let userContent: OpenAI.ChatCompletionContentPart[];
  try {
    const [client, { modelLite }, promptTemplate] = await Promise.all([
      getClient(options?.tenantId),
      getModels(),
      getPrompt("file_description", options?.tenantId),
    ]);
    // Filenames are PII. Staff routinely name files after their subject
    // ("Ellery_Marcus_referral.pdf"), and the default prompt template
    // interpolates the name verbatim — so the name has to be redacted on the
    // way in, exactly like the document body. redactPii throws on failure, and
    // this function rethrows, so a broken redactor blocks the send.
    const safeFileName = await redactPii(originalFileName, options?.tenantId);
    const promptText = promptTemplate.replace("{{originalFileName}}", safeFileName);

    if (options?.extractedText !== undefined) {
      userContent = [{ type: "text", text: `${promptText}\n\nDocument content:\n${options.extractedText}` }];
    } else {
      // Text only, always. Raw bytes are never sent: an image cannot be run
      // through redaction, so sending one bypasses every PII control. Files
      // with no extractable text are skipped rather than sent as pictures.
      const text = await extractTextFromFile(fileBuffer, mimeType, originalFileName);
      if (!text) {
        console.log(`[openai-compat] Skipping file description — no extractable text in ${fileLogLabel(originalFileName)}`);
        return null;
      }
      userContent = [{ type: "text", text: `${promptText}\n\nDocument content:\n${text}` }];
    }

    const startMs = Date.now();
    // Reasoning off: the uploader is watching a progress bar for this answer,
    // which is a short name and one sentence. A reasoning-capable
    // `aiModelLite` (Gemini Flash thinks by default) otherwise spends the wait
    // — and part of the 1,024-token budget the JSON has to fit in — thinking.
    const gateway = await gatewayOptions(
      "file-description",
      modelLite,
      undefined,
      NO_REASONING_PROVIDER_OPTIONS
    );
    const pending = client.chat.completions.create({
      model: modelLite,
      max_tokens: 1024,
      temperature: 0.3,
      messages: [{ role: "user", content: userContent }],
      ...gateway,
    });
    options?.onSend?.();
    const response = await pending;
    logUsage("File description", startMs, response.usage);

    const parsed = parseJsonObject(response.choices[0]?.message?.content ?? "") as FileAnalysis;
    if (!parsed.fileName || !parsed.description) return null;
    if (parsed.fileName.length < 3 || parsed.fileName.length > 100) return null;
    if (parsed.description.length < 5 || parsed.description.length > 200) return null;
    return parsed;
  } catch (err) {
    console.error("[openai-compat] File description error:", err);
    throw err;
  }
}

/**
 * Turn an uploader's own sentence into a filename and description.
 *
 * This runs on the DECLINED-consent path, and the distinction matters: the
 * model never sees the document, only the sentence a human wrote about it,
 * already redacted by the caller. That is a much smaller disclosure than the
 * file itself, and it is text the uploader knowingly authored for this purpose
 * — but it IS a disclosure, so the consent modal says so and the caller logs it.
 *
 * Callers must pass redacted text. This function does not redact, because the
 * caller needs the redacted string for storage too and redacting twice would
 * renumber the placeholders.
 */
export async function nameFromTypedDescription(
  redactedDescription: string
): Promise<FileAnalysis | null> {
  const trimmed = redactedDescription.trim();
  if (!trimmed) return null;

  try {
    const [client, { modelNaming }, promptTemplate] = await Promise.all([
      getClient(),
      getModels(),
      getPrompt("declined_file_naming"),
    ]);
    const promptText = promptTemplate.replace("{{typedDescription}}", trimmed);

    const startMs = Date.now();
    // The lite model (`modelNaming` is `modelLite`). The input is one
    // sentence and the output is a label, so the full model buys nothing here
    // and costs latency on the upload path.
    const response = await client.chat.completions.create({
      model: modelNaming,
      max_tokens: 200,
      temperature: 0.2,
      messages: [{ role: "user", content: promptText }],
      // Reasoning off, as for the file description: a label from one sentence.
      ...(await gatewayOptions("file-naming", modelNaming, undefined, NO_REASONING_PROVIDER_OPTIONS)),
    });
    logUsage("Declined-consent file naming", startMs, response.usage);

    const parsed = parseJsonObject(response.choices[0]?.message?.content ?? "") as FileAnalysis;
    if (!parsed.fileName || !parsed.description) return null;
    if (parsed.fileName.length < 3 || parsed.fileName.length > 100) return null;
    if (parsed.description.length < 5 || parsed.description.length > 200) return null;
    return parsed;
  } catch (err) {
    // Soft-fail on purpose. The caller falls back to slugifying the sentence
    // locally, which is a worse label but a perfectly usable one. Declining AI
    // on a document must not be able to make the upload itself fail.
    console.error("[openai-compat] Declined-consent naming failed (falling back):", err);
    return null;
  }
}

/**
 * The prompt asks for 25-75 words — about 100 tokens of prose — so the old
 * ceiling of 300 looked like ample headroom. It was not, because the budget is
 * not spent on prose alone: `aiModelLite` is reasoning-capable, and a model
 * that thinks for 288 tokens before writing gets cut off four tokens into the
 * answer. Thinking is turned off below, which is the real fix; this ceiling is
 * the backstop for a district that points `aiModelLite` at a model whose
 * reasoning cannot be disabled through either passthrough key.
 */
const ATTACHMENT_SUMMARY_MAX_TOKENS = 1024;

export async function summarizeAttachmentForMeeting(
  buffer: Buffer,
  mimeType: string,
  fileName: string,
  itemTitle: string,
  options?: { extractedText?: string; tenantId?: string | null }
): Promise<string> {
  // What the stored placeholder calls the file. Filled in once the name has been
  // redacted; until then (and if redaction is what failed) it says nothing about
  // the file, because this string is stored as the attachment's summary and read
  // by every tool that later builds on it.
  let safeName = "name withheld";
  try {
    // The district is passed to getClient too: from a workflow step there is no
    // request to read it from, and `isAiEnabled()` with no district reads as ON.
    const [client, { modelLite }, systemPrompt] = await Promise.all([
      getClient(options?.tenantId),
      getModels(),
      getPrompt("school_board_policy_analyst", options?.tenantId ?? undefined),
    ]);

    // The item title is free text a person typed — it can be the subject's
    // name as easily as the file name can — so it goes through the same pass.
    const [headerName, headerItem] = await redactBoardTexts(
      [fileName, itemTitle],
      options?.tenantId
    );
    safeName = headerName;
    const header = `Document: ${headerName}\nAgenda item: ${headerItem || "n/a"}`;
    let userContent: OpenAI.ChatCompletionContentPart[];
    if (options?.extractedText !== undefined) {
      userContent = [{ type: "text", text: `${header}\n\n---\n\n${options.extractedText}` }];
    } else {
      // Text only — see generateFileDescription. Images and other
      // non-extractable files never reach the model.
      const summaryBuffer =
        mimeType === "application/pdf" ? await trimPdfForAi(buffer, DEFAULT_PDF_SUMMARY_PAGES) : buffer;
      // The summary budget, as an upload gives it. Bare, this reads the file-
      // labelling default (3,000 characters) — a summary of a contract's first
      // page. Every caller that lands here (a workflow reading a stored file
      // itself, as an emailed attachment does) meant the full budget.
      const text = await extractTextFromFile(summaryBuffer, mimeType, fileName, {
        maxChars: DEFAULT_FULL_EXTRACT_CHARS,
        maxPages: DEFAULT_PDF_SUMMARY_PAGES,
      });
      if (!text) return `[File: ${safeName}]`;
      userContent = [{ type: "text", text: `${header}\n\n---\n\n${text}` }];
    }

    const startMs = Date.now();
    const response = await client.chat.completions.create({
      model: modelLite,
      max_tokens: ATTACHMENT_SUMMARY_MAX_TOKENS,
      temperature: 0.3,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent },
      ],
      // A 25-75 word description of a document is not a task chain-of-thought
      // improves, and on this call it was actively destructive: reasoning bills
      // against the same completion budget the answer comes out of, so the
      // summary was being truncated mid-sentence by tokens the district never
      // saw. Same passthrough the command bar uses — one key per provider a
      // district might point aiModelLite at, each read only by its own
      // provider, so both are no-ops elsewhere. See gatewayOptions.
      //
      // Google added after a district moved aiModelLite to a Gemini model
      // (2.5 Flash / Flash-Lite, 3.8 Flash) and hit this exact truncation
      // again — thinkingBudget: 0 is Gemini's equivalent off switch, same as
      // Anthropic's `thinking.disabled` and OpenAI's `reasoningEffort: none`
      // above. Any model family with a reasoning toggle this code doesn't yet
      // know about can reintroduce the bug; this list is not exhaustive.
      ...(await gatewayOptions(
        "attachment-summary",
        modelLite,
        undefined,
        NO_REASONING_PROVIDER_OPTIONS
      )),
    });
    const choice = response.choices[0];
    logUsage(`Attachment summary (${fileLogLabel(fileName)})`, startMs, response.usage, choice?.finish_reason);

    // Truncation is silent otherwise: a cut-off summary is a non-empty string
    // that saves and renders like any other, so the district reads a sentence
    // that stops mid-word and nothing in the logs says why.
    if (choice?.finish_reason === "length") {
      console.warn(
        `[openai-compat] Attachment summary (${fileLogLabel(fileName)}) hit max_tokens ` +
          `(${ATTACHMENT_SUMMARY_MAX_TOKENS.toLocaleString()}, model=${modelLite}) — ` +
          `the stored summary is truncated. usage=${JSON.stringify(response.usage ?? {})}`
      );
    }

    // Deliberately NO reasoning_content fallback, unlike the command bar and
    // the minutes date check. Those parse a fixed schema out of whatever they
    // get; this string is written to the agenda for the board to read, so
    // falling back to a model's internal monologue would publish it. The
    // filename placeholder is the honest answer when there is no summary.
    return choice?.message?.content?.trim() || `[File: ${safeName}]`;
  } catch (err) {
    console.error(`[openai-compat] Attachment summary error for ${fileLogLabel(fileName)}:`, err);
    return `[File: ${safeName}]`;
  }
}
