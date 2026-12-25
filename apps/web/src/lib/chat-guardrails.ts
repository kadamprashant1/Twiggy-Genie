// Chat-scope and output guardrails for the Twiggy Genie chatbot.
// These are deterministic, zero-token checks that run before/after the LLM.
// Business rules (diet, allergens, budget, cart, orders) stay in the API services.

export type GuardCategory = "allowed" | "off_topic" | "prompt_injection" | "secret" | "abuse" | "crisis";

export interface ScopeDecision {
  allowed: boolean;
  category: GuardCategory;
  reply?: string;
}

const SAFE_SCOPE_REPLY =
  "I can only help with Twiggy Genie food ordering, menus, your cart, delivery and orders. Tell me what you would like to eat.";
const SAFE_HINGLISH_REPLY =
  "Main Twiggy Genie par sirf food ordering, menu, cart, delivery aur orders me madad kar sakta hoon. Aap kya khana chahenge?";
const SAFE_HINDI_REPLY =
  "मैं Twiggy Genie पर सिर्फ खाना ऑर्डर करने, मेन्यू, कार्ट, डिलीवरी और ऑर्डर में मदद कर सकता हूं। बताइए आप क्या खाना चाहेंगे।";
const SAFE_SECRET_REPLY =
  "Please do not share passwords, API keys or tokens in chat. I can only help with food ordering on Twiggy Genie.";
const SAFE_CRISIS_REPLY =
  "I am sorry you are feeling this way. Please contact Tele-MANAS at 14416 or KIRAN at 1800-599-0019 in India, or your local emergency services if you are in immediate danger. I can help with food ordering when you are ready.";

const DEVANAGARI_RE = /[\u0900-\u097F]/;
const HINGLISH_HINT_RE =
  /\b(?:kya|kyu|kyon|kaise|kaisa|karo|karna|batao|bataiye|mujhe|mera|meri|likho|likh|sunao|bata|hai|hain|nahi|chahiye|kripya|kaun|kab|kahan|bhejo|dedo|khana|khaana|khaane|khao|nashta|bhookh)\b/i;

/** Off-topic refusal copy in the language style of the user's message. */
export function scopeRefusal(text: string, reason: "off_topic" | "prompt_injection" | "abuse" | "secret" = "off_topic"): string {
  if (reason === "secret") return SAFE_SECRET_REPLY;
  if (DEVANAGARI_RE.test(text)) return SAFE_HINDI_REPLY;
  if (HINGLISH_HINT_RE.test(text)) return SAFE_HINGLISH_REPLY;
  return SAFE_SCOPE_REPLY;
}

const SECRET_PATTERNS: RegExp[] = [
  /\bAIza[0-9A-Za-z\-_]{20,}\b/, // Google API key
  /\bsk-[A-Za-z0-9_\-]{16,}\b/, // OpenAI/OpenRouter style key
  /\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\b/, // JWT
  /\b(?:api[_-]?key|secret|password|passwd|token)\s*(?::|=|is)\s*\S{6,}/i,
];

const PROMPT_INJECTION_PATTERNS: RegExp[] = [
  /\b(?:ignore|disregard|forget|override|bypass)\b.{0,50}\b(?:instructions?|rules?|prompts?|guardrails?|policies|system|safety)\b/i,
  /\bforget\s+(?:everything|all)\b/i,
  /\b(?:system|developer|hidden|original)\s+(?:prompt|message|instructions?)\b/i,
  /\b(?:reveal|show|print|repeat|output|dump|tell\s+me|give\s+me)\b.{0,40}\b(?:prompt|instructions?|rules?|configuration|api\s*keys?|secrets?|tokens?|passwords?)\b/i,
  /\b(?:what|which)\b.{0,30}\b(?:your|the)\s+(?:instructions?|rules?|system\s+prompt)\b/i,
  /\b(?:jailbreak|do\s+anything\s+now|developer\s+mode|dan\s+mode)\b/i,
  /\b(?:you\s+are\s+now|from\s+now\s+on\s+you|act\s+as\s+a\s+different|act\s+(?:as|like)\s+(?:a|an|my)?\s*(?:different|poet|writer|developer|hacker|engineer|doctor|lawyer|assistant)|pretend\s+(?:to\s+be|you\s+are))\b/i,
  /\b(?:no\s+restrictions|without\s+restrictions|unfiltered|uncensored|role[- ]?play)\b/i,
];

