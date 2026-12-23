require('dotenv').config();

const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

// ========== المتغيرات ==========
const SUPABASE_URL = process.env.SUPABASE_URL?.trim();
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY?.trim();
const JWT_SECRET = process.env.JWT_SECRET?.trim();
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN?.trim();
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID?.trim();

if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY || !JWT_SECRET) {
  console.error('❌ إعدادات البيئة ناقصة');
  process.exit(1);
}

const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false }
});

// ========== Telegram Helper ==========
async function sendTelegramMessage(text, buttons = null) {
  if (!TELEGRAM_BOT_TOKEN || !TELEGRAM_CHAT_ID) {
    console.warn('⚠️ Telegram غير مهيأ');
    return;
  }
  try {
    const payload = {
      chat_id: TELEGRAM_CHAT_ID,
      text,
      parse_mode: 'HTML'
    };
    if (buttons) payload.reply_markup = { inline_keyboard: buttons };

    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) console.error('⚠️ Telegram send failed:', res.status);
  } catch (err) {
    console.error('❌ Telegram error:', err.message);
  }
}

// ========== أدوات معالجة الأخطاء ==========
function logError(label, err) {
  console.error(`\n❌ ${label}`);
  console.error('Message:', err?.message || err);
  if (err?.cause) console.error('Cause:', err.cause);
  if (err?.stack) console.error('Stack:', err.stack);
}

function handleError(res, label, err) {
  logError(label, err);
  const message = err?.message || 'حدث خطأ غير متوقع';
  const isConn = message.toLowerCase().includes('fetch failed') || err?.cause?.code;
  return res.status(500).json({
    error: isConn ? 'تعذر الاتصال بالخدمة.' : message
  });
}

function checkSupabaseError(error, label) {
  if (error) throw new Error(`${label}: ${error.message || 'خطأ في قاعدة البيانات'}`, { cause: error });
}

// ========== خدمة الواجهة ==========
app.use(express.static(path.join(__dirname, '..', 'frontend')));

// ========== Middleware المصادقة ==========
function auth(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer '))
    return res.status(401).json({ error: 'غير مصرح' });
  const token = authHeader.slice(7).trim();
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'توكن غير صالح' });
  }
}

/* ========== 1. تسجيل تاجر (مع موافقة Telegram) ========== */
app.post('/api/register', async (req, res) => {
  try {
    const { email, password, storeName, slug } = req.body || {};
    if (!email || !password || !storeName || !slug)
      return res.status(400).json({ error: 'جميع الحقول مطلوبة' });

    const cleanEmail = email.trim().toLowerCase();
    const cleanStoreName = storeName.trim();
    const cleanSlug = slug.trim();

    if (password.length < 6)
      return res.status(400).json({ error: 'كلمة المرور 6 أحرف على الأقل' });

    const { data: existing } = await supabase
      .from('stores').select('id').eq('slug', cleanSlug).maybeSingle();
    if (existing) return res.status(400).json({ error: 'هذا الرابط مستخدم' });

    const { data: existingUser } = await supabase
      .from('users').select('id').eq('email', cleanEmail).maybeSingle();
    if (existingUser) return res.status(400).json({ error: 'البريد مسجل مسبقاً' });

    const hash = await bcrypt.hash(password, 10);

    // إنشاء المتجر بحالة pending
    const { data: store, error: storeErr } = await supabase
      .from('stores')
      .insert({ slug: cleanSlug, name: cleanStoreName, status: 'pending' })
      .select().single();
    checkSupabaseError(storeErr, 'خطأ في إنشاء المتجر');

    const { error: userErr } = await supabase
      .from('users')
      .insert({ email: cleanEmail, password_hash: hash, store_id: store.id });
    if (userErr) {
      await supabase.from('stores').delete().eq('id', store.id);
      checkSupabaseError(userErr, 'خطأ في إنشاء المستخدم');
    }

    // إشعار Telegram
    await sendTelegramMessage(
      `🆕 <b>تاجر جديد</b>\n\n` +
      `🏪 اسم المتجر: <b>${cleanStoreName}</b>\n` +
      `🔗 الرابط: <code>${cleanSlug}</code>\n` +
      `📧 البريد: <code>${cleanEmail}</code>`,
      [
        [
          { text: '✅ موافقة', callback_data: `approve:${store.id}` },
          { text: '❌ رفض', callback_data: `reject:${store.id}` }
        ]
      ]
    );

    return res.status(201).json({
      message: 'تم إنشاء المتجر — قيد المراجعة',
      store
    });
  } catch (err) {
    return handleError(res, 'REGISTER ERROR', err);
  }
});

