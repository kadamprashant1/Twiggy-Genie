"use client";

import { FormEvent, useState } from "react";
import {
  ALLERGEN_SUGGESTIONS,
  CITY_OPTIONS,
  type AuthUser,
} from "@/lib/auth";

type Mode = "login" | "signup";
type Busy = "login" | "signup" | "demo" | null;

export function AuthScreen({
  onAuthenticated,
}: {
  onAuthenticated: (token: string, user: AuthUser, isDemo: boolean) => void;
}) {
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [city, setCity] = useState<string>("Mumbai");
  const [diet, setDiet] = useState("veg");
  const [allergens, setAllergens] = useState("");
  const [budget, setBudget] = useState("500");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<Busy>(null);

  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3001";

  async function readError(response: Response, fallback: string): Promise<string> {
    const data = (await response.json().catch(() => ({}))) as { message?: string; error?: string };
    return data.message ?? data.error ?? `${fallback} (${response.status})`;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError("");

    if (mode === "signup" && password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }

    setBusy(mode);
    try {
      const body =
        mode === "login"
          ? { email: email.trim(), password }
          : {
              email: email.trim(),
              password,
              ...(name.trim() ? { name: name.trim() } : {}),
              city,
              diet,
              allergens: allergens
                .split(",")
                .map((item) => item.trim().toLowerCase())
                .filter(Boolean),
              budget: Number(budget) || 500,
            };
      const response = await fetch(`${apiUrl}/api/auth/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error(await readError(response, mode === "login" ? "Could not sign in" : "Could not create account"));
      const data = (await response.json()) as { token: string; user: AuthUser };
      onAuthenticated(data.token, data.user, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reach the account service.");
      setBusy(null);
    }
  }

  async function continueWithDemo() {
    if (busy) return;
    setError("");
    setBusy("demo");
    try {
      const tokenResponse = await fetch(`${apiUrl}/api/eval/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ city: "Mumbai", diet: "veg", allergens: ["peanut"], budget: 500 }),
      });
      if (!tokenResponse.ok) throw new Error(await readError(tokenResponse, "Could not start demo account"));
      const { token } = (await tokenResponse.json()) as { token: string };
      const meResponse = await fetch(`${apiUrl}/api/me`, {
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (!meResponse.ok) throw new Error(await readError(meResponse, "Could not load demo profile"));
      const user = (await meResponse.json()) as AuthUser;
      onAuthenticated(token, user, true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start demo account.");
      setBusy(null);
    }
  }

  function switchMode(next: Mode) {
    setMode(next);
    setError("");
  }

  const isSignup = mode === "signup";
  const fieldClass =
    "w-full rounded-2xl border border-field bg-app px-3.5 py-2.5 text-sm text-ink placeholder:text-muted";

  return (
    <main className="relative z-10 mx-auto flex min-h-screen w-full max-w-5xl flex-col px-4 py-6 sm:px-6">
      <header className="flex items-center justify-between gap-4">
        <h1 className="text-xl font-extrabold tracking-tight sm:text-2xl">
          Twiggy <span className="text-tomato">Genie</span>
        </h1>
        <p className="text-xs font-semibold text-muted">Your account, your food rules</p>
      </header>

      <div className="mt-8 grid flex-1 items-start gap-6 lg:grid-cols-[1fr_minmax(380px,420px)]">
        <section aria-label="How ordering works" className="rounded-3xl bg-tomato-tint p-6 sm:p-8">
          <p className="text-xs font-bold text-tomato">Order in plain words</p>
          <h2 className="mt-2 max-w-lg text-3xl font-extrabold leading-tight tracking-tight text-ink sm:text-4xl">
            Sign in and order your way.
          </h2>
          <p className="mt-3 max-w-md text-sm leading-6 text-muted sm:text-base sm:leading-7">
            Set your city, diet, allergens and budget once. Genie checks them before anything reaches your cart and keeps
            your cart, orders and activity under your account.
          </p>
          <ul className="mt-6 space-y-2.5 text-sm font-semibold text-ink">
            <li>Your own cart and order history</li>
            <li>Your own diet, allergen and budget rules</li>
          </ul>
          <p className="mt-6 max-w-md text-xs leading-5 text-muted">
            You can change your preferences from Profile at any time after signing in.
          </p>
        </section>

        <section aria-label="Sign in or create an account" className="rounded-3xl border border-line bg-surface p-5 shadow-card sm:p-6">
          <h2 className="text-2xl font-extrabold tracking-tight text-ink">
            {isSignup ? "Create your account" : "Sign in"}
          </h2>
          <p className="mt-1 text-sm leading-6 text-muted">
            {isSignup
              ? "Create an account to keep your profile, cart, orders and activity separate from other users."
              : "Use your email or username and password to open your order desk."}
          </p>

          <form onSubmit={submit} className="mt-5 space-y-4" noValidate>
            <div>
              <label htmlFor="auth-email" className="mb-1.5 block text-sm font-bold text-ink">
                {isSignup ? "Email" : "Email or username"}
              </label>
              <input
                id="auth-email"
                type={isSignup ? "email" : "text"}
                autoComplete={isSignup ? "email" : "username"}
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder={isSignup ? "you@example.com" : "Email or username"}
                className={fieldClass}
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="mb-1.5 block text-sm font-bold text-ink">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                autoComplete={isSignup ? "new-password" : "current-password"}
                required
                minLength={isSignup ? 8 : 1}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={isSignup ? "At least 8 characters" : "Your password"}
                className={fieldClass}
              />
              {isSignup ? (
                <p className="mt-1.5 text-xs text-muted">Use at least 8 characters.</p>
              ) : null}
            </div>

            {isSignup ? (
              <>
                <div>
                  <label htmlFor="auth-name" className="mb-1.5 block text-sm font-bold text-ink">
                    Name <span className="font-semibold text-muted">(optional)</span>
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    autoComplete="name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="What should we call you?"
                    className={fieldClass}
                  />
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="auth-city" className="mb-1.5 block text-sm font-bold text-ink">
                      City
                    </label>
                    <select
                      id="auth-city"
                      value={city}
                      onChange={(event) => setCity(event.target.value)}
                      className={fieldClass}
                    >
                      {CITY_OPTIONS.map((item) => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="auth-diet" className="mb-1.5 block text-sm font-bold text-ink">
                      Diet
                    </label>
                    <select
                      id="auth-diet"
                      value={diet}
                      onChange={(event) => setDiet(event.target.value)}
                      className={fieldClass}
                    >
                      <option value="veg">Vegetarian</option>
                      <option value="jain">Jain</option>
                      <option value="vegan">Vegan</option>
                      <option value="eggetarian">Eggetarian</option>
                      <option value="nonveg">Non-veg</option>
                    </select>
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="auth-budget" className="mb-1.5 block text-sm font-bold text-ink">
                      Budget (₹)
                    </label>
                    <input
                      id="auth-budget"
                      type="number"
                      inputMode="numeric"
                      min={50}
                      max={100000}
                      step={50}
                      value={budget}
                      onChange={(event) => setBudget(event.target.value)}
                      className={fieldClass}
                    />
                  </div>
                  <div>
                    <label htmlFor="auth-allergens" className="mb-1.5 block text-sm font-bold text-ink">
                      Allergens <span className="font-semibold text-muted">(optional)</span>
                    </label>
                    <input
                      id="auth-allergens"
                      type="text"
                      value={allergens}
                      onChange={(event) => setAllergens(event.target.value)}
                      placeholder="peanut, dairy"
                      className={fieldClass}
                    />
                  </div>
                </div>
                <p className="-mt-2 text-xs leading-5 text-muted">
                  Separate allergens with commas. Common tags: {ALLERGEN_SUGGESTIONS.join(", ")}.
                </p>
              </>
            ) : null}

            {error ? (
              <p
                role="alert"
                className="rounded-2xl border border-tomato/30 bg-tomato-tint px-4 py-3 text-sm font-semibold text-tomato"
              >
                {error}
              </p>
            ) : null}

            <button
              type="submit"
              disabled={busy !== null}
              className="min-h-11 w-full rounded-full bg-tomato px-5 py-2.5 text-sm font-bold text-white transition-colors hover:bg-tomato-dark active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-70"
            >
              {busy === "login"
                ? "Signing in..."
                : busy === "signup"
                  ? "Creating account..."
                  : isSignup
                    ? "Create account"
                    : "Sign in"}
            </button>
          </form>

          <p className="mt-4 text-center text-sm text-muted">
            {isSignup ? "Already have an account?" : "New to Twiggy Genie?"}{" "}
            <button
              type="button"
              onClick={() => switchMode(isSignup ? "login" : "signup")}
              disabled={busy !== null}
              className="min-h-11 rounded-full px-2 font-bold text-tomato underline decoration-2 underline-offset-2 hover:text-tomato-dark disabled:cursor-not-allowed disabled:opacity-70"
            >
              {isSignup ? "Sign in" : "Create an account"}
            </button>
          </p>

          <div className="mt-5 border-t border-line pt-4">
            <button
              type="button"
              onClick={() => void continueWithDemo()}
              disabled={busy !== null}
              className="min-h-11 w-full rounded-full border border-line bg-app px-5 py-2.5 text-sm font-bold text-ink transition-colors hover:bg-tint disabled:cursor-not-allowed disabled:opacity-70"
            >
              {busy === "demo" ? "Starting demo..." : "Continue with demo account"}
            </button>
            <p className="mt-2 text-center text-xs leading-5 text-muted">
              Uses a Mumbai vegetarian demo profile in a temporary account with no sign-in.
            </p>
          </div>
        </section>
      </div>

      <footer className="mt-6 border-t border-line pt-4">
        <p className="text-xs text-muted">Twiggy Genie · Prices in Indian rupees (INR)</p>
      </footer>
    </main>
  );
}
