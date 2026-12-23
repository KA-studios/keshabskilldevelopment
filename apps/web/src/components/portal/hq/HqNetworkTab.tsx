"use client";

import { useCallback, useEffect, useState } from "react";
import styles from "../portal.module.css";

interface PartnerApp {
  id: string;
  location: string;
  status: string;
  version: number;
  branch_id: string | null;
  contact_name: string;
}

interface AgreementRow {
  id: string;
  agreement_no: string;
  branch_name: string | null;
  status: string;
}

export function HqNetworkTab({ apiBase }: { apiBase: string }) {
  const [applications, setApplications] = useState<PartnerApp[]>([]);
  const [agreements, setAgreements] = useState<AgreementRow[]>([]);
  const [statusMsg, setStatusMsg] = useState("");

  const load = useCallback(async () => {
    try {
      const [appsRes, agrRes] = await Promise.all([
        fetch(`${apiBase}/api/v1/network/partners/applications`, { credentials: "include" }),
        fetch(`${apiBase}/api/v1/network/agreements`, { credentials: "include" }),
      ]);
      if (appsRes.ok) {
        const d = await appsRes.json();
        setApplications(d.applications ?? []);
      }
      if (agrRes.ok) {
        const d = await agrRes.json();
        setAgreements(d.agreements ?? []);
      }
    } catch {
      setStatusMsg("Unable to reach network API.");
    }
  }, [apiBase]);

  useEffect(() => {
    load();
  }, [load]);

  async function reviewApp(id: string, decision: "approved" | "rejected" | "returned", version: number) {
    setStatusMsg("");
    const res = await fetch(`${apiBase}/api/v1/network/partners/applications/${id}/review`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision, expectedVersion: version }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setStatusMsg(data.error ?? "Review failed.");
      return;
    }
    setStatusMsg(`Application marked ${decision}. Sites are never auto-activated.`);
    load();
  }

  return (
    <div className={styles.stack}>
      {statusMsg && (
        <div className={styles.card} role="status">
          {statusMsg}
        </div>
      )}

      <section className={styles.card}>
        <h3>Partner Applications (Manual Activation Gate)</h3>
        <p className={styles.muted}>
          Approving a second site never activates it automatically. Signed agreements and passed
          site readiness checks are required before HQ activates a branch.
        </p>
        {applications.length === 0 ? (
          <p className={styles.muted}>No partner applications pending review.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Applicant</th>
                  <th>Location</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {applications.map((app) => (
                  <tr key={app.id}>
                    <td>{app.contact_name}</td>
                    <td>{app.location}</td>
                    <td>
                      <span className={styles.badge}>{app.status}</span>
                    </td>
                    <td style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className={styles.btnPrimary}
                        onClick={() => reviewApp(app.id, "approved", app.version)}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        className={styles.btnSecondary}
                        onClick={() => reviewApp(app.id, "returned", app.version)}
                      >
                        Return
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={styles.card}>
        <h3>Partner Agreements</h3>
        {agreements.length === 0 ? (
          <p className={styles.muted}>No partner agreements recorded yet.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Agreement No</th>
                  <th>Branch</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {agreements.map((a) => (
                  <tr key={a.id}>
                    <td><code>{a.agreement_no}</code></td>
                    <td>{a.branch_name ?? "Unassigned"}</td>
                    <td><span className={styles.badge}>{a.status}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