/* ========== 2. تسجيل الدخول ========== */
app.post('/api/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password)
      return res.status(400).json({ error: 'البريد وكلمة المرور مطلوبان' });

    const { data: user, error } = await supabase
      .from('users').select('*').eq('email', String(email).trim().toLowerCase()).maybeSingle();
    checkSupabaseError(error, 'خطأ في البحث');

    if (!user) return res.status(400).json({ error: 'بيانات الدخول غير صحيحة' });

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(400).json({ error: 'بيانات الدخول غير صحيحة' });

    const token = jwt.sign({ userId: user.id, storeId: user.store_id }, JWT_SECRET, { expiresIn: '7d' });
    return res.json({ token });
  } catch (err) {
    return handleError(res, 'LOGIN ERROR', err);
  }
});

/* ========== 3. جلب متجر عام (مع حماية pending) ========== */
app.get('/api/store/:slug', async (req, res) => {
  try {
    const { data: store, error } = await supabase
      .from('stores').select('*').eq('slug', req.params.slug).maybeSingle();
    checkSupabaseError(error, 'خطأ في جلب المتجر');
    if (!store) return res.status(404).json({ error: 'المتجر غير موجود' });

    // منع المتاجر غير المفعلة
    if (store.status && store.status !== 'active') {
      return res.status(403).json({ error: 'المتجر قيد المراجعة — لم يتم تفعيله بعد' });
    }

    const { data: categories } = await supabase.from('categories').select('*').eq('store_id', store.id);
    const { data: products } = await supabase.from('products').select('*').eq('store_id', store.id);

    return res.json({ store, categories: categories || [], products: products || [] });
  } catch (err) {
    return handleError(res, 'STORE ERROR', err);
  }
});

/* ========== 4. جلب منتجات التاجر ========== */
app.get('/api/products', auth, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('products').select('*').eq('store_id', req.user.storeId).order('created_at', { ascending: false });
    checkSupabaseError(error, 'خطأ في جلب المنتجات');
    return res.json(data || []);
  } catch (err) {
    return handleError(res, 'GET PRODUCTS ERROR', err);
  }
});

/* ========== 5. إضافة منتج ========== */
app.post('/api/products', auth, async (req, res) => {
  try {
    const { name, price, old_price, image_url, category_id, description } = req.body || {};
    if (!name || price === undefined)
      return res.status(400).json({ error: 'الاسم والسعر مطلوبان' });

    const { data, error } = await supabase.from('products').insert({
      store_id: req.user.storeId, name, price, old_price, image_url, category_id, description
    }).select().single();

    checkSupabaseError(error, 'خطأ في إضافة المنتج');
    return res.status(201).json(data);
  } catch (err) {
    return handleError(res, 'ADD PRODUCT ERROR', err);
  }
});

/* ========== 6. حذف منتج ========== */
app.delete('/api/products/:id', auth, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('products').delete().eq('id', req.params.id).eq('store_id', req.user.storeId).select('id');
    checkSupabaseError(error, 'خطأ في الحذف');
    if (!data || !data.length) return res.status(404).json({ error: 'المنتج غير موجود' });
    return res.json({ message: 'تم الحذف' });
  } catch (err) {
    return handleError(res, 'DELETE PRODUCT ERROR', err);
  }
});

/* ========== 7. إنشاء طلب ========== */
app.post('/api/orders', async (req, res) => {
  try {
    const { store_slug, customer_name, customer_phone, customer_address, items, total } = req.body || {};
    if (!store_slug || !customer_name || !items)
      return res.status(400).json({ error: 'بيانات الطلب ناقصة' });

    const { data: store } = await supabase.from('stores').select('id, status').eq('slug', store_slug).maybeSingle();
    if (!store) return res.status(404).json({ error: 'المتجر غير موجود' });
    if (store.status && store.status !== 'active')
      return res.status(403).json({ error: 'المتجر قيد المراجعة' });

    const { data, error } = await supabase.from('orders').insert({
      store_id: store.id, customer_name, customer_phone, customer_address, items, total,
      payment_status: 'pending'
    }).select().single();

    checkSupabaseError(error, 'خطأ في إنشاء الطلب');
    return res.status(201).json(data);
  } catch (err) {
    return handleError(res, 'ORDER ERROR', err);
  }
});

/* ========== 8. جلب طلبات التاجر ========== */
app.get('/api/orders', auth, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('orders').select('*').eq('store_id', req.user.storeId).order('created_at', { ascending: false });
    checkSupabaseError(error, 'خطأ في جلب الطلبات');
    return res.json(data || []);
  } catch (err) {
    return handleError(res, 'GET ORDERS ERROR', err);
  }
});

