/**
 * The five MCP tools.
 *
 * Every tool validates its inputs with Zod before any upstream call (the MCP
 * SDK enforces the schema at the protocol layer, so invalid inputs are
 * rejected before the handler runs). Handlers never store user prompts.
 * Tool results are plain text plus a small usage footer; the API key is
 * never included in any result.
 *
 * Content rules baked into the system prompts (channel: "Krishna Vani Ek
 * Shlok" — daily Hindi Krishna devotional Shorts, one Gita shlok a day):
 * - Hook first: the question is complete in the first 2 seconds.
 * - End with a SPECIFIC one-word-answer question, never generic "follow karo".
 * - Never use the words "Hindu mythology" anywhere.
 * - Video prompts always say "no glitter, no sparkle, no dust particles".
 */

import { z } from "zod";
import type { CallToolResult, ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerConfig } from "./config.js";
import { MuseClient, MuseApiError } from "./muse-client.js";
import { RateLimiter } from "./rate-limit.js";

/** The per-request context the MCP SDK passes to tool handlers. */
export type ToolExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

export interface ToolDeps {
  client: MuseClient;
  config: ServerConfig;
  /** Per-tool limiter, keyed by MCP session id + tool name. */
  toolLimiter: RateLimiter;
}

export interface ToolDefinition {
  name: string;
  description: string;
  /** Zod raw shape, as required by McpServer.tool(). */
  inputSchema: Record<string, z.ZodTypeAny>;
  handler: (
    args: Record<string, unknown>,
    extra: ToolExtra,
  ) => Promise<CallToolResult>;
}

const CHANNEL = "Krishna Vani Ek Shlok";

function withUsageFooter(text: string, result: { usage: { promptTokens: number; completionTokens: number; totalTokens: number } }, model: string): CallToolResult {
  const footer = `\n\n---\nModel: ${model} · Tokens: ${result.usage.promptTokens} in / ${result.usage.completionTokens} out`;
  return { content: [{ type: "text", text: `${text}${footer}` }] };
}

function errorResult(message: string): CallToolResult {
  return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
}

