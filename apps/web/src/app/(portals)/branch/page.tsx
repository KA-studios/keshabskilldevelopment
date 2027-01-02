"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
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
import { fetchWithPortalRefresh } from "@/lib/portalFetch";

const API_BASE = "";

type StaffRole = "branch_admin" | "counselor" | "coordinator" | "teacher";

const ROLE_LABELS: Record<StaffRole, string> = {
  branch_admin: "Branch Admin / Owner",
  counselor: "Counselor",
  coordinator: "Coordinator",
  teacher: "Teacher",
};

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

function deriveAllowedStaffRoles(dbRoles: string[]): StaffRole[] {
  const allowed: StaffRole[] = [];
  if (
    dbRoles.some((r) =>
      ["hq_admin", "admin", "branch_admin", "branch_manager"].includes(r)
    )
  ) {
    allowed.push("branch_admin", "counselor", "coordinator", "teacher");
  } else {
    if (dbRoles.includes("counselor")) allowed.push("counselor");
    if (dbRoles.includes("coordinator")) allowed.push("coordinator");
    if (dbRoles.some((r) => ["teacher", "instructor"].includes(r))) {
      allowed.push("teacher");
    }
  }
  return allowed;
}

export default function BranchPortalPage() {
  const [role, setRole] = useState<StaffRole>("branch_admin");
  const [dbRoles, setDbRoles] = useState<string[]>([]);
  const [activeTab, setActiveTab] = useState("today");
  const [loading, setLoading] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [apiOffline, setApiOffline] = useState(false);
  const [branches, setBranches] = useState<Array<{ id: string; name: string; code: string }>>([]);
  const [selectedBranchId, setSelectedBranchId] = useState("");
  const [batches, setBatches] = useState<BatchRow[]>([]);
  const [pendingRegistrations, setPendingRegistrations] = useState<PendingRegistration[]>([]);
  const [courses, setCourses] = useState<Array<{ id: string; title: string }>>([]);

  const loadDashboard = useCallback(async () => {
    try {
      const branchQuery = selectedBranchId
        ? `?branchId=${encodeURIComponent(selectedBranchId)}`
        : "";
      const res = await fetchWithPortalRefresh(
        `/api/v1/branch/dashboard${branchQuery}`,
        {
          credentials: "include",
        }
      );
      setApiOffline(false);
      if (res.status === 401) {
        setAuthRequired(true);
        window.location.replace("/login?next=/branch");
        return;
      }
      if (res.status === 403) {
        setForbidden(true);
        setBranches([]);
        setBatches([]);
        setPendingRegistrations([]);
        return;
      }
      if (res.ok) {
        const data = await res.json();
        const memRoles: string[] = Array.isArray(data.memberships)
          ? data.memberships.map((m: { role: string }) => m.role)
          : [];
        const allowed = deriveAllowedStaffRoles(memRoles);
        if (allowed.length === 0) {
          setForbidden(true);
          return;
        }
        setAuthRequired(false);
        setForbidden(false);
        setDbRoles(memRoles);
        setRole((prev) => (allowed.includes(prev) ? prev : allowed[0]));
        setBranches(data.branches ?? []);
        if (!selectedBranchId && data.branches?.[0]?.id) {
          setSelectedBranchId(data.branches[0].id);
        }
        setBatches(data.batches ?? []);
        setPendingRegistrations(data.pendingRegistrations ?? []);
      }
    } catch {
      setApiOffline(true);
    } finally {
      setLoading(false);
    }
  }, [selectedBranchId]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    if (forbidden || authRequired || loading) return;
    fetch("/api/v1/public/courses")
      .then((r) => (r.ok ? r.json() : { courses: [] }))
      .then((d) => setCourses(d.courses ?? []))
      .catch(() => {});
  }, [forbidden, authRequired, loading]);

  const allowedStaffRoles = useMemo(
    () => deriveAllowedStaffRoles(dbRoles),
    [dbRoles]
  );
  const hasStudentRole = dbRoles.includes("student");
  const effectiveRole = allowedStaffRoles.includes(role)
    ? role
    : allowedStaffRoles[0] ?? "branch_admin";

  const visibleTabs = forbidden || loading ? [] : ROLE_TABS[effectiveRole];
  const allowedIds = visibleTabs.map((t) => t.id);
  const currentTab = allowedIds.includes(activeTab) ? activeTab : "today";
  const currentBranch = branches.find((b) => b.id === selectedBranchId);

  if (forbidden) {
    return (
      <div className={styles.shell} style={{ alignItems: "center", justifyContent: "center", padding: "24px" }}>
        <section className={styles.card} style={{ maxWidth: "520px", width: "100%" }} role="alert">
          <span className={`${styles.badge} ${styles.badgeSaffron}`}>403 Forbidden</span>
          <h1 className={styles.pageTitle} style={{ marginTop: "0.75rem" }}>
            Branch Portal Access Denied
          </h1>
          <p className={styles.muted} style={{ marginTop: "0.5rem" }}>
            This account is not authorized to access Branch Portal operations.
            Students can only access the Student Portal.
          </p>
          <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", marginTop: "1.25rem" }}>
            <Link href="/student" className={styles.btnPrimary}>
              Go to Student Portal
            </Link>
            <Link href="/login" className={styles.btnSecondary}>
              Sign in with another account
            </Link>
          </div>
        </section>
      </div>
    );
  }

  const rightRail = loading ? undefined : (
    <>
      {allowedStaffRoles.length > 1 && (
        <section className={styles.card}>
          <h3>Staff View</h3>
          <label htmlFor="branch-role-select" className={styles.muted}>
            Switch role perspective:
          </label>
          <select
            id="branch-role-select"
            className={styles.input}
            style={{ marginTop: "0.5rem" }}
            value={effectiveRole}
            onChange={(e) => {
              setRole(e.target.value as StaffRole);
              setActiveTab("today");
            }}
          >
            {allowedStaffRoles.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </select>
        </section>
      )}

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
      subtitle={`${currentBranch?.name ?? "Center Operations"} · ${effectiveRole
        .split("_")
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ")}`}
      showPortalSwitcher={hasStudentRole && allowedStaffRoles.length > 0}
      navItems={visibleTabs.map((t) => ({
        label: t.label,
        href: `#${t.id}`,
        active: currentTab === t.id,
        badge:
          t.id === "admissions" && pendingRegistrations.length > 0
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
          <strong>Service temporarily unavailable</strong> — Unable to load live branch data.
        </div>
      )}

      {authRequired && (
        <div className={styles.card} style={{ marginBottom: "1rem" }}>
          <strong>Sign in to load live data</strong> —{" "}
          <Link href="/login">Go to Sign in</Link>
        </div>
      )}

      {loading ? (
        <div className={styles.card}>
          <p className={styles.muted}>Verifying Branch Portal access...</p>
        </div>
      ) : (
        <>
          {currentTab === "today" && (
            <BranchTodayTab
              roleLabel={effectiveRole.replace("_", " ").toUpperCase()}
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

          {currentTab === "courses" && (
            <BranchCoursesTab apiBase={API_BASE} branchId={selectedBranchId} />
          )}

          {currentTab === "classroom" && (
            <BranchClassroomTab batches={batches} apiBase={API_BASE} />
          )}

          {currentTab === "crm" && (
            <BranchCrmTab apiBase={API_BASE} branchId={selectedBranchId} />
          )}

          {currentTab === "staff" && (
            <BranchStaffTab apiBase={API_BASE} branchId={selectedBranchId} />
          )}
        </>
      )}
    </PortalShell>
  );
}
