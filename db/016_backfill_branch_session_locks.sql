UPDATE auth_sessions s
SET branch_id = (
  SELECT m.branch_id
  FROM memberships m
  WHERE m.account_id = s.account_id
    AND m.active = true
    AND m.branch_id IS NOT NULL
    AND m.role IN (
      'branch_admin',
      'branch_manager',
      'counselor',
      'coordinator',
      'teacher',
      'instructor'
    )
    AND (m.valid_from IS NULL OR m.valid_from <= now())
    AND (m.valid_until IS NULL OR m.valid_until >= now())
  ORDER BY m.branch_id, m.role
  LIMIT 1
)
WHERE s.branch_id IS NULL
  AND s.revoked_at IS NULL
  AND s.expires_at > now();
