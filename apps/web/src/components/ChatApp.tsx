"use client";

import Link from "next/link";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai/ui";
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EMPTY_MENU_SELECTION, getMenuSelectionForMessage, type MenuSelection } from "@/lib/chat-menu";
import { CartPanel } from "./CartPanel";
import { AuthScreen } from "./AuthScreen";
import { CookingLoader } from "./CookingLoader";
import { Markdown } from "./Markdown";
import { MenuCards } from "./MenuCards";
import { MenuFallback, shouldShowMenuFallback } from "./MenuFallback";
import { ProfileDialog } from "./ProfileDialog";
import { formatProfileLabel, isTokenExpired, type AuthUser } from "@/lib/auth";
import { redactSensitiveOutput, trimMessagesForContext } from "@/lib/chat-guardrails";
import {
  buildMealSuggestions,
  fetchWeather,
  istHour,
  timeSlotForHour,
  type WeatherInfo,
} from "@/lib/meal-suggestions";
import {
  getSpeechRecognitionCtor,
  getSpeechSynthesis,
  pickSpeechVoice,
  plainTextForSpeech,
  speechLangForText,
  splitWakeWord,
  type SpeechRecognitionLike,
} from "@/lib/voice";

const STORAGE_TOKEN_KEY = "twiggy-token";
const STORAGE_DEMO_KEY = "twiggy-demo";

function UserIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </svg>
  );
}

function OrdersIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-4 w-4 text-muted"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M6 3h12v18l-3-2-3 2-3-2-3 2Z" />
      <path d="M9 8h6M9 12h6M9 16h3" />
    </svg>
  );
}

function SettingsIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-4 w-4 text-muted"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 6h16M4 12h16M4 18h16" />
      <circle cx="9" cy="6" r="2.2" fill="var(--surface)" />
      <circle cx="15" cy="12" r="2.2" fill="var(--surface)" />
      <circle cx="7" cy="18" r="2.2" fill="var(--surface)" />
    </svg>
  );
}

function SignOutIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="h-4 w-4 text-tomato"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M10 17l5-5-5-5" />
      <path d="M15 12H3" />
      <path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4" />
    </svg>
  );
}

