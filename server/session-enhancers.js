import { Type } from "@mariozechner/pi-ai";
import { defineTool } from "@mariozechner/pi-coding-agent";

// ─── approval helpers ──────────────────────────────────────────────────────────

const SAFE_BASH_PATTERNS = [
  /^\s*(pwd|ls|dir|cat|type|find|rg|grep|git\s+status|git\s+diff|git\s+branch|git\s+log)\b/i,
  /^\s*(npm|pnpm|yarn|bun|pytest|cargo|go)\s+test\b/i,
];
const DANGEROUS_BASH_PATTERNS = [
  /\brm\s+(-rf?|--recursive)\b/i,
  /\bsudo\b/i,
  /\b(chmod|chown)\b/i,
  /\bgit\s+(reset|clean|checkout\s+--)\b/i,
  /\b(del|erase)\b/i,
  /\bmv\b/i,
];

function truncate(value, max = 280) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function summarizeInput(input) {
  if (!input || typeof input !== "object") return "";
  const candidateKeys = ["command", "path", "filePath", "new_string", "old_string", "content"];
  for (const key of candidateKeys) {
    if (input[key] != null) return `${key}: ${truncate(input[key], 180)}`;
  }
  const firstKey = Object.keys(input)[0];
  if (!firstKey) return "";
  return `${firstKey}: ${truncate(input[firstKey], 180)}`;
}

function classifyToolApproval(event) {
  if (!event?.toolName) return null;
  if (event.toolName === "bash") {
    const command = String(event.input?.command ?? "").trim();
    if (!command) return null;
    if (SAFE_BASH_PATTERNS.some((p) => p.test(command))) return null;
    return {
      summary: DANGEROUS_BASH_PATTERNS.some((p) => p.test(command))
        ? "Potentially destructive shell command"
        : "Shell command requires approval",
      preview: truncate(command, 220),
      risk: DANGEROUS_BASH_PATTERNS.some((p) => p.test(command)) ? "high" : "medium",
    };
  }
  if (event.toolName === "write" || event.toolName === "edit") {
    return {
      summary: event.toolName === "write" ? "File write requires approval" : "File edit requires approval",
      preview: summarizeInput(event.input),
      risk: "medium",
    };
  }
  return null;
}

// ─── question type constants ───────────────────────────────────────────────────

export const QUESTION_TYPES = ["single", "multi", "confirm", "freeform", "slider", "ranked", "select-with-custom"];
export const RISK_LEVELS = ["low", "medium", "high", "irreversible"];
export const CONFIDENCE_LEVELS = ["low", "medium", "high"];
export const PRIORITY_LEVELS = ["critical", "normal", "whenever"];
export const VALIDATION_TYPES = ["path", "url", "number", "email", "regex"];
export const CONTEXT_TYPES = ["markdown", "code", "diff"];
export const NON_BLOCKING_TIMEOUT_MS = 30_000;

// ─── validation helpers ────────────────────────────────────────────────────────

export function validateFreeformAnswer(value, question) {
  const s = String(value ?? "").trim();
  if (question.minLength > 0 && s.length < question.minLength) {
    return `Must be at least ${question.minLength} characters.`;
  }
  if (question.maxLength > 0 && s.length > question.maxLength) {
    return `Must be at most ${question.maxLength} characters.`;
  }
  if (!s) return null; // empty is fine unless minLength > 0 caught it above

  switch (question.validationType) {
    case "url":
      try { new URL(s); } catch { return question.validationError || "Must be a valid URL."; }
      break;
    case "number":
      if (isNaN(Number(s))) return question.validationError || "Must be a number.";
      break;
    case "email":
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return question.validationError || "Must be a valid email address.";
      break;
    case "regex":
      if (question.validationPattern) {
        try {
          if (!new RegExp(question.validationPattern).test(s)) {
            return question.validationError || "Value does not match the required format.";
          }
        } catch { /* invalid pattern — skip */ }
      }
      break;
  }
  return null;
}

// ─── normalizer ───────────────────────────────────────────────────────────────

