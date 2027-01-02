"use client";

import { useState } from "react";
import styles from "../portal.module.css";
import { fetchWithPortalRefresh } from "@/lib/portalFetch";
import type { BatchRow } from "./BranchAdmissionsTab";

export function BranchBatchesTab({
  batches,
  branchId,
  courses,
  apiBase,
  onRefresh,
}: {
  batches: BatchRow[];
  branchId: string;
  courses: Array<{ id: string; title: string }>;
  apiBase: string;
  onRefresh: () => Promise<void>;
}) {
  const [courseId, setCourseId] = useState(courses[0]?.id ?? "");
  const [capacity, setCapacity] = useState(25);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!branchId || !courseId) return;
    setFeedback(null);
    const res = await fetchWithPortalRefresh(`${apiBase}/api/v1/branch/batches`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ branchId, courseId, capacity: Number(capacity) }),
    });
    if (res.status === 201) {
      setFeedback("Batch created.");
      await onRefresh();
    } else {
      const data = await res.json().catch(() => ({}));
      setFeedback(data.error ?? "Could not create batch.");
    }
  }

  return (
    <div className={styles.stack}>
      <section className={styles.card}>
        <h3>Active Batches</h3>
        {batches.length === 0 ? (
          <p className={styles.muted}>No batches created for this center yet.</p>
        ) : (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Batch ID</th>
                  <th>Course</th>
                  <th>Capacity</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id}>
                    <td>{b.id.slice(0, 8)}</td>
                    <td>{b.course_title ?? b.course_id.slice(0, 8)}</td>
                    <td>{b.capacity}</td>
                    <td><span className={styles.badge}>{b.active ? "Active" : "Inactive"}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className={styles.card}>
        <h3>Create Batch</h3>
        {feedback && <p className={styles.muted}>{feedback}</p>}
        <form onSubmit={handleCreate} style={{ display: "grid", gap: "0.75rem", maxWidth: "420px" }}>
          <label htmlFor="batch-course" style={{ fontWeight: 600 }}>Course</label>
          <select
            id="batch-course"
            className={styles.input}
            value={courseId}
            onChange={(e) => setCourseId(e.target.value)}
          >
            <option value="">Select course</option>
            {courses.map((c) => (
              <option key={c.id} value={c.id}>{c.title}</option>
            ))}
          </select>
          <label htmlFor="batch-cap" style={{ fontWeight: 600 }}>Capacity</label>
          <input
            id="batch-cap"
            type="number"
            min={1}
            max={200}
            className={styles.input}
            value={capacity}
            onChange={(e) => setCapacity(Number(e.target.value))}
          />
          <button type="submit" className={styles.btnPrimary}>Create Batch</button>
        </form>
      </section>
    </div>
  );
}
