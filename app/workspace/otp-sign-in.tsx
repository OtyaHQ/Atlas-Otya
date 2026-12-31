"use client";

import { WorkspaceAppearanceControl, useWorkspaceAppearance } from "./appearance";

import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { signInFeedback } from "./sign-in-feedback";

export default function OtyaOtpSignIn() {
  const appearance = useWorkspaceAppearance();
  const [staging, setStaging] = useState(false);
  const [sandbox, setSandbox] = useState(false);
  const [sandboxError, setSandboxError] = useState(false);
  useEffect(() => {
    if (window.location.hostname !== "atlas-staging.otya.site") return;
    setStaging(true);
    setSandbox(true);
    let cancelled=false;
    fetch("/api/otyapoint/session",{credentials:"same-origin",cache:"no-store",signal:AbortSignal.timeout(15000)})
      .then(async response => {const value=await response.json();if(cancelled)return;if(response.ok&&value?.authenticated===true&&value?.sandbox===true)window.location.replace("/workspace");else if(response.ok&&value?.sandboxAccess===false)setSandbox(false);else setSandboxError(true);})
      .catch(()=>{if(!cancelled)setSandboxError(true);});
    return ()=>{cancelled=true;};
  },[]);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [busy, setBusy] = useState(false);
  const [twoFactorRequired, setTwoFactorRequired] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const codeInput = useRef<HTMLInputElement>(null);
  const totpInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (step === "code") codeInput.current?.focus();
  }, [step]);

  useEffect(() => {
    if (twoFactorRequired) totpInput.current?.focus();
  }, [twoFactorRequired]);

  async function requestCode(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/otyapoint/auth/otp/request", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(signInFeedback("request", response.status, result?.code));
        return;
      }
      setStep("code");
      setTwoFactorRequired(false);
      setCode("");
      setTotpCode("");
      setRecoveryCode("");
      setNotice("If your email is eligible, a sign-in code will arrive shortly. Check your inbox and spam folder.");
    } catch {
      setError(signInFeedback("request", 0));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  async function verifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/otyapoint/auth/otp/verify", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email,
          code: code.trim().toUpperCase(),
          ...(totpCode.trim() ? { totp_code: totpCode.trim() } : {}),
          ...(recoveryCode.trim() ? { recovery_code: recoveryCode.trim() } : {}),
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(signInFeedback("verify", response.status, result?.code));
        if (result?.code === "TWO_FACTOR_REQUIRED" || result?.code === "TWO_FACTOR_INVALID") {
          setTwoFactorRequired(true);
          setTotpCode("");
          setRecoveryCode("");
        }
        return;
      }
      // Fixed allowlisted intent only; never follow a caller-supplied URL.
      const invitationIntent = new URLSearchParams(window.location.search).get("intent") === "invitation";
      window.location.assign(invitationIntent ? "/workspace/invitations/accept" : "/workspace");
    } catch {
      setError(signInFeedback("verify", 0));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  if (sandbox) return <main className="opoint-workspace-theme" data-appearance={appearance} style={page}><section className="opoint-auth-card" style={card}><div style={brandRow}><img src="/otya-master-icon.png" alt="" width={42} height={42}/><div><div style={brand}>Atlas</div><div style={subtitle}>SANDBOX — TEST DATA ONLY</div></div></div><h1 style={heading}>{sandboxError ? "Sandbox access unavailable" : "Checking your secure access"}</h1><p style={muted}>{sandboxError ? "Your Cloudflare Access session could not be connected to the isolated Atlas workspace. Try again or sign out of Access." : "Connecting your approved owner session to the test company."}</p>{sandboxError && <><button type="button" onClick={()=>window.location.reload()} style={primaryButton}>Try again</button><p><a href="/cdn-cgi/access/logout">Sign out of Access</a></p></>}</section></main>;
  return (
    <main className="opoint-workspace-theme atlas-auth-page" data-appearance={appearance} style={page}>
      <div className="atlas-auth-layout">
        <aside className="atlas-auth-context" aria-label="About staff access">
          <div className="atlas-auth-identity">
            <img src="/otya-master-icon.png" alt="" width={56} height={56}/>
            <div><strong>Atlas</strong><span>{staging ? "STAGING — TEST DATA ONLY" : "Otya staff workspace"}</span></div>
          </div>
          <div className="atlas-auth-context-copy">
            <h2>Private staff access</h2>
            <p>Use the email your manager registered for staff access. Contact your manager if you cannot access Atlas.</p>
            {staging && <p className="atlas-auth-test-note">Use test records only. This is not the live business environment.</p>}
          </div>
        </aside>
        <section className="opoint-auth-card atlas-auth-form-panel" aria-labelledby="atlas-auth-heading">
          <div className="atlas-auth-preferences"><WorkspaceAppearanceControl/></div>
          <h1 id="atlas-auth-heading" style={heading}>{step === "email" ? "Sign in to Atlas" : "Check your email"}</h1>
          <p style={muted}>{step === "email" ? "Enter your verified Otya Account email to receive a one-time sign-in code." : "Enter the code from your inbox. If prompted, also provide your authenticator or recovery code."}</p>

        {error && <p role="alert" style={errorBox}>{error}</p>}
        {notice && <p role="status" style={noticeBox}>{notice}</p>}

        {step === "email" ? (
          <form onSubmit={requestCode} style={form} aria-busy={busy}>
            <label style={label} htmlFor="otya-email">Email address</label>
            <input
              id="otya-email"
              disabled={busy}
              type="email"
              autoComplete="email"
              required
              maxLength={254}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@example.com"
              style={input}
            />
            <button type="submit" disabled={busy} style={primaryButton}>
              {busy ? "Sending…" : "Send sign-in code"}
            </button>
          </form>
        ) : (
          <form onSubmit={verifyCode} style={form} aria-busy={busy}>
            <div style={address}>{email}</div>
            <label style={label} htmlFor="otya-code">One-time code</label>
            <input
              id="otya-code"
              ref={codeInput}
              disabled={busy}
              type="text"
              inputMode="text"
              autoComplete="one-time-code"
              required
              minLength={5}
              maxLength={5}
              pattern="[A-HJ-NP-Z][0-9]{4}"
              value={code}
              onChange={(event) => setCode(event.target.value.toUpperCase())}
              placeholder="A1234"
              style={{ ...input, letterSpacing: 5, fontSize: 20, textAlign: "center", fontWeight: 800 }}
            />
            {twoFactorRequired && <>
            <label style={label} htmlFor="otya-totp">Authenticator code</label>
            <input
              id="otya-totp"
              ref={totpInput}
              disabled={busy}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              pattern="[0-9]{6}"
              value={totpCode}
              onChange={(event) => { setTotpCode(event.target.value.replace(/\D/g, "").slice(0, 6)); setRecoveryCode(""); }}
              placeholder="123456"
              style={{ ...input, letterSpacing: 4, textAlign: "center" }}
            />
            <label style={label} htmlFor="otya-recovery">Or use a recovery code</label>
            <input
              id="otya-recovery"
              disabled={busy}
              type="text"
              autoComplete="off"
              maxLength={128}
              value={recoveryCode}
              onChange={(event) => { setRecoveryCode(event.target.value); setTotpCode(""); }}
              placeholder="Recovery code"
              style={input}
            />
            </>}
            <button type="submit" disabled={busy} style={primaryButton}>
              {busy ? "Verifying…" : "Verify and continue"}
            </button>
            <button type="button" disabled={busy} style={secondaryButton} onClick={() => void requestCode()}>
              Send a new email code
            </button>
            <button type="button" disabled={busy} style={secondaryButton} onClick={() => { setStep("email"); setTwoFactorRequired(false); setCode(""); setTotpCode(""); setRecoveryCode(""); setNotice(""); setError(""); }}>
              Use a different email
            </button>
          </form>
        )}
        <div style={footnote}>Email codes expire after 10 minutes. Never share your sign-in or recovery codes.</div>
        </section>
      </div>
    </main>
  );
}