export default function ChatApp({ apiUrl: suppliedApiUrl }: { apiUrl?: string } = {}) {
  const apiUrl = (suppliedApiUrl || "http://localhost:3001").replace(/\/+$/, "");
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isDemo, setIsDemo] = useState(false);
  const [checking, setChecking] = useState(true);
  const [checkingNotice, setCheckingNotice] = useState("Checking your account...");
  const [authError, setAuthError] = useState("");
  const [authAttempt, setAuthAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let retryTimer: number | null = null;
    let controller: AbortController | null = null;
    // Legacy demo token from before real accounts existed is no longer used.
    window.localStorage.removeItem("twiggy-demo-token");
    const existing = window.localStorage.getItem(STORAGE_TOKEN_KEY);
    if (!existing) {
      setAuthError("");
      setChecking(false);
      return;
    }
    if (isTokenExpired(existing)) {
      window.localStorage.removeItem(STORAGE_TOKEN_KEY);
      window.localStorage.removeItem(STORAGE_DEMO_KEY);
      setToken(null);
      setUser(null);
      setIsDemo(false);
      setAuthError("");
      setChecking(false);
      return;
    }

    const MAX_AUTO_RETRIES = 3;
    const REQUEST_TIMEOUT_MS = 15_000;
    let attempt = 0;
    setChecking(true);
    setCheckingNotice("Checking your account...");
    setAuthError("");

    const clearSession = () => {
      window.localStorage.removeItem(STORAGE_TOKEN_KEY);
      window.localStorage.removeItem(STORAGE_DEMO_KEY);
      setToken(null);
      setUser(null);
      setIsDemo(false);
      setAuthError("");
      setChecking(false);
    };

    const checkAccount = async () => {
      if (cancelled) return;
      controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller?.abort(), REQUEST_TIMEOUT_MS);
      try {
        const res = await fetch(`${apiUrl}/api/me`, {
          headers: { Authorization: `Bearer ${existing}` },
          cache: "no-store",
          signal: controller.signal,
        });
        window.clearTimeout(timeoutId);
        if (cancelled) return;
        if (res.status === 401 || res.status === 403 || res.status === 404) {
          clearSession();
          return;
        }
        if (!res.ok) throw new Error(`Could not check your account (${res.status}).`);
        const profile = (await res.json()) as AuthUser;
        if (!cancelled) {
          setToken(existing);
          setUser(profile);
          setIsDemo(window.localStorage.getItem(STORAGE_DEMO_KEY) === "1");
          setAuthError("");
          setChecking(false);
        }
      } catch {
        window.clearTimeout(timeoutId);
        if (cancelled) return;
        attempt += 1;
        if (attempt <= MAX_AUTO_RETRIES) {
          setChecking(true);
          setCheckingNotice(`Reconnecting to your account... (attempt ${attempt} of ${MAX_AUTO_RETRIES})`);
          retryTimer = window.setTimeout(() => {
            retryTimer = null;
            void checkAccount();
          }, Math.min(1500 * 2 ** (attempt - 1), 6000));
        } else {
          setChecking(false);
          setAuthError(
            "Could not reach the account service. Check your connection and try again, or sign in again if your session expired.",
          );
        }
      }
    };

    void checkAccount();
    return () => {
      cancelled = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      controller?.abort();
    };
  }, [apiUrl, authAttempt]);

  const handleAuthenticated = useCallback((nextToken: string, nextUser: AuthUser, demo: boolean) => {
    window.localStorage.setItem(STORAGE_TOKEN_KEY, nextToken);
    if (demo) window.localStorage.setItem(STORAGE_DEMO_KEY, "1");
    else window.localStorage.removeItem(STORAGE_DEMO_KEY);
    setToken(nextToken);
    setUser(nextUser);
    setIsDemo(demo);
  }, []);

  const handleSignOut = useCallback(() => {
    window.localStorage.removeItem(STORAGE_TOKEN_KEY);
    window.localStorage.removeItem(STORAGE_DEMO_KEY);
    setToken(null);
    setUser(null);
    setIsDemo(false);
  }, []);

  if (checking) {
    return (
      <main className="relative z-10 grid min-h-screen place-items-center px-4">
        <p
          role="status"
          className="rounded-full border border-line bg-surface px-5 py-3 text-sm font-semibold text-muted shadow-card"
        >
          {checkingNotice}
        </p>
      </main>
    );
  }

  if (!token || !user) {
    if (authError) {
      return (
        <main className="relative z-10 grid min-h-screen place-items-center px-4">
          <section className="w-full max-w-md rounded-3xl border border-line bg-surface p-6 text-center shadow-card">
            <p className="text-xs font-extrabold text-tomato">Twiggy Genie</p>
            <h1 className="mt-2 text-2xl font-extrabold tracking-tight text-ink">Could not check your account</h1>
            <p role="alert" className="mt-2 text-sm leading-6 text-muted">
              {authError}
            </p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setAuthError("");
                  setChecking(true);
                  setCheckingNotice("Checking your account...");
                  setAuthAttempt((value) => value + 1);
                }}
                className="inline-flex min-h-11 items-center rounded-full bg-tomato px-6 py-2.5 text-sm font-bold text-white transition-colors hover:bg-tomato-dark"
              >
                Try again
              </button>
              <button
                type="button"
                onClick={() => {
                  window.localStorage.removeItem(STORAGE_TOKEN_KEY);
                  window.localStorage.removeItem(STORAGE_DEMO_KEY);
                  setToken(null);
                  setUser(null);
                  setIsDemo(false);
                  setAuthError("");
                  setChecking(false);
                }}
                className="inline-flex min-h-11 items-center rounded-full border border-line bg-app px-6 py-2.5 text-sm font-bold text-ink transition-colors hover:bg-tint"
              >
                Sign in again
              </button>
            </div>
          </section>
        </main>
      );
    }
    return <AuthScreen apiUrl={apiUrl} onAuthenticated={handleAuthenticated} />;
  }

  return (
    <OrderDesk
      key={token}
      apiUrl={apiUrl}
      token={token}
      user={user}
      isDemo={isDemo}
      onSignOut={handleSignOut}
      onUserUpdated={setUser}
    />
  );
}

