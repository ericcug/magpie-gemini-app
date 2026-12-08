import { TextDecoder } from "node:util";
import { parse } from "../../native-wire/protobuf.mjs";
import { NativeDirectProvider } from "../native-provider.mjs";
import { MODEL_MODES, isNativeSearchModeAllowed } from "../openai-contract.mjs";
import { decodeNativeSearchMetadata } from "./native-search-metadata.mjs";
import { deleteNativeConversation, isValidConversationId } from "./native-conversation-cleanup.mjs";

const MAX_FRAMES = 4096;
const MAX_WIRE_BYTES = 8 * 1024 * 1024;
const MAX_FRAME_BYTES = 1024 * 1024;
const MAX_METADATA_FRAMES = 128;
const MAX_METADATA_ITEMS = 256;
export const INTERNAL_ATTRIBUTION = Symbol("nativeSearchInternalAttribution");
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
function validUtf8Query(value) {
  try {
    return strictUtf8.decode(Buffer.from(value)) === value;
  } catch {
    return false;
  }
}
const fail = (code, extra = {}) => ({
  ok: false,
  errorCode: code,
  stopRound: [
    "NATIVE_RATE_LIMITED",
    "NATIVE_AUTH_REJECTED",
    "NATIVE_PERMISSION_REJECTED",
    "NATIVE_PERMISSION_OR_AUTH",
    "NATIVE_QUOTA_EXHAUSTED",
    "NATIVE_QUOTA_INSUFFICIENT",
    "NATIVE_AUTH_FAILED",
    "NATIVE_PRECONDITION_REQUIRED",
    "ACCOUNT_LOGIN_REQUIRED",
    "OAUTH_REFRESH_FAILED",
    "NATIVE_TURN_ABORTED",
    "NATIVE_STREAM_RESET",
    "NATIVE_UPSTREAM_UNAVAILABLE",
  ].includes(code),
  citations: [],
  webSources: [],
  citationCount: 0,
  webSourceCount: 0,
  searchExecuted: null,
  ...extra,
});
function one(fields, n, wire = 2) {
  const found = fields.filter((field) => field.number === n);
  if (found.length > 1 || found.some((field) => field.wire !== wire))
    throw Object.assign(new Error(), { code: "INVALID_NATIVE_RESPONSE" });
  return found[0];
}

/** Bounded diagnostic over the same validation path as product native turns.
 * Requires explicit model completion and stable response identity for whole-text updates.
 * Metadata is withheld unless NativeDirectProvider validates the whole turn.
 */
