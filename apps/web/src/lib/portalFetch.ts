"use client";

export async function fetchWithPortalRefresh(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const response = await fetch(input, init);
  if (response.status !== 401) return response;

  const refreshResponse = await fetch("/api/v1/auth/refresh", {
    method: "POST",
    credentials: "include",
  });
  if (!refreshResponse.ok) {
    if (typeof window !== "undefined") {
      window.location.replace("/login?next=/branch");
    }
    return response;
  }

  return fetch(input, init);
}
