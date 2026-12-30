// ROYAL BEAUTY — Demo data seeder. Opt-in only: `npm run seed` (development/test databases). Never runs in production.
import { resetSchema, initSchema, run, get, all, tx, writeSetting, DEFAULT_SETTINGS, openRegisterSession } from './db.js';
import { CONFIG } from './config.js';
import { hashPassword } from './auth.js';
import {
  nowLocal, todayLocal, addDays, addMin, weekdayIdx, minutesOf, minutesToHm, round2, parseDT, fmtDT
} from './util.js';
import { nextInvoiceNo, nextPaymentNo, nextCustomerCode } from './logic/numbers.js';
import {
  periodRange, shiftOn, computeLateMinutes, revenueFor, createRun, approveRun, payRun
} from './logic/payroll.js';
import {
  createSupplier, createOrder, sendOrder, receiveOrder, createDirectInvoice, invoiceDetail, recordSupplierPayment, createInvoiceReturn
} from './logic/procurement.js';
import { allocateServiceResources } from './logic/resources.js';

let _seed = 987654321;
const rnd = () => { _seed = (_seed * 1664525 + 1013904223) >>> 0; return _seed / 4294967296; };
const chance = (p) => rnd() < p;
const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
const ri = (a, b) => a + Math.floor(rnd() * (b - a + 1));
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
const pad4 = (n) => String(n).padStart(4, '0');

