"use client";

import { useState } from "react";
import styles from "../portal.module.css";

export function HqCredentialsTab({ apiBase }: { apiBase: string }) {
  const [enrollmentId, setEnrollmentId] = useState("");
  const [awardType, setAwardType] = useState("Completion");
  const [status, setStatus] = useState("");
  const [issuedCert, setIssuedCert] = useState<{
    id: string;
    verification_code: string;
  } | null>(null);

  async function handleIssue(e: React.FormEvent) {
    e.preventDefault();
    setStatus("");
    setIssuedCert(null);
    const res = await fetch(`${apiBase}/api/v1/academic-ops/credentials/issue`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enrollmentId, awardType }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setStatus(data.error ?? "Issuance blocked or failed.");
      return;
    }
    setIssuedCert(data.certificate);
    setStatus(`Certificate issued: ${data.certificate.verification_code}`);
  }

  return (
    <section className={styles.card}>
      <h3>Guarded Credential Issuance</h3>
      <p className={styles.muted}>
        Open re-evaluation reviews automatically block issuance even when a job
        is queued. Issued PDFs include QR verification codes and SHA-256 digests.
      </p>
      <form
        onSubmit={handleIssue}
        style={{ display: "grid", gap: "0.75rem", maxWidth: "460px" }}
      >
        <input
          required
          className={styles.input}
          placeholder="Enrollment UUID"
          value={enrollmentId}
          onChange={(e) => setEnrollmentId(e.target.value)}
          aria-label="Enrollment UUID"
        />
        <input
          required
          className={styles.input}
          placeholder="Award type (e.g. Completion)"
          value={awardType}
          onChange={(e) => setAwardType(e.target.value)}
          aria-label="Award type"
        />
        <button type="submit" className={styles.btnPrimary}>
          Issue Certificate
        </button>
      </form>
      {status && (
        <p className={styles.muted} style={{ marginTop: "0.75rem" }} role="status">
          {status}
        </p>
      )}
      {issuedCert && (
        <div style={{ marginTop: "0.75rem" }}>
          <a
            href={`${apiBase}/api/v1/credentials/${issuedCert.id}/pdf`}
            target="_blank"
            rel="noreferrer"
            className={styles.btnSecondary}
          >
            Open Certificate PDF
          </a>
        </div>
      )}
    </section>
  );
}

