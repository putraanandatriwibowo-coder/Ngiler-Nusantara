require("dotenv").config();
const path = require("path");
const fs = require("fs");
const express = require("express");
const session = require("express-session");
const crypto = require("crypto");

const PORT = process.env.PORT || 3847;
const DATA_DIR = path.join(__dirname, "data");
const STORE_PATH = path.join(DATA_DIR, "store.json");

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

function nowIso() {
  return new Date().toISOString();
}
function todayId() {
  return nowIso().slice(0, 10);
}

function emptyStore() {
  return { waitlist: [], page_views: [], payments: [], events: [], sellers: [], accounts: [], _seq: 0 };
}

function ensureSellersArray() {
  if (!Array.isArray(store.sellers)) store.sellers = [];
}

function loadStore() {
  try {
    if (!fs.existsSync(STORE_PATH)) {
      const s = emptyStore();
      fs.writeFileSync(STORE_PATH, JSON.stringify(s, null, 2), "utf8");
      return s;
    }
    return JSON.parse(fs.readFileSync(STORE_PATH, "utf8"));
  } catch {
    const s = emptyStore();
    fs.writeFileSync(STORE_PATH, JSON.stringify(s, null, 2), "utf8");
    return s;
  }
}

let store = loadStore();
ensureSellersArray();
if (!Array.isArray(store.accounts)) store.accounts = [];

function saveStore() {
  fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), "utf8");
}
function removeDemoSellers() {
  const demoNames = new Set(["Warung Mak Ijah", "Sate Remaja Pak Dul", "Es Dawet Bu Tin"]);
  const before = store.sellers.length;
  store.sellers = store.sellers.filter((s) => !demoNames.has(s.nama_usaha));
  if (store.sellers.length !== before) saveStore();
}
removeDemoSellers();

function nextId() {
  store._seq = (store._seq || 0) + 1;
  return store._seq;
}

const app = express();
if (process.env.NODE_ENV === "production") app.set("trust proxy", 1);
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "geolocation=(), microphone=(), camera=()");
  next();
});
app.use(express.json({ limit: "256kb" }));
app.use(express.urlencoded({ extended: true }));
app.use(
  session({
    name: "ngiler.sid",
    secret: process.env.SESSION_SECRET || "ngiler-dev-secret-ganti-ini",
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 8 * 60 * 60 * 1000, httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production" },
  })
);

