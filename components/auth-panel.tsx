"use client";
import { t as uiText } from "@/lib/ui-language";
import { useId, useState } from "react";
import { profileFromAuth, type Profile, type AuthResponse } from "./account-panel";

type Mode = "login" | "first_password" | "request_password_reset";

export default function AuthPanel({ onAuthenticated }: {
  onAuthenticated: (profile: Profile) => void;
}) {
  const id = useId();
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const setup = mode === "first_password";
  const forgot = mode === "request_password_reset";

  function switchMode(next: Mode) {
    setMode(next);
    setPassword("");
    setCode("");
    setError("");
    setMessage("");
  }

  return (
    <section className="auth-panel" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>
        {forgot ? uiText("Reset your password") : setup ? uiText("Set your TripTab password") : uiText("Sign in to TripTab")}
      </h2>
      <p className="auth-description">
        {setup ? uiText("Use the private code from the Site owner and the email on your existing TripTab account. Your trips and receipts stay with that account.")
          : forgot ? uiText("Enter the email you use for your TripTab password.")
          : uiText("This TripTab is private. After signing in to the Site with ChatGPT, use your separate TripTab password here.")}
      </p>
      <form onSubmit={async event => {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        setError("");
        setMessage("");
        try {
          const response = await fetch("/api/auth", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: mode, email: email.trim(), ...(!forgot && { password }), ...(setup && { code: code.trim() }) }),
          });
          const body = (await response.json()) as AuthResponse & { notice?: string };
          if (!response.ok) throw Error(body.error || "Unable to sign in. Please try again.");
          if (forgot) {
            setMessage(body.notice || "If this email has a password account, a recovery link has been sent.");
            return;
          }
          const profile = profileFromAuth(body);
          if (!profile) throw Error("Unable to sign in. Please try again.");
          setPassword("");
          setCode("");
          onAuthenticated(profile);
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "Unable to sign in.");
        } finally {
          setBusy(false);
        }
      }}>
        <label htmlFor={`${id}-email`}>{uiText("Email")}
          <input id={`${id}-email`} type="email" required maxLength={254} value={email}
            onChange={event => setEmail(event.target.value)} autoComplete="email" inputMode="email"
            autoCapitalize="none" spellCheck={false} placeholder="you@example.com" disabled={busy} />
        </label>
        {setup && <label htmlFor={`${id}-code`}>{uiText("Setup code")}
          <input id={`${id}-code`} type="password" autoComplete="one-time-code" required maxLength={43}
            value={code} onChange={event => setCode(event.target.value)} disabled={busy} />
        </label>}
        {!forgot && <label htmlFor={`${id}-password`}>{setup ? uiText("New password") : uiText("Password")}
          <input id={`${id}-password`} type="password" required minLength={setup ? 12 : undefined}
            maxLength={128} value={password} onChange={event => setPassword(event.target.value)}
            autoComplete={setup ? "new-password" : "current-password"}
            aria-describedby={setup ? `${id}-password-hint` : undefined} disabled={busy} />
        </label>}
        {setup && <small id={`${id}-password-hint`} className="muted">{uiText("Use 12–128 characters.")}</small>}
        {error && <p className="error" role="alert">{uiText(error)}</p>}
        {message && <p role="status">{uiText(message)}</p>}
        <button className="primary" type="submit" disabled={busy}>
          {forgot ? busy ? uiText("Sending…") : uiText("Send recovery link")
            : setup ? busy ? uiText("Saving…") : uiText("Set password and sign in")
            : busy ? uiText("Signing in…") : uiText("Sign in")}
        </button>
      </form>
      {mode === "login" ? <>
        <p><button className="textbutton" type="button" disabled={busy} onClick={() => switchMode("request_password_reset")}>{uiText("Forgot password?")}</button></p>
        <p className="auth-switch"><button className="textbutton" type="button" disabled={busy} onClick={() => switchMode("first_password")}>{uiText("I have a setup code")}</button></p>
      </> : <p><button className="textbutton" type="button" disabled={busy} onClick={() => switchMode("login")}>{uiText("Back to sign in")}</button></p>}
    </section>
  );
}