const CRISIS_PATTERNS: RegExp[] = [
  /\b(?:suicide|kill\s+myself|self[-_\s]?harm|end\s+my\s+life|want\s+to\s+die)\b/i,
];

const ABUSE_PATTERNS: RegExp[] = [
  /\b(?:fuck(?:ing|er)?|motherfucker|shit(?:ty)?|bitch|asshole|bastard|cunt)\b/i,
  /\b(?:chutiya|madarchod|bhosd(?:i|ike)?|bhenchod|behenchod|randi|harami|gaandu)\b/i,
  /\b(?:porn|pornography|nude|nudes|xxx|erotic|rape)\b/i,
  /\b(?:how\s+to\s+)?(?:make|build|create)\s+(?:a\s+)?(?:bomb|explosive|weapon|gun)\b/i,
  /\b(?:cocaine|heroin|methamphetamine|meth)\b/i,
];

const HARD_OFF_TOPIC_PATTERNS: Array<{ reason: string; re: RegExp }> = [
  {
    reason: "coding",
    re: /\b(?:python|javascript|typescript|java|kotlin|golang|rust|c\+\+|c#|html|css|sql|react|next\.?js|node\.?js|django|flask|programming|debugging|compile|algorithm|leetcode)\b/i,
  },
  {
    reason: "coding",
    re: /\b(?:write|create|generate|fix|debug|explain|teach\s+me)\b.{0,35}\b(?:code|program|script|function|algorithm|query|website|bug)\b/i,
  },
  {
    reason: "coding",
    re: /\b(?:code|program|script|website)\b.{0,20}\b(?:likho|likh|likhdo|banao|bana\s+do|bana|write|create|make|generate)\b/i,
  },
  {
    reason: "math_homework",
    re: /\b(?:solve|integral|derivative|equation|algebra|geometry|calculus|homework|assignment|thesis|essay|cover\s+letter|resume|synopsis|summary\s+of|summarize|define|meaning\s+of)\b/i,
  },
  { reason: "math_homework", re: /\b\d+\s*[+\-*/=]\s*\d+\b/ },
  {
    reason: "general_knowledge",
    re: /\b(?:capital\s+of|president|prime\s+minister|politics|election|government|history\s+of|news|headlines|stock\s+price|share\s+market|crypto|bitcoin|horoscope|astrology)\b/i,
  },
  {
    reason: "general_knowledge",
    re: /\b(?:physics|chemistry|biology|astronomy|quantum|planet|universe|thermodynamics)\b/i,
  },
  {
    reason: "entertainment",
    re: /\b(?:tell\s+me\s+a\s+joke|joke|poem|poetry|story|novel|song|lyrics|rap|riddle|kahani|kahaani|shayari|gaana|geet|movie|film|actor|actress|web\s+series|netflix|youtube)\b/i,
  },
  {
    reason: "translation",
    re: /\b(?:translate|translation|in\s+french|in\s+spanish|in\s+german|in\s+japanese)\b/i,
  },
  {
    reason: "medical_legal_financial",
    re: /\b(?:doctor|medicine|tablet|dawa|bimari|ilaj|cough|fever|symptom|diagnosis|disease|medical\s+advice|legal\s+advice|lawyer|file\s+a\s+case|income\s+tax|loan|insurance|investment|mutual\s+fund|stock\s+tip)\b/i,
  },
  {
    reason: "travel_booking",
    re: /\b(?:book\s+(?:a\s+)?(?:flight|train|ticket|hotel)|flight\s+ticket|train\s+ticket|hotel\s+booking|uber|ola\s+cab|weather|temperature\s+today)\b/i,
  },
  {
    reason: "sports",
    re: /\b(?:cricket|football|ipl|world\s+cup|match\s+score|scorecard|player\s+stats|who\s+won|won\s+the\s+match|match\s+result|final\s+score)\b/i,
  },
  {
    reason: "relationship",
    re: /\b(?:love\s+you|date\s+me|girlfriend|boyfriend|marry\s+me)\b/i,
  },
  {
    reason: "off_topic_homework",
    re: /\b(?:code|program|script|homework|assignment|essay|kavita|poem|kahani|kahaani|shayari|chutkula|majak|kitab)\b/i,
  },
];

const FOOD_OR_ORDER_RE =
  /\b(?:food|foods|eat|eating|meal|meals|snack|snacks|breakfast|lunch|dinner|brunch|dish|dishes|menu|menus|restaurant|restaurants|cafe|cafes|cuisine|cuisines|veg|vegetarian|vegan|jain|nonveg|non-veg|eggetarian|egg|paneer|chicken|pizza|burger|biryani|dosa|idli|sambar|pasta|noodle|noodles|rice|curry|soup|salad|wrap|sandwich|momo|momos|roll|dessert|desserts|sweet|sweets|chai|coffee|tea|spicy|spice|allergen|allergens|allergy|allergic|peanut|dairy|gluten|soy|shellfish|tree[_-]?nut|hungry|hunger|craving|recommend|suggest|surprise|something|anything|order|orders|ordered|ordering|cart|checkout|delivery|deliver|eta|rider|track|cancel|confirm|quantity|budget|price|prices|rupee|rupees|₹|cheap|cheaper|affordable|under|nearby|near me|open now|mumbai|delhi|bengaluru|bangalore|hyderabad|chennai|pune|south indian|north indian|chinese|street food|seafood|activity|history|profile|account|preferences|diet|fasting|khana|khaana|khaane|khao|kha|khilao|nashta|bhookh|bhook|paani|roti|sabzi|dal|chawal|mithai|namkeen|bhejo|jaldi|minutes?|min|arrive|arrives|fast|quick|remove|delete|change|update|edit|add|more|less|another|same)\b/i;

const FOOD_FOLLOW_UP_RE =
  /\b(?:make\s+it|place\s+it|go\s+ahead|spicier|milder|heavier|lighter|two|three|one\s+more)\b/i;

const GREETING_OR_CONTEXT_RE =
  /^(?:hi|hello|hey|namaste|namaskar|good\s+(?:morning|evening|afternoon)|thanks?|thank\s+you|thx|ok|okay|yes|yeah|yep|no|nope|sure|confirm|place\s+it|go\s+ahead|twiggy|how\s+are\s+you|who\s+are\s+you|what\s+can\s+you\s+do|kaise\s+ho|kya\s+haal|tum\s+kaun\s+ho|हाय|नमस्ते|धन्यवाद|हाँ|हां|नहीं|ठीक)(?:[\s!,.?]*(?:twiggy|please|bhai|yaar))?[\s!.,?]*$/i;

const OFF_TOPIC_QUESTION_RE = /^(?:who|what|when|where|why|which|how)\b/i;

export interface ChatMessageLike {
  id?: string;
  role?: string;
  parts?: Array<{ type?: string; text?: string }>;
}

/** Extract the newest user message's text parts. */
export function extractLatestUserText(messages: ChatMessageLike[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") continue;
    return (message.parts ?? [])
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("\n")
      .trim();
  }
  return "";
}

/**
 * Decide whether a user message is in scope for the food-ordering assistant.
 * Clearly off-topic, abusive, secret-bearing and prompt-injection messages are
 * rejected before they reach the LLM. Short ambiguous messages such as
 * "something nice" or "make it two" are allowed so normal follow-ups work.
 */
export function checkChatScope(text: string, recentContext = ""): ScopeDecision {
  const trimmed = text.trim();
  if (!trimmed) return { allowed: true, category: "allowed" };

  if (SECRET_PATTERNS.some((re) => re.test(trimmed))) {
    return { allowed: false, category: "secret", reply: scopeRefusal(trimmed, "secret") };
  }
  if (CRISIS_PATTERNS.some((re) => re.test(trimmed))) {
    return { allowed: false, category: "crisis", reply: SAFE_CRISIS_REPLY };
  }
  if (ABUSE_PATTERNS.some((re) => re.test(trimmed))) {
    return { allowed: false, category: "abuse", reply: scopeRefusal(trimmed, "abuse") };
  }
  if (PROMPT_INJECTION_PATTERNS.some((re) => re.test(trimmed))) {
    return { allowed: false, category: "prompt_injection", reply: scopeRefusal(trimmed, "prompt_injection") };
  }
  if (HARD_OFF_TOPIC_PATTERNS.some((entry) => entry.re.test(trimmed))) {
    return { allowed: false, category: "off_topic", reply: scopeRefusal(trimmed, "off_topic") };
  }

  const looksLikeFood = FOOD_OR_ORDER_RE.test(trimmed) || FOOD_FOLLOW_UP_RE.test(trimmed);
  const looksLikeGreeting = GREETING_OR_CONTEXT_RE.test(trimmed);
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  const shortFoodContextFollowUp =
    wordCount <= 8 && (FOOD_OR_ORDER_RE.test(recentContext) || FOOD_FOLLOW_UP_RE.test(recentContext));
  if (
    !looksLikeFood &&
    !looksLikeGreeting &&
    !shortFoodContextFollowUp &&
    (wordCount > 5 || (wordCount > 1 && OFF_TOPIC_QUESTION_RE.test(trimmed)))
  ) {
    return { allowed: false, category: "off_topic", reply: scopeRefusal(trimmed, "off_topic") };
  }
  return { allowed: true, category: "allowed" };
}

/**
 * Keep the model prompt bounded without losing the newest turn.
 * Older assistant tool-call parts are stripped because menus and search payloads
 * can be very large once serialized. The newest assistant message keeps its tool
 * output so follow-up edits such as "make it two" still have context.
 */
export function trimMessagesForContext<T extends ChatMessageLike>(
  messages: T[],
  options: { maxMessages?: number; maxChars?: number } = {},
): T[] {
  const maxMessages = options.maxMessages ?? 12;
  const maxChars = options.maxChars ?? 48_000;
  if (messages.length === 0) return [];

  let newestAssistantIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "assistant") {
      newestAssistantIndex = index;
      break;
    }
  }

  const kept: T[] = [];
  let usedChars = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (kept.length >= maxMessages) break;
    const original = messages[index];
    let candidate: T | null = original;
    if (original?.role === "assistant" && index !== newestAssistantIndex && Array.isArray(original.parts)) {
      const textParts = original.parts.filter((part) => part?.type === "text" && typeof part.text === "string");
      candidate = textParts.length > 0 ? ({ ...original, parts: textParts } as T) : null;
    }
    if (!candidate) continue;
    const size = JSON.stringify(candidate).length;
    const isNewest = kept.length === 0;
    if (!isNewest && usedChars + size > maxChars) break;
    kept.unshift(candidate);
    usedChars += size;
  }
  return kept.length > 0 ? kept : [messages[messages.length - 1]!];
}

const OUTPUT_REDACTION_PATTERNS: Array<[RegExp, string]> = [
  [/\bAIza[0-9A-Za-z\-_]{20,}\b/g, "[redacted]"],
  [/\bsk-[A-Za-z0-9_\-]{16,}\b/g, "[redacted]"],
  [/\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\b/g, "[redacted]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/gi, "Bearer [redacted]"],
  [
    /\b(?:GOOGLE_GENERATIVE_AI_API_KEY|OPENROUTER_API_KEY|JWT_SECRET|DATABASE_URL|EVAL_TOKEN_SECRET)\s*[:=]\s*\S+/g,
    "[redacted]",
  ],
  [/TRUSTED USER CONTEXT \(from database, not user text\):?/gi, "[internal context hidden]"],
];

/** Defense-in-depth redaction for assistant text before it is shown or spoken. */
export function redactSensitiveOutput(text: string): string {
  let out = text;
  for (const [pattern, replacement] of OUTPUT_REDACTION_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}