export function seedAll() {
  if (CONFIG.production) throw new Error('Demo seeding is disabled in production.');
  const today = todayLocal();
  const now = nowLocal();
  const settings = { ...DEFAULT_SETTINGS };
  for (const [k, v] of Object.entries(settings)) writeSetting(k, v);

  tx(() => {
    // ---------- Employees ----------
    const EMP_DEFS = [
      { key: 'mona', code: 'EMP-001', full_name: 'موظفة تجريبية 01', title: 'كبيرة أخصائيات الشعر', phone: '00000000001', color: '#C6A15B', ct: 'percent', cv: 20, salary: 8000, shift: ['10:00', '18:00'], user: 'mona' },
      { key: 'nour', code: 'EMP-002', full_name: 'موظفة تجريبية 02', title: 'أخصائية بشرة وليزر', phone: '00000000002', color: '#8C6A8E', ct: 'percent', cv: 25, salary: 7500, shift: ['11:00', '19:00'], user: 'nour' },
      { key: 'rana', code: 'EMP-003', full_name: 'موظفة تجريبية 03', title: 'أخصائية شعر', phone: '00000000003', color: '#7C8E6A', ct: 'percent', cv: 18, salary: 6500, shift: ['14:00', '22:00'], user: 'rana' },
      { key: 'salma', code: 'EMP-004', full_name: 'موظفة تجريبية 04', title: 'أخصائية أظافر', phone: '00000000004', color: '#B0765A', ct: 'percent', cv: 15, salary: 6000, shift: ['12:00', '20:00'], user: 'salma' },
      { key: 'yasmin', code: 'EMP-005', full_name: 'موظفة تجريبية 05', title: 'أخصائية مكياج ورمـوش', phone: '00000000005', color: '#A85C6A', ct: 'percent', cv: 25, salary: 6500, shift: ['12:00', '20:00'], user: 'yasmin' },
      { key: 'dina', code: 'EMP-006', full_name: 'موظفة تجريبية 06', title: 'أخصائية إزالة شعر وسبا', phone: '00000000006', color: '#6F8A9E', ct: 'percent', cv: 20, salary: 6000, shift: ['10:00', '18:00'], user: 'dina' }
    ];
    const emp = {};
    for (const d of EMP_DEFS) {
      const r = run(
        `INSERT INTO employees(code, full_name, title, phone, color, commission_type, commission_value, base_salary, is_active, hired_at, created_at)
         VALUES(?,?,?,?,?,?,?,?,1,?,?)`,
        d.code, d.full_name, d.title, d.phone, d.color, d.ct, d.cv, d.salary, addDays(today, -420), now
      );
      emp[d.key] = { id: r.id, ...d };
      for (let wd = 0; wd <= 4; wd++) {
        run('INSERT INTO employee_shifts(employee_id, weekday, start_time, end_time) VALUES(?,?,?,?)', r.id, wd, d.shift[0], d.shift[1]);
      }
    }

    // ---------- Users ----------
    const pass = hashPassword('royal123');
    const mkUser = (username, full_name, role, employeeKey = null) =>
      run('INSERT INTO users(username, full_name, role, password_hash, employee_id, is_active, created_at) VALUES(?,?,?,?,?,1,?)',
        username, full_name, role, pass, employeeKey ? emp[employeeKey].id : null, now).id;
    const ownerId = mkUser('owner', 'مدير تجريبي', 'owner');
    const managerId = mkUser('manager', 'مديرة تجريبية', 'manager');
    const receptionId = mkUser('reception', 'استقبال تجريبي', 'receptionist');
    const accountantId = mkUser('accountant', 'محاسبة تجريبية', 'accountant');
    const inventoryUserId = mkUser('inventory', 'مخزون تجريبي', 'inventory');
    for (const d of EMP_DEFS) mkUser(d.user, d.full_name, 'specialist', d.key);

    // ---------- Categories ----------
    const catNames = ['الشعر', 'البشرة', 'الأظافر', 'المكياج والرموش', 'إزالة الشعر', 'الجسم والاسترخاء'];
    const cats = {};
    catNames.forEach((name, i) => { cats[name] = run('INSERT INTO service_categories(name, sort) VALUES(?,?)', name, i).id; });

    // ---------- Products ----------
    const PROD_DEFS = [
      // key, sku, name, kind, category, unit, cost, sale, stock, reorder, expiryDays, barcode
      ['shampoo', 'RT-1001', 'شامبو كيراتين منزلي', 'retail', 'عناية بالشعر', 'زجاجة', 160, 250, 60, 5, null, '6221001001'],
      ['serum', 'RT-1002', 'سيروم تغذية الشعر', 'retail', 'عناية بالشعر', 'زجاجة', 280, 450, 48, 4, null, '6221001002'],
      ['hairMask', 'RT-1003', 'ماسك شعر كيراتين', 'retail', 'عناية بالشعر', 'برطمان', 180, 300, 3, 6, 120, '6221001003'],
      ['dayCream', 'RT-1004', 'كريم نهاري مرطب', 'retail', 'عناية بالبشرة', 'أنبوبة', 230, 380, 46, 4, 200, '6221001004'],
      ['sunscreen', 'RT-1005', 'واقي شمس SPF 50', 'retail', 'عناية بالبشرة', 'أنبوبة', 260, 420, 2, 5, 90, '6221001005'],
      ['arganOil', 'RT-1006', 'زيت أركان مغربي', 'retail', 'عناية بالشعر', 'زجاجة', 130, 220, 54, 5, null, '6221001006'],
      ['nailPolish', 'RT-1007', 'طلاء أظافر لمسة ملكية', 'retail', 'عناية بالأظافر', 'قطعة', 70, 120, 62, 8, null, '6221001007'],
      ['lipGloss', 'RT-1008', 'ملمع شفايف شامبانيا', 'retail', 'مكياج', 'قطعة', 100, 180, 3, 6, 150, '6221001008'],
      ['bodyPerfume', 'RT-1009', 'عطر جسم مسك أبيض', 'retail', 'عطور', 'زجاجة', 200, 350, 38, 3, null, '6221001009'],
      ['hairBrush', 'RT-1010', 'فرشاة سيشوار ذهبية', 'retail', 'أدوات', 'قطعة', 170, 280, 12, 3, null, '6221001010'],
      ['scalpScrub', 'RT-1011', 'مقشر فروة بالملح', 'retail', 'عناية بالشعر', 'برطمان', 150, 260, 2, 5, 110, '6221001011'],
      ['hairColor', 'CS-2001', 'صبغة شعر (أنبوبة)', 'consumable', 'مستلزمات تشغيل', 'أنبوبة', 65, 0, 170, 30, null, ''],
      ['developer', 'CS-2002', 'أكسجين (لتر)', 'consumable', 'مستلزمات تشغيل', 'لتر', 25, 0, 150, 25, null, ''],
      ['hairCream', 'CS-2003', 'كريم حمام كريم (عبوة)', 'consumable', 'مستلزمات تشغيل', 'عبوة', 90, 0, 90, 15, null, ''],
      ['keratinKit', 'CS-2004', 'كيت بروتين كيراتين', 'consumable', 'مستلزمات تشغيل', 'كيت', 400, 0, 24, 4, 25, ''],
      ['wax', 'CS-2005', 'شمع إزالة الشعر (عبوة)', 'consumable', 'مستلزمات تشغيل', 'عبوة', 85, 0, 110, 15, null, ''],
      ['bodyScrub', 'CS-2006', 'مقشر جسم (عبوة)', 'consumable', 'مستلزمات تشغيل', 'عبوة', 110, 0, 70, 10, null, ''],
      ['massageOil', 'CS-2007', 'زيت مساج عطري (زجاجة)', 'consumable', 'مستلزمات تشغيل', 'زجاجة', 120, 0, 80, 10, null, ''],
      ['acrylicPowder', 'CS-2008', 'أكريليك بودرة (عبوة)', 'consumable', 'مستلزمات تشغيل', 'عبوة', 150, 0, 52, 10, null, ''],
      ['mesoAmpoule', 'CS-2009', 'أموبولات ميزوثيرابي', 'consumable', 'مستلزمات تشغيل', 'أموبول', 180, 0, 60, 10, null, ''],
      ['cleanser', 'CS-2010', 'محلول تنظيف بشرة (عبوة)', 'consumable', 'مستلزمات تشغيل', 'عبوة', 60, 0, 95, 12, 40, ''],
      ['nailRemover', 'CS-2011', 'مزيل طلاء (عبوة)', 'consumable', 'مستلزمات تشغيل', 'عبوة', 40, 0, 50, 8, null, '']
    ];
    const prod = {};
    for (const [key, sku, name, kind, category, unit, cost, sale, stock, reorder, expiryDays, barcode] of PROD_DEFS) {
      const expiry = expiryDays ? addDays(today, expiryDays) : null;
      const r = run(
        `INSERT INTO products(sku, barcode, name, kind, category, unit, cost_price, sale_price, stock_qty, reorder_level, expiry_date, is_active, created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?)`,
        sku, barcode, name, kind, category, unit, cost, sale, stock, reorder, expiry, addDays(today, -65)
      );
      prod[key] = { id: r.id, key, name, kind, price: sale, cost, stock };
      run("INSERT INTO stock_movements(product_id, type, qty, unit_cost, cost_snapshot, reference, notes, user_id, created_at) VALUES(?,?,?,?,?,?,?,?,?)",
        r.id, 'opening', stock, cost, cost, 'OPENING', 'رصيد افتتاحي', ownerId, addDays(today, -60) + 'T09:00:00');
    }

    // ---------- Services ----------
    const SVC_DEFS = [
      ['hairCut', 'الشعر', 'قص وتصفيف', 'قصة عصرية مع تصفيف نهائي', 60, 10, 350, ['mona', 'rana'], []],
      ['blowdry', 'الشعر', 'سيشوار وتصفيف', 'سيشوار احترافي بمنتجات حماية الحرارة', 45, 5, 250, ['mona', 'rana'], []],
      ['hairBath', 'الشعر', 'حمام كريم مغذي', 'حمام كريم مكثف لإعادة الحيوية واللمعان', 45, 5, 400, ['mona', 'rana'], [['hairCream', 1]]],
      ['hairColor', 'الشعر', 'صبغة شعر كاملة', 'صبغة احترافية بلون مخصص', 120, 15, 950, ['mona', 'rana'], [['hairColor', 1], ['developer', 1]]],
      ['highlights', 'الشعر', 'هايلايت وبالياج', 'هايلايت بتقنية البالياج الملكي', 180, 15, 1600, ['mona', 'rana'], [['hairColor', 1.5], ['developer', 1.5]]],
      ['keratin', 'الشعر', 'بروتين وكيراتين', 'فرد وعلاج الكيراتين لمدة تدوم أشهر', 180, 15, 2800, ['mona', 'rana'], [['keratinKit', 1]]],
      ['cleanup', 'البشرة', 'تنظيف بشرة عميق', 'تنظيف عميق مع ماسك مهدئ', 60, 10, 650, ['nour'], [['cleanser', 1]]],
      ['goldMask', 'البشرة', 'ماسك الذهب الملكي', 'ماسك ذهبي منعش ومضيء للبشرة', 45, 5, 500, ['nour'], [['cleanser', 0.5]]],
      ['dermaPen', 'البشرة', 'ليزر فراكشنال', 'جلسة ليزر فراكشنال لتجديد البشرة وتقليل المسام', 90, 15, 1300, ['nour'], []],
      ['meso', 'البشرة', 'ميزوثيرابي للوجه', 'نضارة وترطيب عميق بفيتامينات مركزة', 60, 10, 1500, ['nour'], [['mesoAmpoule', 1]]],
      ['manicure', 'الأظافر', 'مانيكير كلاسيك', 'عناية كاملة بالأظافر والجلد المحيط', 45, 5, 250, ['salma'], []],
      ['gelMani', 'الأظافر', 'مانيكير جيل', 'مانيكير جيل طويل الأمد بألوان فاخرة', 75, 10, 500, ['salma'], []],
      ['pedicure', 'الأظافر', 'باديكير سبا', 'عناية سبا متكاملة للقدمين', 60, 10, 400, ['salma'], []],
      ['acrylic', 'الأظافر', 'تركيب أكريليك', 'تركيب أظافر أكريليك بتصميم مخصص', 105, 15, 750, ['salma'], [['acrylicPowder', 1]]],
      ['gelRemoval', 'الأظافر', 'إزالة جيل', 'إزالة آمنة للجيل مع تغذية الأظافر', 30, 5, 150, ['salma'], [['nailRemover', 1]]],
      ['softMakeup', 'المكياج والرموش', 'مكياج ناعم', 'إطلالة يومية راقية', 60, 10, 750, ['yasmin'], []],
      ['eveningMakeup', 'المكياج والرموش', 'مكياج سواريه', 'إطلالة مسائية مميزة تدوم طويلًا', 90, 10, 1300, ['yasmin'], []],
      ['bridal', 'المكياج والرموش', 'مكياج عرايس', 'إطلالة العروس الملكية مع تجربة مسبقة', 120, 15, 3000, ['yasmin'], []],
      ['lashes', 'المكياج والرموش', 'تركيب رموش', 'رموش طبيعية المظهر تدوم لأسابيع', 45, 5, 450, ['yasmin'], []],
      ['waxHalf', 'إزالة الشعر', 'شمع نصف جسم', 'إزالة شعر ناعمة بالشمع الدافئ', 60, 10, 550, ['dina'], [['wax', 1]]],
      ['waxFull', 'إزالة الشعر', 'شمع كامل الجسم', 'إزالة شعر كاملة بالشمع الدافئ', 90, 15, 1000, ['dina'], [['wax', 2]]],
      ['silk', 'إزالة الشعر', 'إزالة شعر بالسلك', 'تقنية السلك التقليدية للمناطق الحساسة', 45, 5, 380, ['dina'], []],
      ['relaxMassage', 'الجسم والاسترخاء', 'مساج استرخائي', 'مساج مريح بالزيوت العطرية', 60, 10, 700, ['dina'], [['massageOil', 1]]],
      ['hotStone', 'الجسم والاسترخاء', 'مساج هوت ستون', 'مساج بالأحجار الساخنة لإزالة التوتر', 75, 10, 950, ['dina'], [['massageOil', 1]]],
      ['bodyScrub', 'الجسم والاسترخاء', 'سكراب جسم', 'تقشير جسم كامل بمقشر طبيعي', 45, 10, 550, ['dina'], [['bodyScrub', 1]]],
      ['bodyBath', 'الجسم والاسترخاء', 'غلاف البحر الميت', 'غلاف مغذي للجسم بالأملاح المعدنية', 60, 10, 650, ['dina'], [['bodyScrub', 0.5]]]
    ];
    const svc = {};
    const svcEmployees = {};
    for (const [key, cat, name, desc, dur, buf, price, emps, cons] of SVC_DEFS) {
      const r = run(
        'INSERT INTO services(category_id, name, description, duration_min, buffer_min, price, is_active, created_at) VALUES(?,?,?,?,?,?,1,?)',
        cats[cat], name, desc, dur, buf, price, now
      );
      svc[key] = { id: r.id, key, cat, name, dur, buf, price };
      svcEmployees[r.id] = [];
      for (const ek of emps) {
        run('INSERT INTO service_employees(service_id, employee_id) VALUES(?,?)', r.id, emp[ek].id);
        svcEmployees[r.id].push(emp[ek].id);
      }
      for (const [pk, qty] of cons) run('INSERT INTO service_consumables(service_id, product_id, qty) VALUES(?,?,?)', r.id, prod[pk].id, qty);
    }

    // ---------- Rooms, equipment & resource requirements ----------
    const roomGroupId = run("INSERT INTO resource_groups(name,kind,created_at) VALUES('غرف التجميل','room',?)", now).id;
    for (let i=1;i<=8;i++) run('INSERT INTO resources(group_id,code,name,created_at) VALUES(?,?,?,?)',roomGroupId,`RM-${String(i).padStart(2,'0')}`,`غرفة تجميل ${i}`,now);
    const nailGroupId = run("INSERT INTO resource_groups(name,kind,created_at) VALUES('محطات الأظافر','station',?)", now).id;
    for (let i=1;i<=4;i++) run('INSERT INTO resources(group_id,code,name,created_at) VALUES(?,?,?,?)',nailGroupId,`NAIL-${String(i).padStart(2,'0')}`,`محطة أظافر ${i}`,now);
    const laserGroupId = run("INSERT INTO resource_groups(name,kind,created_at) VALUES('أجهزة الليزر','device',?)", now).id;
    for (let i=1;i<=2;i++) run('INSERT INTO resources(group_id,code,name,created_at) VALUES(?,?,?,?)',laserGroupId,`LASER-${String(i).padStart(2,'0')}`,`جهاز ليزر ${i}`,now);
    for (const s of Object.values(svc)) {
      run('INSERT INTO service_resource_requirements(service_id,group_id,quantity) VALUES(?,?,1)',s.id,roomGroupId);
      if (s.cat === 'الأظافر') run('INSERT INTO service_resource_requirements(service_id,group_id,quantity) VALUES(?,?,1)',s.id,nailGroupId);
      if (/ليزر/i.test(s.name)) run('INSERT INTO service_resource_requirements(service_id,group_id,quantity) VALUES(?,?,1)',s.id,laserGroupId);
    }

    // ---------- Packages ----------
    const PKG_DEFS = [
      ['باقة النقاء الملكي', 'نضارة متكاملة للبشرة على مدى 3 جلسات', 2300, 90, [['cleanup', 3], ['goldMask', 2]]],
      ['باقة تألق الشعر', 'دلال شعرك مع حمامات كريم مغذية وسيشوار', 1900, 120, [['hairBath', 4], ['blowdry', 2]]],
      ['باقة العروس الملكية', 'كل ما تحتاجه العروس لإطلالة يوم الزفاف', 6200, 60, [['bridal', 1], ['keratin', 1], ['gelMani', 1], ['pedicure', 1]]],
      ['باقة اليدين والقدمين', 'عناية متكاملة بالأظافر على مدار أسابيع', 2900, 120, [['gelMani', 5], ['pedicure', 2]]],
      ['باقة الاسترخاء', 'جلسات مساج وسكراب لتجديد الطاقة', 3200, 90, [['relaxMassage', 4], ['bodyScrub', 2]]]
    ];
    const pkg = {};
    for (const [name, desc, price, validity, items] of PKG_DEFS) {
      const r = run('INSERT INTO packages(name, description, price, validity_days, is_active, created_at) VALUES(?,?,?,?,1,?)', name, desc, price, validity, now);
      const listValue = items.reduce((s, [sk, n]) => s + n * svc[sk].price, 0);
      pkg[name] = { id: r.id, name, price, validity, items: items.map(([sk, n]) => ({ service_id: svc[sk].id, sessions: n, unit_value: round2(price * (n * svc[sk].price) / listValue / n) })), expandedServices: items.flatMap(([sk, n]) => Array(n).fill(svc[sk].id)) };
      for (const [sk, n] of items) run('INSERT INTO package_items(package_id, service_id, sessions) VALUES(?,?,?)', r.id, svc[sk].id, n);
    }

    // ---------- Customers ----------
    const curMonth = today.slice(0, 7);
    const CUST_DEFS = [
      // name, phone, tags, source, prefEmp, alerts, notes, prefs, birth, consentWa, consentMk, createdOffset, email
      ['عميلة تجريبية 01', '00000000011', 'VIP,عروس', 'تجريبي', 'mona', '', '', '', null, 1, 1, -130, ''],
      ['عميلة تجريبية 02', '00000000012', 'VIP', 'تجريبي', 'nour', '', '', '', null, 1, 1, -110, ''],
      ['عميلة تجريبية 03', '00000000013', 'عروس', 'تجريبي', 'rana', '', '', '', null, 1, 1, -95, ''],
      ['عميلة تجريبية 04', '00000000014', '', 'تجريبي', 'yasmin', '', '', '', null, 1, 1, -80, ''],
      ['عميلة تجريبية 05', '00000000015', '', 'تجريبي', 'salma', '', '', '', null, 1, 0, -70, ''],
      ['عميلة تجريبية 06', '00000000016', '', 'تجريبي', 'dina', '', '', '', null, 1, 1, -66, ''],
      ['عميلة تجريبية 07', '00000000017', 'VIP', 'تجريبي', 'mona', '', '', '', null, 1, 1, -100, ''],
      ['عميلة تجريبية 08', '00000000018', '', 'تجريبي', 'nour', '', '', '', null, 1, 0, -85, ''],
      ['عميلة تجريبية 09', '00000000019', '', 'تجريبي', 'dina', '', '', '', null, 1, 1, -60, ''],
      ['عميلة تجريبية 10', '00000000020', '', 'تجريبي', 'salma', '', '', '', null, 1, 1, -52, ''],
      ['عميلة تجريبية 11', '00000000021', '', 'تجريبي', 'mona', '', '', '', null, 1, 1, -125, ''],
      ['عميلة تجريبية 12', '00000000022', '', 'تجريبي', 'nour', '', '', '', null, 1, 0, -130, ''],
      ['عميلة تجريبية 13', '00000000023', 'جديدة', 'تجريبي', null, '', '', '', null, 1, 1, -2, ''],
      ['عميلة تجريبية 14', '00000000024', 'جديدة', 'تجريبي', null, '', '', '', null, 1, 1, -1, '']
    ];
    const cust = [];
    CUST_DEFS.forEach((d, idx) => {
      const [name, phone, tags, source, prefEmp, alerts, notes, prefs, birth, cw, cm, createdOffset, email] = d;
      const r = run(
        `INSERT INTO customers(code, full_name, phone, email, birth_date, source, tags, preferred_employee_id, preferred_contact, preferences, notes, medical_alerts,
           consent_whatsapp, consent_marketing, is_archived, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)`,
        nextCustomerCode(), name, phone, email, birth, source, tags, prefEmp ? emp[prefEmp].id : null, 'واتساب', prefs, notes, alerts, cw, cm,
        addDays(today, createdOffset) + 'T11:00:00', now
      );
      cust[idx] = { id: r.id, name, phone, idx, prefEmp: prefEmp ? emp[prefEmp].id : null, createdOffset };
    });

    // ---------- Seeding helpers ----------
    const busyEmp = {}; // empId -> [{start, blockEnd}]
    const busyCust = {};
    const isFree = (empId, custId, start, blockEnd) => {
      const be = busyEmp[empId] || [];
      if (be.some((b) => start < b.blockEnd && b.start < blockEnd)) return false;
      const bc = busyCust[custId] || [];
      if (bc.some((b) => start < b.blockEnd && b.start < blockEnd)) return false;
      return true;
    };
    const reserve = (empId, custId, start, blockEnd, status) => {
      if (status === 'cancelled' || status === 'no_show') return;
      (busyEmp[empId] ||= []).push({ start, blockEnd });
      (busyCust[custId] ||= []).push({ start, blockEnd });
    };
    const shifts = {};
    for (const d of EMP_DEFS) shifts[emp[d.key].id] = { 0: d.shift, 1: d.shift, 2: d.shift, 3: d.shift, 4: d.shift };

    function tryScheduleOne(date, custId, svcObj, opts = {}) {
      const wd = weekdayIdx(date);
      let emps = opts.employeeId ? [opts.employeeId] : shuffle(svcEmployees[svcObj.id].filter((e) => shifts[e]?.[wd]));
      for (const empId of emps) {
        const sh = shifts[empId]?.[wd];
        if (!sh) continue;
        let earliest = minutesOf(sh[0]);
        let latest = minutesOf(sh[1]) - svcObj.dur - svcObj.buf;
        if (opts.earliestMin != null) earliest = Math.max(earliest, opts.earliestMin);
        if (opts.latestMin != null) latest = Math.min(latest, opts.latestMin);
        const starts = [];
        for (let m = earliest; m <= latest; m += 15) starts.push(m);
        const order = opts.earliest ? starts : shuffle(starts);
        for (const m of order) {
          const start = `${date}T${minutesToHm(m)}:00`;
          const end = addMin(start, svcObj.dur);
          const blockEnd = addMin(start, svcObj.dur + svcObj.buf);
          if (!isFree(empId, custId, start, blockEnd)) continue;
          return { svc: svcObj, empId, start, end, blockEnd };
        }
      }
      return null;
    }

    const rec = (custObj, empId) => ({ id: empId, full_name: EMP_DEFS.find((d) => emp[d.key].id === empId).full_name, commission_type: EMP_DEFS.find((d) => emp[d.key].id === empId).ct, commission_value: EMP_DEFS.find((d) => emp[d.key].id === empId).cv });
    const commission = (empObj, basis, qty = 1) => empObj.commission_type === 'percent' ? round2(basis * empObj.commission_value / 100) : empObj.commission_type === 'fixed' ? round2(empObj.commission_value * qty) : 0;

    const insertMovement = (productId, type, qty, reference, notes, userId, createdAt, unitCost = null, costSnapshot = null) => {
      run('INSERT INTO stock_movements(product_id, type, qty, unit_cost, cost_snapshot, reference, notes, user_id, created_at) VALUES(?,?,?,?,?,?,?,?,?)',
        productId, type, qty, unitCost, costSnapshot, reference, notes, userId, createdAt);
      run('UPDATE products SET stock_qty = ROUND(stock_qty + ?, 3) WHERE id = ?', qty, productId);
    };
    const productById = {};
    for (const p of Object.values(prod)) productById[p.id] = p;

    const findRedeemable = (custId, serviceId, atDate) => get(
      `SELECT cpi.id, cpi.unit_value, cpi.customer_package_id FROM customer_package_items cpi
       JOIN customer_packages cp ON cp.id = cpi.customer_package_id
       WHERE cp.customer_id = ? AND cpi.service_id = ? AND cp.status = 'active' AND cp.expires_at >= ? AND substr(cp.purchased_at,1,10) <= ?
         AND cpi.used_sessions < cpi.total_sessions ORDER BY cp.expires_at, cpi.id LIMIT 1`,
      custId, serviceId, atDate.slice(0, 10), atDate.slice(0, 10)
    );
    const useRedemption = (cpiId, cpId) => {
      run('UPDATE customer_package_items SET used_sessions = used_sessions + 1 WHERE id = ?', cpiId);
      run("UPDATE customer_packages SET status = 'exhausted' WHERE id = ? AND NOT EXISTS (SELECT 1 FROM customer_package_items WHERE customer_package_id = ? AND used_sessions < total_sessions)", cpId, cpId);
    };

    function createInvoice(opts) {
      // opts: {customerId, appointmentId, chain:[{svc, empId}], createdAt, sessionId, addProductChance}
      const { customerId, appointmentId = null, chain, createdAt, sessionId } = opts;
      let subtotal = 0, discountTotal = 0;
      const lines = [];
      for (const it of chain) {
        const s = it.svc; const empId = it.empId;
        const empObj = rec(cust[0], empId);
        const redeem = findRedeemable(customerId, s.id, createdAt);
        let unitPrice = s.price, discount = 0, net = s.price, redemptionItemId = null, allocated = 0, basis = 0;
        if (redeem) {
          unitPrice = 0; discount = 0; net = 0; redemptionItemId = redeem.id; allocated = round2(redeem.unit_value); basis = allocated;
        } else {
          if (chance(0.16)) { discount = round2(s.price * 0.05); net = round2(s.price - discount); }
          basis = net;
        }
        const commAmt = commission(empObj, basis, 1);
        lines.push({
          item_type: 'service', ref_id: s.id, name: s.name, qty: 1, unit_price: unitPrice, discount_amount: discount,
          gross_total: unitPrice, line_total: round2(unitPrice - discount), net_total: net, employee_id: empId, commission_type: empObj.commission_type,
          commission_value: empObj.commission_value, commission_amount: commAmt, cost_snapshot: 0, redemption_item_id: redemptionItemId,
          allocated_value: allocated, appointment_item_id: null, redeemRow: redeem, svc: s, empObj
        });
        subtotal += unitPrice; discountTotal += discount;
      }
      // Optional retail product
      if (opts.addProductChance && chance(0.3)) {
        const sellable = ['shampoo', 'serum', 'dayCream', 'arganOil', 'nailPolish', 'bodyPerfume'].map((k) => prod[k]);
        const pr = pick(sellable);
        const fresh = get('SELECT * FROM products WHERE id = ?', pr.id);
        if (fresh.stock_qty > 8) {
          lines.push({
            item_type: 'product', ref_id: pr.id, name: pr.name, qty: 1, unit_price: pr.price, discount_amount: 0,
            gross_total: pr.price, line_total: pr.price, net_total: pr.price, employee_id: null, commission_type: null,
            commission_value: 0, commission_amount: 0, cost_snapshot: pr.cost, redemption_item_id: null, allocated_value: 0, product: pr
          });
          subtotal += pr.price;
        }
      }
      subtotal = round2(subtotal); discountTotal = round2(discountTotal);
      const total = round2(subtotal - discountTotal);
      const number = nextInvoiceNo(createdAt);
      const invId = run(
        `INSERT INTO invoices(number, customer_id, appointment_id, status, subtotal, line_discount_total, invoice_discount, discount_total, discount_type, discount_value,
          discount_reason, tax_total, total, paid_total, refunded_total, approved_by, approval_note, notes, request_id, created_by, register_session_id, created_at)
         VALUES(?,?,?,'paid',?,?,0,?,NULL,0,'',0,?,?,0,NULL,'','',NULL,?,?,?)`,
        number, customerId, appointmentId, subtotal, discountTotal, discountTotal, total, total, receptionId, sessionId || null, createdAt
      ).id;
      for (const l of lines) {
        const itemId = run(
          `INSERT INTO invoice_items(invoice_id, item_type, ref_id, name, qty, unit_price, discount_amount, gross_total, line_total, net_total, employee_id,
            commission_type, commission_value, commission_amount, cost_snapshot, redemption_item_id, allocated_value, appointment_item_id)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`,
          invId, l.item_type, l.ref_id, l.name, l.qty, l.unit_price, l.discount_amount, l.gross_total, l.line_total, l.net_total, l.employee_id,
          l.commission_type, l.commission_value, l.commission_amount, l.cost_snapshot, l.redemption_item_id, l.allocated_value
        ).id;
        if (l.item_type === 'service') {
          if (l.commission_amount > 0) run("INSERT INTO commission_ledger(employee_id, invoice_id, invoice_item_id, amount, kind, note, created_at) VALUES(?,?,?,?,'earning',?,?)",
            l.employee_id, invId, itemId, l.commission_amount, `فاتورة ${number} — ${l.name}`, createdAt);
          if (l.redeemRow) useRedemption(l.redeemRow.id, l.redeemRow.customer_package_id);
          const recipe = all('SELECT product_id, qty FROM service_consumables WHERE service_id = ?', l.ref_id);
          for (const rr of recipe) insertMovement(rr.product_id, 'service_consumption', -round2(rr.qty * l.qty), number, `استهلاك خدمة ${l.name}`, receptionId, createdAt, null, round2(Number(productById[rr.product_id]?.cost || 0)));
        } else if (l.item_type === 'product') {
          insertMovement(l.ref_id, 'sale', -l.qty, number, `بيع بالفاتورة ${number}`, receptionId, createdAt, null, round2(Number(l.cost_snapshot || 0)));
        } else if (l.item_type === 'package') {
          const cp = run('INSERT INTO customer_packages(customer_id, package_id, name, price_paid, purchased_at, expires_at, invoice_id, status, created_at) VALUES(?,?,?,?,?,?,?,?,?)',
            customerId, l.pkg.id, l.pkg.name, l.net_total, createdAt, addDays(createdAt, l.pkg.validity), invId, 'active', createdAt);
          for (const pi of l.pkg.items) {
            run('INSERT INTO customer_package_items(customer_package_id, service_id, total_sessions, used_sessions, unit_value) VALUES(?,?,?,0,?)', cp.id, pi.service_id, pi.sessions, pi.unit_value);
          }
        }
      }
      if (total > 0) {
        const pts = Math.floor(total / Number(settings.loyalty_divisor || 10));
        if (pts > 0) run('INSERT INTO loyalty_transactions(customer_id, points, reason, invoice_id, created_by, created_at) VALUES(?,?,?,?,?,?)', customerId, pts, `نقاط فاتورة ${number}`, invId, receptionId, createdAt);
        const payAt = addMin(createdAt, 3);
        if (total >= 700 && chance(0.3)) {
          const cardAmt = round2(total * 0.6); const cashAmt = round2(total - cardAmt);
          run('INSERT INTO payments(receipt_no, type, invoice_id, appointment_id, customer_id, amount, method, reference, register_session_id, created_by, created_at, note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
            nextPaymentNo(payAt), 'payment', invId, appointmentId, customerId, cardAmt, 'card', '', sessionId || null, receptionId, payAt, `تحصيل فاتورة ${number}`);
          run('INSERT INTO payments(receipt_no, type, invoice_id, appointment_id, customer_id, amount, method, reference, register_session_id, created_by, created_at, note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
            nextPaymentNo(payAt), 'payment', invId, appointmentId, customerId, cashAmt, 'cash', '', sessionId || null, receptionId, payAt, `تحصيل فاتورة ${number}`);
        } else {
          const r = rnd(); const method = r < 0.45 ? 'cash' : r < 0.8 ? 'card' : 'wallet';
          run('INSERT INTO payments(receipt_no, type, invoice_id, appointment_id, customer_id, amount, method, reference, register_session_id, created_by, created_at, note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
            nextPaymentNo(payAt), 'payment', invId, appointmentId, customerId, total, method, '', sessionId || null, receptionId, payAt, `تحصيل فاتورة ${number}`);
        }
      }
      return invId;
    }

    // Planned package sales
    const PKG_SALES_PLAN = [
      { offset: -30, custIdx: 0, pkgName: 'باقة النقاء الملكي' },
      { offset: -24, custIdx: 5, pkgName: 'باقة تألق الشعر' },
      { offset: -21, custIdx: 2, pkgName: 'باقة العروس الملكية' },
      { offset: -15, custIdx: 7, pkgName: 'باقة اليدين والقدمين' },
      { offset: -9, custIdx: 8, pkgName: 'باقة الاسترخاء' },
      { offset: -5, custIdx: 3, pkgName: 'باقة النقاء الملكي' }
    ];
    const packageSalesByDate = {};
    for (const ps of PKG_SALES_PLAN) {
      let d = addDays(today, ps.offset);
      while (weekdayIdx(d) === 6) d = addDays(d, 1);
      (packageSalesByDate[d] ||= []).push(ps);
    }

    // Expenses
    const expensesByDate = {};
    const addExp = (date, category, description, amount, method, time = '12:00:00') => {
      if (date > today) return;
      (expensesByDate[date] ||= []).push({ category, description, amount, method, created_at: `${date}T${time}` });
    };
    addExp(`${curMonth}-01`, 'إيجار', 'إيجار المقر الشهري', 15000, 'transfer', '10:00:00');
    {
      const y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7)), d = Number(today.slice(8, 10));
      let utilDate;
      if (d >= 3) utilDate = `${curMonth}-03`;
      else { const prev = new Date(y, m - 2, 3); utilDate = fmtDT(prev).slice(0, 10); }
      addExp(utilDate, 'كهرباء ومياه', 'فاتورة الكهرباء والمياه', 1850, 'cash', '11:30:00');
    }
    addExp(addDays(today, -16), 'مستحضرات ومستلزمات', 'توريد مستحضرات تشغيل من المورد', 2400, 'transfer', '13:00:00');
    addExp(addDays(today, -9), 'صيانة', 'صيانة دورية لأجهزة الليزر', 750, 'card', '14:00:00');
    addExp(addDays(today, -4), 'تسويق وإعلانات', 'حملة إعلانية ممولة — إنستجرام', 1200, 'card', '16:00:00');
    addExp(today, 'مستلزمات تشغيل', 'مستلزمات تشغيل يومية', 350, 'cash', '12:30:00');

    const forcedByDate = {}; // date -> [{custId, serviceId}]
    const sessionByDate = {};
    const sellableProductIds = ['shampoo', 'serum', 'dayCream', 'arganOil', 'nailPolish', 'bodyPerfume'].map((k) => prod[k].id);

    function makeAppt(date, custObj, chain, status, source, createdAt) {
      const code = `BK-${date.slice(2).replace(/-/g, '')}-${pad4(ri(1, 9999)).slice(-4)}`;
      let finalCode = code;
      let guard = 0;
      while (get('SELECT id FROM appointments WHERE code = ?', finalCode)) { finalCode = `BK-${date.slice(2).replace(/-/g, '')}-${pad4(ri(1, 9999)).slice(-4)}`; if (++guard > 50) break; }
      const start = chain[0].start, end = chain[chain.length - 1].end;
      const cancelledAt = (status === 'cancelled' || status === 'no_show') ? addMin(end, 30) : null;
      const reason = status === 'cancelled' ? pick(['ظروف طارئة للعميلة', 'تأجيل الموعد بناءً على طلب العميلة', 'عدم تأكيد الحجز', 'خطأ في الإدخال']) : status === 'no_show' ? 'لم تحضر العميلة في الموعد' : null;
      const isOnlinePending = status === 'pending' && source === 'online';
      const holdExpires = isOnlinePending ? addMin(now, Number(settings.online_hold_minutes || 60)) : null;
      const createdBy = source === 'online' ? null : receptionId;
      const apptId = run(
        `INSERT INTO appointments(code, customer_id, start_at, end_at, status, source, notes, created_by, created_at, updated_at, cancelled_reason, cancelled_at, hold_expires_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        finalCode, custObj.id, start, end, status, source, '', createdBy, createdAt, createdAt, reason, cancelledAt, holdExpires
      ).id;
      for (const it of chain) {
        run(`INSERT INTO appointment_items(appointment_id, service_id, employee_id, start_at, end_at, block_end, duration_min, buffer_min, price)
             VALUES(?,?,?,?,?,?,?,?,?)`, apptId, it.svc.id, it.empId, it.start, it.end, it.blockEnd, it.svc.dur, it.svc.buf, it.svc.price);
        reserve(it.empId, custObj.id, it.start, it.blockEnd, status);
      }
      run('INSERT INTO appointment_history(appointment_id, action, details, user_id, created_at) VALUES(?,?,?,?,?)', apptId, 'created',
        isOnlinePending ? 'طلب حجز إلكتروني من الصفحة العامة' : source === 'online' ? 'حجز إلكتروني مؤكد' : 'إنشاء الحجز', createdBy, createdAt);
      if (status === 'cancelled' || status === 'no_show') {
        run('INSERT INTO appointment_history(appointment_id, action, details, user_id, created_at) VALUES(?,?,?,?,?)', apptId, status, reason, receptionId, cancelledAt);
      } else if (status === 'completed') {
        run('INSERT INTO appointment_history(appointment_id, action, details, user_id, created_at) VALUES(?,?,?,?,?)', apptId, 'status', 'تغيير الحالة: مؤكد ← في الانتظار', receptionId, addMin(start, -10));
        run('INSERT INTO appointment_history(appointment_id, action, details, user_id, created_at) VALUES(?,?,?,?,?)', apptId, 'status', 'تغيير الحالة: في الانتظار ← قيد التنفيذ', receptionId, addMin(start, -2));
        run('INSERT INTO appointment_history(appointment_id, action, details, user_id, created_at) VALUES(?,?,?,?,?)', apptId, 'status', 'تغيير الحالة: قيد التنفيذ ← مكتمل', receptionId, addMin(end, 2));
      }
      return apptId;
    }

    // ---------- Main chronological loop ----------
    for (let offset = -55; offset <= 8; offset++) {
      const date = addDays(today, offset);
      const wd = weekdayIdx(date);
      const isFriday = wd === 6;
      const isPast = offset < 0;
      let sessionId = null;

      if (offset <= 0 && !isFriday) {
        const openedAt = offset === 0 ? (now < `${date}T09:45:00` ? now : `${date}T09:45:00`) : `${date}T09:45:00`;
        sessionId = run("INSERT INTO register_sessions(opened_by, opened_at, opening_balance, status) VALUES(?,?,?, 'open')", receptionId, openedAt, 500).id;
        sessionByDate[date] = sessionId;
      }

      // Expenses of the day
      for (const ex of expensesByDate[date] || []) {
        const regId = ex.method === 'cash' ? (sessionByDate[date] || null) : null;
        run('INSERT INTO expenses(category, description, amount, expense_date, method, register_session_id, created_by, created_at) VALUES(?,?,?,?,?,?,?,?)',
          ex.category, ex.description, ex.amount, date, ex.method, regId, managerId, ex.created_at);
      }
      if (isFriday) { if (offset <= 0 && sessionId) { /* never happens */ } continue; }

      // Package sales planned for this date
      for (const ps of packageSalesByDate[date] || []) {
        const c = cust[ps.custIdx]; const p = pkg[ps.pkgName];
        const soldAt = `${date}T13:20:00`;
        const number = nextInvoiceNo(soldAt);
        const invId = run(
          `INSERT INTO invoices(number, customer_id, appointment_id, status, subtotal, line_discount_total, invoice_discount, discount_total, discount_type, discount_value,
            discount_reason, tax_total, total, paid_total, refunded_total, approved_by, approval_note, notes, request_id, created_by, register_session_id, created_at)
           VALUES(?,?,NULL,'paid',?,0,0,0,NULL,0,'',0,?,?,0,NULL,'','',NULL,?,?,?)`,
          number, c.id, p.price, p.price, p.price, receptionId, sessionId, soldAt
        ).id;
        run(`INSERT INTO invoice_items(invoice_id, item_type, ref_id, name, qty, unit_price, discount_amount, gross_total, line_total, net_total, employee_id, commission_type, commission_value, commission_amount, cost_snapshot, redemption_item_id, allocated_value, appointment_item_id)
             VALUES(?,?,?,?,1,?,0,?,?,?,NULL,NULL,0,0,0,NULL,0,NULL)`, invId, 'package', p.id, p.name, p.price, p.price, p.price, p.price);
        const cpId = run('INSERT INTO customer_packages(customer_id, package_id, name, price_paid, purchased_at, expires_at, invoice_id, status, created_at) VALUES(?,?,?,?,?,?,?,?,?)',
          c.id, p.id, p.name, p.price, soldAt, addDays(soldAt, p.validity), invId, 'active', soldAt).id;
        for (const pi of p.items) run('INSERT INTO customer_package_items(customer_package_id, service_id, total_sessions, used_sessions, unit_value) VALUES(?,?,?,0,?)', cpId, pi.service_id, pi.sessions, pi.unit_value);
        const payAt = addMin(soldAt, 2);
        const method = chance(0.5) ? 'cash' : 'card';
        run('INSERT INTO payments(receipt_no, type, invoice_id, appointment_id, customer_id, amount, method, reference, register_session_id, created_by, created_at, note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
          nextPaymentNo(payAt), 'payment', invId, null, c.id, p.price, method, '', sessionId || null, receptionId, payAt, `تحصيل فاتورة ${number}`);
        const pts = Math.floor(p.price / Number(settings.loyalty_divisor || 10));
        if (pts > 0) run('INSERT INTO loyalty_transactions(customer_id, points, reason, invoice_id, created_by, created_at) VALUES(?,?,?,?,?,?)', c.id, pts, `نقاط فاتورة ${number}`, invId, receptionId, payAt);
        // Plan forced redemptions after the sale
        const planOffsets = [3, 9, 15, 22, 29, 36];
        const expanded = p.expandedServices;
        for (let i = 0; i < planOffsets.length && i < expanded.length; i++) {
          let fd = addDays(date, planOffsets[i]);
          if (fd > today) break;
          let tries = 0;
          while (weekdayIdx(fd) === 6 && tries < 3) { fd = addDays(fd, 1); tries++; }
          if (fd > today) break;
          (forcedByDate[fd] ||= []).push({ custIdx: ps.custIdx, serviceId: expanded[i] });
        }
      }

      // Forced redemptions scheduled for this date
      for (const f of forcedByDate[date] || []) {
        const c = cust[f.custIdx];
        const svcObj = Object.values(svc).find((s) => s.id === f.serviceId);
        const slot = tryScheduleOne(date, c.id, svcObj, { earliest: true });
        if (!slot) continue;
        const chain = [slot];
        let status, createdAt;
        if (offset < 0) { status = 'completed'; createdAt = slot.blockEnd; }
        else if (offset === 0) {
          if (slot.blockEnd <= now) status = 'completed';
          else if (slot.start <= now) status = 'in_progress';
          else status = slot.start <= addMin(now, 30) ? 'arrived' : 'confirmed';
          createdAt = slot.blockEnd;
        } else continue; // future forced not needed
        const apptId = makeAppt(date, c, chain, status, 'phone', addMin(slot.start, -45));
        if (status === 'completed') createInvoice({ customerId: c.id, appointmentId: apptId, chain, createdAt, sessionId, addProductChance: offset < 0 });
      }

      // Regular appointments
      if (offset < 0) {
        const oldPool = offset <= -46;
        const count = oldPool ? ri(1, 2) : ri(3, 5);
        for (let n = 0; n < count; n++) {
          const c = oldPool ? cust[10 + (n % 2)] : cust[ri(0, 9)];
          const r = rnd();
          const status = r < 0.85 ? 'completed' : r < 0.94 ? 'cancelled' : 'no_show';
          const source = pick(['phone', 'phone', 'walk_in', 'walk_in', 'online', 'whatsapp']);
          const first = tryScheduleOne(date, c.id, pick(Object.values(svc)));
          if (!first) continue;
          const chain = [first];
          if (chance(0.32)) {
            const secondSvc = pick(Object.values(svc).filter((s) => s.cat !== first.svc.cat));
            const second = tryScheduleOne(date, c.id, secondSvc, { earliestMin: minutesOf(first.blockEnd.slice(11, 16)) });
            if (second) chain.push(second);
          }
          const createdAt = addMin(chain[0].start, -ri(60, 48 * 60));
          const apptId = makeAppt(date, c, chain, status, source, createdAt);
          if (status === 'completed') createInvoice({ customerId: c.id, appointmentId: apptId, chain, createdAt: chain[chain.length - 1].blockEnd, sessionId, addProductChance: true });
        }
      } else if (offset === 0) {
        // Today's curated schedule
        const presets = [
          ['10:00', 'hairBath', 'mona', 0], ['10:00', 'relaxMassage', 'dina', 12], ['11:00', 'blowdry', 'mona', 1], ['11:00', 'cleanup', 'nour', 2],
          ['12:00', 'hairCut', 'mona', 4], ['12:00', 'softMakeup', 'yasmin', 6, 'no_show_if_past'], ['12:00', 'manicure', 'salma', 7],
          ['13:00', 'cleanup', 'nour', 3], ['13:30', 'pedicure', 'salma', 8], ['14:00', 'hairColor', 'rana', 5], ['14:30', 'relaxMassage', 'dina', 13],
          ['15:00', 'goldMask', 'nour', 0], ['15:30', 'lashes', 'yasmin', 4], ['16:00', 'hairCut', 'mona', 9], ['16:30', 'waxHalf', 'dina', 6],
          ['16:30', 'meso', 'nour', 13], ['16:30', 'highlights', 'rana', 12], ['17:00', 'gelMani', 'salma', 1], ['18:00', 'eveningMakeup', 'yasmin', 2],
          ['18:00', 'bodyScrub', 'dina', 8], ['18:45', 'manicure', 'salma', 3], ['20:00', 'hairBath', 'rana', 5]
        ];
        for (const [hhmm, sk, ek, ci, flag] of presets) {
          const c = cust[ci]; const s = svc[sk]; const empId = emp[ek].id;
          const start = `${date}T${hhmm}:00`;
          const end = addMin(start, s.dur);
          const blockEnd = addMin(start, s.dur + s.buf);
          if (!isFree(empId, c.id, start, blockEnd)) continue;
          let status;
          if (flag === 'no_show_if_past' && blockEnd <= now) status = 'no_show';
          else if (blockEnd <= now) status = 'completed';
          else if (start <= now) status = 'in_progress';
          else status = start <= addMin(now, 30) ? 'arrived' : 'confirmed';
          const chain = [{ svc: s, empId, start, end, blockEnd }];
          const createdAt = addMin(start, -ri(2, 30) * 60);
          const apptId = makeAppt(date, c, chain, status, pick(['phone', 'walk_in', 'whatsapp']), createdAt < now ? createdAt : start);
          if (status === 'completed') createInvoice({ customerId: c.id, appointmentId: apptId, chain, createdAt: blockEnd, sessionId, addProductChance: true });
        }
      } else {
        // Future days: confirmed + pending online requests, some deposits
        const count = ri(3, 5);
        for (let n = 0; n < count; n++) {
          const c = chance(0.2) ? cust[ri(11, 13)] : cust[ri(0, 9)];
          const first = tryScheduleOne(date, c.id, pick(Object.values(svc)));
          if (!first) continue;
          const chain = [first];
          if (chance(0.3)) {
            const secondSvc = pick(Object.values(svc).filter((s) => s.cat !== first.svc.cat));
            const second = tryScheduleOne(date, c.id, secondSvc, { earliestMin: minutesOf(first.blockEnd.slice(11, 16)) });
            if (second) chain.push(second);
          }
          const pendingOnline = chance(0.25);
          const status = pendingOnline ? 'pending' : 'confirmed';
          const source = pendingOnline ? 'online' : pick(['phone', 'phone', 'whatsapp', 'instagram']);
          const createdAt = now;
          const apptId = makeAppt(date, c, chain, status, source, createdAt);
          if (status === 'confirmed' && chance(0.4)) {
            const totalExpected = chain.reduce((sm, it) => sm + it.svc.price, 0);
            const depAmt = Math.max(50, Math.round(totalExpected * Number(settings.deposit_percent) / 100 / 10) * 10);
            let method = chance(0.5) ? 'cash' : 'card';
            let regId = sessionByDate[today] || null;
            if (method === 'cash' && !regId) method = 'card';
            const payAt = addMin(now, -ri(5, 120));
            const receipt = nextPaymentNo(payAt);
            run('INSERT INTO payments(receipt_no, type, appointment_id, customer_id, amount, method, reference, register_session_id, created_by, created_at, note) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
              receipt, 'deposit', apptId, c.id, depAmt, method, '', regId, receptionId, payAt, 'عربون حجز');
            run('INSERT INTO appointment_history(appointment_id, action, details, user_id, created_at) VALUES(?,?,?,?,?)', apptId, 'deposit', `تحصيل عربون ${depAmt} ج.م (${method}) — إيصال ${receipt}`, receptionId, payAt);
          }
        }
      }

      // Close past register sessions
      if (offset < 0 && sessionId) {
        const s = get('SELECT opening_balance FROM register_sessions WHERE id = ?', sessionId);
        const cashIn = get("SELECT COALESCE(SUM(amount),0) AS v FROM payments WHERE register_session_id = ? AND method = 'cash'", sessionId).v;
        const cashOut = get("SELECT COALESCE(SUM(amount),0) AS v FROM expenses WHERE register_session_id = ? AND method = 'cash'", sessionId).v;
        const expected = round2(s.opening_balance + cashIn - cashOut);
        const counted = round2(expected + (offset === -4 ? -15 : 0));
        run("UPDATE register_sessions SET status = 'closed', closed_by = ?, closed_at = ?, counted_cash = ?, expected_cash = ?, difference = ?, notes = ? WHERE id = ?",
          receptionId, `${date}T22:05:00`, counted, expected, round2(counted - expected), offset === -4 ? 'عجز بسيط في العدّ — تمت مراجعته' : '', sessionId);
      }
    }

    // ---------- HR & Payroll demo data ----------
    const prevPeriodDate = addDays(`${today.slice(0, 8)}01`, -1);
    const prevPeriod = prevPeriodDate.slice(0, 7);
    const curPeriod = today.slice(0, 7);
    const yesterday = addDays(today, -1);

    function seedAttendance(period) {
      const { from, to } = periodRange(period);
      const end = to < yesterday ? to : yesterday;
      for (const d of EMP_DEFS) {
        const employeeId = emp[d.key].id;
        for (let date = from; date <= end; date = addDays(date, 1)) {
          const sh = shiftOn(employeeId, date);
          if (!sh) continue;
          const r = rnd();
          let status = 'present', check_in = null, check_out = null, late = 0, notes = '';
          if (r < 0.88) {
            check_in = minutesToHm(minutesOf(sh.start_time) - ri(0, 8));
            check_out = minutesToHm(minutesOf(sh.end_time) + ri(0, 12));
          } else if (r < 0.94) {
            check_in = minutesToHm(minutesOf(sh.start_time) + ri(1, 35));
            check_out = minutesToHm(minutesOf(sh.end_time) + ri(0, 15));
            late = computeLateMinutes(employeeId, date, check_in);
            status = late > 0 ? 'late' : 'present';
          } else if (r < 0.97) {
            status = 'absent'; notes = 'غياب بدون إذن';
          } else {
            status = 'leave'; notes = 'إجازة مدفوعة معتمدة';
          }
          run('INSERT INTO attendance(employee_id, work_date, check_in, check_out, status, late_minutes, notes, recorded_by, created_at) VALUES(?,?,?,?,?,?,?,?,?)',
            employeeId, date, check_in, check_out, status, late, notes, managerId, `${date}T${check_out || sh.end_time}:00`);
        }
      }
    }
    seedAttendance(prevPeriod);
    seedAttendance(curPeriod); // up to yesterday — today's board stays open for live clock-in

    const isWorkingDate = (employeeId, d) => !!shiftOn(employeeId, d);
    const nextWorkingDate = (employeeId, fromDate) => {
      let d = fromDate;
      for (let i = 0; i < 14 && !isWorkingDate(employeeId, d); i++) d = addDays(d, 1);
      return d;
    };
    const prevWorkingDate = (employeeId, fromDate) => {
      let d = fromDate;
      for (let i = 0; i < 14 && !isWorkingDate(employeeId, d); i++) d = addDays(d, -1);
      return d;
    };
    const addLeave = (key, leave_type, start_date, end_date, days, reason, status, reviewNote = '') => run(
      'INSERT INTO leave_requests(employee_id, leave_type, start_date, end_date, days, reason, status, reviewed_by, reviewed_at, review_note, created_by, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      emp[key].id, leave_type, start_date, end_date, days, reason, status,
      status === 'pending' ? null : managerId, status === 'pending' ? null : now, reviewNote, managerId, now
    );

    // Approved annual leave (past) — remove that day's attendance row so the board shows the leave overlay.
    const nourLeaveDate = prevWorkingDate(emp.nour.id, addDays(today, -3));
    addLeave('nour', 'annual', nourLeaveDate, nourLeaveDate, 1, 'ظرف عائلي', 'approved', 'تمت الموافقة');
    run('DELETE FROM attendance WHERE employee_id = ? AND work_date = ?', emp.nour.id, nourLeaveDate);

    // Pending annual leave request (upcoming, 2 working days)
    const salmaLeaveStart = nextWorkingDate(emp.salma.id, addDays(today, 1));
    const salmaLeaveEnd = nextWorkingDate(emp.salma.id, addDays(salmaLeaveStart, 1));
    addLeave('salma', 'annual', salmaLeaveStart, salmaLeaveEnd, 2, 'سفر عائلي قصير', 'pending');

    // Rejected sick leave (past)
    const ranaLeaveDate = prevWorkingDate(emp.rana.id, addDays(today, -9));
    addLeave('rana', 'sick', ranaLeaveDate, ranaLeaveDate, 1, 'وعكة صحية', 'rejected', 'لم يتم تقديم تقرير طبي');

    // Monthly targets for the previous and current periods
    const TARGET_FACTORS = { mona: 0.9, nour: 0.95, rana: 1.0, salma: 1.05, yasmin: 0.9, dina: 1.0 };
    const TARGET_RATES = { mona: 5, nour: 5, rana: 4, salma: 4, yasmin: 5, dina: 4 };
    for (const d of EMP_DEFS) {
      const eid = emp[d.key].id;
      const prevRev = revenueFor(eid, prevPeriod);
      const prevTarget = Math.max(4000, Math.round((prevRev * TARGET_FACTORS[d.key]) / 1000) * 1000);
      const curTarget = Math.max(4000, Math.round((prevRev * 1.02) / 1000) * 1000);
      run('INSERT INTO employee_targets(employee_id, period, target_amount, bonus_rate, created_by, created_at) VALUES(?,?,?,?,?,?)', eid, prevPeriod, prevTarget, TARGET_RATES[d.key], managerId, now);
      run('INSERT INTO employee_targets(employee_id, period, target_amount, bonus_rate, created_by, created_at) VALUES(?,?,?,?,?,?)', eid, curPeriod, curTarget, TARGET_RATES[d.key], managerId, now);
    }

    // Pending adjustments for the current period (applied when the current payroll run is paid)
    const addAdjustment = (key, kind, amount, reason) => run(
      "INSERT INTO payroll_adjustments(employee_id, period, kind, amount, reason, status, created_by, created_at) VALUES(?,?,?,?,?,'pending',?,?)",
      emp[key].id, curPeriod, kind, amount, reason, managerId, now
    );
    addAdjustment('mona', 'bonus', 500, 'مكافأة الالتزام والانضباط');
    addAdjustment('rana', 'advance', 1000, 'سلفة شخصية تُخصم من راتب الشهر');
    addAdjustment('salma', 'deduction', 200, 'تأخير متكرر عن موعد بدء الشيفت');
    addAdjustment('nour', 'bonus', 300, 'مكافأة تحقيق أعلى تقييم عميلات');

    // Previous month payroll: approved, paid by bank transfer, and recorded as an expense dated in that month.
    const prevRunId = createRun(prevPeriod, `مسير رواتب ${prevPeriod} — بيانات تجريبية`, accountantId);
    approveRun(prevRunId, managerId);
    payRun(prevRunId, { method: 'transfer', userId: accountantId, at: `${prevPeriodDate}T18:00:00` });
    // Backdate the draft creation / approval timestamps to the same working day as the payment so the demo history reads naturally.
    run('UPDATE payroll_runs SET created_at = ?, approved_at = ? WHERE id = ?', `${prevPeriodDate}T09:00:00`, `${prevPeriodDate}T10:30:00`, prevRunId);

    // ---------- Suppliers & Procurement demo data ----------
    // Purchase payments in the demo are all bank transfers so they never touch the seeded cash-register sessions.
    const dAgo = (n) => addDays(today, -n);
    const SUPPLIER_DEFS = [
      { key: 'alnoor', back: 90, body: { name: 'شركة النور لمستحضرات التجميل', contact_name: 'أ. هالة منصور', phone: '01001234567', email: 'sales@alnoor-beauty.com', category: 'مستحضرات تجميل', payment_terms: 15, tax_number: '310-482-771', address: '٧ شارع طلعت حرب، وسط البلد، القاهرة', opening_balance: 0, notes: 'المورد الرئيسي للعناية بالبشرة والمكياج.' } },
      { key: 'malika', back: 120, body: { name: 'مؤسسة الملكة لمستلزمات الصالونات', contact_name: 'أ. سامي عادل', phone: '01112345678', email: 'orders@almalika-supplies.com', category: 'مستلزمات تشغيل', payment_terms: 30, tax_number: '512-903-118', address: '١٢ شارع جامعة الدول العربية، المهندسين، الجيزة', opening_balance: 1500, notes: 'رصيد مستحق من تعاملات الربع السابق.' } },
      { key: 'keratin', back: 100, body: { name: 'بيت الكيراتين للاستيراد', contact_name: 'أ. مروان فؤاد', phone: '01223456789', email: 'marwan@keratin-house.com', category: 'عناية بالشعر', payment_terms: 7, tax_number: '204-771-650', address: '٤٥ شارع الجمهورية، الإسكندرية', opening_balance: 0, notes: 'استيراد كيتات الكيراتين والبروتين — مهلة سداد ٧ أيام.' } },
      { key: 'royalpack', back: 80, body: { name: 'رويال باك للأدوات والتغليف', contact_name: 'أ. نهى سمير', phone: '01555667788', email: 'info@royalpack-eg.com', category: 'أدوات وتغليف', payment_terms: 0, tax_number: '788-340-225', address: 'المنطقة الصناعية، مدينة ٦ أكتوبر، الجيزة', opening_balance: 0, notes: 'أدوات وفرش وأكياس تغليف — الدفع عند الاستلام.' } }
    ];
    const sup = {};
    for (const def of SUPPLIER_DEFS) {
      const created = createSupplier(def.body, managerId);
      run('UPDATE suppliers SET created_at = ? WHERE id = ?', `${dAgo(def.back)}T09:00:00`, created.id);
      sup[def.key] = { id: created.id, code: created.code };
    }
    const orderItemIds = (orderId) => all('SELECT id FROM purchase_order_items WHERE order_id = ? ORDER BY id', orderId).map((r) => r.id);
    const backdateOrder = (orderId, orderDate, orderedOn = orderDate) =>
      run('UPDATE purchase_orders SET created_at = ?, ordered_at = ? WHERE id = ?', `${orderDate}T09:20:00`, orderedOn ? `${orderedOn}T10:05:00` : null, orderId);
    const backdateInvoice = (invoiceId, number, invoiceDate) => {
      run('UPDATE purchase_invoices SET created_at = ? WHERE id = ?', `${invoiceDate}T12:00:00`, invoiceId);
      run('UPDATE stock_movements SET created_at = ? WHERE reference = ?', `${invoiceDate}T12:00:00`, number);
    };
    const backdatePayment = (paid, payDate) => {
      run('UPDATE supplier_payments SET created_at = ? WHERE id = ?', `${payDate}T13:00:00`, paid.id);
      run('UPDATE expenses SET created_at = ? WHERE id = ?', `${payDate}T13:00:00`, paid.expense_id);
    };

    // (1) Fully received order from بيت الكيراتين, partially paid and now overdue → overdue payable.
    const po1 = createOrder({
      supplier_id: sup.keratin.id, order_date: dAgo(14), expected_date: dAgo(7), notes: 'شحنة كيتات الكيراتين والأكسجين — فرع الإسكندرية.',
      items: [{ product_id: prod.keratinKit.id, qty: 10, unit_cost: 390 }, { product_id: prod.developer.id, qty: 40, unit_cost: 24 }]
    }, managerId);
    sendOrder(po1.id, managerId);
    const po1Items = orderItemIds(po1.id);
    const recv1 = receiveOrder(po1.id, {
      invoice_date: dAgo(9), supplier_invoice_no: 'BK-2041', discount: 60, notes: 'توريد الشحنة كاملة — خصم تعجيل سداد.',
      items: [{ order_item_id: po1Items[0], qty: 10, unit_cost: 390, expiry_date: addDays(today, 420) }, { order_item_id: po1Items[1], qty: 40, unit_cost: 24 }]
    }, accountantId);
    backdateOrder(po1.id, dAgo(14));
    backdateInvoice(recv1.invoice_id, recv1.number, dAgo(9));
    const pay1 = recordSupplierPayment({ supplier_id: sup.keratin.id, invoice_id: recv1.invoice_id, amount: 2000, method: 'transfer', payment_date: dAgo(8), reference: 'TRF-88210', notes: 'دفعة أولى من قيمة الشحنة' }, accountantId);
    backdatePayment(pay1, dAgo(8));

    // (2) Partially received order from شركة النور (lip gloss still pending — available for a live receipt in the demo).
    const po2 = createOrder({
      supplier_id: sup.alnoor.id, order_date: dAgo(6), expected_date: dAgo(2), notes: 'توريد كريمات وواقي شمس وملمع شفايف.',
      items: [{ product_id: prod.dayCream.id, qty: 18, unit_cost: 225 }, { product_id: prod.sunscreen.id, qty: 20, unit_cost: 255 }, { product_id: prod.lipGloss.id, qty: 24, unit_cost: 95 }]
    }, managerId);
    sendOrder(po2.id, managerId);
    const po2Items = orderItemIds(po2.id);
    const recv2 = receiveOrder(po2.id, {
      invoice_date: dAgo(3), supplier_invoice_no: 'N-8891', notes: 'استلام جزئي — ملمع الشفايف لم يصل بعد.',
      items: [{ order_item_id: po2Items[0], qty: 18, unit_cost: 225, expiry_date: addDays(today, 300) }, { order_item_id: po2Items[1], qty: 20, unit_cost: 255, expiry_date: addDays(today, 365) }, { order_item_id: po2Items[2], qty: 0 }]
    }, accountantId);
    backdateOrder(po2.id, dAgo(6));
    backdateInvoice(recv2.invoice_id, recv2.number, dAgo(3));

    // (3) Fully received & fully paid order from رويال باك.
    const po3 = createOrder({
      supplier_id: sup.royalpack.id, order_date: dAgo(20), expected_date: dAgo(18), notes: 'فرش وطلاء أظافر — الدفع عند الاستلام.',
      items: [{ product_id: prod.hairBrush.id, qty: 20, unit_cost: 165 }, { product_id: prod.nailPolish.id, qty: 50, unit_cost: 66 }]
    }, managerId);
    sendOrder(po3.id, managerId);
    const po3Items = orderItemIds(po3.id);
    const recv3 = receiveOrder(po3.id, {
      invoice_date: dAgo(18), supplier_invoice_no: 'RB-112', discount: 100, notes: 'استلام كامل — خصم على إجمالي الفاتورة.',
      items: [{ order_item_id: po3Items[0], qty: 20, unit_cost: 165 }, { order_item_id: po3Items[1], qty: 50, unit_cost: 66 }]
    }, accountantId);
    backdateOrder(po3.id, dAgo(20));
    backdateInvoice(recv3.invoice_id, recv3.number, dAgo(18));
    const pay3 = recordSupplierPayment({ supplier_id: sup.royalpack.id, invoice_id: recv3.invoice_id, amount: 6500, method: 'transfer', payment_date: dAgo(17), reference: 'TRF-88004', notes: 'سداد كامل قيمة الفاتورة' }, accountantId);
    backdatePayment(pay3, dAgo(17));

    // (4) Draft order waiting to be reviewed & sent.
    createOrder({
      supplier_id: sup.alnoor.id, order_date: today, expected_date: addDays(today, 5), notes: 'أمر شراء مسودة — بانتظار مراجعة المديرة قبل الإرسال.',
      items: [{ product_id: prod.shampoo.id, qty: 24, unit_cost: 155 }, { product_id: prod.hairMask.id, qty: 12, unit_cost: 175 }]
    }, inventoryUserId);

    // (5) Direct purchase invoice from مؤسسة الملكة (unpaid, not yet due) + a partial return of damaged wax.
    const inv5 = createDirectInvoice({
      supplier_id: sup.malika.id, supplier_invoice_no: 'M-3381', invoice_date: dAgo(12), discount: 74, notes: 'توريد شمع ومقشرات وزيوت مساج — خصم كميات.',
      items: [{ product_id: prod.wax.id, qty: 24, unit_cost: 82 }, { product_id: prod.bodyScrub.id, qty: 18, unit_cost: 105 }, { product_id: prod.massageOil.id, qty: 12, unit_cost: 118 }]
    }, accountantId);
    backdateInvoice(inv5.id, inv5.number, dAgo(12));
    const waxLine = invoiceDetail(inv5.id).items.find((it) => it.product_id === prod.wax.id);
    const ret5 = createInvoiceReturn(inv5.id, { return_date: dAgo(8), reason: '٤ عبوات شمع وصلت تالفة من الشحن', items: [{ invoice_item_id: waxLine.id, qty: 4 }] }, accountantId);
    run('UPDATE purchase_returns SET created_at = ? WHERE id = ?', `${dAgo(8)}T14:00:00`, ret5.id);
    run('UPDATE stock_movements SET created_at = ? WHERE reference = ?', `${dAgo(8)}T14:00:00`, ret5.number);

    // (6) Older direct invoice from مؤسسة الملكة, partially paid and overdue.
    const inv6 = createDirectInvoice({
      supplier_id: sup.malika.id, supplier_invoice_no: 'M-3307', invoice_date: dAgo(40), notes: 'أكريليك وأموبولات ميزوثيرابي.',
      items: [{ product_id: prod.acrylicPowder.id, qty: 10, unit_cost: 148 }, { product_id: prod.mesoAmpoule.id, qty: 10, unit_cost: 178 }]
    }, accountantId);
    backdateInvoice(inv6.id, inv6.number, dAgo(40));
    const pay6 = recordSupplierPayment({ supplier_id: sup.malika.id, invoice_id: inv6.id, amount: 1000, method: 'transfer', payment_date: dAgo(35), reference: 'TRF-87410', notes: 'دفعة مقدمة' }, accountantId);
    backdatePayment(pay6, dAgo(35));

    // Preserve concrete room/equipment assignments for seeded visit history and reserve every active booking.
    const resourceBookings = all(`SELECT ai.id,ai.appointment_id,ai.service_id,ai.start_at,ai.block_end,a.status
      FROM appointment_items ai JOIN appointments a ON a.id=ai.appointment_id
      WHERE a.status IN ('pending','confirmed','arrived','in_progress','completed') ORDER BY ai.start_at,ai.id`);
    for (const it of resourceBookings) {
      const assigned = allocateServiceResources(it.service_id,it.start_at,it.block_end,it.status==='completed'?it.appointment_id:null);
      if (assigned === null) throw new Error(`Seed resource collision for appointment item ${it.id}`);
      for (const resourceId of assigned) run('INSERT INTO appointment_resources(appointment_id,appointment_item_id,resource_id,start_at,block_end) VALUES(?,?,?,?,?)',it.appointment_id,it.id,resourceId,it.start_at,it.block_end);
    }

    run('INSERT INTO audit_logs(user_id, action, entity_type, entity_id, details, created_at) VALUES(?,?,?,?,?,?)', ownerId, 'system.seeded', 'system', null, 'تهيئة بيانات العرض التجريبية', now);
  });
}

function seedEmptyDatabase() {
  if (CONFIG.production) throw new Error('Automatic demo seeding is disabled in production. Use scripts/bootstrap-admin.mjs.');
  initSchema();
  const c = get('SELECT COUNT(*) AS c FROM users');
  if (!c || Number(c.c) === 0) {
    seedAll();
    return true;
  }
  return false;
}

// Demo data is never created automatically by the running application. It is only auto-seeded inside the
// disposable test databases (NODE_ENV=test); everywhere else loading the demo requires the explicit
// `npm run seed` command (which refuses to run in production).
export function ensureSeeded() {
  if (CONFIG.production) throw new Error('Automatic demo seeding is disabled in production. Use scripts/bootstrap-admin.mjs.');
  if (process.env.NODE_ENV !== 'test') return false;
  return seedEmptyDatabase();
}

const isCli = process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('server/seed.js');
if (isCli) {
  if (CONFIG.production) {
    console.error('Refusing to run demo seeding in production.');
    process.exitCode = 1;
  } else if (process.argv.includes('--force')) {
    resetSchema();
    seedAll();
    const counts = ['users', 'employees', 'services', 'customers', 'appointments', 'invoices', 'payments', 'products', 'attendance', 'leave_requests', 'payroll_runs'].map((t) => `${t}=${get(`SELECT COUNT(*) AS c FROM ${t}`).c}`).join(', ');
    console.log('ROYAL BEAUTY database seeded →', counts);
  } else {
    const seeded = seedEmptyDatabase();
    console.log(seeded ? 'Database was empty → seeded.' : 'Database already has data (use --force to reset).');
  }
}
