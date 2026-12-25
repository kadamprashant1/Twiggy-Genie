// Browser voice input helpers: feature detection and typing for the Web Speech API.
export interface SpeechResultAlternative {
  transcript: string;
}

export interface SpeechResultLike {
  isFinal: boolean;
  0?: SpeechResultAlternative;
  length: number;
}

export interface SpeechEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechResultLike;
  };
}

export interface SpeechErrorEventLike {
  error?: string;
}

export interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechEventLike) => void) | null;
  onerror: ((event: SpeechErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

export function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const scope = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

export function getSpeechSynthesis(): SpeechSynthesis | null {
  if (typeof window === "undefined") return null;
  if (!("speechSynthesis" in window)) return null;
  return window.speechSynthesis ?? null;
}

export function speechLangForText(text: string): string {
  return /[\u0900-\u097F]/.test(text) ? "hi-IN" : "en-IN";
}

export function pickSpeechVoice(voices: SpeechSynthesisVoice[], lang: string): SpeechSynthesisVoice | null {
  const wanted = lang.toLowerCase();
  return (
    voices.find((voice) => voice.lang.toLowerCase() === wanted) ??
    voices.find((voice) => voice.lang.toLowerCase().startsWith(`${wanted.split("-")[0]}-`)) ??
    voices.find((voice) => voice.lang.toLowerCase().startsWith(wanted.split("-")[0])) ??
    null
  );
}

/** Convert assistant Markdown into plain sentences that browser speech synthesis can read naturally. */
export function plainTextForSpeech(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s{0,3}>\s?/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+[.)]\s+/gm, "")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

const WAKE_WORD_PATTERN =
  /(?:^|[^\p{L}\p{N}])(?:hey\s+|अरे\s+)?(?:twiggy|twigi|twi[\s-]?gi|ट्विगी|ट्विग्गी)(?=$|[^\p{L}\p{N}])/iu;

/** Splits a transcript into whether the "Twiggy" wake word was heard and the command after it. */
export function splitWakeWord(text: string): { activated: boolean; command: string } {
  const clean = text.replace(/\s+/g, " ").trim();
  const match = WAKE_WORD_PATTERN.exec(clean);
  if (!match) return { activated: false, command: "" };
  const after = clean
    .slice(match.index + match[0].length)
    .replace(/^[\s,.:;!?–-]+/, "")
    .trim();
  return { activated: true, command: after };
}
