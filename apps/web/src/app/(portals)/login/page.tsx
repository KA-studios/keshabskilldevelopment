"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { Navbar } from "@/components/layout/Navbar";
import { Footer } from "@/components/layout/Footer";
import styles from "./login.module.css";

interface AuthAccount {
  id?: string;
  email?: string;
  full_name?: string;
  name?: string;
  role?: string;
  roles?: string[];
  [key: string]: unknown;
}

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [account, setAccount] = useState<AuthAccount | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const loginResponse = await fetch("/api/v1/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email, password }),
      });

      if (!loginResponse.ok) {
        let message = "Sign-in failed. Please check your credentials.";
        try {
          const errData = (await loginResponse.json()) as {
            error?: string;
            message?: string;
          };
          message = errData.message ?? errData.error ?? message;
        } catch {
          // Ignore JSON parse errors on error responses
        }
        throw new Error(message);
      }

      const meResponse = await fetch("/api/v1/auth/me", {
        method: "GET",
        credentials: "include",
      });

      if (!meResponse.ok) {
        throw new Error(
          "Signed in, but failed to load your account profile."
        );
      }

      const meData = (await meResponse.json()) as {
        user?: AuthAccount;
        data?: AuthAccount;
      } & AuthAccount;

      const resolvedAccount: AuthAccount = meData.user ?? meData.data ?? meData;
      const roles = Array.isArray(resolvedAccount.roles)
        ? resolvedAccount.roles
        : [];
      const hasStudent = roles.includes("student");
      const hasBranch = roles.some((r) =>
        ["branch_admin", "branch_manager", "counselor", "coordinator", "teacher", "instructor", "hq_admin", "admin"].includes(r)
      );
      if (hasStudent && !hasBranch) {
        window.location.replace("/student");
        return;
      }
      if (hasBranch && !hasStudent) {
        window.location.replace("/branch");
        return;
      }
      setAccount(resolvedAccount);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "An unexpected error occurred while signing in."
      );
    } finally {
      setLoading(false);
    }
  }

  async function handleSignOut() {
    try {
      await fetch("/api/v1/auth/logout", {
        method: "POST",
        credentials: "include",
      });
    } catch {
      // Proceed to clear local UI state
    }
    setAccount(null);
    setPassword("");
  }

  const displayName =
    account?.full_name ?? account?.name ?? account?.email ?? "Signed-in User";
  const displayRoles = Array.isArray(account?.roles)
    ? account.roles.join(", ")
    : account?.role;

  return (
    <div className={styles.page}>
      <Navbar />

      <main className={styles.main}>
        <div className={styles.authShell}>
          {/* Left Golden Horizon Navy Panel */}
          <aside className={styles.brandPanel} aria-label="KSDF Portal overview">
            <div className={styles.brandPanelTop}>
              <div className={styles.brandRow}>
                <img
                  src="/images/stitch/company-original-logo-1df8b0.jpg"
                  alt="Keshab Skill Development Foundation Logo"
                  className={styles.brandLogo}
                />
                <div>
                  <div className={styles.brandName}>
                    Keshab Skill Development
                  </div>
                  <div className={styles.brandMotto}>
                    Empower · Educate · Evolve
                  </div>
                </div>
              </div>

              <p className={styles.brandKicker}>Unified KSDF Workspace</p>
              <h2 className={styles.brandHeadline}>
                Your Portal.
                <br />
                Your Progress.
                <br />
                <span style={{ color: "#f58220" }}>One Access.</span>
              </h2>
              <p className={styles.brandLead}>
                Secure access for learners, branch staff, trainers, and Head
                Office teams across Odisha.
              </p>
            </div>

            <div className={styles.brandFeatureList}>
              <div className={styles.brandFeatureItem}>
                <span
                  className="material-symbols-outlined"
                  style={{ fontSize: 18, color: "#f58220" }}
                  aria-hidden="true"
                >
                  school
                </span>
                <span>Track classes, attendance &amp; published results</span>
              </div>
              <div className={styles.brandFeatureItem}>
                <span
                  className="material-symbols-outlined"
                  style={{ fontSize: 18, color: "#cbffb8" }}
                  aria-hidden="true"
                >
                  verified
                </span>
                <span>Download QR-verified KSDF certificates</span>
              </div>
              <div className={styles.brandFeatureItem}>
                <span
                  className="material-symbols-outlined"
                  style={{ fontSize: 18, color: "#dbe1ff" }}
                  aria-hidden="true"
                >
                  admin_panel_settings
                </span>
                <span>Role-scoped Branch &amp; Head Office operations</span>
              </div>
            </div>

            <svg
              className={styles.brandAccentSvg}
              viewBox="0 0 480 44"
              fill="none"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <path
                d="M0 32 L210 32 L250 10 L480 10"
                stroke="#F58220"
                strokeWidth="2.5"
              />
              <path
                d="M204 38 L246 16 L380 16"
                stroke="#138808"
                strokeWidth="1.8"
                strokeOpacity="0.85"
              />
            </svg>
          </aside>

          {/* Right Sign-in / Authenticated Panel */}
          <section className={styles.formPanel} aria-labelledby="login-heading">
            <p className={styles.eyebrow}>KSDF Portal</p>
            <h1 id="login-heading" className={styles.title}>
              {account ? "Welcome back" : "Sign in to your account"}
            </h1>
            <p className={styles.subtitle}>
              {account
                ? "Your session is active. Choose a workspace below."
                : "Enter your registered email and password to continue."}
            </p>

            {account ? (
              <div className={styles.accountBox}>
                <span className={styles.successBadge}>
                  <span
                    className="material-symbols-outlined"
                    style={{ fontSize: 14 }}
                    aria-hidden="true"
                  >
                    check_circle
                  </span>
                  Authenticated
                </span>

                <div className={styles.accountDetails}>
                  <div className={styles.accountRow}>
                    <span className={styles.accountKey}>Account</span>
                    <span className={styles.accountValue}>{displayName}</span>
                  </div>
                  {account.email && (
                    <div className={styles.accountRow}>
                      <span className={styles.accountKey}>Email</span>
                      <span className={styles.accountValue}>{account.email}</span>
                    </div>
                  )}
                  {displayRoles && (
                    <div className={styles.accountRow}>
                      <span className={styles.accountKey}>Role</span>
                      <span className={styles.accountValue}>{displayRoles}</span>
                    </div>
                  )}
                </div>

                <div className={styles.portalLinksGrid}>
                  {Array.isArray(account.roles) && account.roles.includes("student") && (
                    <Link href="/student" className={styles.portalJumpBtn}>
                      <span>Open Student Portal</span>
                      <span
                        className="material-symbols-outlined"
                        style={{ fontSize: 18 }}
                        aria-hidden="true"
                      >
                        arrow_forward
                      </span>
                    </Link>
                  )}
                  {Array.isArray(account.roles) &&
                    account.roles.some((r) =>
                      ["branch_admin", "branch_manager", "counselor", "coordinator", "teacher", "instructor", "hq_admin", "admin"].includes(r)
                    ) && (
                    <Link
                      href="/branch"
                      className={`${styles.portalJumpBtn} ${styles.portalJumpBtnSecondary}`}
                    >
                      <span>Open Branch Portal</span>
                      <span
                        className="material-symbols-outlined"
                        style={{ fontSize: 18 }}
                        aria-hidden="true"
                      >
                        arrow_forward
                      </span>
                    </Link>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleSignOut}
                  className={styles.signOutBtn}
                >
                  Sign out
                </button>
              </div>
            ) : (
              <>
                <form className={styles.form} onSubmit={handleSubmit} noValidate>
                  {error && (
                    <div className={styles.errorBox} role="alert">
                      <span
                        className="material-symbols-outlined"
                        style={{ fontSize: 18, flexShrink: 0 }}
                        aria-hidden="true"
                      >
                        error
                      </span>
                      <span>{error}</span>
                    </div>
                  )}

                  <div className={styles.field}>
                    <label htmlFor="email" className={styles.label}>
                      Email address
                    </label>
                    <div className={styles.inputWrap}>
                      <span
                        className={`material-symbols-outlined ${styles.inputIcon}`}
                        aria-hidden="true"
                      >
                        mail
                      </span>
                      <input
                        id="email"
                        name="email"
                        type="email"
                        autoComplete="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        disabled={loading}
                        placeholder="you@ksdf.org"
                        className={styles.input}
                      />
                    </div>
                  </div>

                  <div className={styles.field}>
                    <label htmlFor="password" className={styles.label}>
                      Password
                    </label>
                    <div className={styles.inputWrap}>
                      <span
                        className={`material-symbols-outlined ${styles.inputIcon}`}
                        aria-hidden="true"
                      >
                        lock
                      </span>
                      <input
                        id="password"
                        name="password"
                        type={showPassword ? "text" : "password"}
                        autoComplete="current-password"
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        disabled={loading}
                        placeholder="Enter your password"
                        className={`${styles.input} ${styles.inputWithToggle}`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? "Hide password" : "Show password"}
                        aria-pressed={showPassword}
                        className={styles.togglePwBtn}
                      >
                        <span
                          className="material-symbols-outlined"
                          style={{ fontSize: 20 }}
                          aria-hidden="true"
                        >
                          {showPassword ? "visibility_off" : "visibility"}
                        </span>
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={loading || !email || !password}
                    className={styles.submitBtn}
                  >
                    <span>{loading ? "Signing in..." : "Sign in"}</span>
                    {!loading ? (
                      <span
                        className="material-symbols-outlined"
                        style={{ fontSize: 18 }}
                        aria-hidden="true"
                      >
                        arrow_forward
                      </span>
                    ) : null}
                  </button>
                </form>

                <p className={styles.helpNote}>
                  <Link href="/forgot-password" className={styles.helpLink}>
                    Forgot password?
                  </Link>
                  <Link href="/inquire" className={styles.helpLink}>
                    Admission Enquiry →
                  </Link>
                </p>
              </>
            )}
          </section>
        </div>
      </main>

      <Footer />
    </div>
  );
}