const page: CSSProperties = { minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, background: "var(--workspace-bg)", color: "var(--workspace-text)" };
const card: CSSProperties = { width: "100%", maxWidth: 440, border: "1px solid var(--workspace-border)", borderRadius: 20, padding: 30, background: "var(--workspace-panel)", boxShadow: "var(--workspace-shadow)" };
const brandRow: CSSProperties = { display: "flex", alignItems: "center", gap: 12, marginBottom: 34 };
const brand: CSSProperties = { fontSize: 18, fontWeight: 900, letterSpacing: -0.5 };
const subtitle: CSSProperties = { fontSize: 12, letterSpacing: 0.5, color: "var(--workspace-muted)", marginTop: 3 };
const heading: CSSProperties = { fontSize: 27, lineHeight: 1.2, letterSpacing: -0.8, marginBottom: 10 };
const muted: CSSProperties = { color: "var(--workspace-muted)", lineHeight: 1.65, fontSize: 15, marginBottom: 24 };
const form: CSSProperties = { display: "grid", gap: 12 };
const label: CSSProperties = { fontSize: 14, fontWeight: 700, color: "var(--workspace-ink)" };
const input: CSSProperties = { width: "100%", borderRadius: 9, border: "1px solid var(--workspace-control-border)", background: "var(--workspace-bg)", color: "var(--workspace-text)", padding: "13px 14px", minHeight: 48, fontSize: 16, outlineColor: "var(--workspace-accent)" };
const primaryButton: CSSProperties = { border: 0, borderRadius: 9, padding: "13px 16px", minHeight: 48, background: "var(--workspace-action)", color: "#fff", fontWeight: 800, marginTop: 4, opacity: 1 };
const secondaryButton: CSSProperties = { border: "1px solid var(--workspace-control-border)", borderRadius: 9, padding: "12px 16px", minHeight: 48, background: "transparent", color: "var(--workspace-ink)", fontWeight: 700 };
const address: CSSProperties = { color: "var(--workspace-accent)", fontSize: 14, overflowWrap: "anywhere", fontWeight: 700, padding: "10px 12px", border: "1px solid var(--workspace-control-border)", borderRadius: 8, background: "var(--workspace-bg)" };
const footnote: CSSProperties = { borderTop: "1px solid var(--workspace-border)", marginTop: 24, paddingTop: 16, color: "var(--workspace-subtle)", fontSize: 13, lineHeight: 1.6 };
const errorBox: CSSProperties = { color: "var(--workspace-danger)", background: "var(--workspace-danger-bg)", border: "1px solid var(--workspace-danger-line)", borderRadius: 8, padding: 11, fontSize: 14, marginBottom: 12 };
const noticeBox: CSSProperties = { color: "var(--workspace-notice)", background: "var(--workspace-notice-bg)", border: "1px solid var(--workspace-notice-line)", borderRadius: 8, padding: 11, fontSize: 14, lineHeight: 1.5, marginBottom: 12 };
