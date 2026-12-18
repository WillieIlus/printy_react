/**
 * Demo seed. Creates one verified manager, one verified and live printer, a second printer
 * still pending verification, an ops user, and a customer owned by the first manager.
 *
 * Everything here is fictional. No real phone numbers, no real prices charged, and the
 * customer is a demo account whose credentials are printed on completion.
 */
import { DEFAULT_FEE_POLICY, KES } from '@printy/domain';
import { loadConfig } from './env.js';
import { migrate, openDb, insert, run, get, tx } from './db/index.js';
import { hashPassword } from './auth/password.js';
import { newId } from './lib/ids.js';
import { nowIso } from './lib/time.js';

const DEMO_PASSWORD = 'PrintyDemo2024!';

interface SeedUser {
  id: string;
  email: string;
  fullName: string;
  role: 'customer' | 'manager' | 'printer' | 'ops';
}

function ensureUser(db: ReturnType<typeof openDb>, user: SeedUser): string {
  const existing = get<{ id: string }>(db, 'SELECT id FROM users WHERE email_normalized = ?', [user.email.toLowerCase()]);
  if (existing) return existing.id;
  insert(db, 'users', {
    id: user.id,
    email: user.email,
    email_normalized: user.email.toLowerCase(),
    password_hash: hashPassword(DEMO_PASSWORD),
    full_name: user.fullName,
    phone: null,
    role: user.role,
    status: 'active',
    email_verified_at: nowIso(),
    created_at: nowIso(),
    updated_at: nowIso(),
  });
  return user.id;
}

function seedRateCard(db: ReturnType<typeof openDb>, printerId: string, multiplier: number): void {
  const existing = get<{ id: string }>(db, "SELECT id FROM rate_cards WHERE printer_id = ? AND status = 'published'", [printerId]);
  if (existing) return;
  const cardId = newId('rc');
  insert(db, 'rate_cards', {
    id: cardId,
    printer_id: printerId,
    version: 1,
    status: 'published',
    created_at: nowIso(),
    published_at: nowIso(),
  });
  const entries = [
    ['business-cards', 'gloss', 350, 1, 6, 1500, 500, 3],
    ['business-cards', 'gloss', 350, 2, 9, 2000, 500, 3],
    ['flyers-a5', 'gloss', 130, 2, 12, 2500, 800, 4],
    ['flyers-a4', 'bond', 100, 1, 14, 2500, 800, 4],
    ['posters-a3', 'gloss', 170, 1, 60, 3000, 1200, 5],
    ['brochures-a4', 'silk', 150, 2, 55, 5000, 1500, 6],
  ] as const;
  for (const [productCode, paperCode, gsm, sides, unit, minimum, setup, leadDays] of entries) {
    insert(db, 'rate_card_entries', {
      id: newId('rce'),
      rate_card_id: cardId,
      product_code: productCode,
      paper_code: paperCode,
      gsm,
      sides,
      unit_cost_cents: Math.round(unit * KES * multiplier),
      minimum_cents: Math.round(minimum * KES * multiplier),
      setup_cents: Math.round(setup * KES * multiplier),
      lead_days: leadDays,
    });
  }
  const finishing = [
    ['lamination-matt', 'Matt lamination', 'per_unit', 3 * KES, 0],
    ['lamination-gloss', 'Gloss lamination', 'per_unit', 2 * KES, 0],
    ['crease-fold', 'Crease and fold', 'per_unit', 2 * KES, 500 * KES],
    ['cutting', 'Cutting', 'flat', 400 * KES, 0],
  ] as const;
  for (const [code, label, basis, price, minimum] of finishing) {
    insert(db, 'finishing_rates', {
      id: newId('fin'),
      rate_card_id: cardId,
      code,
      label,
      basis,
      unit_price_cents: Math.round(price * multiplier),
      minimum_cents: Math.round(minimum * multiplier),
    });
  }
  for (const speed of [
    { code: 'standard', multiplier: 1000 },
    { code: 'faster', multiplier: 1750 },
    { code: 'fastest', multiplier: 2625 },
  ]) {
    insert(db, 'speed_offers', { rate_card_id: cardId, code: speed.code, multiplier_per_mille: speed.multiplier });
  }
}

