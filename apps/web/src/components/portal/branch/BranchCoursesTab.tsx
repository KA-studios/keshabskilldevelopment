"use client";

import { useCallback, useEffect, useState } from "react";
import styles from "../portal.module.css";
import { fetchWithPortalRefresh } from "@/lib/portalFetch";

interface BranchCourseRow {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  modules: string[];
  enrolled_count: number;
  students: string[];
}

export function BranchCoursesTab({
  apiBase = "",
  branchId = "",
}: {
  apiBase?: string;
  branchId?: string;
}) {
  const [courses, setCourses] = useState<BranchCourseRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = branchId ? `?branchId=${encodeURIComponent(branchId)}` : "";
      const res = await fetchWithPortalRefresh(`${apiBase}/api/v1/branch/courses${qs}`, {
        credentials: "include",
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError(d.error ?? "Unable to load branch courses.");
        return;
      }
      const d = await res.json();
      setCourses(d.courses ?? []);
    } catch {
      setError("Network error while loading branch courses.");
    } finally {
      setLoading(false);
    }
  }, [apiBase, branchId]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <section className={styles.card}>
      <h3>Courses, Curriculum &amp; Enrolled Students</h3>
      <p className={styles.muted}>
        View published courses, their curriculum modules, and students currently enrolled.
      </p>
      {loading ? (
        <p className={styles.muted} style={{ marginTop: "1rem" }}>Loading courses...</p>
      ) : error ? (
        <p className={styles.muted} role="alert" style={{ marginTop: "1rem" }}>{error}</p>
      ) : courses.length === 0 ? (
        <p className={styles.muted} style={{ marginTop: "1rem" }}>
          No published courses assigned to this center yet.
        </p>
      ) : (
        <div className={styles.stack} style={{ marginTop: "1rem" }}>
          {courses.map((course) => (
            <article key={course.id} className={styles.kpiCard}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.5rem" }}>
                <strong>{course.title}</strong>
                <span className={styles.badge}>{course.enrolled_count} Enrolled</span>
              </div>
              <p className={styles.muted} style={{ margin: "0.5rem 0" }}>
                <strong>Curriculum:</strong>{" "}
                {course.modules.length > 0
                  ? course.modules.join(" → ")
                  : "Curriculum edition not published yet"}
              </p>
              <p className={styles.muted} style={{ margin: 0 }}>
                <strong>Students:</strong>{" "}
                {course.students.length > 0
                  ? course.students.join(", ")
                  : "No enrolled students yet"}
              </p>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
