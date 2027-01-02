"use client";

import { useCallback, useEffect, useState } from "react";
import styles from "../portal.module.css";
import { fetchWithPortalRefresh } from "@/lib/portalFetch";
import type { BatchRow } from "./BranchAdmissionsTab";

interface BatchStudentRow {
  placement_id: string;
  enrollment_id: string;
  student_number: string | null;
  full_name: string | null;
  email: string;
}

export function BranchClassroomTab({
  batches,
  apiBase,
}: {
  batches: BatchRow[];
  apiBase: string;
}) {
  const [batchId, setBatchId] = useState(batches[0]?.id ?? "");
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [room, setRoom] = useState("");
  const [sessionStatus, setSessionStatus] = useState<
    "scheduled" | "rescheduled" | "cancelled" | "completed"
  >("completed");
  const [statusNote, setStatusNote] = useState("");
  const [students, setStudents] = useState<BatchStudentRow[]>([]);
  const [statuses, setStatuses] = useState<
    Record<string, "present" | "absent" | "late" | "excused">
  >({});
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadStudents = useCallback(
    async (targetBatchId: string) => {
      if (!targetBatchId) {
        setStudents([]);
        return;
      }
      try {
        const res = await fetchWithPortalRefresh(
          `${apiBase}/api/v1/branch/batches/${encodeURIComponent(targetBatchId)}/students`,
          { credentials: "include" }
        );
        if (!res.ok) {
          setStudents([]);
          return;
        }
        const d = await res.json();
        const rows = (d.students ?? []) as BatchStudentRow[];
        setStudents(rows);
        setStatuses((prev) => {
          const next = { ...prev };
          for (const row of rows) {
            if (!next[row.placement_id]) next[row.placement_id] = "present";
          }
          return next;
        });
      } catch {
        setStudents([]);
      }
    },
    [apiBase]
  );

  useEffect(() => {
    if (batchId) void loadStudents(batchId);
  }, [batchId, loadStudents]);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!batchId) {
      setFeedback("Please select a batch.");
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const records =
        sessionStatus === "cancelled"
          ? []
          : students.map((s) => ({
              placementId: s.placement_id,
              status: statuses[s.placement_id] ?? "present",
              correctionReason: statusNote.trim() || undefined,
            }));

      const res = await fetchWithPortalRefresh(`${apiBase}/api/v1/branch/attendance`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          batchId,
          date,
          startTime: startTime || undefined,
          endTime: endTime || undefined,
          room: room || undefined,
          sessionStatus,
          statusNote: statusNote.trim() || undefined,
          records,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setFeedback(
          `Session saved (${sessionStatus}). Attendance recorded for ${data.recordedCount ?? records.length} learner(s).`
        );
      } else {
        setFeedback(data.error ?? "Could not save attendance.");
      }
    } catch {
      setFeedback("Network error while saving attendance.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={styles.card}>
      <h3>Classroom &amp; Attendance</h3>
      {feedback && (
        <p className={styles.muted} role="status">
          {feedback}
        </p>
      )}
      <form onSubmit={handleSave} style={{ display: "grid", gap: "0.75rem", maxWidth: "560px" }}>
        <label htmlFor="att-batch" style={{ fontWeight: 600 }}>Batch</label>
        <select
          id="att-batch"
          className={styles.input}
          value={batchId}
          onChange={(e) => setBatchId(e.target.value)}
        >
          <option value="">Select batch</option>
          {batches.map((b) => (
            <option key={b.id} value={b.id}>
              {b.course_title ?? b.id.slice(0, 8)}
            </option>
          ))}
        </select>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem" }}>
          <div>
            <label htmlFor="att-date" style={{ fontWeight: 600 }}>Session Date</label>
            <input
              id="att-date"
              type="date"
              className={styles.input}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="att-status" style={{ fontWeight: 600 }}>Session Status</label>
            <select
              id="att-status"
              className={styles.input}
              value={sessionStatus}
              onChange={(e) =>
                setSessionStatus(
                  e.target.value as "scheduled" | "rescheduled" | "cancelled" | "completed"
                )
              }
            >
              <option value="completed">Completed</option>
              <option value="scheduled">Scheduled</option>
              <option value="rescheduled">Rescheduled</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "0.75rem" }}>
          <div>
            <label htmlFor="att-start" style={{ fontWeight: 600 }}>Start</label>
            <input
              id="att-start"
              type="time"
              className={styles.input}
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="att-end" style={{ fontWeight: 600 }}>End</label>
            <input
              id="att-end"
              type="time"
              className={styles.input}
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
            />
          </div>
          <div>
            <label htmlFor="att-room" style={{ fontWeight: 600 }}>Room</label>
            <input
              id="att-room"
              type="text"
              className={styles.input}
              placeholder="e.g. Lab 1"
              value={room}
              onChange={(e) => setRoom(e.target.value)}
            />
          </div>
        </div>

        <label htmlFor="att-note" style={{ fontWeight: 600 }}>Note / Correction Reason (optional)</label>
        <input
          id="att-note"
          type="text"
          className={styles.input}
          placeholder="Optional note for students or attendance audit"
          value={statusNote}
          onChange={(e) => setStatusNote(e.target.value)}
        />

        {sessionStatus !== "cancelled" && students.length > 0 && (
          <div className={styles.tableWrap}>
            <table className={styles.table}>
              <thead>
                <tr>
                  <th>Student</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {students.map((s) => (
                  <tr key={s.placement_id}>
                    <td>{s.full_name || s.email}</td>
                    <td>
                      <select
                        aria-label={`Attendance status for ${s.full_name || s.email}`}
                        className={styles.input}
                        value={statuses[s.placement_id] ?? "present"}
                        onChange={(e) =>
                          setStatuses((prev) => ({
                            ...prev,
                            [s.placement_id]: e.target.value as
                              | "present"
                              | "absent"
                              | "late"
                              | "excused",
                          }))
                        }
                      >
                        <option value="present">Present</option>
                        <option value="absent">Absent</option>
                        <option value="late">Late</option>
                        <option value="excused">Excused</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <button type="submit" className={styles.btnPrimary} disabled={saving}>
          {saving ? "Saving..." : "Save Attendance"}
        </button>
      </form>
    </section>
  );
}