export function seed(db: ReturnType<typeof openDb>): void {
  tx(db, () => {
    const opsId = ensureUser(db, { id: newId('usr'), email: 'ops@printy.test', fullName: 'Amina Ops', role: 'ops' });
    const managerId = ensureUser(db, {
      id: newId('usr'),
      email: 'manager@printy.test',
      fullName: 'Mercy Wanjiru',
      role: 'manager',
    });
    const manager2Id = ensureUser(db, {
      id: newId('usr'),
      email: 'manager2@printy.test',
      fullName: 'Peter Otieno',
      role: 'manager',
    });
    const printerId = ensureUser(db, {
      id: newId('usr'),
      email: 'printer@printy.test',
      fullName: 'Riverside Press',
      role: 'printer',
    });
    const printer2Id = ensureUser(db, {
      id: newId('usr'),
      email: 'printer2@printy.test',
      fullName: 'Ngong Digital',
      role: 'printer',
    });

    if (!get(db, 'SELECT user_id FROM manager_profiles WHERE user_id = ?', [managerId])) {
      insert(db, 'manager_profiles', {
        user_id: managerId,
        business_name: 'Wanjiru Print Studio',
        bio: 'Print brokering for Nairobi SMEs.',
        verification_status: 'verified',
        verified_by: opsId,
        verified_at: nowIso(),
        created_at: nowIso(),
        updated_at: nowIso(),
      });
    }
    if (!get(db, 'SELECT user_id FROM manager_profiles WHERE user_id = ?', [manager2Id])) {
      insert(db, 'manager_profiles', {
        user_id: manager2Id,
        business_name: 'Otieno Print Partners',
        bio: 'Campaign print for agencies.',
        verification_status: 'verified',
        verified_by: opsId,
        verified_at: nowIso(),
        created_at: nowIso(),
        updated_at: nowIso(),
      });
    }
    const printerProfile = (userId: string, shopName: string, status: 'verified' | 'pending') => {
      if (get(db, 'SELECT user_id FROM printer_profiles WHERE user_id = ?', [userId])) {
        run(db, 'UPDATE printer_profiles SET verification_status = ?, live_status = ? WHERE user_id = ?', [
          status,
          status === 'verified' ? 'live' : 'draft',
          userId,
        ]);
        return;
      }
      insert(db, 'printer_profiles', {
        user_id: userId,
        shop_name: shopName,
        contact_phone: '',
        max_sheet_width_mm: 700,
        max_sheet_height_mm: 1000,
        min_gsm: 80,
        max_gsm: 400,
        finishing_codes: JSON.stringify(['lamination-matt', 'lamination-gloss', 'crease-fold', 'cutting']),
        live_status: status === 'verified' ? 'live' : 'draft',
        verification_status: status,
        verified_by: status === 'verified' ? opsId : null,
        verified_at: status === 'verified' ? nowIso() : null,
        created_at: nowIso(),
        updated_at: nowIso(),
      });
    };
    printerProfile(printerId, 'Riverside Press', 'verified');
    printerProfile(printer2Id, 'Ngong Digital', 'pending');
    seedRateCard(db, printerId, 1);
    seedRateCard(db, printer2Id, 1.15);

    if (!get(db, "SELECT id FROM fee_policies WHERE version = ?", [DEFAULT_FEE_POLICY.version])) {
      insert(db, 'fee_policies', {
        id: newId('fpy'),
        version: DEFAULT_FEE_POLICY.version,
        tiers_json: JSON.stringify(DEFAULT_FEE_POLICY.tiers),
        min_markup_multiple: DEFAULT_FEE_POLICY.minMarkupMultiple,
        created_by: opsId,
        created_at: nowIso(),
      });
    }

    const customer = get<{ id: string }>(db, 'SELECT id FROM users WHERE email_normalized = ?', ['customer@printy.test']);
    let customerId = customer?.id;
    if (!customerId) {
      customerId = ensureUser(db, {
        id: newId('usr'),
        email: 'customer@printy.test',
        fullName: 'Grace Muthoni',
        role: 'customer',
      });
      run(db, 'UPDATE users SET origin_manager_id = ? WHERE id = ?', [managerId, customerId]);
    }

    // One open request so the manager dashboard has something to price.
    const openRequest = get<{ id: string }>(db, "SELECT id FROM requests WHERE customer_id = ? AND status = 'assigned'", [customerId]);
    if (!openRequest) {
      const count = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM requests');
      insert(db, 'requests', {
        id: newId('req'),
        reference: `REQ-${new Date().getFullYear()}-${String((count?.n ?? 0) + 1).padStart(4, '0')}`,
        customer_id: customerId,
        manager_id: managerId,
        created_by_user_id: customerId,
        status: 'assigned',
        product_code: 'flyers-a5',
        spec_json: JSON.stringify({
          productCode: 'flyers-a5',
          paperCode: 'gloss',
          gsm: 130,
          sides: 2,
          quantity: 500,
          finishing: ['cutting'],
          speed: 'standard',
        }),
        quantity: 500,
        delivery_location: 'Kilimani, Nairobi',
        notes: 'Menu flyers for a weekend opening. Artwork is ready to upload.',
        created_at: nowIso(),
        updated_at: nowIso(),
      });
    }
  });
}

const isMain = process.argv[1]?.endsWith('seed.ts') ?? false;
if (isMain) {
  const config = loadConfig({ env: 'development', isProduction: false });
  const db = openDb({ dbPath: config.dbPath });
  migrate(db);
  seed(db);
  // eslint-disable-next-line no-console
  console.log(
    [
      'Seeded demo data.',
      `  ops      ops@printy.test / ${DEMO_PASSWORD}`,
      `  manager  manager@printy.test / ${DEMO_PASSWORD}`,
      `  printer  printer@printy.test / ${DEMO_PASSWORD}`,
      `  customer customer@printy.test / ${DEMO_PASSWORD}`,
    ].join('\n'),
  );
  db.close();
}