export async function runNativeSearchDiagnostic({
  getAccessToken,
  openTurn,
  query,
  model = "gemini-neon",
  thinkingLevel = 2,
  toolMode = "google",
  deleteConversation = deleteNativeConversation,
  signal,
  timeoutMs = 180000,
  allowNativeTools = false,
  timing,
} = {}) {
  if (
    typeof getAccessToken !== "function" ||
    typeof openTurn !== "function" ||
    typeof deleteConversation !== "function" ||
    (toolMode !== "google" && toolMode !== "youtube_tool") ||
    typeof query !== "string" ||
    !query.trim() ||
    !validUtf8Query(query) ||
    Buffer.byteLength(query, "utf8") > 16 * 1024 ||
    !isNativeSearchModeAllowed(model, thinkingLevel) ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 180000 ||
    typeof allowNativeTools !== "boolean"
  )
    return fail("INVALID_DIAGNOSTIC_INPUT");
  if (signal?.aborted) return fail("NATIVE_TURN_ABORTED");

  const isYoutubeMode = toolMode === "youtube_tool";
  const expectedToolId = isYoutubeMode ? "youtube_tool" : "google";
  const metadataFrames = [];
  const matchedToolEvents = [];
  let toolStatusCount = 0,
    otherToolStatusCount = 0;
  let frameCount = 0;
  let lastTextFrameIndex = 0;
  let totalBytes = 0;
  let citationCount = 0;
  let sourceCount = 0;
  let wrapperFailure = null;
  let capturedToken = null;
  let observedConversationId = null;
  let conversationIdAmbiguous = false;
  const authManager = { getValidAccessToken: () => getAccessToken() };
  const diagnosticTransport = (token, options) => {
    capturedToken = token;
    const turn = openTurn(token, {
      ...options,
      messages: [{ role: "user", content: query }],
      temporaryChat: !isYoutubeMode,
      allowNativeTools,
    });
    const events = (async function* () {
      for await (const event of turn.events) {
        if (event?.type === "frame") {
          frameCount++;
          const bytes = event.bytes;
          if (
            !Buffer.isBuffer(bytes) ||
            bytes.length > MAX_FRAME_BYTES ||
            frameCount > MAX_FRAMES ||
            (totalBytes += bytes.length) > MAX_WIRE_BYTES
          ) {
            wrapperFailure = "NATIVE_RESPONSE_LIMIT";
            throw Object.assign(new Error(), { code: wrapperFailure });
          }
          try {
            const outer = parse(bytes);
            const wrapper = one(outer, 1003);
            if (wrapper) {
              const client = one(parse(wrapper.payload), 1);
              if (client) {
                const fields = parse(client.payload);
                if (isYoutubeMode) {
                  try {
                    const idsField = one(fields, 2);
                    if (idsField) {
                      if (idsField.payload.length > 1024) {
                        throw Object.assign(new Error(), { code: "INVALID_NATIVE_RESPONSE" });
                      }
                      const convField = one(parse(idsField.payload), 1);
                      if (convField && convField.payload.length > 0) {
                        if (convField.payload.length > 256) {
                          throw Object.assign(new Error(), { code: "INVALID_NATIVE_RESPONSE" });
                        }
                        const decodedId = strictUtf8.decode(convField.payload);
                        const exactRoundTrip = Buffer.from(decodedId, "utf8").equals(convField.payload);
                        if (!exactRoundTrip || !isValidConversationId(decodedId)) {
                          throw Object.assign(new Error(), { code: "INVALID_NATIVE_RESPONSE" });
                        }
                        if (observedConversationId === null) {
                          observedConversationId = decodedId;
                        } else if (observedConversationId !== decodedId) {
                          throw Object.assign(new Error(), { code: "INVALID_NATIVE_RESPONSE" });
                        }
                      }
                    }
                  } catch {
                    conversationIdAmbiguous = true;
                    throw Object.assign(new Error(), { code: "INVALID_NATIVE_RESPONSE" });
                  }
                }
                one(fields, 6);
                for (const status of fields.filter(
                  (f) => f.number === 6 || f.number === 8,
                )) {
                  if (status.wire !== 2 || ++toolStatusCount > 256)
                    throw Object.assign(new Error(), {
                      code: "NATIVE_TOOL_STATUS_LIMIT",
                    });
                  const processing = one(parse(status.payload), 2);
                  if (!processing) {
                    if (status.number === 8) otherToolStatusCount++;
                    continue;
                  }
                  const toolFields = parse(processing.payload),
                    idField = one(toolFields, 1),
                    stateField = one(toolFields, 3, 0);
                  if (idField?.payload.length > 128)
                    throw Object.assign(new Error(), {
                      code: "INVALID_NATIVE_RESPONSE",
                    });
                  const toolId = idField
                    ? strictUtf8.decode(idField.payload)
                    : null;
                  let stateEnum = null;
                  if (stateField) {
                    let value = 0n,
                      shift = 0n;
                    for (const byte of stateField.payload) {
                      value |= BigInt(byte & 127) << shift;
                      shift += 7n;
                    }
                    if (value > 2147483647n)
                      throw Object.assign(new Error(), {
                        code: "INVALID_NATIVE_RESPONSE",
                      });
                    stateEnum = Number(value);
                  }
                  if (toolId === expectedToolId)
                    matchedToolEvents.push({
                      frameIndex: frameCount,
                      channel:
                        status.number === 8
                          ? "finalToolInvocations"
                          : "statusUpdate",
                      stateEnum,
                    });
                  else otherToolStatusCount++;
                }
                const model = one(fields, 1);
                if (model) {
                  const modelFields = parse(model.payload);
                  const display = one(modelFields, 2);
                  if (display && display.wire === 2) {
                    const displayText = one(parse(display.payload), 1);
                    if (
                      displayText &&
                      displayText.wire === 2 &&
                      displayText.payload.length > 0
                    ) {
                      lastTextFrameIndex = frameCount;
                    }
                  }
                  if (!isYoutubeMode) {
                    const metadata = decodeNativeSearchMetadata(model.payload);
                    const excludedUrls = Array.isArray(metadata.excludedUrls) ? metadata.excludedUrls : [];
                    if (metadata.citations.length || metadata.webSources.length || excludedUrls.length) {
                      if (metadataFrames.length >= MAX_METADATA_FRAMES)
                        throw Object.assign(new Error(), {
                          code: "NATIVE_METADATA_LIMIT",
                        });
                      citationCount += metadata.citations.length;
                      sourceCount += metadata.webSources.length + excludedUrls.length;
                      if (
                        citationCount > MAX_METADATA_ITEMS ||
                        sourceCount > MAX_METADATA_ITEMS
                      )
                        throw Object.assign(new Error(), {
                          code: "NATIVE_METADATA_LIMIT",
                        });
                      metadataFrames.push({
                        frameIndex: frameCount,
                        citations: metadata.citations,
                        webSources: metadata.webSources,
                        excludedUrls,
                      });
                    }
                  }
                }
              }
            }
          } catch (error) {
            wrapperFailure =
              error?.code && /^[A-Z0-9_]{1,80}$/.test(error.code)
                ? error.code
                : "INVALID_NATIVE_RESPONSE";
            throw Object.assign(new Error(), { code: wrapperFailure });
          }
        }
        yield event;
      }
    })();
    return { ...turn, events };
  };

  const provider = new NativeDirectProvider(authManager, {
    openTurn: diagnosticTransport,
    timeoutMs,
    allowTextSnapshotReplacement: true,
  });
  let report;
  try {
    const result = await provider.runTurn(
      "diagnostic",
      {
        model,
        messages: [{ role: "user", content: query }],
        thinking_level: thinkingLevel,
      },
      () => {},
      { signal, ...(timing ? { timing } : {}) },
    );
    const expectedMode = Object.hasOwn(MODEL_MODES, model) ? MODEL_MODES[model] : null;
    // Upstream may promote Hydrogen native tool thinking_level 0 to 1.
    const thinkingOk =
      allowNativeTools && model === "gemini-hydrogen" && thinkingLevel === 0
        ? (result.thinkingLevel === 0 || result.thinkingLevel === 1)
        : result.thinkingLevel === thinkingLevel;
    if (result.resolvedModeCategory !== expectedMode || !thinkingOk) {
      report = fail("NATIVE_THINKING_MISMATCH");
    } else {
      const finalCount = matchedToolEvents.filter(
        (event) => event.channel === "finalToolInvocations",
      ).length;
      const reported = finalCount > 0;
      report = {
        ok: true,
        answer: result.content,
        query,
        requestedModel: model,
        revisionCount: result.revisionCount,
        resolvedModeCategory: result.resolvedModeCategory,
        ...(result.attribution !== undefined ? { [INTERNAL_ATTRIBUTION]: result.attribution } : {}),
        requestedThinkingLevel: thinkingLevel,
        thinkingLevel: result.thinkingLevel,
        nativeToolsRequested: allowNativeTools,
        toolMode,
        searchExecuted: null,
        googleToolReported: !isYoutubeMode && reported,
        googleToolStatusCount: !isYoutubeMode ? matchedToolEvents.length : 0,
        googleFinalInvocationCount: !isYoutubeMode ? finalCount : 0,
        googleToolEvents: !isYoutubeMode ? matchedToolEvents : [],
        ...(isYoutubeMode
          ? {
              youtubeToolReported: reported,
              youtubeToolStatusCount: matchedToolEvents.length,
              youtubeFinalInvocationCount: finalCount,
            }
          : {}),
        otherToolStatusCount,
        toolEvidenceKind:
          "validated-upstream-tool-report; state-enum-semantics-unmapped",
        lastTextFrameIndex,
        framesWithMetadata: metadataFrames.map(({ frameIndex }) => frameIndex),
        citations: metadataFrames.flatMap(({ frameIndex, citations }) =>
          citations.map((item) => ({ ...item, frameIndex })),
        ),
        webSources: metadataFrames.flatMap(({ frameIndex, webSources }) =>
          webSources.map((item) => ({ ...item, frameIndex })),
        ),
        excludedUrls: metadataFrames.flatMap(({ excludedUrls = [] }) => excludedUrls),
        citationCount: metadataFrames.reduce(
          (n, item) => n + item.citations.length,
          0,
        ),
        webSourceCount: metadataFrames.reduce(
          (n, item) => n + item.webSources.length,
          0,
        ),
        quotaObservation: result.quotaObservation,
      };
    }
  } catch (error) {
    const foreignToolSticky = otherToolStatusCount > 0;
    const code = foreignToolSticky
      ? "UNSUPPORTED_NATIVE_TOOL_REPORT"
      : (wrapperFailure ??
        (typeof error?.code === "string" && /^[A-Z0-9_]{1,80}$/.test(error.code)
          ? error.code
          : "NATIVE_TURN_FAILED"));
    const errorStatus =
      !foreignToolSticky &&
      !wrapperFailure &&
      Number.isInteger(error?.status) &&
      error.status >= 400 &&
      error.status <= 599
        ? error.status
        : null;
    const evidence = foreignToolSticky ? null : error?.nativeEvidence;
    report = fail(code, {
      ...(errorStatus !== null ? { errorStatus } : {}),
      ...(evidence ? { nativeEvidence: evidence } : {}),
    });
  } finally {
    if (isYoutubeMode) {
      let conversationCleanedUp = null;
      if (capturedToken && observedConversationId && !conversationIdAmbiguous) {
        let cleanupTimer = null;
        try {
          const cleanup = await Promise.race([
            Promise.resolve()
              .then(() =>
                deleteConversation(capturedToken, observedConversationId, {
                  timeoutMs: 5000,
                }),
              )
              .catch(() => ({ ok: false, code: "CLEANUP_FAILED" })),
            new Promise((resolve) => {
              cleanupTimer = setTimeout(
                () => resolve({ ok: false, code: "CLEANUP_TIMEOUT" }),
                5000,
              );
              cleanupTimer.unref?.();
            }),
          ]);
          conversationCleanedUp = cleanup?.ok === true;
        } catch {
          conversationCleanedUp = false;
        } finally {
          if (cleanupTimer !== null) clearTimeout(cleanupTimer);
        }
      }
      if (report && typeof report === "object") {
        report.conversationCleanedUp = conversationCleanedUp;
      }
    }
  }
  return report;
}
