"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { PortalShell } from "@/components/portal/PortalShell";
import styles from "@/components/portal/portal.module.css";
import { StudentHomeTab } from "@/components/portal/student/StudentHomeTab";
import {
  StudentApplicationsTab,
  type RegistrationRow,
} from "@/components/portal/student/StudentApplicationsTab";
import {
  StudentLearningTab,
  type EnrollmentRow,
} from "@/components/portal/student/StudentLearningTab";
import { StudentRecordsTab } from "@/components/portal/student/StudentRecordsTab";
import { StudentSupportTab } from "@/components/portal/student/StudentSupportTab";

const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4100";

const TABS = [
  { id: "home", label: "Home" },
  { id: "applications", label: "Applications" },
  { id: "learning", label: "My Learning" },
  { id: "schedule", label: "Schedule" },
  { id: "attendance", label: "Attendance" },
  { id: "exams", label: "Exams" },
  { id: "results", label: "Results" },
  { id: "certificates", label: "Certificates" },
  { id: "help", label: "Help & Notices" },
];

const MOBILE_BAR = [
  { id: "home", label: "Home" },
  { id: "learning", label: "Learn" },
  { id: "schedule", label: "Schedule" },
  { id: "results", label: "Records" },
  { id: "help", label: "More" },
];

export default function StudentPortalPage() {
  const [activeTab, setActiveTab] = useState("home");
  const [authRequired, setAuthRequired] = useState(false);
  const [apiOffline, setApiOffline] = useState(false);
  const [registrations, setRegistrations] = useState<RegistrationRow[]>([]);
  const [enrollments, setEnrollments] = useState<EnrollmentRow[]>([]);
  const [schedule, setSchedule] = useState<Array<Record<string, unknown>>>([]);
  const [attendance, setAttendance] = useState<Array<Record<string, unknown>>>([]);
  const [exams, setExams] = useState<Array<Record<string, unknown>>>([]);
  const [results, setResults] = useState<Array<Record<string, unknown>>>([]);
  const [certificates, setCertificates] = useState<Array<Record<string, unknown>>>([]);
  const [courses, setCourses] = useState<Array<{ id: string; title: string }>>([]);
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>([]);

  const loadDashboard = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/v1/student/dashboard`, {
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
        setRegistrations(data.registrations ?? []);
        setEnrollments(data.enrollments ?? []);
      }

      const [schedRes, attRes, examRes, resultRes, certRes] = await Promise.all([
        fetch(`${API_BASE}/api/v1/student/me/schedule`, { credentials: "include" }).catch(() => null),
        fetch(`${API_BASE}/api/v1/student/me/attendance`, { credentials: "include" }).catch(() => null),
        fetch(`${API_BASE}/api/v1/student/me/exams`, { credentials: "include" }).catch(() => null),
        fetch(`${API_BASE}/api/v1/student/me/results`, { credentials: "include" }).catch(() => null),
        fetch(`${API_BASE}/api/v1/student/me/certificates`, { credentials: "include" }).catch(() => null),
      ]);

      if (schedRes?.ok) {
        const d = await schedRes.json();
        setSchedule(d.schedule ?? []);
      }
      if (attRes?.ok) {
        const d = await attRes.json();
        setAttendance(d.attendance ?? []);
      }
      if (examRes?.ok) {
        const d = await examRes.json();
        setExams(d.exams ?? []);
      }
      if (resultRes?.ok) {
        const d = await resultRes.json();
        setResults(d.results ?? []);
      }
      if (certRes?.ok) {
        const d = await certRes.json();
        setCertificates(d.certificates ?? []);
      }
    } catch {
      setApiOffline(true);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
    fetch(`${API_BASE}/api/v1/public/courses`)
      .then((r) => (r.ok ? r.json() : { courses: [] }))
      .then((d) => setCourses(d.courses ?? []))
      .catch(() => {});
    fetch(`${API_BASE}/api/v1/public/centers`)
      .then((r) => (r.ok ? r.json() : { centers: [] }))
      .then((d) => setBranches(d.centers ?? []))
      .catch(() => {});
  }, [loadDashboard]);

  const nextActionText =
    enrollments.length > 0
      ? `Continue ${enrollments[0].course_title}`
      : registrations.length > 0
        ? `Application status: ${registrations[0].status}`
        : "Explore courses and apply";

  const rightRail = (
    <>
      <section className={styles.card}>
        <h3>Upcoming Dates</h3>
        <p className={styles.muted}>
          {enrollments.length > 0
            ? "Next class session will appear here once scheduled by your center."
            : "No upcoming class dates until your seat is confirmed."}
        </p>
      </section>
      <section className={styles.card}>
        <h3>Notices</h3>
        <p className={styles.muted}>
          Approval alone does not reserve a seat. Your center will confirm a
          batch and seat.
        </p>
      </section>
    </>
  );

  return (
    <PortalShell
      role="student"
      title="Student Portal"
      subtitle="Applications, learning, schedule, results & certificates"
      navItems={TABS.map((t) => ({
        label: t.label,
        href: `#${t.id}`,
        active: activeTab === t.id,
      }))}
      mobileBarItems={MOBILE_BAR.map((m) => ({
        label: m.label,
        href: `#${m.id}`,
        active: activeTab === m.id,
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

      {activeTab === "home" && (
        <StudentHomeTab
          registrationsCount={registrations.length}
          enrollmentsCount={enrollments.length}
          nextActionText={nextActionText}
          onNavigate={setActiveTab}
        />
      )}

      {activeTab === "applications" && (
        <StudentApplicationsTab
          registrations={registrations}
          courses={courses}
          branches={branches}
          apiBase={API_BASE}
          onRefresh={loadDashboard}
        />
      )}

      {activeTab === "learning" && (
        <StudentLearningTab enrollments={enrollments} />
      )}

      {activeTab === "schedule" && (
        <StudentRecordsTab
          title="Class Schedule"
          emptyText="No upcoming sessions scheduled yet."
          items={schedule.map((s, idx) => ({
            id: String(s.placement_id ?? s.id ?? idx),
            label: String(s.course_title ?? "Scheduled Class"),
            meta: `${String(s.branch_name ?? "Center")}${s.batch_id ? ` · Batch ${String(s.batch_id)}` : " · Batch assigned"}`,
          }))}
        />
      )}

      {activeTab === "attendance" && (
        <StudentRecordsTab
          title="Attendance"
          emptyText="No eligible sessions recorded yet."
          items={attendance.map((a, idx) => ({
            id: String(a.id ?? idx),
            label: String(a.course_title ?? a.session_title ?? "Session"),
            meta: `${String(a.status ?? "Recorded")}${a.session_date ? ` · ${String(a.session_date)}` : ""}${a.branch_name ? ` · ${String(a.branch_name)}` : ""}`,
          }))}
        />
      )}

      {activeTab === "exams" && (
        <StudentRecordsTab
          title="Exams"
          emptyText="No exam windows scheduled yet."
          items={exams.map((ex, idx) => ({
            id: String(ex.id ?? idx),
            label: String(ex.course_title ?? ex.title ?? "Exam"),
            meta: `${String(ex.status ?? "Scheduled")}${ex.exam_date ? ` · ${String(ex.exam_date)}` : ""}${ex.maximum != null ? ` · Max ${String(ex.maximum)}` : ""}`,
          }))}
        />
      )}

      {activeTab === "results" && (
        <StudentRecordsTab
          title="Published Results"
          emptyText="No published exam results yet."
          items={results.map((r, idx) => ({
            id: String(r.id ?? idx),
            label: String(r.course_title ?? "Exam Result"),
            meta: `Attempt ${String(r.attempt_no ?? 1)} · ${String(r.status ?? "Published")}${r.maximum != null ? ` · Max ${String(r.maximum)}` : ""}`,
          }))}
        />
      )}

      {activeTab === "certificates" && (
        <StudentRecordsTab
          title="Certificates"
          emptyText="No issued certificates yet."
          items={certificates.map((cert, idx) => ({
            id: String(cert.id ?? idx),
            label: String(cert.course_title ?? cert.award_type ?? "Certificate"),
            meta: `${String(cert.award_type ?? "Certificate")} · ${String(cert.status ?? "Issued")}${cert.verification_code ? ` · Code: ${String(cert.verification_code)}` : ""}`,
          }))}
        />
      )}

      {activeTab === "help" && <StudentSupportTab apiBase={API_BASE} />}
    </PortalShell>
  );
}