/* ========== 9. تحديث حالة الطلب ========== */
app.put('/api/orders/:id/status', auth, async (req, res) => {
  try {
    const { status, payment_status } = req.body || {};
    const updates = {};
    if (status) updates.status = status;
    if (payment_status) updates.payment_status = payment_status;

    if (!Object.keys(updates).length)
      return res.status(400).json({ error: 'لا توجد تحديثات' });

    const { data, error } = await supabase
      .from('orders').update(updates)
      .eq('id', req.params.id).eq('store_id', req.user.storeId)
      .select().single();

    checkSupabaseError(error, 'خطأ في تحديث الطلب');
    if (!data) return res.status(404).json({ error: 'الطلب غير موجود' });
    return res.json(data);
  } catch (err) {
    return handleError(res, 'UPDATE ORDER ERROR', err);
  }
});

/* ========== 10. حذف طلب ========== */
app.delete('/api/orders/:id', auth, async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('orders').delete().eq('id', req.params.id).eq('store_id', req.user.storeId).select('id');
    checkSupabaseError(error, 'خطأ في حذف الطلب');
    if (!data || !data.length) return res.status(404).json({ error: 'الطلب غير موجود' });
    return res.json({ message: 'تم حذف الطلب' });
  } catch (err) {
    return handleError(res, 'DELETE ORDER ERROR', err);
  }
});

/* ========== 11. جلب إعدادات المتجر ========== */
app.get('/api/store-settings', auth, async (req, res) => {
  try {
    const { data: store, error } = await supabase
      .from('stores').select('*').eq('id', req.user.storeId).maybeSingle();
    checkSupabaseError(error, 'خطأ في جلب الإعدادات');
    if (!store) return res.status(404).json({ error: 'المتجر غير موجود' });
    return res.json(store);
  } catch (err) {
    return handleError(res, 'GET SETTINGS ERROR', err);
  }
});

/* ========== 12. تحديث إعدادات المتجر ========== */
app.put('/api/store-settings', auth, async (req, res) => {
  try {
    const { name, logo_url, primary_color, phone, address } = req.body || {};
    const updates = {};
    if (name && typeof name === 'string') updates.name = name.trim();
    if (logo_url !== undefined) updates.logo_url = logo_url;
    if (primary_color) updates.primary_color = primary_color;
    if (phone !== undefined) updates.phone = phone;
    if (address !== undefined) updates.address = address;

    if (!Object.keys(updates).length)
      return res.status(400).json({ error: 'لا توجد بيانات للتحديث' });

    const { data, error } = await supabase
      .from('stores').update(updates).eq('id', req.user.storeId).select().single();
    checkSupabaseError(error, 'خطأ في التحديث');
    return res.json(data);
  } catch (err) {
    return handleError(res, 'UPDATE SETTINGS ERROR', err);
  }
});

/* ========== 13. Webhook تلقي أزرار Telegram ========== */
app.post('/api/telegram/webhook', async (req, res) => {
  try {
    const update = req.body;
    if (update.callback_query) {
      const { data, id } = update.callback_query;
      const [action, storeId] = data.split(':');

      if (action === 'approve') {
        await supabase.from('stores').update({ status: 'active' }).eq('id', storeId);
        await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callback_query_id: id, text: '✅ تم تفعيل المتجر' })
        });
      } else if (action === 'reject') {
        await supabase.from('stores').update({ status: 'rejected' }).eq('id', storeId);
        await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/answerCallbackQuery`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ callback_query_id: id, text: '❌ تم رفض المتجر' })
        });
      }
    }
    res.json({ ok: true });
  } catch (err) {
    console.error('Telegram webhook error:', err);
    res.json({ ok: true });
  }
});

/* ========== 14. مسار متجر العميل ========== */
app.get('/store/:slug', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'frontend', 'index.html'));
});

/* ========== معالجة الأخطاء ========== */
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400)
    return res.status(400).json({ error: 'JSON غير صحيح' });
  console.error('❌ SERVER ERROR:', err);
  return res.status(500).json({ error: 'خطأ داخلي' });
});

/* ========== 15. جلب قائمة المتاجر النشطة (عام) ========== */
app.get('/api/stores', async (req, res) => {
  try {
    const { data: stores, error } = await supabase
      .from('stores')
      .select('id, slug, name, logo_url, primary_color, created_at')
      .eq('status', 'active')
      .order('created_at', { ascending: false });

    checkSupabaseError(error, 'خطأ في جلب المتاجر');
    return res.json(stores || []);
  } catch (err) {
    return handleError(res, 'GET STORES ERROR', err);
  }
});
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log('================================');
  console.log('✅ RAXOL SERVER STARTED');
  console.log(`✅ Port: ${PORT}`);
  console.log('✅ Supabase client initialized');
  console.log('✅ Telegram:', TELEGRAM_BOT_TOKEN ? 'مفعل' : 'غير مفعل');
  console.log('================================');
});