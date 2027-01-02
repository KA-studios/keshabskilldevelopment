"use client";

import { useCallback, useEffect, useState } from "react";
import styles from "../portal.module.css";
import { fetchWithPortalRefresh } from "@/lib/portalFetch";

interface StaffRow {
  id: string;
  email: string;
  role: string;
  branch_id: string | null;
  membership_status: string;
}

export function BranchStaffTab({
  apiBase,
  branchId,
}: {
  apiBase: string;
  branchId: string;
}) {
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await fetchWithPortalRefresh(`${apiBase}/api/v1/workforce/employees`, {
        credentials: "include",
      });
      if (res.ok) {
        const d = await res.json();
        const rows = (d.employees ?? []) as StaffRow[];
        setStaff(branchId ? rows.filter((r) => r.branch_id === branchId) : rows);
      }
    } catch {
      setMessage("Unable to load branch staff.");
    }
  }, [apiBase, branchId]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <section className={styles.card}>
      <h3>Branch Staff &amp; Handovers</h3>
      <p className={styles.muted}>
        Branch-scoped employee roster. Payroll remains isolated to the employing entity.
      </p>
      {message && (
        <p className={styles.muted} role="status">
          {message}
        </p>
      )}
      {staff.length === 0 ? (
        <p className={styles.muted}>No staff records scoped to this center yet.</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Email</th>
                <th>Role</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {staff.map((s) => (
                <tr key={`${s.id}-${s.role}`}>
                  <td>{s.email}</td>
                  <td><code>{s.role}</code></td>
                  <td><span className={styles.badge}>{s.membership_status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

