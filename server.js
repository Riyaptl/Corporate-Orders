// load .env (local use); real environment variables take priority
try { require('fs').readFileSync(__dirname + '/.env', 'utf8').split(/\r?\n/).forEach(l => { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m && !l.trim().startsWith('#') && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/\s+#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2'); }); } catch (e) {}
const express = require('express'), multer = require('multer'), crypto = require('crypto'), { MongoClient } = require('mongodb');
const { MONGODB_URI, DB_NAME, APP_USER = 'sales', APP_PASSWORD, PORT = 3000 } = process.env;
const SECRET = process.env.SESSION_SECRET || APP_PASSWORD;
if (!MONGODB_URI || !APP_PASSWORD) { console.error('Set MONGODB_URI and APP_PASSWORD'); process.exit(1); }

let db; const col = n => db.collection(n);
const nextId = async n => (await col('counters').findOneAndUpdate({ _id: n }, { $inc: { seq: 1 } }, { upsert: true, returnDocument: 'after' })).seq;
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + Number(n || 0)); return x.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5);
const num = v => (v === '' || v == null ? 0 : Number(v));

// ---------- auth (stateless signed cookie, survives Render restarts) ----------
const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('hex');
const same = (a, b) => crypto.timingSafeEqual(Buffer.from(sign(String(a))), Buffer.from(sign(String(b))));
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(s => s.trim().split('=')).filter(a => a[0]));
const authed = req => { const [exp, sig] = (cookies(req).sid || '').split('.'); return !!(exp && sig && Number(exp) > Date.now() && same(sig, sign(exp))); };

const app = express();
app.use(express.json());
const A = fn => (req, res) => Promise.resolve(fn(req, res)).catch(e => res.status(e.status || 400).json({ error: e.message }));
const bad = (m, s = 400) => { const e = new Error(m); e.status = s; throw e; };

