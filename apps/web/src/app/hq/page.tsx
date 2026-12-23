"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { PortalShell } from "@/components/portal/PortalShell";
import styles from "@/components/portal/portal.module.css";
import { HqOverviewTab } from "@/components/portal/hq/HqOverviewTab";
import { HqCoursesTab, type HqCourseRow } from "@/components/portal/hq/HqCoursesTab";
import { HqBranchesTab, type HqBranchRow } from "@/components/portal/hq/HqBranchesTab";
import { HqAuditTab, type HqAuditRow } from "@/components/portal/hq/HqAuditTab";
import { HqNetworkTab } from "@/components/portal/hq/HqNetworkTab";
import { HqWorkforceTab } from "@/components/portal/hq/HqWorkforceTab";
import { HqCredentialsTab } from "@/components/portal/hq/HqCredentialsTab";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4100";

type HqRole =
  | "hq_admin"
  | "hq_academic"
  | "hq_credentials"
  | "hq_workforce"
  | "hq_cms"
  | "hq_auditor";

const HQ_ROLE_TABS: Record<HqRole, Array<{ id: string; label: string }>> = {
  hq_admin: [
    { id: "overview", label: "Overview" },
    { id: "branches", label: "Branches & Students" },
    { id: "network", label: "Network & Partners" },
    { id: "courses", label: "Courses & Curriculum" },
    { id: "workforce", label: "Workforce & RBAC" },
    { id: "credentials", label: "Credentials" },
    { id: "cms", label: "CMS" },
    { id: "audit", label: "Audit Log" },
  ],
  hq_academic: [
    { id: "overview", label: "Overview" },
    { id: "courses", label: "Courses & Curriculum" },
    { id: "branches", label: "Branches & Students" },
  ],
  hq_credentials: [
    { id: "overview", label: "Overview" },
    { id: "credentials", label: "Credentials" },
  ],
  hq_workforce: [
    { id: "overview", label: "Overview" },
    { id: "workforce", label: "Workforce & RBAC" },
  ],
  hq_cms: [
    { id: "overview", label: "Overview" },
    { id: "cms", label: "CMS" },
  ],
  hq_auditor: [
    { id: "overview", label: "Overview" },
    { id: "audit", label: "Audit Log" },
  ],
};

export default function HqPortalPage() {
  const [role, setRole] = useState<HqRole>("hq_admin");
  const [activeTab, setActiveTab] = useState("overview");
  const [authRequired, setAuthRequired] = useState(false);
  const [apiOffline, setApiOffline] = useState(false);
  const [courses, setCourses] = useState<HqCourseRow[]>([]);
  const [branches, setBranches] = useState<HqBranchRow[]>([]);
  const [auditEvents, setAuditEvents] = useState<HqAuditRow[]>([]);

  const loadDashboard = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/v1/hq/dashboard`, {
        credentials: "include",
      });
      setApiOffline(false);
      if (res.status === 401 || res.status === 403) {
        setAuthRequired(true);
        if (res.status === 401) {
          window.location.replace("/login");
        }
        return;
      }
      if (res.ok) {
        const data = await res.json();
        setAuthRequired(false);
        setCourses(data.courses ?? []);
        setBranches(data.branches ?? []);
        setAuditEvents(data.recentAuditEvents ?? []);
      }
    } catch {
      setApiOffline(true);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const visibleTabs = HQ_ROLE_TABS[role];
  const currentTab = visibleTabs.some((t) => t.id === activeTab)
    ? activeTab
    : "overview";

  const rightRail = (
    <>
      <section className={styles.card}>
        <h3>HQ Role Perspective</h3>
        <select
          aria-label="HQ Role Perspective"
          className={styles.input}
          value={role}
          onChange={(e) => {
            setRole(e.target.value as HqRole);
            setActiveTab("overview");
          }}
        >
          <option value="hq_admin">HQ Admin (Overview)</option>
          <option value="hq_academic">HQ Academic</option>
          <option value="hq_credentials">HQ Credentials</option>
          <option value="hq_workforce">HQ Workforce</option>
          <option value="hq_cms">HQ CMS</option>
          <option value="hq_auditor">HQ Auditor</option>
        </select>
      </section>
      <section className={styles.card}>
        <h3>Governance</h3>
        <p className={styles.muted}>
          No universal access by default. Changes to grants, credentials, and
          curriculum require separation of duties.
        </p>
      </section>
    </>
  );

  return (
    <PortalShell
      role="hq"
      title="Head Office Portal"
      subtitle={`Central Governance · ${role.replace("_", " ")}`}
      navItems={visibleTabs.map((t) => ({
        label: t.label,
        href: `#${t.id}`,
        active: currentTab === t.id,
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
          <strong>Sign in with an HQ account</strong> —{" "}
          <Link href="/login">Go to Sign in</Link>
        </div>
      )}

      {currentTab === "overview" && (
        <HqOverviewTab
          coursesCount={courses.length}
          branchesCount={branches.length}
          auditCount={auditEvents.length}
          onNavigate={setActiveTab}
        />
      )}

      {currentTab === "branches" && <HqBranchesTab branches={branches} />}

      {currentTab === "network" && <HqNetworkTab apiBase={API_BASE} />}

      {currentTab === "courses" && (
        <HqCoursesTab courses={courses} apiBase={API_BASE} onRefresh={loadDashboard} />
      )}

      {currentTab === "workforce" && <HqWorkforceTab apiBase={API_BASE} />}

      {currentTab === "credentials" && <HqCredentialsTab apiBase={API_BASE} />}

      {currentTab === "cms" && (
        <section className={styles.card}>
          <h3>CMS Pages &amp; Revisions</h3>
          <p className={styles.muted}>
            Draft, review, and publish public pages via{" "}
            <code>/api/v1/cms/*</code>.
          </p>
        </section>
      )}

      {currentTab === "audit" && <HqAuditTab events={auditEvents} />}
    </PortalShell>
  );
}