async function runTool<T extends Record<string, unknown>>(
  deps: ToolDeps,
  toolName: string,
  extra: ToolExtra,
  args: T,
  systemPrompt: string,
  userPrompt: string,
  maxTokens?: number,
): Promise<CallToolResult> {
  const sessionKey = `${extra.sessionId ?? "no-session"}:${toolName}`;
  const limit = deps.toolLimiter.check(sessionKey);
  if (!limit.allowed) {
    return errorResult(
      `Rate limit reached for ${toolName}. Please wait ${Math.ceil(limit.retryAfterMs / 1000)}s and try again.`,
    );
  }
  try {
    const result = await deps.client.chatCompletion(
      [
        { role: "developer", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      { maxCompletionTokens: maxTokens },
    );
    return withUsageFooter(result.text, result, deps.config.model);
  } catch (err) {
    if (err instanceof MuseApiError) {
      return errorResult(err.message);
    }
    return errorResult("Unexpected server error while calling the Meta API. Please try again.");
  }
}

// ---------------------------------------------------------------------------
// 1. muse_chat — general chat with Meta Muse.
// ---------------------------------------------------------------------------
const museChatSchema = {
  prompt: z.string().trim().min(1, "prompt must not be empty").max(8000, "prompt is too long (max 8000 characters)").describe("The user's message or question for Muse."),
  system: z.string().trim().min(1).max(4000, "system instructions are too long (max 4000 characters)").optional().describe("Optional system instructions that steer Muse's persona, tone, or output format."),
  maxTokens: z.number().int().min(128).max(8192).optional().describe("Optional cap on generated tokens (128-8192). Defaults to the server setting."),
};

const museChatSystem =
  "You are Muse, a helpful AI assistant. Answer clearly and concisely. " +
  "When the user writes in Hindi (Roman or Devanagari), answer in the same script they used.";

// ---------------------------------------------------------------------------
// 2. generate_devotional_script — Hindi Krishna devotional script.
// ---------------------------------------------------------------------------
const devotionalScriptSchema = {
  topic: z.string().trim().min(1, "topic must not be empty").max(500, "topic is too long (max 500 characters)").describe("Topic for the devotional Short, e.g. 'Bhagavad Gita 2.47 — Karmanye Vadhikaraste' or 'Why Krishna did not stop the war'."),
  shlokReference: z.string().trim().min(1).max(200, "shlok reference is too long (max 200 characters)").optional().describe("Optional shlok reference, e.g. 'Bhagavad Gita Adhyay 2 Shlok 47'. If given, use this exact shlok."),
  durationSeconds: z.number().int().min(30).max(120).optional().describe("Target spoken length in seconds (30-120). Default 60."),
};

const devotionalScriptSystem = `You write Hindi devotional video scripts for the YouTube channel "${CHANNEL}" — one Gita shlok a day, told as a story.

STRICT RULES:
- Write entirely in Hindi (Devanagari script), spoken-word style, as the video voiceover.
- HOOK FIRST: open with the main question, complete within the first 2 seconds, so the viewer stops scrolling. No intro, no greeting, no logo line.
- Keep curiosity alive: ask 2-3 questions early, reveal the main answer at the END.
- Target length: about 130-160 Hindi words for ~60 seconds of speech (scale with the requested duration).
- Include, in this exact structure:
  1. HOOK — the opening question.
  2. SHLOK — the Bhagavad Gita shlok in Devanagari, with chapter and verse (verify the wording; if unsure of the exact shlok, say so plainly instead of inventing one).
  3. ARTH — the shlok's meaning in simple Hindi.
  4. VYAKHYA — a short story or explanation that makes the meaning land.
  5. SEEKH — one clear life lesson.
  6. END QUESTION — a SPECIFIC question the viewer can answer in one word (never generic "follow karo" / "subscribe karo").
- Never use the words "Hindu mythology" anywhere.
- Do not add hashtags, titles, or production notes — only the spoken script, under the section headings above.`;

// ---------------------------------------------------------------------------
// 3. generate_youtube_metadata — SEO Shorts titles, description, tags.
// ---------------------------------------------------------------------------
const youtubeMetadataSchema = {
  topic: z.string().trim().min(1, "topic must not be empty").max(500, "topic is too long (max 500 characters)").describe("Topic of the Short, e.g. 'Duryodhan ki badi sena phir bhi darr kyun gaya — Gita Adhyay 1 Shlok 10'."),
  titleCount: z.number().int().min(1).max(5).optional().describe("How many title options to generate (1-5). Default 3."),
};

const youtubeMetadataSystem = `You write SEO metadata for Hindi devotional YouTube Shorts for the channel "${CHANNEL}".

STRICT RULES:
- Titles: question form, in Hindi (Devanagari), each 100 characters or fewer, using words people actually type when searching (e.g. "Bhagavad Gita", "Shlok", "Krishna", "kyun"). Put the question first because the feed truncates titles.
- Description: first 2 lines must repeat the hook question; then 2-3 lines about the video; then a subscribe line for the next shlok ("Kal Shlok X aayega, subscribe kar lijiye" — adapt the number if known, otherwise keep it generic).
- Tags: 12-15 tags, comma-separated, mixing Hindi and Roman search terms.
- Hashtags: up to 15, devotional + growth + reach mix.
- Never use the words "Hindu mythology" anywhere.
- Output format, exactly these sections:
  TITLES
  DESCRIPTION
  TAGS
  HASHTAGS`;

// ---------------------------------------------------------------------------
// 4. generate_video_prompt — cinematic mythological animation prompt.
// ---------------------------------------------------------------------------
const videoPromptSchema = {
  scene: z.string().trim().min(1, "scene must not be empty").max(1000, "scene is too long (max 1000 characters)").describe("Scene to visualise, e.g. 'Krishna on the chariot giving the Gita updesh to Arjun on the Kurukshetra battlefield at dawn'."),
  characters: z.string().trim().min(1).max(500, "characters is too long (max 500 characters)").optional().describe("Characters in the scene and their look, e.g. 'Krishna — young, blue, gold crown with peacock feather, yellow Pitambar; Arjun — warrior prince, bow in hand'."),
  style: z.string().trim().min(1).max(200, "style is too long (max 200 characters)").optional().describe("Visual style, e.g. 'detailed painterly, cinematic, dark dramatic'. Default: detailed painterly cinematic."),
};

const videoPromptSystem = `You write image-to-video prompts for cinematic mythological animation (9:16 vertical, for tools like Google Flow / Veo and TAAFT).

STRICT RULES:
- One self-contained prompt in English, ready to paste into the video generator.
- Include: scene description, every named character with a consistent look (face, outfit, crown, divine glow), character action and emotion, camera movement (e.g. slow push-in on the emotional peak, pull-out on separation), lighting (warm golden divine light from behind the character, dark background), and atmosphere.
- The character must DO something in every shot; emotions must show on the face.
- Always end the prompt with: "no text, no glitter, no sparkle, no dust particles, matte finish".
- Keep the deity looking like the deity: face, tejas, crown, divine glow.
- Output format, exactly these sections:
  PROMPT
  SHOT NOTES (2-3 lines: what moves, where the camera goes, what the viewer should feel)`;

// ---------------------------------------------------------------------------
// 5. generate_content_ideas — daily devotional Shorts ideas.
// ---------------------------------------------------------------------------
const contentIdeasSchema = {
  theme: z.string().trim().min(1).max(300, "theme is too long (max 300 characters)").optional().describe("Optional theme to focus on, e.g. 'Hanuman stories' or 'Gita Adhyay 1'. Without it, mix Gita shloks and lesser-known devotional stories."),
  count: z.number().int().min(1).max(10).optional().describe("How many ideas to generate (1-10). Default 5."),
};

const contentIdeasSystem = `You plan daily content for the Hindi devotional YouTube channel "${CHANNEL}" (one Gita shlok a day plus lesser-known devotional stories).

STRICT RULES:
- Each idea: a title in question form (Hindi, Devanagari, 100 characters or fewer), a one-line hook (the opening question, complete in 2 seconds), the shlok or story reference it is based on, and one line on why it will hold viewers.
- Prefer searchable topics: things people actually type (Gita shlok numbers, Krishna leela, Hanuman, Shiv katha, bhakti kahani).
- Mix formats: Gita shlok days, story days (Hanuman, Shabari, Sudama, Bhishma), and "why" questions.
- Never use the words "Hindu mythology" anywhere.
- Output as a numbered list, one idea per number, with the four lines (TITLE / HOOK / SOURCE / WHY) under each.`;

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------
export function buildTools(deps: ToolDeps): ToolDefinition[] {
  return [
    {
      name: "muse_chat",
      description:
        "Use this when the user wants a general AI answer from Meta Muse. " +
        "Generates a response to any prompt, with optional system instructions to steer persona, tone, or format.",
      inputSchema: museChatSchema,
      handler: async (args, extra) => {
        const { prompt, system, maxTokens } = args as unknown as z.infer<z.ZodObject<typeof museChatSchema>>;
        return runTool(deps, "muse_chat", extra, args, system ?? museChatSystem, prompt, maxTokens);
      },
    },
    {
      name: "generate_devotional_script",
      description:
        "Use this when the user wants a Hindi Krishna devotional video script for the channel. " +
        "Returns a hook-first spoken script (~60-90 seconds) with the Bhagavad Gita shlok in Devanagari, its Hindi meaning, explanation, life lesson, and a specific end question.",
      inputSchema: devotionalScriptSchema,
      handler: async (args, extra) => {
        const { topic, shlokReference, durationSeconds } = args as unknown as z.infer<z.ZodObject<typeof devotionalScriptSchema>>;
        const seconds = durationSeconds ?? 60;
        const userPrompt =
          `Topic: ${topic}\n` +
          (shlokReference ? `Shlok to use: ${shlokReference}\n` : "") +
          `Target spoken length: about ${seconds} seconds.`;
        return runTool(deps, "generate_devotional_script", extra, args, devotionalScriptSystem, userPrompt, 4096);
      },
    },
    {
      name: "generate_youtube_metadata",
      description:
        "Use this when the user wants SEO metadata for a YouTube Short. " +
        "Returns question-form titles (100 characters or fewer), a description whose first lines repeat the hook, tags, and hashtags.",
      inputSchema: youtubeMetadataSchema,
      handler: async (args, extra) => {
        const { topic, titleCount } = args as unknown as z.infer<z.ZodObject<typeof youtubeMetadataSchema>>;
        const userPrompt = `Topic: ${topic}\nGenerate ${titleCount ?? 3} title options.`;
        return runTool(deps, "generate_youtube_metadata", extra, args, youtubeMetadataSystem, userPrompt, 2048);
      },
    },
    {
      name: "generate_video_prompt",
      description:
        "Use this when the user wants a cinematic animation prompt for a mythological scene. " +
        "Returns a paste-ready image-to-video prompt with scene description, camera movement, lighting, and character consistency, plus short shot notes.",
      inputSchema: videoPromptSchema,
      handler: async (args, extra) => {
        const { scene, characters, style } = args as unknown as z.infer<z.ZodObject<typeof videoPromptSchema>>;
        const userPrompt =
          `Scene: ${scene}\n` +
          (characters ? `Characters: ${characters}\n` : "") +
          `Style: ${style ?? "detailed painterly, cinematic, dark dramatic"}`;
        return runTool(deps, "generate_video_prompt", extra, args, videoPromptSystem, userPrompt, 2048);
      },
    },
    {
      name: "generate_content_ideas",
      description:
        "Use this when the user wants daily devotional content ideas for the channel. " +
        "Returns numbered Shorts ideas, each with a question-form title, a 2-second hook, its shlok or story source, and why it will hold viewers.",
      inputSchema: contentIdeasSchema,
      handler: async (args, extra) => {
        const { theme, count } = args as unknown as z.infer<z.ZodObject<typeof contentIdeasSchema>>;
        const userPrompt =
          `Generate ${count ?? 5} daily Shorts ideas for the channel.` +
          (theme ? `\nTheme: ${theme}` : "");
        return runTool(deps, "generate_content_ideas", extra, args, contentIdeasSystem, userPrompt, 3072);
      },
    },
  ];
}