app.get('/health', (req, res) => res.send('ok'));
app.post('/api/login', A(async (req, res) => {
  const { username = '', password = '' } = req.body || {};
  if (!(same(username, APP_USER) && same(password, APP_PASSWORD))) { await new Promise(r => setTimeout(r, 800)); bad('Incorrect username or password', 401); }
  const exp = String(Date.now() + 7 * 864e5);
  res.setHeader('Set-Cookie', `sid=${exp}.${sign(exp)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${7 * 86400}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
  res.json({ ok: true });
}));
app.post('/api/logout', (req, res) => { res.setHeader('Set-Cookie', 'sid=; HttpOnly; Path=/; Max-Age=0'); res.json({ ok: true }); });
app.get('/api/me', (req, res) => authed(req) ? res.json({ ok: true }) : res.status(401).json({ error: 'Not signed in' }));
app.use('/api', (req, res, next) => authed(req) ? next() : res.status(401).json({ error: 'Not signed in' }));

// ---------- clients & cities ----------
app.get('/api/clients', A(async (req, res) => {
  const [cl, lo] = await Promise.all([col('clients').find({}, { projection: { _id: 0 } }).sort({ name: 1 }).toArray(), col('locations').find({}, { projection: { _id: 0 } }).sort({ id: 1 }).toArray()]);
  const last = new Map((await col('orders').aggregate([{ $match: { status: { $ne: 'Cancelled' } } }, { $group: { _id: '$location_id', d: { $max: '$placed_date' } } }]).toArray()).map(x => [x._id, x.d]));
  res.json(cl.map(c => ({ ...c, locations: lo.filter(l => l.client_id === c.id).map(l => ({ ...l, last_order: last.get(l.id) || null })) })));
}));
app.post('/api/clients', A(async (req, res) => {
  const { name, margin, credit_days } = req.body; if (!name) bad('Client name is required');
  const id = await nextId('clients'); await col('clients').insertOne({ id, name: name.trim(), margin: num(margin), credit_days: num(credit_days) }); res.json({ id });
}));
app.put('/api/clients/:id', A(async (req, res) => {
  const { name, margin, credit_days } = req.body; if (!name) bad('Client name is required');
  await col('clients').updateOne({ id: +req.params.id }, { $set: { name: name.trim(), margin: num(margin), credit_days: num(credit_days) } }); res.json({ ok: true });
}));
app.post('/api/clients/:id/locations', A(async (req, res) => {
  const { city, address = '', pincode = '' } = req.body; if (!city) bad('City is required');
  if (!(await col('clients').findOne({ id: +req.params.id }))) bad('Client not found', 404);
  const id = await nextId('locations'); await col('locations').insertOne({ id, client_id: +req.params.id, city: city.trim(), address, pincode }); res.json({ id });
}));
app.put('/api/locations/:id', A(async (req, res) => {
  const { city, address = '', pincode = '' } = req.body; if (!city) bad('City is required');
  await col('locations').updateOne({ id: +req.params.id }, { $set: { city: city.trim(), address, pincode } }); res.json({ ok: true });
}));

// ---------- products ----------
app.get('/api/products', A(async (req, res) => res.json(await col('products').find({}, { projection: { _id: 0 } }).sort({ size: 1, name: 1 }).toArray())));
app.post('/api/products', A(async (req, res) => {
  const { name, size, mrp } = req.body; if (!name || !size) bad('Name and size are required');
  const id = await nextId('products'); await col('products').insertOne({ id, name: name.trim(), size: size.trim(), mrp: num(mrp), active: true }); res.json({ id });
}));
app.put('/api/products/:id', A(async (req, res) => {
  const { name, size, mrp, active } = req.body; if (!name || !size) bad('Name and size are required');
  await col('products').updateOne({ id: +req.params.id }, { $set: { name: name.trim(), size: size.trim(), mrp: num(mrp), active: active !== false && active !== 'false' } }); res.json({ ok: true });
}));

// ---------- orders ----------
const DELIVERED = ['Delivered', 'Stamped Invoice Received'];
async function enrich(filter = {}) {
  const [orders, clients, locs, docs] = await Promise.all([
    col('orders').find(filter, { projection: { _id: 0 } }).toArray(), col('clients').find().toArray(), col('locations').find().toArray(),
    col('documents').find({}, { projection: { order_id: 1, kind: 1 } }).toArray()]);
  const cm = new Map(clients.map(c => [c.id, c])), lm = new Map(locs.map(l => [l.id, l])), dm = new Map(), t = today();
  docs.forEach(d => dm.set(d.order_id, [...(dm.get(d.order_id) || []), d.kind]));
  return orders.map(o => {
    const c = cm.get(o.client_id) || {}, l = lm.get(o.location_id) || {};
    const paid = (o.payments || []).reduce((a, p) => a + p.amount, 0);
    const due_date = o.delivered_date ? addDays(o.delivered_date, c.credit_days) : null;
    const overdue = !!(due_date && DELIVERED.includes(o.status) && due_date < t && o.order_value - paid > 0);
    return { ...o, client: c.name, credit_days: c.credit_days, margin: c.margin, city: l.city, address: l.address, pincode: l.pincode,
      paid, due_date, overdue, days_overdue: overdue ? daysBetween(t, due_date) : null, docs: dm.get(o.id) || [] };
  });
}
const slim = ({ items, payments, ...o }) => o;

app.get('/api/orders', A(async (req, res) => {
  const c = req.query, f = {};
  if (c.client_id) f.client_id = +c.client_id; if (c.status) f.status = c.status; if (c.payment_status) f.payment_status = c.payment_status;
  if (c.from || c.to) f.placed_date = { ...(c.from && { $gte: c.from }), ...(c.to && { $lte: c.to }) };
  let list = await enrich(f);
  if (c.city) list = list.filter(o => o.city === c.city);
  if (c.overdue) list = list.filter(o => o.overdue);
  list.sort(c.sort === 'overdue' ? (a, b) => (b.days_overdue || 0) - (a.days_overdue || 0) : (a, b) => b.placed_date.localeCompare(a.placed_date) || b.id - a.id);
  res.json(list.map(slim));
}));

app.get('/api/summary', A(async (req, res) => {
  const l = await enrich(), od = l.filter(o => o.overdue);
  res.json({ overdue_count: od.length, overdue_amount: od.reduce((a, o) => a + o.order_value - o.paid, 0),
    open_orders: l.filter(o => !['Cancelled', 'Stamped Invoice Received'].includes(o.status)).length, outstanding: l.filter(o => DELIVERED.includes(o.status) && o.order_value - o.paid > 0).reduce((a, o) => a + o.order_value - o.paid, 0) });
}));

app.get('/api/orders/:id', A(async (req, res) => {
  const o = (await enrich({ id: +req.params.id }))[0]; if (!o) bad('Order not found', 404);
  const prods = new Map((await col('products').find().toArray()).map(p => [p.id, p]));
  o.items = (o.items || []).map((i, n) => ({ id: n, qty: i.qty, name: prods.get(i.product_id)?.name, size: prods.get(i.product_id)?.size, mrp: prods.get(i.product_id)?.mrp }));
  o.payments = [...(o.payments || [])].sort((a, b) => a.paid_date.localeCompare(b.paid_date) || a.id - b.id);
  o.documents = await col('documents').find({ order_id: o.id }, { projection: { _id: 0, kind: 1, filename: 1, uploaded_at: 1 } }).toArray();
  res.json(o);
}));

app.post('/api/orders', A(async (req, res) => {
  const b = req.body, items = (b.items || []).filter(i => +i.qty > 0).map(i => ({ product_id: +i.product_id, qty: +i.qty }));
  if (!items.length) bad('Enter a quantity for at least one product');
  if (b.order_value === '' || b.order_value == null || !(+b.order_value >= 0)) bad('Enter the order value');
  if (!(await col('locations').findOne({ id: +b.location_id, client_id: +b.client_id }))) bad('Select a city that belongs to this client');
  const id = await nextId('orders');
  await col('orders').insertOne({ id, client_id: +b.client_id, location_id: +b.location_id, placed_date: b.placed_date || today(), dispatched_date: null, delivered_date: null,
    status: 'Placed', payment_status: 'Unpaid', order_value: +b.order_value, remarks: b.remarks || '', cancel_reason: null, items, payments: [], created_at: new Date() });
  res.json({ id });
}));

app.post('/api/orders/:id/status', A(async (req, res) => {
  const { status, date, reason } = req.body, id = +req.params.id;
  const o = await col('orders').findOne({ id }); if (!o) bad('Order not found', 404);
  let set;
  if (status === 'Dispatched') {
    if (o.status !== 'Placed') bad('Only a placed order can be dispatched'); if (!date) bad('Enter the dispatch date');
    if (date < o.placed_date) bad('Dispatch date cannot be before the placed date'); set = { status, dispatched_date: date };
  } else if (status === 'Delivered') {
    if (o.status !== 'Dispatched') bad('Only a dispatched order can be delivered'); if (!date) bad('Enter the delivery date');
    if (date < o.dispatched_date) bad('Delivery date cannot be before the dispatch date'); set = { status, delivered_date: date };
  } else if (status === 'Stamped Invoice Received') {
    if (o.status !== 'Delivered') bad('Only a delivered order can be marked stamped invoice received'); set = { status };
  } else if (status === 'Cancelled') {
    if (o.status !== 'Placed') bad('An order can only be cancelled before it is dispatched'); if (!(reason || '').trim()) bad('Enter a cancel reason');
    set = { status, cancel_reason: reason.trim() };
  } else bad('Unknown status');
  await col('orders').updateOne({ id }, { $set: set }); res.json({ ok: true });
}));

app.post('/api/orders/:id/payment', A(async (req, res) => {
  const { status, amount, date, note = '' } = req.body, id = +req.params.id;
  const o = await col('orders').findOne({ id }); if (!o) bad('Order not found', 404);
  if (o.status === 'Cancelled') bad('This order is cancelled');
  if (status === 'Unpaid' || status === 'Posted') await col('orders').updateOne({ id }, { $set: { payment_status: status } });
  else if (status === 'Partially Paid' || status === 'Paid') {
    if (!(+amount > 0)) bad('Enter the amount received'); if (!date) bad('Enter the payment date');
    const paid = (o.payments || []).reduce((a, p) => a + p.amount, 0) + +amount;
    await col('orders').updateOne({ id }, { $push: { payments: { id: await nextId('payments'), amount: +amount, paid_date: date, note } }, $set: { payment_status: paid >= o.order_value ? 'Paid' : 'Partially Paid' } });
  } else bad('Unknown payment status');
  res.json({ ok: true });
}));

app.post('/api/orders/:id/remarks', A(async (req, res) => {
  await col('orders').updateOne({ id: +req.params.id }, { $set: { remarks: req.body.remarks || '' } }); res.json({ ok: true });
}));

// ---------- documents (PO / Invoice / Stamped Invoice) ----------
const KINDS = ['po', 'invoice', 'stamped'];
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
app.post('/api/orders/:id/docs/:kind', upload.single('file'), A(async (req, res) => {
  const id = +req.params.id, { kind } = req.params, f = req.file;
  if (!KINDS.includes(kind)) bad('Unknown document type'); if (!f) bad('Choose a file');
  if (!/^(application\/pdf|image\/)/.test(f.mimetype)) bad('Upload a PDF or an image');
  if (!(await col('orders').findOne({ id }, { projection: { id: 1 } }))) bad('Order not found', 404);
  await col('documents').updateOne({ order_id: id, kind }, { $set: { filename: f.originalname, mime: f.mimetype, data: f.buffer, uploaded_at: new Date() } }, { upsert: true });
  if (kind === 'invoice') await col('orders').updateOne({ id, payment_status: 'Unpaid' }, { $set: { payment_status: 'Posted' } }); // Posted = invoice generated
  res.json({ ok: true });
}));
app.get('/api/orders/:id/docs/:kind', A(async (req, res) => {
  const d = await col('documents').findOne({ order_id: +req.params.id, kind: req.params.kind }); if (!d) bad('Document not found', 404);
  res.setHeader('Content-Type', d.mime);
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(d.filename)}`);
  res.send(Buffer.from(d.data.buffer));
}));

