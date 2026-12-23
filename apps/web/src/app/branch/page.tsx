"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { PortalShell } from "@/components/portal/PortalShell";
import styles from "@/components/portal/portal.module.css";
import { BranchTodayTab } from "@/components/portal/branch/BranchTodayTab";
import {
  BranchAdmissionsTab,
  type BatchRow,
  type PendingRegistration,
} from "@/components/portal/branch/BranchAdmissionsTab";
import { BranchBatchesTab } from "@/components/portal/branch/BranchBatchesTab";
import { BranchCoursesTab } from "@/components/portal/branch/BranchCoursesTab";
import { BranchClassroomTab } from "@/components/portal/branch/BranchClassroomTab";
import { BranchCrmTab } from "@/components/portal/branch/BranchCrmTab";
import { BranchStaffTab } from "@/components/portal/branch/BranchStaffTab";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4100";

type StaffRole = "branch_admin" | "counselor" | "coordinator" | "teacher";

const ROLE_TABS: Record<StaffRole, Array<{ id: string; label: string }>> = {
  branch_admin: [
    { id: "today", label: "Today" },
    { id: "admissions", label: "Admissions" },
    { id: "batches", label: "Batches" },
    { id: "courses", label: "Courses & Curriculum" },
    { id: "classroom", label: "Classroom" },
    { id: "crm", label: "Student CRM" },
    { id: "staff", label: "Staff" },
  ],
  counselor: [
    { id: "today", label: "Today" },
    { id: "crm", label: "Student CRM" },
    { id: "admissions", label: "Admissions" },
  ],
  coordinator: [
    { id: "today", label: "Today" },
    { id: "batches", label: "Batches" },
    { id: "courses", label: "Courses & Curriculum" },
    { id: "classroom", label: "Classroom" },
  ],
  teacher: [
    { id: "today", label: "Today" },
    { id: "courses", label: "Courses & Curriculum" },
    { id: "classroom", label: "Classroom" },
  ],
};

export default function BranchPortalPage() {
  const [role, setRole] = useState<StaffRole>("branch_admin");
  const [activeTab, setActiveTab] = useState("today");
  const [authRequired, setAuthRequired] = useState(false);
  const [apiOffline, setApiOffline] = useState(false);
  const [branches, setBranches] = useState<Array<{ id: string; name: string; code: string }>>([]);
  const [selectedBranchId, setSelectedBranchId] = useState("");
  const [batches, setBatches] = useState<BatchRow[]>([]);
  const [pendingRegistrations, setPendingRegistrations] = useState<PendingRegistration[]>([]);
  const [courses, setCourses] = useState<Array<{ id: string; title: string }>>([]);

  const loadDashboard = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/v1/branch/dashboard`, {
        credentials: "include",
      });
      setApiOffline(false);
      if (res.status === 401) {
        setAuthRequired(true);
        window.location.replace("/login");
        return;
      }
      if (res.ok) {
        const data = await res.json();
        setAuthRequired(false);
        setBranches(data.branches ?? []);
        if (!selectedBranchId && data.branches?.[0]?.id) {
          setSelectedBranchId(data.branches[0].id);
        }
        setBatches(data.batches ?? []);
        setPendingRegistrations(data.pendingRegistrations ?? []);
      }
    } catch {
      setApiOffline(true);
    }
  }, [selectedBranchId]);

  useEffect(() => {
    loadDashboard();
    fetch(`${API_BASE}/api/v1/public/courses`)
      .then((r) => (r.ok ? r.json() : { courses: [] }))
      .then((d) => setCourses(d.courses ?? []))
      .catch(() => {});
  }, [loadDashboard]);

  const visibleTabs = ROLE_TABS[role];
  const allowedIds = visibleTabs.map((t) => t.id);
  const currentTab = allowedIds.includes(activeTab) ? activeTab : "today";
  const currentBranch = branches.find((b) => b.id === selectedBranchId);

  const rightRail = (
    <>
      <section className={styles.card}>
        <h3>Staff View</h3>
        <label htmlFor="branch-role-select" className={styles.muted}>
          Switch role perspective:
        </label>
        <select
          id="branch-role-select"
          className={styles.input}
          style={{ marginTop: "0.5rem" }}
          value={role}
          onChange={(e) => {
            setRole(e.target.value as StaffRole);
            setActiveTab("today");
          }}
        >
          <option value="branch_admin">Branch Admin / Owner</option>
          <option value="counselor">Counselor</option>
          <option value="coordinator">Coordinator</option>
          <option value="teacher">Teacher</option>
        </select>
      </section>

      {branches.length > 0 && (
        <section className={styles.card}>
          <h3>Active Center</h3>
          <select
            aria-label="Active center"
            className={styles.input}
            value={selectedBranchId}
            onChange={(e) => setSelectedBranchId(e.target.value)}
          >
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} ({b.code})
              </option>
            ))}
          </select>
        </section>
      )}
    </>
  );

  return (
    <PortalShell
      role="branch"
      title="Branch Portal"
      subtitle={`${currentBranch?.name ?? "Center Operations"} · ${role.replace("_", " ")}`}
      navItems={visibleTabs.map((t) => ({
        label: t.label,
        href: `#${t.id}`,
        active: currentTab === t.id,
        badge: t.id === "admissions" && pendingRegistrations.length > 0
          ? String(pendingRegistrations.length)
          : undefined,
      }))}
      mobileBarItems={visibleTabs.slice(0, 4).map((t) => ({
        label: t.label.split(" ")[0],
        href: `#${t.id}`,
        active: currentTab === t.id,
      }))}
      onNavSelect={(href) => setActiveTab(href.replace(/^#/, ""))}
      rightRail={rightRail}
    >
      {apiOffline && (
        <div className={styles.card} style={{ marginBottom: "1rem" }}>
          <strong>API server offline</strong> — Start <code>npm run dev:api</code> to load live data.
        </div>
      )}

      {authRequired && (
        <div className={styles.card} style={{ marginBottom: "1rem" }}>
          <strong>Sign in to load live data</strong> —{" "}
          <Link href="/login">Go to Sign in</Link>
        </div>
      )}

      {currentTab === "today" && (
        <BranchTodayTab
          roleLabel={role.replace("_", " ").toUpperCase()}
          branchName={currentBranch?.name ?? "Authorized Center"}
          pendingCount={pendingRegistrations.length}
          batchesCount={batches.length}
          onNavigate={setActiveTab}
          allowedTabs={allowedIds}
        />
      )}

      {currentTab === "admissions" && (
        <BranchAdmissionsTab
          registrations={pendingRegistrations}
          batches={batches}
          apiBase={API_BASE}
          onRefresh={loadDashboard}
        />
      )}

      {currentTab === "batches" && (
        <BranchBatchesTab
          batches={batches}
          branchId={selectedBranchId}
          courses={courses}
          apiBase={API_BASE}
          onRefresh={loadDashboard}
        />
      )}

      {currentTab === "courses" && <BranchCoursesTab />}

      {currentTab === "classroom" && (
        <BranchClassroomTab batches={batches} apiBase={API_BASE} />
      )}

      {currentTab === "crm" && (
        <BranchCrmTab apiBase={API_BASE} branchId={selectedBranchId} />
      )}

      {currentTab === "staff" && (
        <BranchStaffTab apiBase={API_BASE} branchId={selectedBranchId} />
      )}
    </PortalShell>
  );
}
