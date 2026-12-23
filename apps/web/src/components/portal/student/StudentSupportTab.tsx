"use client";

import { useState } from "react";
import styles from "../portal.module.css";

export function StudentSupportTab({ apiBase }: { apiBase: string }) {
  const [routing, setRouting] = useState<"hq_only" | "branch">("hq_only");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [status, setStatus] = useState("");

  async function submitTicket(e: React.FormEvent) {
    e.preventDefault();
    setStatus("");
    const res = await fetch(`${apiBase}/api/v1/support/tickets`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ routing, subject, body }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setStatus(data.error ?? "Unable to submit ticket.");
      return;
    }
    setSubject("");
    setBody("");
    setStatus(
      routing === "hq_only"
        ? "Confidential complaint sent directly to Head Office (hidden from branches)."
        : "Support request sent to your center."
    );
  }

  return (
    <section className={styles.card}>
      <h3>Help &amp; Confidential Support</h3>
      <p className={styles.muted}>
        Complaints routed directly to Head Office stay private outside branch
        search and branch attachment access.
      </p>
      <form
        onSubmit={submitTicket}
        style={{ display: "grid", gap: "0.75rem", maxWidth: "520px" }}
      >
        <select
          aria-label="Ticket routing"
          className={styles.input}
          value={routing}
          onChange={(e) => setRouting(e.target.value as "hq_only" | "branch")}
        >
          <option value="hq_only">Direct to Head Office (Private)</option>
          <option value="branch">My Training Center</option>
        </select>
        <input
          required
          className={styles.input}
          placeholder="Subject"
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          aria-label="Subject"
        />
        <textarea
          required
          rows={4}
          className={styles.input}
          placeholder="Describe your issue..."
          value={body}
          onChange={(e) => setBody(e.target.value)}
          aria-label="Message"
        />
        <button type="submit" className={styles.btnPrimary}>
          Submit Ticket
        </button>
      </form>
      {status && (
        <p className={styles.muted} style={{ marginTop: "0.75rem" }} role="status">
          {status}
        </p>
      )}
    </section>
  );
}

