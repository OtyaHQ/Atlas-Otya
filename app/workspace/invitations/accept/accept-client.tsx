"use client";

import { WorkspaceAppearanceControl, useWorkspaceAppearance } from "../../appearance";

import { useRef, useState, type CSSProperties, type FormEvent } from "react";
import { invitationFeedback } from "./invitation-feedback";

export default function AcceptStaffInvitation() {
  const appearance = useWorkspaceAppearance();
  const inFlight = useRef(false);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [accepted, setAccepted] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>, direct = false) {
    event.preventDefault();
    if (inFlight.current || accepted) return;
    const normalized = token.trim().toLowerCase();
    if (!direct && !/^[a-f0-9]{64}$/.test(normalized)) {
      setError("Enter the complete 64-character invitation code from your invitation email.");
      return;
    }

    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(direct ? "/api/otyapoint/workforce/registrations/claim" : "/api/otyapoint/workforce/invitations/accept", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
        headers: { "content-type": "application/json" },
        body: JSON.stringify(direct ? {} : { token: normalized }),
      });
      const result: unknown = await response.json().catch(() => null);
      const feedback = invitationFeedback(response.status, result);
      if (feedback.kind === "sign-in") {
        window.location.assign("/workspace/sign-in?intent=invitation");
        return;
      }
      if (feedback.kind !== "accepted") {
        setError(feedback.message);
        return;
      }
      setAccepted(true);
      setToken("");
    } catch {
      setError("Acceptance could not be confirmed. Check your workspace membership before trying again.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="opoint-workspace-theme" data-appearance={appearance} style={page}>
      <section className="opoint-auth-card" style={card}>
        <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 18 }}><WorkspaceAppearanceControl/></div>
        <div style={brandRow}><img src="/otya-master-icon.png" alt="" width={42} height={42} className="opoint-workspace-brand-mark"/><div><div style={brand}>Atlas</div><div style={subtitle}>STAFF ACCESS</div></div></div>
        <p style={eyebrow}>COMPANY WORKSPACE ACCESS</p>
        {accepted ? (
          <>
            <h1 style={heading}>Staff account linked</h1>
            <p style={muted}>Your staff account has been linked and your company membership is now pending. You will be able to access company operations only after an Owner or Administrator activates your membership.</p>
            <a href="/workspace" style={primaryLink}>Return to workspace</a>
          </>
        ) : (
          <>
            <h1 style={heading}>Link staff registration</h1>
            <p style={muted}>Sign in using the verified email management registered for you. You do not need an invitation code.</p>
            <p style={muted}><a href="/workspace/sign-in?intent=invitation" style={secondaryLink}>Sign in first</a></p>
            {error && <div role="alert" style={errorBox}>{error}</div>}
            <form onSubmit={(event) => void submit(event, true)} style={form} aria-busy={busy}><button type="submit" disabled={busy} style={primaryButton}>{busy ? "Checking…" : "Link my staff account"}</button></form>
            <details style={{ marginTop: 20 }}><summary>Have an older invitation code?</summary>
            <form onSubmit={(event) => void submit(event)} style={form} aria-busy={busy}>
              <label htmlFor="invitation-token" style={label}>Invitation code</label>
              <input
                id="invitation-token"
                type="text"
                required
                minLength={64}
                maxLength={64}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                inputMode="text"
                pattern="[a-fA-F0-9]{64}"
                disabled={busy}
                value={token}
                onChange={(event) => setToken(event.target.value.toLowerCase())}
                placeholder="Paste the 64-character invitation code"
                style={input}
              />
              <button type="submit" disabled={busy} style={primaryButton}>{busy ? "Verifying invitation…" : "Accept invitation"}</button>
            </form></details>
            <p style={footnote}>Only the verified account registered by management can be linked. Management must activate staff access separately.</p>
          </>
        )}
        <a href="/workspace" style={secondaryLink}>Back to Atlas</a>
      </section>
    </main>
  );
}

const page: CSSProperties = { minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, background: "var(--workspace-bg)", color: "var(--workspace-text)" };
const card: CSSProperties = { width: "100%", maxWidth: 480, border: "1px solid var(--workspace-border)", borderRadius: 20, padding: 30, background: "var(--workspace-panel)", boxShadow: "var(--workspace-shadow)" };
const brandRow: CSSProperties = { display: "flex", alignItems: "center", gap: 12, marginBottom: 34 };
const brand: CSSProperties = { fontSize: 18, fontWeight: 900, letterSpacing: -0.5 };
const subtitle: CSSProperties = { fontSize: 9, letterSpacing: 1.4, color: "var(--workspace-muted)", marginTop: 3 };
const eyebrow: CSSProperties = { fontSize: 10, letterSpacing: 1.5, color: "var(--workspace-accent)", fontWeight: 800, marginBottom: 10 };
const heading: CSSProperties = { fontSize: 27, lineHeight: 1.2, letterSpacing: -0.8, marginBottom: 10 };
const muted: CSSProperties = { color: "var(--workspace-muted)", lineHeight: 1.65, fontSize: 13, marginBottom: 24 };
const form: CSSProperties = { display: "grid", gap: 12 };
const label: CSSProperties = { fontSize: 11, fontWeight: 700, color: "var(--workspace-ink)" };
const input: CSSProperties = { width: "100%", borderRadius: 9, border: "1px solid var(--workspace-control-border)", background: "var(--workspace-bg)", color: "var(--workspace-text)", padding: "13px 14px", fontSize: 12, outlineColor: "var(--workspace-accent)" };
const primaryButton: CSSProperties = { border: 0, borderRadius: 9, padding: "13px 16px", background: "var(--workspace-action)", color: "#fff", fontWeight: 800, marginTop: 4, opacity: 1 };
const primaryLink: CSSProperties = { display: "block", textAlign: "center", textDecoration: "none", borderRadius: 9, padding: "13px 16px", background: "var(--workspace-action)", color: "#fff", fontWeight: 800, margin: "20px 0" };
const secondaryLink: CSSProperties = { display: "block", marginTop: 20, color: "var(--workspace-accent)", textAlign: "center", fontSize: 12 };
const footnote: CSSProperties = { borderTop: "1px solid var(--workspace-border)", marginTop: 24, paddingTop: 16, color: "var(--workspace-subtle)", fontSize: 10, lineHeight: 1.6 };
const errorBox: CSSProperties = { color: "var(--workspace-danger)", background: "var(--workspace-danger-bg)", border: "1px solid var(--workspace-danger-line)", borderRadius: 8, padding: 11, fontSize: 12, marginBottom: 12 };