function OrderDesk({
  apiUrl,
  token,
  user,
  isDemo,
  onSignOut,
  onUserUpdated,
}: {
  apiUrl: string;
  token: string;
  user: AuthUser;
  isDemo: boolean;
  onSignOut: () => void;
  onUserUpdated: (user: AuthUser) => void;
}) {
  const profile = formatProfileLabel(user);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [profileDialog, setProfileDialog] = useState<"profile" | "settings" | null>(null);
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const accountTriggerRef = useRef<HTMLButtonElement>(null);
  const [input, setInput] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [voiceMode, setVoiceMode] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState("");
  const [weather, setWeather] = useState<WeatherInfo | null>(null);
  const [suggestionClock, setSuggestionClock] = useState(() => Date.now());
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const fallbackSelections = useRef<Record<string, MenuSelection>>({});
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const recognizingRef = useRef(false);
  const voiceModeRef = useRef(false);
  const wakeArmedRef = useRef(false);
  const finalizedUpToRef = useRef(-1);
  const restartTimerRef = useRef<number | null>(null);
  const speechUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const speakingRef = useRef(false);
  const speechGenerationRef = useRef(0);
  const lastSpokenMessageIdRef = useRef<string | null>(null);
  const messagesRef = useRef<UIMessage[]>([]);

  useEffect(() => {
    const lat = user.lat;
    const lng = user.lng;
    if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) {
      setWeather(null);
      return;
    }
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 5000);
    let active = true;
    fetchWeather(lat, lng, controller.signal)
      .then((next) => {
        if (active) setWeather(next);
      })
      .catch(() => {
        if (active) setWeather(null);
      })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [user.lat, user.lng]);

  useEffect(() => {
    const timer = window.setInterval(() => setSuggestionClock(Date.now()), 5 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    return () => {
      voiceModeRef.current = false;
      if (restartTimerRef.current !== null) window.clearTimeout(restartTimerRef.current);
      cancelSpeech();
      const recognition = recognitionRef.current;
      if (recognition) {
        recognition.onresult = null;
        recognition.onerror = null;
        recognition.onend = null;
        try {
          recognition.abort();
        } catch {
          // ignore browser cleanup errors
        }
      }
      recognizingRef.current = false;
      recognitionRef.current = null;
    };
  }, []);

  const transport = useMemo(
    () =>
      new DefaultChatTransport<UIMessage>({
        api: "/api/chat",
        body: { userToken: token },
        prepareSendMessagesRequest: ({ messages, body }) => ({
          body: {
            ...(body ?? {}),
            messages: trimMessagesForContext(messages),
          },
        }),
      }),
    [token],
  );

  const { messages, sendMessage, status, error } = useChat<UIMessage>({
    transport,
  });

  messagesRef.current = messages;
  const statusRef = useRef(status);
  statusRef.current = status;

  const sendText = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text || !token || status !== "ready") return;
      wakeArmedRef.current = false;
      stickToBottom.current = true;
      setInput("");
      await sendMessage({ text });
      setRefreshKey((value) => value + 1);
    },
    [sendMessage, status, token],
  );

  const sendTextRef = useRef(sendText);
  sendTextRef.current = sendText;

  async function submit(event: FormEvent) {
    event.preventDefault();
    await sendText(input);
  }

  function pauseRecognition() {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    recognizingRef.current = false;
    if (recognition) {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try {
        recognition.stop();
      } catch {
        // ignore stop errors
      }
    }
    setListening(false);
  }

  function latestAssistantMessage(): UIMessage | null {
    const list = messagesRef.current;
    for (let index = list.length - 1; index >= 0; index -= 1) {
      const message = list[index];
      if (message?.role === "assistant") return message;
    }
    return null;
  }

  function assistantMessageText(message: UIMessage): string {
    return redactSensitiveOutput(
      message.parts
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("\n")
        .trim(),
    );
  }

  function cancelSpeech() {
    const synth = getSpeechSynthesis();
    const utterance = speechUtteranceRef.current;
    speechUtteranceRef.current = null;
    speechGenerationRef.current += 1;
    speakingRef.current = false;
    if (utterance) {
      utterance.onstart = null;
      utterance.onend = null;
      utterance.onerror = null;
    }
    if (synth) {
      try {
        synth.cancel();
      } catch {
        // ignore speech synthesis cleanup errors
      }
    }
  }

  function finishSpeech(generation: number) {
    if (generation !== speechGenerationRef.current) return;
    const utterance = speechUtteranceRef.current;
    if (utterance) {
      utterance.onstart = null;
      utterance.onend = null;
      utterance.onerror = null;
    }
    speechUtteranceRef.current = null;
    speechGenerationRef.current += 1;
    speakingRef.current = false;
    if (!voiceModeRef.current) return;
    if (statusRef.current !== "ready") return;
    if (!document.hidden) {
      setVoiceNotice(wakeArmedRef.current ? "Listening for your order..." : 'Listening for "Twiggy"...');
      scheduleWakeRestart(250);
    }
  }

  /** Speak the latest assistant reply using the browser's built-in speech synthesis. */
  function speakReply(text: string): boolean {
    const synth = getSpeechSynthesis();
    const clean = plainTextForSpeech(text);
    if (!synth || !clean || typeof SpeechSynthesisUtterance === "undefined") return false;

    cancelSpeech();
    const generation = speechGenerationRef.current;
    const utterance = new SpeechSynthesisUtterance(clean);
    const lang = speechLangForText(clean);
    utterance.lang = lang;
    const voice = pickSpeechVoice(synth.getVoices(), lang);
    if (voice) utterance.voice = voice;
    utterance.rate = 1;
    utterance.pitch = 1;

    speechUtteranceRef.current = utterance;
    speakingRef.current = true;
    setVoiceNotice("Reading the reply aloud...");
    utterance.onstart = () => {
      if (generation !== speechGenerationRef.current || !speakingRef.current) return;
      setVoiceNotice("Reading the reply aloud...");
    };
    utterance.onend = () => finishSpeech(generation);
    utterance.onerror = () => finishSpeech(generation);

    try {
      synth.speak(utterance);
      return true;
    } catch {
      if (generation === speechGenerationRef.current) {
        speechUtteranceRef.current = null;
        speechGenerationRef.current += 1;
        speakingRef.current = false;
      }
      return false;
    }
  }

  function scheduleWakeRestart(delay = 400) {
    if (!voiceModeRef.current) return;
    if (restartTimerRef.current !== null) return;
    restartTimerRef.current = window.setTimeout(() => {
      restartTimerRef.current = null;
      if (voiceModeRef.current && statusRef.current === "ready" && !document.hidden && !speakingRef.current) {
        startWakeListening();
      }
    }, delay);
  }

  function sendWakeCommand(command: string) {
    const text = command.trim();
    if (!text) return;
    if (statusRef.current !== "ready") {
      setInput(text);
      setVoiceNotice("Genie is replying. Your request is ready in the box.");
      return;
    }
    wakeArmedRef.current = false;
    pauseRecognition();
    setVoiceNotice("Genie is replying. Listening resumes when the answer is ready...");
    void sendTextRef.current(text);
  }

  function handleWakeTranscript(finalText: string, interimText: string) {
    const final = finalText.trim();
    const interim = interimText.trim();
    if (!final && !interim) return;

    if (!wakeArmedRef.current) {
      const source = final || interim;
      const { activated, command } = splitWakeWord(source);
      if (!activated) return; // ignore ambient speech until the wake word is heard
      if (command) {
        setInput(command);
        if (final) {
          sendWakeCommand(command);
        } else {
          setVoiceNotice("Listening for your order...");
        }
        return;
      }
      setVoiceNotice("Listening for your order...");
      if (final) {
        wakeArmedRef.current = true;
        setInput("");
      }
      return;
    }

    if (!final && interim) {
      const partial = splitWakeWord(interim);
      setInput(partial.activated && partial.command ? partial.command : interim);
      return;
    }
    if (final) {
      const parsed = splitWakeWord(final);
      const command = parsed.activated ? parsed.command : final;
      if (!command) {
        setVoiceNotice("Listening for your order...");
        return;
      }
      setInput(command);
      sendWakeCommand(command);
    }
  }

  function startWakeListening() {
    if (!voiceModeRef.current || recognizingRef.current || document.hidden || speakingRef.current) return;
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      voiceModeRef.current = false;
      setVoiceMode(false);
      setVoiceNotice("Voice input is not supported in this browser. Use Chrome or Edge, or type your request.");
      return;
    }
    const recognition = new Ctor();
    recognition.lang = "en-IN";
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    finalizedUpToRef.current = -1;

    recognition.onresult = (event) => {
      let finalText = "";
      let interimText = "";
      const startIndex = Math.max(event.resultIndex, 0);
      for (let index = startIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (!result) continue;
        const transcript = result[0]?.transcript ?? "";
        if (result.isFinal) {
          if (index > finalizedUpToRef.current) {
            finalText += ` ${transcript}`;
            finalizedUpToRef.current = index;
          }
        } else {
          interimText += ` ${transcript}`;
        }
      }
      handleWakeTranscript(finalText, interimText);
    };

    recognition.onerror = (event) => {
      const code = event.error ?? "unknown";
      if (code === "aborted" || code === "no-speech") return;
      pauseRecognition();
      cancelSpeech();
      voiceModeRef.current = false;
      setVoiceMode(false);
      if (code === "not-allowed" || code === "service-not-allowed") {
        setVoiceNotice("Microphone permission was denied. Allow microphone access in your browser and try again.");
      } else if (code === "network") {
        setVoiceNotice("Listening stopped because browser speech had a network error. Tap the mic to try again.");
      } else {
        setVoiceNotice(`Voice input error (${code}). Tap the mic to try again.`);
      }
    };

    recognition.onend = () => {
      recognizingRef.current = false;
      recognitionRef.current = null;
      setListening(false);
      if (!voiceModeRef.current) return;
      if (statusRef.current !== "ready") {
        setVoiceNotice("Genie is replying. Listening resumes when the answer is ready...");
        return;
      }
      if (document.hidden) return;
      scheduleWakeRestart(400);
    };

    try {
      recognitionRef.current = recognition;
      recognizingRef.current = true;
      recognition.start();
      setListening(true);
    } catch {
      recognizingRef.current = false;
      recognitionRef.current = null;
      voiceModeRef.current = false;
      setVoiceMode(false);
      setListening(false);
      cancelSpeech();
      setVoiceNotice("Could not start listening. Tap the mic to try again.");
    }
  }

  function toggleVoiceMode() {
    if (voiceModeRef.current) {
      voiceModeRef.current = false;
      wakeArmedRef.current = false;
      setVoiceMode(false);
      pauseRecognition();
      cancelSpeech();
      setVoiceNotice("");
      return;
    }
    if (statusRef.current !== "ready" || !token) return;
    if (!getSpeechRecognitionCtor()) {
      setVoiceNotice("Voice input is not supported in this browser. Use Chrome or Edge, or type your request.");
      return;
    }
    cancelSpeech();
    // Never read older history aloud when voice mode is turned on; only new replies are spoken.
    lastSpokenMessageIdRef.current = latestAssistantMessage()?.id ?? null;
    voiceModeRef.current = true;
    wakeArmedRef.current = false;
    setVoiceMode(true);
    setVoiceNotice('Listening for "Twiggy"...');
    startWakeListening();
  }

  useEffect(() => {
    if (!voiceMode || !token) return;
    if (status === "ready") {
      const latest = latestAssistantMessage();
      if (latest && latest.id !== lastSpokenMessageIdRef.current) {
        lastSpokenMessageIdRef.current = latest.id;
        const replyText = assistantMessageText(latest);
        if (replyText && speakReply(replyText)) return;
      }
      if (speakingRef.current) {
        setVoiceNotice("Reading the reply aloud...");
        return;
      }
      if (!recognizingRef.current) {
        setVoiceNotice(wakeArmedRef.current ? "Listening for your order..." : 'Listening for "Twiggy"...');
        scheduleWakeRestart(150);
      }
    } else {
      cancelSpeech();
      pauseRecognition();
      setVoiceNotice("Genie is replying. Listening resumes when the answer is ready...");
    }
    // Wake-word functions use refs for the latest chat state; only status/voiceMode changes should restart listening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceMode, status, token]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) {
        pauseRecognition();
      } else if (voiceModeRef.current && statusRef.current === "ready" && !speakingRef.current) {
        if (!recognizingRef.current) {
          setVoiceNotice(wakeArmedRef.current ? "Listening for your order..." : 'Listening for "Twiggy"...');
        }
        scheduleWakeRestart(150);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!accountMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (accountMenuRef.current?.contains(target) || accountTriggerRef.current?.contains(target)) return;
      setAccountMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setAccountMenuOpen(false);
        accountTriggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    const firstItem = document.getElementById("account-menu")?.querySelector<HTMLElement>("a, button");
    firstItem?.focus();
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [accountMenuOpen]);

  useEffect(() => {
    if (status === "ready") setRefreshKey((value) => value + 1);
  }, [status]);

  const isWorking = status === "submitted" || status === "streaming";

  // Keep the chat pinned to the newest content (messages, cards and fallback menus).
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !stickToBottom.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, isWorking]);

  useEffect(() => {
    const onContent = () => {
      const el = scrollRef.current;
      if (!el || !stickToBottom.current) return;
      el.scrollTop = el.scrollHeight;
    };
    window.addEventListener("twiggy-chat-content", onContent);
    return () => window.removeEventListener("twiggy-chat-content", onContent);
  }, []);

  useEffect(() => {
    const content = contentRef.current;
    const scroller = scrollRef.current;
    if (!content || !scroller || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (stickToBottom.current) scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  function handleChatScroll() {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }

  const addDish = useCallback(
    async (dishId: string): Promise<{ ok: boolean; reason?: string }> => {
      if (!token) return { ok: false, reason: "Your session is not ready. Try again in a moment." };
      try {
        const response = await fetch(`${apiUrl}/cart/items`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
          body: JSON.stringify({ dishId, quantity: 1 }),
        });
        const data = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
        if (!response.ok) {
          return { ok: false, reason: data.message ?? data.error ?? `Could not add dish (${response.status}).` };
        }
        setRefreshKey((value) => value + 1);
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: error instanceof Error ? error.message : "Could not add dish." };
      }
    },
    [apiUrl, token],
  );

  const composerHasText = input.trim().length > 0;
  const composerButtonDisabled =
    !token || (composerHasText ? status !== "ready" : !voiceMode && status !== "ready");
  const profileTags = profile.split(" · ").filter(Boolean);
  const mealSuggestions = useMemo(() => {
    const slot = timeSlotForHour(istHour(new Date(suggestionClock)));
    return buildMealSuggestions(
      { diet: user.diet, allergens: user.allergens, budget: user.budget },
      slot,
      weather,
    );
  }, [user.diet, user.allergens, user.budget, weather, suggestionClock]);

  return (
    <main className="app-desk flex min-h-screen flex-col text-ink lg:h-screen lg:overflow-hidden">
      <header className="shrink-0 border-b border-line bg-surface">
        <div className="mx-auto flex w-full max-w-6xl items-center gap-4 px-4 py-3 sm:px-6">
          <h1 className="text-xl font-extrabold tracking-tight sm:text-2xl">
            Twiggy <span className="text-tomato">Genie</span>
          </h1>
        </div>
        <div className="border-t border-line">
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2 sm:px-6">
            <ul aria-label="Your ordering profile" className="flex flex-wrap items-center gap-2">
              {profileTags.map((tag) => (
                <li
                  key={tag}
                  className="whitespace-nowrap rounded-full bg-tint px-3 py-1 text-xs font-semibold text-muted first-letter:uppercase"
                >
                  {tag}
                </li>
              ))}
              {isDemo ? (
                <li className="whitespace-nowrap rounded-full border border-line bg-app px-3 py-1 text-xs font-semibold text-muted">
                  Demo account
                </li>
              ) : null}
            </ul>
            <div ref={accountMenuRef} className="relative ml-auto">
              <button
                ref={accountTriggerRef}
                type="button"
                onClick={() => setAccountMenuOpen((open) => !open)}
                aria-label="Account menu"
                aria-expanded={accountMenuOpen}
                aria-controls="account-menu"
                aria-haspopup="true"
                title="Account menu"
                className={`account-menu-trigger inline-flex h-9 w-9 items-center justify-center rounded-full border transition-colors ${
                  accountMenuOpen
                    ? "border-tomato bg-tomato-tint text-tomato"
                    : "border-line bg-app text-ink hover:bg-tint"
                }`}
              >
                <UserIcon className="h-[18px] w-[18px]" />
              </button>
              {accountMenuOpen ? (
                <div
                  id="account-menu"
                  className="absolute right-0 top-full z-50 mt-2 w-56 rounded-2xl border border-line bg-surface p-2 shadow-card"
                >
                  <div className="flex flex-col gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        setProfileDialog("profile");
                      }}
                      className="flex min-h-11 w-full items-center gap-2.5 rounded-2xl px-3 py-2 text-left text-sm font-semibold text-ink transition-colors hover:bg-tint"
                    >
                      <UserIcon />
                      Profile
                    </button>
                    <Link
                      href="/order"
                      onClick={() => setAccountMenuOpen(false)}
                      className="button-link g2-control flex min-h-11 w-full items-center gap-2.5 rounded-2xl px-3 py-2 text-sm font-semibold text-ink transition-colors hover:bg-tint"
                    >
                      <OrdersIcon />
                      Orders
                    </Link>
                    <button
                      type="button"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        setProfileDialog("settings");
                      }}
                      className="flex min-h-11 w-full items-center gap-2.5 rounded-2xl px-3 py-2 text-left text-sm font-semibold text-ink transition-colors hover:bg-tint"
                    >
                      <SettingsIcon />
                      Settings
                    </button>
                    <div className="my-1 border-t border-line" />
                    <button
                      type="button"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        onSignOut();
                      }}
                      className="flex min-h-11 w-full items-center gap-2.5 rounded-2xl px-3 py-2 text-left text-sm font-semibold text-ink transition-colors hover:bg-tint"
                    >
                      <SignOutIcon />
                      Sign out
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </header>

      <div className="mx-auto flex min-h-0 w-full max-w-6xl flex-1 flex-col gap-4 px-4 py-4 sm:px-6 sm:py-5 lg:flex-row lg:gap-5">
        <section
          aria-label="Order with Genie"
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-3xl border border-line bg-surface shadow-card"
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-5 py-3">
            <p className="text-sm font-extrabold">Order with Genie</p>
            <p className="hidden text-xs text-muted sm:block">
              Diet, allergens and budget are checked before a dish is added.
            </p>
          </div>

          <div
            ref={scrollRef}
            data-chat-scroll
            onScroll={handleChatScroll}
            className="flex flex-1 flex-col overflow-y-auto px-4 py-5 sm:px-5"
          >
            <div ref={contentRef} className={`w-full space-y-4 ${messages.length === 0 ? "my-auto" : ""}`}>
              {messages.length === 0 ? (
                <div className="rounded-3xl bg-tomato-tint p-6 sm:p-8">
                  <p className="text-xs font-bold text-tomato">Order in plain words</p>
                  <h2 className="mt-2 text-2xl font-extrabold leading-tight tracking-tight text-ink sm:text-[2rem]">
                    What are you craving today?
                  </h2>
                  <p className="mt-3 max-w-lg text-sm leading-6 text-muted sm:text-base sm:leading-7">
                    Tell Genie the dish, your budget, how spicy, how fast, and anything you cannot eat. Genie checks diet
                    and allergens before a dish reaches your cart.
                  </p>
                  <button
                    type="button"
                    onClick={() => setInput("Order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I’m vegetarian")}
                    className="mt-5 inline-flex min-h-11 items-center rounded-full bg-tomato px-6 py-2.5 text-sm font-bold text-white transition-colors hover:bg-tomato-dark active:scale-[0.98]"
                  >
                    Try a sample order
                  </button>
                  <p className="mt-5 text-xs font-semibold text-muted">{mealSuggestions.heading}</p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-3">
                    {mealSuggestions.picks.map((pick) => (
                      <button
                        key={pick}
                        type="button"
                        onClick={() => setInput(pick)}
                        className="min-h-11 w-full rounded-full border border-line bg-surface px-3 py-1.5 text-center text-xs font-semibold leading-4 text-ink transition-colors hover:bg-tint"
                      >
                        {pick}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {(() => {
                let previousMenuSelection = EMPTY_MENU_SELECTION;
                let lastUserText: string | undefined;
                return messages.map((message) => {
                const precedingUserText = message.role === "assistant" ? lastUserText : undefined;
                if (message.role === "user") {
                  const text = message.parts
                    .filter((part) => part.type === "text")
                    .map((part) => part.text)
                    .join(" ");
                  lastUserText = text || undefined;
                }
                const menuSelection =
                  message.role === "assistant"
                    ? getMenuSelectionForMessage(message, precedingUserText)
                    : EMPTY_MENU_SELECTION;
                const assistantText =
                  message.role === "assistant"
                    ? message.parts
                        .filter((part) => part.type === "text")
                        .map((part) => part.text)
                        .join(" ")
                    : "";
                const previousForThisMessage = previousMenuSelection;
                if (menuSelection.groups.length > 0) previousMenuSelection = menuSelection;
                const showFallback =
                  message.role === "assistant" &&
                  menuSelection.groups.length === 0 &&
                  shouldShowMenuFallback(precedingUserText, assistantText);
                const cachedFallback = fallbackSelections.current[message.id];
                if (menuSelection.groups.length === 0 && cachedFallback && cachedFallback.groups.length > 0) {
                  previousMenuSelection = cachedFallback;
                }
                return (
                  <div
                    key={message.id}
                    className={`bubble-in ${message.role === "user" ? "flex justify-end" : "space-y-2"}`}
                  >
                    {message.parts.map((part, index) => {
                    if (part.type === "text" && part.text) {
                      return (
                        <div
                          key={index}
                          className={
                            message.role === "user"
                              ? "max-w-[85%] rounded-2xl rounded-br-md bg-tomato px-4 py-2.5 text-sm leading-6 text-white sm:max-w-[75%]"
                              : "max-w-[92%] rounded-2xl rounded-bl-md border border-line bg-tint px-4 py-3 text-sm leading-7 text-ink sm:max-w-[85%]"
                          }
                        >
                          {message.role === "user" ? (
                            <span className="whitespace-pre-wrap">{part.text}</span>
                          ) : (
                            <Markdown text={redactSensitiveOutput(part.text)} />
                          )}
                        </div>
                      );
                    }
                      return null;
                    })}

                    {menuSelection.groups.length > 0 ? (
                      <MenuCards selection={menuSelection} onAdd={addDish} />
                    ) : showFallback && precedingUserText ? (
                      <MenuFallback
                        token={token}
                        apiUrl={apiUrl}
                        userText={precedingUserText}
                        previous={previousForThisMessage}
                        onAdd={addDish}
                        onSelection={(selection) => {
                          fallbackSelections.current[message.id] = selection;
                        }}
                      />
                    ) : null}
                  </div>
                );
              });
              })()}

              {isWorking ? (
                <div
                  role="status"
                  className="flex items-center gap-3 rounded-2xl border border-line bg-app px-4 py-3"
                >
                  <CookingLoader />
                  <div>
                    <p className="text-sm font-extrabold text-ink">Cooking up options...</p>
                    <p className="text-xs text-muted">Genie is checking restaurants, menus and your cart.</p>
                  </div>
                </div>
              ) : null}

              {error ? (
                <div
                  role="alert"
                  className="rounded-2xl border border-tomato/30 bg-tomato-tint px-4 py-3 text-sm font-semibold text-tomato"
                >
                  {error.message}
                </div>
              ) : null}
            </div>
          </div>

          <form onSubmit={submit} className="shrink-0 border-t border-line bg-surface px-4 py-4 sm:px-5">
            <label htmlFor="genie-message" className="mb-2 block text-sm font-bold text-ink">
              What do you want to eat?
            </label>
            <div className="composer flex items-stretch gap-2 rounded-2xl border border-field bg-app p-1.5">
              <input
                id="genie-message"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder="Ask Genie what to order..."
                disabled={!token || status !== "ready"}
                className="genie-input min-w-0 flex-1 rounded-xl bg-transparent px-3 py-2 text-base text-ink placeholder:text-muted disabled:text-muted disabled:opacity-70"
              />
              <button
                type={composerHasText ? "submit" : "button"}
                onClick={composerHasText ? undefined : toggleVoiceMode}
                disabled={composerButtonDisabled}
                aria-pressed={composerHasText ? undefined : voiceMode}
                aria-busy={composerHasText ? undefined : voiceMode && !listening}
                aria-label={composerHasText ? "Send message" : voiceMode ? "Stop listening" : "Start listening"}
                title={
                  composerHasText
                    ? "Send message"
                    : voiceMode
                      ? "Stop listening"
                      : 'Start listening (say "Twiggy")'
                }
                className={
                  composerHasText
                    ? "min-h-11 shrink-0 rounded-full bg-tomato px-5 py-2 text-sm font-bold text-white transition-colors hover:bg-tomato-dark active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-70 disabled:active:scale-100"
                    : `mic-button inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                        voiceMode
                          ? "border-tomato bg-tomato-tint text-tomato"
                          : "border-line bg-app text-ink hover:bg-tint"
                      }`
                }
              >
                {composerHasText ? (
                  "Send"
                ) : voiceMode ? (
                  <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor">
                    <rect x="7" y="7" width="10" height="10" rx="2" />
                  </svg>
                ) : (
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 24 24"
                    className="h-[18px] w-[18px]"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="9" y="3" width="6" height="11" rx="3" />
                    <path d="M5 11a7 7 0 0 0 14 0" />
                    <path d="M12 18v3" />
                    <path d="M9 21h6" />
                  </svg>
                )}
              </button>
            </div>
            {voiceNotice ? (
              <p
                role="status"
                aria-live="polite"
                className={`mt-2 text-xs font-semibold ${voiceMode ? "text-muted" : "text-tomato"}`}
              >
                {voiceNotice}
              </p>
            ) : null}
          </form>
        </section>

        <div className="flex w-full flex-col lg:min-h-0 lg:w-[360px] lg:shrink-0">
          <CartPanel apiUrl={apiUrl} token={token} refreshKey={refreshKey} />
        </div>
      </div>

      <footer className="shrink-0 border-t border-line bg-surface px-4 py-2.5 sm:px-6">
        <p className="mx-auto w-full max-w-6xl text-xs text-muted">
          Twiggy Genie · Prices in Indian rupees (INR)
        </p>
      </footer>

      {profileDialog ? (
        <ProfileDialog
          apiUrl={apiUrl}
          token={token}
          user={user}
          variant={profileDialog}
          onClose={() => setProfileDialog(null)}
          onUpdated={(nextUser) => {
            onUserUpdated(nextUser);
            setRefreshKey((value) => value + 1);
          }}
        />
      ) : null}
    </main>
  );
}