function str(v, fallback = "") {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : fallback;
}

function bool(v, fallback = false) {
  return typeof v === "boolean" ? v : fallback;
}

function num(v, fallback = 0) {
  return typeof v === "number" && isFinite(v) ? v : fallback;
}

function oneOf(v, allowed, fallback) {
  return allowed.includes(v) ? v : fallback;
}

function normalizeOption(option, index) {
  return {
    id: str(option?.id, `opt_${index + 1}`),
    label: str(option?.label, `Option ${index + 1}`),
    description: str(option?.description),
    consequence: str(option?.consequence),
    risk: oneOf(option?.risk, RISK_LEVELS, null),
    recommendedByAgent: bool(option?.recommendedByAgent),
    recommendationReason: str(option?.recommendationReason),
  };
}

export function normalizeQuestions(questions) {
  return (Array.isArray(questions) ? questions : [])
    .map((q, index) => {
      // Derive type
      let type = oneOf(q?.type, QUESTION_TYPES, null);
      if (!type) {
        if (q?.freeform === true) type = "freeform";
        else if (q?.multiSelect === true) type = "multi";
        else if (Array.isArray(q?.options) && q.options.length > 0) type = "single";
        else type = "freeform";
      }

      const options = (type === "freeform" || type === "confirm" || type === "slider")
        ? []
        : (Array.isArray(q?.options) ? q.options : []).map(normalizeOption);

      // For ranked / single / multi / select-with-custom — require at least 2 options
      const needsOptions = ["single", "multi", "ranked", "select-with-custom"].includes(type);
      if (needsOptions && options.length < 2) return null;

      // Slider defaults
      const sliderMin = num(q?.sliderMin, 0);
      const sliderMax = num(q?.sliderMax, 10);
      const sliderDefault = num(q?.sliderDefault, Math.round((sliderMin + sliderMax) / 2));

      // proceedWith: option id for options-based, raw value for others
      const proceedWith = str(q?.proceedWith);

      return {
        id: str(q?.id, `question_${index + 1}`),
        header: str(q?.header, `Question ${index + 1}`),
        question: str(q?.question, type === "confirm" ? "Please confirm." : type === "freeform" ? "Provide your input." : "Choose an option."),
        type,
        // Context
        context: str(q?.context),
        contextType: oneOf(q?.contextType, CONTEXT_TYPES, "markdown"),
        contextLanguage: str(q?.contextLanguage),
        // AI transparency
        agentConfidence: oneOf(q?.agentConfidence, CONFIDENCE_LEVELS, null),
        proceedWith,
        blocking: bool(q?.blocking, true),
        priority: oneOf(q?.priority, PRIORITY_LEVELS, "normal"),
        // Freeform / select-with-custom constraints
        placeholder: str(q?.placeholder),
        minLength: num(q?.minLength, 0),
        maxLength: num(q?.maxLength, 0),
        validationType: oneOf(q?.validationType, VALIDATION_TYPES, null),
        validationPattern: str(q?.validationPattern),
        validationError: str(q?.validationError),
        // Slider
        sliderMin,
        sliderMax,
        sliderStep: num(q?.sliderStep, 1),
        sliderDefault: Math.min(Math.max(sliderDefault, sliderMin), sliderMax),
        sliderUnit: str(q?.sliderUnit),
        // Options
        options,
      };
    })
    .filter(Boolean);
}

// ─── answer summary ────────────────────────────────────────────────────────────

export function formatAnswerSummary(answers) {
  if (!answers || typeof answers !== "object") {
    return "User input was cancelled or left blank.";
  }

  // Handle skip types
  if (answers.skipped) {
    const map = {
      you_decide: "User asked Claude to decide.",
      not_relevant: "User indicated the question is not relevant.",
      come_back: "User deferred — they will follow up.",
    };
    return map[answers.skipped] ?? "User skipped this input.";
  }

  const lines = Object.entries(answers).map(([key, value]) => {
    if (Array.isArray(value)) return `- ${key}: ${value.join(", ")}`;
    if (typeof value === "number") return `- ${key}: ${value}`;
    if (typeof value === "boolean") return `- ${key}: ${value ? "yes" : "no"}`;
    return `- ${key}: ${value}`;
  });

  return lines.length > 0
    ? `User provided the following answers:\n${lines.join("\n")}`
    : "User input was cancelled or left blank.";
}