function requireAdmin(req, res, next) {
  if (req.session && req.session.admin) return next();
  return res.status(401).json({ error: "Login admin diperlukan" });
}
function requireSeller(req, res, next) {
  if (req.session && req.session.sellerId) return next();
  return res.status(401).json({ error: "Silakan masuk sebagai pemilik warung." });
}
function normalizePhone(v) { return String(v || "").replace(/\D/g, ""); }
function accountForEmail(email) { return store.accounts.find((a) => a.email === email); }
function passwordHash(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}
function verifyPassword(password, account) {
  const actual = Buffer.from(passwordHash(password, account.salt), "hex");
  const expected = Buffer.from(account.passwordHash, "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
function csrfOk(req) {
  const origin = req.get("origin");
  if (!origin) return true;
  try { return new URL(origin).host === req.get("host"); } catch { return false; }
}
function requireSameOrigin(req, res, next) {
  if (!csrfOk(req)) return res.status(403).json({ error: "Permintaan ditolak. Muat ulang halaman dan coba lagi." });
  next();
}
function safeSeller(s) {
  return { id:s.id, nama_usaha:s.nama_usaha, kota:s.kota, jenis_menu:s.jenis_menu,
    harga_kisaran:s.harga_kisaran, jam_jual:s.jam_jual, lokasi:s.lokasi,
    deskripsi:s.deskripsi, whatsapp:s.whatsapp, status:s.status, created_at:s.created_at };
}

const midtransEnabled = !!(process.env.MIDTRANS_SERVER_KEY && process.env.MIDTRANS_CLIENT_KEY);
let snap = null;
if (midtransEnabled) {
  const midtransClient = require("midtrans-client");
  snap = new midtransClient.Snap({
    isProduction: process.env.MIDTRANS_IS_PRODUCTION === "true",
    serverKey: process.env.MIDTRANS_SERVER_KEY,
    clientKey: process.env.MIDTRANS_CLIENT_KEY,
  });
}

app.post("/api/track", (req, res) => {
  const p = String((req.body && req.body.path) || "/").slice(0, 200);
  store.page_views.push({ id: nextId(), path: p, created_at: nowIso() });
  saveStore();
  res.json({ ok: true });
});

app.post("/api/waitlist", (req, res) => {
  const email = String(req.body.email || "")
    .trim()
    .toLowerCase();
  const kota = String(req.body.kota || "").trim() || "Tidak diisi";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return res.status(400).json({ error: "Format email tidak valid" });
  }
  if (store.waitlist.some((w) => w.email === email)) {
    return res.json({ ok: true, message: "Email ini sudah dalam daftar tunggu." });
  }
  store.waitlist.push({ id: nextId(), email, kota, created_at: nowIso() });
  store.events.push({ id: nextId(), kind: "waitlist", detail: email, created_at: nowIso() });
  saveStore();
  return res.json({ ok: true, message: "Terdaftar! Data tersimpan di server." });
});

app.post("/api/subscribe", async (req, res) => {
  return res.status(503).json({ error: "Langganan berbayar belum dibuka. Fitur gratis tetap bisa dipakai; kami akan mengumumkan saat paket berbayar siap." });
  /* Payment flow remains disabled until real premium benefits, public hosting, and live gateway verification are ready.
  const email = String(req.body.email || "")
    .trim()
    .toLowerCase();
  const amount = parseInt(process.env.SUBSCRIPTION_PRICE || "39000", 10);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return res.status(400).json({ error: "Email tidak valid" });
  }
  const orderId = "NN-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
  const pay = {
    id: nextId(),
    order_id: orderId,
    email,
    amount,
    status: "pending",
    payment_type: null,
    midtrans_token: null,
    created_at: nowIso(),
    paid_at: null,
  };
  store.payments.push(pay);
  saveStore();
  if (!snap) {
    pay.status = "demo";
    pay.payment_type = "demo_qris";
    store.events.push({ id: nextId(), kind: "payment_demo", detail: orderId, created_at: nowIso() });
    saveStore();
    return res.json({
      ok: true,
      mode: "demo",
      orderId,
      amount,
      message: "QRIS demo — isi kunci Midtrans di .env untuk pembayaran live.",
    });
  }
  try {
    const base = req.protocol + "://" + req.get("host");
    const parameter = {
      transaction_details: { order_id: orderId, gross_amount: amount },
      customer_details: { email },
      enabled_payments: ["gopay", "shopeepay", "qris", "other_va", "other_qris"],
      callbacks: { finish: base + "/berlangganan.html?status=selesai" },
    };
    const transaction = await snap.createTransaction(parameter);
    pay.midtrans_token = transaction.token;
    saveStore();
    res.json({
      ok: true,
      mode: "midtrans",
      token: transaction.token,
      redirect_url: transaction.redirect_url,
      orderId,
      amount,
    });
  } catch (err) {
    pay.status = "failed";
    saveStore();
    res.status(502).json({ error: "Midtrans gagal", detail: err.message });
  }
});
*/
});

app.post("/api/midtrans/notification", async (req, res) => {
  if (!snap) return res.status(503).end();
  const midtransClient = require("midtrans-client");
  const api = new midtransClient.CoreApi({
    isProduction: process.env.MIDTRANS_IS_PRODUCTION === "true",
    serverKey: process.env.MIDTRANS_SERVER_KEY,
    clientKey: process.env.MIDTRANS_CLIENT_KEY,
  });
  try {
    const status = await api.transaction.notification(req.body);
    const orderId = status.order_id;
    const st = status.transaction_status;
    const payType = status.payment_type;
    const pay = store.payments.find((p) => p.order_id === orderId);
    if (pay) {
      if (st === "capture" || st === "settlement") {
        pay.status = "paid";
        pay.payment_type = payType;
        pay.paid_at = nowIso();
        store.events.push({ id: nextId(), kind: "payment_paid", detail: orderId, created_at: nowIso() });
      } else if (st === "cancel" || st === "expire" || st === "deny") {
        pay.status = st;
      }
      saveStore();
    }
    res.status(200).end();
  } catch {
    res.status(400).end();
  }
});

app.get("/api/payment/status/:orderId", (req, res) => {
  const pay = store.payments.find((p) => p.order_id === req.params.orderId);
  if (!pay) return res.status(404).json({ error: "Tidak ditemukan" });
  res.json(pay);
});

function sellerPublic(s) {
  return {
    id: s.id,
    nama_usaha: s.nama_usaha,
    kota: s.kota,
    jenis_menu: s.jenis_menu,
    harga_kisaran: s.harga_kisaran,
    jam_jual: s.jam_jual,
    lokasi: s.lokasi,
    deskripsi: s.deskripsi,
    whatsapp: s.whatsapp,
    approved_at: s.approved_at,
  };
}

app.post("/api/sellers/register", requireSameOrigin, (req, res) => {
  if (!Array.isArray(store.accounts)) store.accounts = [];
  ensureSellersArray();
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const nama_usaha = String(req.body.nama_usaha || "").trim().slice(0, 120);
  const kota = String(req.body.kota || "").trim().slice(0, 80);
  const jenis_menu = String(req.body.jenis_menu || "").trim().slice(0, 200);
  const lokasi = String(req.body.lokasi || "").trim().slice(0, 200);
  const whatsapp = normalizePhone(req.body.whatsapp).slice(0, 20);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return res.status(400).json({ error: "Masukkan email yang benar." });
  if (password.length < 10 || !/[A-Za-z]/.test(password) || !/[0-9]/.test(password)) return res.status(400).json({ error: "Kata sandi minimal 10 karakter dan harus berisi huruf serta angka." });
  if (accountForEmail(email)) return res.status(409).json({ error: "Email sudah digunakan. Silakan masuk." });
  if (!nama_usaha || !kota || !jenis_menu || !lokasi || whatsapp.length < 9) return res.status(400).json({ error: "Lengkapi nama warung, kota, makanan, lokasi, dan nomor WhatsApp." });
  const salt = crypto.randomBytes(16).toString("hex");
  const account = { id: nextId(), email, salt, passwordHash: passwordHash(password, salt), sellerId: null, created_at: nowIso() };
  const seller = {
    id: nextId(), nama_usaha, nama_pemilik: String(req.body.nama_pemilik || "").trim().slice(0, 80), kota,
    jenis_menu, harga_kisaran: String(req.body.harga_kisaran || "Hubungi penjual").trim().slice(0, 80),
    jam_jual: String(req.body.jam_jual || "Tanya penjual").trim().slice(0, 80), lokasi,
    deskripsi: String(req.body.deskripsi || "").trim().slice(0, 600), whatsapp, email,
    status: "pending", created_at: nowIso(), approved_at: null,
  };
  account.sellerId = seller.id;
  store.accounts.push(account);
  store.sellers.push(seller);
  store.events.push({ id: nextId(), kind: "seller_register", detail: nama_usaha + " | " + kota, created_at: nowIso() });
  saveStore();
  req.session.sellerId = seller.id;
  res.status(201).json({ ok: true, status: seller.status, message: "Akun berhasil dibuat. Warung menunggu pemeriksaan admin." });
});

app.post("/api/sellers/login", requireSameOrigin, (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const account = accountForEmail(email);
  if (!account || !verifyPassword(password, account)) return res.status(401).json({ error: "Email atau kata sandi salah." });
  req.session.sellerId = account.sellerId;
  res.json({ ok: true });
});

app.post("/api/sellers/logout", requireSameOrigin, (req, res) => {
  delete req.session.sellerId;
  res.json({ ok: true });
});

app.get("/api/sellers/me", requireSeller, (req, res) => {
  const seller = store.sellers.find((s) => s.id === req.session.sellerId);
  if (!seller) return res.status(404).json({ error: "Profil warung tidak ditemukan." });
  const account = store.accounts.find((a) => a.sellerId === seller.id);
  res.json({ seller: safeSeller(seller), email: account ? account.email : seller.email });
});

app.put("/api/sellers/me", requireSeller, requireSameOrigin, (req, res) => {
  const seller = store.sellers.find((s) => s.id === req.session.sellerId);
  if (!seller) return res.status(404).json({ error: "Profil warung tidak ditemukan." });
  const fields = { nama_usaha:120, nama_pemilik:80, kota:80, jenis_menu:200, harga_kisaran:80, jam_jual:80, lokasi:200, deskripsi:600 };
  Object.keys(fields).forEach((key) => {
    if (req.body[key] !== undefined) seller[key] = String(req.body[key]).trim().slice(0, fields[key]);
  });
  if (req.body.whatsapp !== undefined) {
    const phone = normalizePhone(req.body.whatsapp).slice(0, 20);
    if (phone.length < 9) return res.status(400).json({ error: "Nomor WhatsApp minimal 9 angka." });
    seller.whatsapp = phone;
  }
  if (!seller.nama_usaha || !seller.kota || !seller.jenis_menu || !seller.lokasi) return res.status(400).json({ error: "Nama warung, kota, makanan, dan lokasi wajib diisi." });
  seller.status = "pending";
  seller.approved_at = null;
  seller.updated_at = nowIso();
  store.events.push({ id: nextId(), kind: "seller_update", detail: seller.nama_usaha, created_at: nowIso() });
  saveStore();
  res.json({ ok: true, message: "Perubahan tersimpan dan menunggu pemeriksaan admin." });
});

app.post("/api/sellers", (req, res) => {
  res.status(410).json({
    error: "Pendaftaran sekarang memakai akun email dan kata sandi.",
    daftar: "/penjual-daftar.html",
    masuk: "/penjual-masuk.html",
  });
});

app.get("/api/sellers", (req, res) => {
  ensureSellersArray();
  const kota = String(req.query.kota || "").trim().toLowerCase();
  let list = store.sellers.filter((s) => s.status === "approved");
  if (kota) list = list.filter((s) => String(s.kota || "").toLowerCase().includes(kota));
  list = list.sort((a, b) => (b.approved_at || "").localeCompare(a.approved_at || ""));
  res.json({ ok: true, total: list.length, sellers: list.map(sellerPublic) });
});

app.get("/api/sellers/kota", (req, res) => {
  ensureSellersArray();
  const map = {};
  store.sellers
    .filter((s) => s.status === "approved")
    .forEach((s) => {
      const k = s.kota || "Lainnya";
      map[k] = (map[k] || 0) + 1;
    });
  const kotas = Object.entries(map)
    .map(([kota, c]) => ({ kota, c }))
    .sort((a, b) => b.c - a.c);
  res.json({ ok: true, kotas });
});

app.post("/api/admin/sellers/:id/status", requireAdmin, (req, res) => {
  ensureSellersArray();
  const id = parseInt(req.params.id, 10);
  const status = String((req.body && req.body.status) || "").toLowerCase();
  if (!["approved", "rejected", "pending"].includes(status)) {
    return res.status(400).json({ error: "Status harus approved, rejected, atau pending." });
  }
  const row = store.sellers.find((s) => s.id === id);
  if (!row) return res.status(404).json({ error: "Penjual tidak ditemukan." });
  row.status = status;
  row.approved_at = status === "approved" ? nowIso() : null;
  store.events.push({ id: nextId(), kind: "seller_" + status, detail: row.nama_usaha, created_at: nowIso() });
  saveStore();
  res.json({ ok: true, seller: safeSeller(row) });
});

app.post("/api/admin/login", requireSameOrigin, (req, res) => {
  const pwd = process.env.ADMIN_PASSWORD || "admin123";
  if (req.body.password === pwd) {
    req.session.admin = true;
    return res.json({ ok: true });
  }
  res.status(401).json({ error: "Password salah" });
});

app.post("/api/admin/logout", (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get("/api/admin/stats", requireAdmin, (req, res) => {
  store = loadStore();
  const today = todayId();
  const paidRows = store.payments.filter((p) => p.status === "paid");
  const byKotaMap = {};
  store.waitlist.forEach((w) => {
    const k = w.kota || "Tidak diisi";
    byKotaMap[k] = (byKotaMap[k] || 0) + 1;
  });
  ensureSellersArray();
  const sellersPending = store.sellers.filter((s) => s.status === "pending").length;
  const sellersApproved = store.sellers.filter((s) => s.status === "approved").length;
  res.json({
    waitlist: store.waitlist.length,
    views: store.page_views.length,
    viewsToday: store.page_views.filter((v) => v.created_at && v.created_at.slice(0, 10) === today).length,
    paidCount: paidRows.length,
    revenue: paidRows.reduce((s, p) => s + (p.amount || 0), 0),
    pending: store.payments.filter((p) => p.status === "pending").length,
    demo: store.payments.filter((p) => p.status === "demo").length,
    sellersPending,
    sellersApproved,
    byKota: Object.entries(byKotaMap)
      .map(([kota, c]) => ({ kota, c }))
      .sort((a, b) => b.c - a.c)
      .slice(0, 15),
    recentWait: [...store.waitlist].sort((a, b) => b.id - a.id).slice(0, 20),
    recentPay: [...store.payments].sort((a, b) => b.id - a.id).slice(0, 20),
    recentSellers: [...store.sellers].sort((a, b) => b.id - a.id).slice(0, 40),
    recentEvents: [...store.events].sort((a, b) => b.id - a.id).slice(0, 30),
    viewsByDay: [],
    midtransEnabled,
  });
});

app.get("/api/admin/export/waitlist.csv", requireAdmin, (req, res) => {
  const rows = [...store.waitlist].sort((a, b) => a.id - b.id);
  const csv = "email,kota,created_at\n" + rows.map((r) => `${r.email},${r.kota},${r.created_at}`).join("\n");
  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", "attachment; filename=waitlist-ngiler-nusantara.csv");
  res.send(csv);
});

app.use(express.static(path.join(__dirname, "public")));

app.listen(PORT, () => {
  console.log("");
  console.log("  === BERHASIL ===");
  console.log("  Situs: http://localhost:" + PORT);
  console.log("  Admin: http://localhost:" + PORT + "/admin.html");
  console.log("  Daftar warung: http://localhost:" + PORT + "/penjual-daftar.html");
  console.log("  Masuk pemilik: http://localhost:" + PORT + "/penjual-masuk.html");
  console.log("  Biarkan jendela ini terbuka.");
  console.log("");
  const ap = process.env.ADMIN_PASSWORD || "admin123";
  if (ap === "admin123" || ap.length < 12) console.log("  PERINGATAN: Ganti ADMIN_PASSWORD dan SESSION_SECRET di file .env sebelum dibuka ke internet.");
  if (!midtransEnabled) console.log("  (Pembayaran berlangganan belum dibuka. Situs gratis untuk didemo.)")
});
