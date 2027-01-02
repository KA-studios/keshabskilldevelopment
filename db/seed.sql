-- seed.sql: Isolated synthetic demo data across all 4 portals (Public, Student, Branch, HQ)

-- 1. Branches
INSERT INTO branches (id, code, name, active, admission_enabled, timezone)
VALUES
  ('11111111-1111-4111-8111-111111111101', 'JJP-01', 'Jajpur — Binjharpur Center', true, true, 'Asia/Kolkata'),
  ('11111111-1111-4111-8111-111111111102', 'CTC-01', 'Cuttack — City Training Hub', true, true, 'Asia/Kolkata'),
  ('11111111-1111-4111-8111-111111111103', 'BBS-01', 'Bhubaneswar — Partner Center', true, false, 'Asia/Kolkata')
ON CONFLICT (code) DO NOTHING;

-- 2. Categories & Courses
INSERT INTO categories (id, label)
VALUES
  ('22222222-2222-4222-8222-222222222201', 'Digital'),
  ('22222222-2222-4222-8222-222222222202', 'Electronics'),
  ('22222222-2222-4222-8222-222222222203', 'Business')
ON CONFLICT (id) DO NOTHING;

INSERT INTO courses (id, slug, title, published)
VALUES
  ('33333333-3333-4333-8333-333333333301', 'spreadsheet-essentials', 'Spreadsheet Essentials', true),
  ('33333333-3333-4333-8333-333333333302', 'basic-electrical-wiring', 'Basic Electrical & Wiring', true),
  ('33333333-3333-4333-8333-333333333303', 'retail-customer-operations', 'Retail & Customer Operations', true)
ON CONFLICT (slug) DO NOTHING;

-- 3. Demo Accounts (run `npm run db:seed:demo-logins` for local passwords)
INSERT INTO accounts (id, email, password_hash, status)
VALUES
  ('44444444-4444-4444-8444-444444444401', 'student@ksdf.demo', 'demo-hash-not-for-login', 'active'),
  ('44444444-4444-4444-8444-444444444402', 'branch@ksdf.demo', 'demo-hash-not-for-login', 'active'),
  ('44444444-4444-4444-8444-444444444403', 'hq@ksdf.demo', 'demo-hash-not-for-login', 'active')
ON CONFLICT (email) DO NOTHING;

-- 4. Memberships
INSERT INTO memberships (id, account_id, role, branch_id, active)
VALUES
  ('55555555-5555-4555-8555-555555555501', '44444444-4444-4444-8444-444444444402', 'branch_admin', '11111111-1111-4111-8111-111111111101', true),
  ('55555555-5555-4555-8555-555555555502', '44444444-4444-4444-8444-444444444403', 'hq_admin', NULL, true)
ON CONFLICT (id) DO NOTHING;

-- 5. Batches, Registrations, Enrollments & Certificate
INSERT INTO batches (id, branch_id, course_id, capacity, active)
VALUES
  ('66666666-6666-4666-8666-666666666601', '11111111-1111-4111-8111-111111111101', '33333333-3333-4333-8333-333333333301', 25, true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO registrations (id, account_id, course_id, branch_id, status)
VALUES
  ('77777777-7777-4777-8777-777777777701', '44444444-4444-4444-8444-444444444401', '33333333-3333-4333-8333-333333333301', '11111111-1111-4111-8111-111111111101', 'admitted'),
  ('77777777-7777-4777-8777-777777777702', '44444444-4444-4444-8444-444444444401', '33333333-3333-4333-8333-333333333302', '11111111-1111-4111-8111-111111111101', 'pending')
ON CONFLICT (id) DO NOTHING;

INSERT INTO enrollments (id, registration_id, branch_id, course_id)
VALUES
  ('88888888-8888-4888-8888-888888888801', '77777777-7777-4777-8777-777777777701', '11111111-1111-4111-8111-111111111101', '33333333-3333-4333-8333-333333333301')
ON CONFLICT (registration_id) DO NOTHING;

INSERT INTO certificates (id, enrollment, award_type, verification_code, status)
VALUES
  ('99999999-9999-4999-8999-999999999901', '88888888-8888-4888-8888-888888888801', 'COMPLETION', 'KSDF-2026-DEMO1', 'valid')
ON CONFLICT (verification_code) DO NOTHING;