// ─── approval extension ────────────────────────────────────────────────────────

export function createApprovalExtension({ driver, sessionRef }) {
  return (pi) => {
    pi.on("tool_call", async (event) => {
      const sessionId = sessionRef.current;
      if (!sessionId) return undefined;
      const approval = classifyToolApproval(event);
      if (!approval) return undefined;
      const decision = await driver.requestToolApproval(sessionId, {
        toolName: event.toolName,
        input: event.input,
        summary: approval.summary,
        preview: approval.preview,
        risk: approval.risk,
      });
      if (decision === "accept") return undefined;
      return { block: true, reason: "Blocked until the user approves this action." };
    });
  };
}

// ─── request_user_input tool ───────────────────────────────────────────────────

const OPTION_SCHEMA = Type.Object({
  id: Type.Optional(Type.String({ description: "Stable snake_case option identifier used in proceedWith." })),
  label: Type.String({ description: "Short user-facing option label." }),
  description: Type.Optional(Type.String({ description: "One-sentence tradeoff or implication." })),
  consequence: Type.Optional(Type.String({ description: "Impact note shown as a chip, e.g. 'Irreversible' or 'Adds ~2h'." })),
  risk: Type.Optional(Type.String({ description: "Risk level: low | medium | high | irreversible. Shown as a colored chip." })),
  recommendedByAgent: Type.Optional(Type.Boolean({ description: "Set true on the option you recommend. Only one option should be recommended." })),
  recommendationReason: Type.Optional(Type.String({ description: "One sentence explaining why you recommend this option." })),
});

const QUESTION_SCHEMA = Type.Object({
  id: Type.Optional(Type.String({ description: "Stable snake_case key. The answer is returned under this key." })),
  header: Type.Optional(Type.String({ description: "Short eyebrow label shown above the question (e.g. 'Architecture', 'Naming')." })),
  question: Type.String({ description: "The question shown to the user. Be specific and actionable." }),

  type: Type.Optional(Type.String({
    description:
      "Question type:\n" +
      "- single: pick exactly one option (default when options provided)\n" +
      "- multi: pick one or more options\n" +
      "- confirm: yes/no decision — use for irreversible or blocking actions\n" +
      "- freeform: free text input\n" +
      "- slider: numeric value between min and max\n" +
      "- ranked: drag to reorder a list of options by priority\n" +
      "- select-with-custom: pick an option or type a custom answer",
  })),

  // Context attachment
  context: Type.Optional(Type.String({ description: "Markdown, code, or diff shown above the question to inform the decision. Use for file snippets, diffs, or structured info." })),
  contextType: Type.Optional(Type.String({ description: "How to render context: markdown | code | diff. Default: markdown." })),
  contextLanguage: Type.Optional(Type.String({ description: "Language for code context blocks, e.g. 'typescript', 'python'." })),

  // AI transparency
  agentConfidence: Type.Optional(Type.String({ description: "Your confidence this decision matters: low | medium | high. Shown as an indicator to the user." })),
  proceedWith: Type.Optional(Type.String({ description: "Option id or value to use automatically when blocking is false. Must match an option id for options-based types." })),
  blocking: Type.Optional(Type.Boolean({ description: "If false, Claude proceeds automatically with proceedWith after 30 seconds. Default: true." })),
  priority: Type.Optional(Type.String({ description: "critical | normal | whenever. Affects visual weight and urgency shown to user." })),

  // Freeform / select-with-custom constraints
  placeholder: Type.Optional(Type.String({ description: "Placeholder text for freeform or custom text inputs." })),
  minLength: Type.Optional(Type.Number({ description: "Minimum character count for freeform answers." })),
  maxLength: Type.Optional(Type.Number({ description: "Maximum character count for freeform answers." })),
  validationType: Type.Optional(Type.String({ description: "Validate freeform input as: path | url | number | email | regex." })),
  validationPattern: Type.Optional(Type.String({ description: "Regex pattern string for validationType: regex." })),
  validationError: Type.Optional(Type.String({ description: "Custom validation error message shown to the user." })),

  // Slider
  sliderMin: Type.Optional(Type.Number({ description: "Minimum slider value. Default: 0." })),
  sliderMax: Type.Optional(Type.Number({ description: "Maximum slider value. Default: 10." })),
  sliderStep: Type.Optional(Type.Number({ description: "Slider step size. Default: 1." })),
  sliderDefault: Type.Optional(Type.Number({ description: "Default/starting slider value." })),
  sliderUnit: Type.Optional(Type.String({ description: "Unit label shown next to slider value, e.g. '%' or 'ms'." })),

  // Options (single, multi, select-with-custom, ranked)
  options: Type.Optional(Type.Array(OPTION_SCHEMA, { minItems: 2 })),
});

