"use client";

import { useCallback, useEffect, useState } from "react";
import styles from "../portal.module.css";
import { fetchWithPortalRefresh } from "@/lib/portalFetch";

interface LeadRow {
  id: string;
  contact_name: string;
  contact_phone: string | null;
  pipeline: string;
  stage: string;
  version: number;
}

export function BranchCrmTab({
  apiBase,
  branchId,
}: {
  apiBase: string;
  branchId: string;
}) {
  const [leads, setLeads] = useState<LeadRow[]>([]);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    try {
      const qs = branchId ? `?branch=${encodeURIComponent(branchId)}` : "";
      const res = await fetchWithPortalRefresh(`${apiBase}/api/v1/crm/leads${qs}`, {
        credentials: "include",
      });
      if (res.ok) {
        const d = await res.json();
        setLeads(d.leads ?? []);
      }
    } catch {
      setMessage("Unable to load CRM leads.");
    }
  }, [apiBase, branchId]);

  useEffect(() => {
    load();
  }, [load]);

  async function advanceStage(lead: LeadRow, nextStage: string) {
    setMessage("");
    const res = await fetchWithPortalRefresh(`${apiBase}/api/v1/crm/leads/${lead.id}/transitions`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stage: nextStage, expectedVersion: lead.version }),
    });
    if (!res.ok) {
      const d = await res.json().catch(() => ({}));
      setMessage(d.error ?? "Stage update failed.");
      return;
    }
    setMessage(`Lead moved to ${nextStage}.`);
    load();
  }

  return (
    <section className={styles.card}>
      <h3>Student CRM</h3>
      <p className={styles.muted}>
        Track branch-scoped leads from inquiry to application. Fee status remains
        off-platform and append-only.
      </p>
      {message && (
        <p className={styles.muted} role="status">
          {message}
        </p>
      )}
      {leads.length === 0 ? (
        <p className={styles.muted}>No leads assigned to this center yet.</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Contact</th>
                <th>Phone</th>
                <th>Stage</th>
                <th>Update</th>
              </tr>
            </thead>
            <tbody>
              {leads.map((l) => (
                <tr key={l.id}>
                  <td>{l.contact_name}</td>
                  <td>{l.contact_phone ?? "—"}</td>
                  <td>
                    <span className={styles.badge}>{l.stage}</span>
                  </td>
                  <td>
                    <button
                      type="button"
                      className={styles.btnSecondary}
                      onClick={() => advanceStage(l, "contacted")}
                    >
                      Mark Contacted
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