app.use(express.static(__dirname + '/public'));
app.use((e, req, res, next) => res.status(400).json({ error: e.code === 'LIMIT_FILE_SIZE' ? 'File is larger than 5 MB' : e.message }));

// ---------- connect + seed ----------
const FLAVOURS = ['Simple', 'Orange', 'Berries Burst', 'Cranberry', 'Toxic Coffee', 'Intense Coffee', 'Dark Coffee', 'Classic Coffee', 'Hazelnut', 'Blueberry', 'Dryfruit'];
(async () => {
  const mc = new MongoClient(MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  await mc.connect(); db = mc.db(DB_NAME);
  await Promise.all([col('documents').createIndex({ order_id: 1, kind: 1 }, { unique: true }), col('orders').createIndex({ id: 1 }, { unique: true }),
    col('clients').createIndex({ id: 1 }, { unique: true }), col('locations').createIndex({ id: 1 }, { unique: true }), col('products').createIndex({ id: 1 }, { unique: true })]);
  if (!(await col('products').findOne({}))) for (const f of FLAVOURS) for (const s of ['28gm', '55gm']) await col('products').insertOne({ id: await nextId('products'), name: f, size: s, mrp: s === '28gm' ? 50 : 99, active: true });
  // one-time: set default MRPs on products created earlier with MRP 0 (28gm = 50, 55gm = 99)
  if ((await col('settings').updateOne({ _id: 'default_mrp_v1' }, { $set: { done: true } }, { upsert: true })).upsertedCount) {
    await col('products').updateMany({ size: '28gm', mrp: 0 }, { $set: { mrp: 50 } });
    await col('products').updateMany({ size: '55gm', mrp: 0 }, { $set: { mrp: 99 } });
  }
  app.listen(PORT, () => console.log('Dumyum orders running on ' + PORT));
})().catch(e => { console.error(e); process.exit(1); });