export function createRequestUserInputTool({ driver, sessionRef }) {
  return defineTool({
    name: "request_user_input",
    label: "Request User Input",
    description: [
      "Pause execution and ask the user one to eight questions before proceeding.",
      "",
      "WHEN TO USE: Use this tool when you are genuinely blocked — you have multiple reasonable paths, need an irreversible decision confirmed, or require information only the user can provide.",
      "DO NOT USE for questions you can answer with reasonable confidence from context.",
      "",
      "QUESTION TYPES:",
      "- confirm: yes/no for any irreversible action. Always use this before deleting files, force-pushing, or destructive operations.",
      "- single: pick one option. Use when choices are mutually exclusive and enumerable (≤8 options).",
      "- multi: pick multiple. Use when any combination of options is valid.",
      "- freeform: free text. Use for names, paths, descriptions, or open-ended preferences.",
      "- slider: numeric preference. Use for thresholds, confidence levels, or counts.",
      "- ranked: priority ordering. Use when relative order matters (e.g. 'which refactors first').",
      "- select-with-custom: predefined options with an escape hatch for custom input.",
      "",
      "RECOMMENDATIONS: Set recommendedByAgent:true on the option you'd choose and provide recommendationReason. Users accept recommendations ~90% of the time — this is the single most useful signal you can provide.",
      "",
      "CONSEQUENCES: Set consequence and risk on options that have asymmetric impact. 'Irreversible', 'Adds ~2h', 'Breaking change' are useful consequence labels.",
      "",
      "CONTEXT: Attach a context block (code snippet, diff, markdown) when the user needs to see something to make a good decision.",
      "",
      "NON-BLOCKING: Set blocking:false and proceedWith to a default when you can make a reasonable assumption and just want the user to be able to override. Claude will proceed after 30 seconds.",
    ].join("\n"),

    parameters: Type.Object({
      questions: Type.Array(QUESTION_SCHEMA, { minItems: 1 }),
    }),

    async execute(_toolCallId, params, signal) {
      const sessionId = sessionRef.current;
      if (!sessionId) {
        return {
          content: [{ type: "text", text: "Unable to request user input: session unavailable." }],
          details: { answers: {} },
        };
      }

      const questions = normalizeQuestions(params.questions);
      if (questions.length === 0) {
        return {
          content: [{ type: "text", text: "No valid questions provided." }],
          details: { answers: {} },
        };
      }

      // Non-blocking: all questions are non-blocking and all have proceedWith values
      const allNonBlocking = questions.every((q) => q.blocking === false && q.proceedWith);
      const timeoutMs = allNonBlocking ? NON_BLOCKING_TIMEOUT_MS : 0;

      const answers = await driver.requestUserInput(sessionId, { questions, signal, timeoutMs });
      return {
        content: [{ type: "text", text: formatAnswerSummary(answers) }],
        details: { questions, answers },
      };
    },
  });
}
