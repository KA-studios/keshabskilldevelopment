"use client";

import { useState } from "react";
import styles from "../portal.module.css";
import { fetchWithPortalRefresh } from "@/lib/portalFetch";

export interface PendingRegistration {
  id: string;
  reference_no?: string | null;
  course_id?: string;
  student_email: string;
  student_name?: string | null;
  course_title: string;
  branch_name: string;
  status: string;
  remarks?: string | null;
}

export interface BatchRow {
  id: string;
  branch_id: string;
  course_id: string;
  course_title?: string;
  capacity: number;
  active: boolean;
}

export function BranchAdmissionsTab({
  registrations,
  batches,
  apiBase,
  onRefresh,
}: {
  registrations: PendingRegistration[];
  batches: BatchRow[];
  apiBase: string;
  onRefresh: () => Promise<void>;
}) {
  const [selectedBatch, setSelectedBatch] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<string | null>(null);

  async function handleAdmit(reg: PendingRegistration) {
    const matchingBatches = batches.filter(
      (b) => (!reg.course_id || b.course_id === reg.course_id) && b.active !== false
    );
    const batchId = selectedBatch[reg.id] || matchingBatches[0]?.id;
    if (!batchId) {
      setFeedback("Create an active batch for this course before admitting students.");
      return;
    }
    setFeedback(null);
    const res = await fetchWithPortalRefresh(`${apiBase}/api/v1/admissions/admit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({
        registrationId: reg.id,
        batchId,
        requestKey: crypto.randomUUID(),
      }),
    });
    if (res.status === 201) {
      setFeedback("Seat confirmed and student admitted.");
      await onRefresh();
    } else if (res.status === 409) {
      const data = await res.json().catch(() => ({}));
      setFeedback(data.error ?? "Batch is full or inactive (409 Conflict).");
    } else {
      const data = await res.json().catch(() => ({}));
      setFeedback(data.error ?? "Admission failed.");
    }
  }

  return (
    <section className={styles.card}>
      <h3>Admissions Queue</h3>
      {feedback && <p className={styles.muted} role="status">{feedback}</p>}
      {registrations.length === 0 ? (
        <p className={styles.muted}>No pending registrations.</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Student</th>
                <th>Course</th>
                <th>Status</th>
                <th>Batch</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              {registrations.map((r) => {
                const matchingBatches = batches.filter(
                  (b) => (!r.course_id || b.course_id === r.course_id) && b.active !== false
                );
                return (
                  <tr key={r.id}>
                    <td>{r.student_name || r.student_email}</td>
                    <td>{r.course_title}</td>
                    <td><span className={styles.badge}>{r.status}</span></td>
                    <td>
                      <select
                        aria-label={`Select batch for ${r.student_email}`}
                        className={styles.input}
                        value={selectedBatch[r.id] || matchingBatches[0]?.id || ""}
                        onChange={(e) =>
                          setSelectedBatch((prev) => ({ ...prev, [r.id]: e.target.value }))
                        }
                      >
                        {matchingBatches.length === 0 ? (
                          <option value="">No matching batch</option>
                        ) : (
                          matchingBatches.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.course_title ?? b.id.slice(0, 8)} (Cap: {b.capacity})
                            </option>
                          ))
                        )}
                      </select>
                    </td>
                    <td>
                      <button
                        type="button"
                        className={styles.btnPrimary}
                        onClick={() => handleAdmit(r)}
                      >
                        Admit
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
