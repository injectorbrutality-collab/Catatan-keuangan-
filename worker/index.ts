import { Hono } from "hono";
import { cors } from "hono/cors";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, desc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { users, sessions, wallets, categories, transactions, transfers } from "./schema";

type Bindings = { DB: D1Database; FILES: R2Bucket; ASSETS: Fetcher; APP_ORIGIN?: string; SESSION_SECRET?: string };
type Variables = { user: { id: string; email: string; name: string } };
const app = new Hono<{ Bindings: Bindings; Variables: Variables }>();
const dbFor = (env: Bindings) => drizzle(env.DB);
const uid = () => crypto.randomUUID();
const jsonError = (c: any, message: string, status = 400) => c.json({ error: message }, status);

async function hashPassword(password: string) {
  const data = new TextEncoder().encode(password);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", data, "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({name:"PBKDF2", salt, iterations:310000, hash:"SHA-256"}, key, 256);
  const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
  return `pbkdf2$310000$${b64(salt)}$${b64(new Uint8Array(bits))}`;
}
async function verifyPassword(password: string, stored: string) {
  const [kind, iter, salt64, hash64] = stored.split("$");
  if (kind !== "pbkdf2" || !iter || !salt64 || !hash64) return false;
  const salt = Uint8Array.from(atob(salt64), x => x.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({name:"PBKDF2", salt, iterations:Number(iter), hash:"SHA-256"}, key, 256);
  const actual = Uint8Array.from(new Uint8Array(bits));
  const expected = Uint8Array.from(atob(hash64), x => x.charCodeAt(0));
  if (actual.length !== expected.length) return false;
  let diff = 0; for (let i=0;i<actual.length;i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}
app.use("*", async (c,next)=>{await next();c.header("X-Content-Type-Options","nosniff");c.header("Referrer-Policy","strict-origin-when-cross-origin");c.header("X-Frame-Options","DENY");c.header("Permissions-Policy","camera=(), microphone=(), geolocation=()");});
app.use("/api/*", cors({ origin: (origin, c) => (c.env.APP_ORIGIN && origin === c.env.APP_ORIGIN) ? origin : (origin === "http://localhost:5173" ? origin : ""), credentials: true, allowMethods:["GET","POST","PATCH","DELETE","OPTIONS"], allowHeaders:["Content-Type"] }));
app.use("/api/*", async (c, next) => {
  const origin=c.req.header("Origin"), allowed=c.env.APP_ORIGIN||"http://localhost:5173";
  if(origin && origin!==allowed && origin!=="http://localhost:5173") return jsonError(c,"Origin tidak diizinkan.",403);
  if (c.req.path === "/api/auth/register" || c.req.path === "/api/auth/login" || c.req.path === "/api/health") return next();
  const token = getCookie(c, "cu_session");
  if (!token) return jsonError(c, "Silakan login terlebih dahulu.", 401);
  const db = dbFor(c.env);
  const rows = await db.select({id:users.id,email:users.email,name:users.name})
    .from(sessions).innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.id, token), sql`${sessions.expiresAt} > ${new Date().toISOString()}`)).limit(1);
  if (!rows[0]) return jsonError(c, "Sesi tidak valid atau kedaluwarsa.", 401);
  c.set("user", rows[0]); await next();
});
app.get("/api/health", c => c.json({ ok:true, app:"CATAT UANG" }));
app.post("/api/auth/register", zValidator("json", z.object({
  name:z.string().min(2).max(80), email:z.string().email().max(190), password:z.string().min(10).max(128)
})), async c => {
  const input = c.req.valid("json"); const db = dbFor(c.env);
  const exists = await db.select({id:users.id}).from(users).where(eq(users.email,input.email.toLowerCase())).limit(1);
  if (exists.length) return jsonError(c,"Email sudah terdaftar.",409);
  const id=uid(); const walletId=uid();
  await db.insert(users).values({id,email:input.email.toLowerCase(),name:input.name,passwordHash:await hashPassword(input.password)});
  await db.insert(wallets).values({id:walletId,userId:id,name:"Tunai",type:"cash",openingBalance:0});
  const defaults = [
    ["Gaji","income"],["Bisnis","income"],["Bonus","income"],["Lainnya","income"],
    ["Makanan","expense"],["Transportasi","expense"],["Belanja","expense"],["Tagihan","expense"],["Kesehatan","expense"],["Hiburan","expense"],["Lainnya","expense"]
  ] as const;
  for (const [name,type] of defaults) await db.insert(categories).values({id:uid(),userId:id,name,type});
  const sid=uid(); const expires=new Date(Date.now()+1000*60*60*24*14).toISOString();
  await db.insert(sessions).values({id:sid,userId:id,expiresAt:expires});
  setCookie(c,"cu_session",sid,{httpOnly:true,secure:new URL(c.req.url).protocol === "https:",sameSite:"Lax",path:"/",expires:new Date(expires)});
  return c.json({user:{id,email:input.email.toLowerCase(),name:input.name}},201);
});
app.post("/api/auth/login", zValidator("json", z.object({email:z.string().email(),password:z.string().min(1)})), async c => {
  const input=c.req.valid("json"); const db=dbFor(c.env);
  const row=await db.select().from(users).where(eq(users.email,input.email.toLowerCase())).limit(1);
  if (!row[0] || !(await verifyPassword(input.password,row[0].passwordHash))) return jsonError(c,"Email atau password salah.",401);
  const sid=uid(); const expires=new Date(Date.now()+1000*60*60*24*14).toISOString();
  await db.insert(sessions).values({id:sid,userId:row[0].id,expiresAt:expires});
  setCookie(c,"cu_session",sid,{httpOnly:true,secure:new URL(c.req.url).protocol === "https:",sameSite:"Lax",path:"/",expires:new Date(expires)});
  return c.json({user:{id:row[0].id,email:row[0].email,name:row[0].name}});
});
app.post("/api/auth/logout", async c => {
  const sid=getCookie(c,"cu_session"); if(sid) await dbFor(c.env).delete(sessions).where(eq(sessions.id,sid));
  deleteCookie(c,"cu_session",{path:"/"}); return c.json({ok:true});
});
app.get("/api/auth/me", async c => c.json({user:c.get("user")}));
app.get("/api/wallets", async c => {
  const user=c.get("user"); const db=dbFor(c.env);
  const list=await db.select().from(wallets).where(eq(wallets.userId,user.id));
  const tx=await db.select({walletId:transactions.walletId,type:transactions.type,amount:transactions.amount}).from(transactions).where(eq(transactions.userId,user.id));
  const tr=await db.select().from(transfers).where(eq(transfers.userId,user.id));
  return c.json(list.map(w=>({ ...w, balance:w.openingBalance + tx.filter(t=>t.walletId===w.id).reduce((s,t)=>s+(t.type==="income"?t.amount:-t.amount),0) + tr.filter(t=>t.toWalletId===w.id).reduce((s,t)=>s+t.amount,0) - tr.filter(t=>t.fromWalletId===w.id).reduce((s,t)=>s+t.amount,0) })));
});
app.post("/api/wallets", zValidator("json",z.object({name:z.string().min(1).max(60),type:z.enum(["cash","bank","ewallet"]),openingBalance:z.number().int().min(0).max(100000000000)})), async c=>{
  const v=c.req.valid("json"), id=uid(), user=c.get("user");
  await dbFor(c.env).insert(wallets).values({id,userId:user.id,...v}); return c.json({id,...v},201);
});
app.get("/api/categories", async c=>c.json(await dbFor(c.env).select().from(categories).where(sql`${categories.userId} IS NULL OR ${categories.userId} = ${c.get("user").id}`)));
app.post("/api/categories",zValidator("json",z.object({name:z.string().min(1).max(50),type:z.enum(["income","expense"])})),async c=>{const v=c.req.valid("json"),id=uid();await dbFor(c.env).insert(categories).values({id,userId:c.get("user").id,...v});return c.json({id,...v},201);});
app.delete("/api/categories/:id",async c=>{const user=c.get("user"),id=c.req.param("id");await c.env.DB.prepare("UPDATE transactions SET category_id=NULL WHERE user_id=? AND category_id=?").bind(user.id,id).run();await c.env.DB.prepare("DELETE FROM budgets WHERE user_id=? AND category_id=?").bind(user.id,id).run();await c.env.DB.prepare("DELETE FROM categories WHERE id=? AND user_id=?").bind(id,user.id).run();return c.json({ok:true});});
app.get("/api/transactions", async c=>{
  const user=c.get("user"); const rows=await dbFor(c.env).select().from(transactions).where(eq(transactions.userId,user.id)).orderBy(desc(transactions.occurredAt)).limit(200);
  return c.json(rows);
});
app.post("/api/transactions", zValidator("json",z.object({
  walletId:z.string().uuid(),categoryId:z.string().uuid().nullable().optional(),type:z.enum(["income","expense"]),
  amount:z.number().int().positive().max(100000000000),note:z.string().max(500).optional(),occurredAt:z.string().min(10).max(30)
})), async c=>{
  const v=c.req.valid("json"), user=c.get("user"), db=dbFor(c.env);
  const w=await db.select({id:wallets.id}).from(wallets).where(and(eq(wallets.id,v.walletId),eq(wallets.userId,user.id))).limit(1);
  if(!w[0]) return jsonError(c,"Dompet tidak ditemukan.",404);
  if(v.categoryId){const cat=await db.select({id:categories.id}).from(categories).where(and(eq(categories.id,v.categoryId),sql`(${categories.userId} IS NULL OR ${categories.userId} = ${user.id})`)).limit(1); if(!cat[0]) return jsonError(c,"Kategori tidak valid.",400);}
  const id=uid(); await db.insert(transactions).values({id,userId:user.id,walletId:v.walletId,categoryId:v.categoryId??null,type:v.type,amount:v.amount,note:v.note??null,occurredAt:v.occurredAt});
  return c.json({id,...v},201);
});
app.patch("/api/transactions/:id", zValidator("json",z.object({
  walletId:z.string().uuid(),categoryId:z.string().uuid().nullable().optional(),type:z.enum(["income","expense"]),
  amount:z.number().int().positive().max(100000000000),note:z.string().max(500).optional(),occurredAt:z.string().min(10).max(30)
})), async c=>{
  const v=c.req.valid("json"), user=c.get("user"), db=dbFor(c.env), id=c.req.param("id");
  const owned=await db.select({id:wallets.id}).from(wallets).where(and(eq(wallets.id,v.walletId),eq(wallets.userId,user.id))).limit(1);
  if(!owned[0]) return jsonError(c,"Dompet tidak ditemukan.",404);
  if(v.categoryId){const cat=await db.select({id:categories.id}).from(categories).where(and(eq(categories.id,v.categoryId),sql`(${categories.userId} IS NULL OR ${categories.userId} = ${user.id})`)).limit(1);if(!cat[0])return jsonError(c,"Kategori tidak valid.",400);}
  const existing=await db.select({id:transactions.id}).from(transactions).where(and(eq(transactions.id,id),eq(transactions.userId,user.id))).limit(1);if(!existing[0])return jsonError(c,"Transaksi tidak ditemukan.",404);
  await db.update(transactions).set({walletId:v.walletId,categoryId:v.categoryId??null,type:v.type,amount:v.amount,note:v.note??null,occurredAt:v.occurredAt}).where(and(eq(transactions.id,id),eq(transactions.userId,user.id)));
  return c.json({ok:true});
});
app.delete("/api/transactions/:id", async c=>{
  const user=c.get("user"); const id=c.req.param("id");
  const result=await dbFor(c.env).delete(transactions).where(and(eq(transactions.id,id),eq(transactions.userId,user.id)));
  return c.json({ok:true});
});
app.post("/api/transfers", zValidator("json",z.object({fromWalletId:z.string().uuid(),toWalletId:z.string().uuid(),amount:z.number().int().positive(),note:z.string().max(500).optional(),occurredAt:z.string().min(10)})),async c=>{
  const v=c.req.valid("json"), user=c.get("user"), db=dbFor(c.env);
  if(v.fromWalletId===v.toWalletId) return jsonError(c,"Dompet asal dan tujuan harus berbeda.");
  const owned=await db.select({id:wallets.id}).from(wallets).where(and(eq(wallets.userId,user.id),sql`${wallets.id} IN (${v.fromWalletId},${v.toWalletId})`));
  if(owned.length!==2) return jsonError(c,"Dompet tidak ditemukan.",404);
  const source=await c.env.DB.prepare(`SELECT w.opening_balance
    + COALESCE((SELECT SUM(CASE WHEN t.type='income' THEN t.amount ELSE -t.amount END) FROM transactions t WHERE t.wallet_id=w.id AND t.user_id=w.user_id),0)
    + COALESCE((SELECT SUM(x.amount) FROM transfers x WHERE x.to_wallet_id=w.id AND x.user_id=w.user_id),0)
    - COALESCE((SELECT SUM(x.amount) FROM transfers x WHERE x.from_wallet_id=w.id AND x.user_id=w.user_id),0) AS balance
    FROM wallets w WHERE w.id=? AND w.user_id=?`).bind(v.fromWalletId,user.id).first<{balance:number}>();
  if(!source || source.balance < v.amount) return jsonError(c,"Saldo dompet asal tidak mencukupi.",400);
  const id=uid(); await db.insert(transfers).values({id,userId:user.id,...v,note:v.note??null}); return c.json({id,...v},201);
});
app.get("/api/dashboard", async c=>{
  const user=c.get("user"), db=dbFor(c.env);
  const tx=await db.select().from(transactions).where(eq(transactions.userId,user.id));
  const ws=await db.select().from(wallets).where(eq(wallets.userId,user.id));
  const trs=await db.select().from(transfers).where(eq(transfers.userId,user.id));
  const income=tx.filter(t=>t.type==="income").reduce((s,t)=>s+t.amount,0);
  const expense=tx.filter(t=>t.type==="expense").reduce((s,t)=>s+t.amount,0);
  const transferNet=trs.reduce((s,t)=>s+t.amount,0);
  const balance=ws.reduce((sum,w)=>sum+w.openingBalance,0)+income-expense;
  return c.json({balance,income,expense,net:income-expense,transactionCount:tx.length,transferCount:trs.length});
});
// Budgets
app.get("/api/budgets", async c=>{
  const user=c.get("user");
  const rows=await c.env.DB.prepare(`SELECT b.*, c.name AS category_name,
    COALESCE((SELECT SUM(t.amount) FROM transactions t WHERE t.user_id=b.user_id AND (b.category_id IS NULL OR t.category_id=b.category_id) AND t.type='expense' AND substr(t.occurred_at,1,7)=b.month),0) AS spent
    FROM budgets b LEFT JOIN categories c ON c.id=b.category_id WHERE b.user_id=? ORDER BY b.month DESC`).bind(user.id).all();
  return c.json(rows.results);
});
app.post("/api/budgets", zValidator("json",z.object({categoryId:z.string().uuid().nullable().optional(),month:z.string().regex(/^\d{4}-\d{2}$/),amount:z.number().int().positive().max(100000000000)})),async c=>{
  const v=c.req.valid("json"), user=c.get("user"), id=uid();
  if(v.categoryId){const cat=await c.env.DB.prepare("SELECT id FROM categories WHERE id=? AND user_id=? AND type='expense'").bind(v.categoryId,user.id).first();if(!cat)return jsonError(c,"Kategori tidak valid.",400);}
  await c.env.DB.prepare("INSERT INTO budgets(id,user_id,category_id,month,amount) VALUES(?,?,?,?,?) ON CONFLICT(id) DO NOTHING").bind(id,user.id,v.categoryId??null,v.month,v.amount).run();
  return c.json({id,...v},201);
});
app.delete("/api/budgets/:id",async c=>{await c.env.DB.prepare("DELETE FROM budgets WHERE id=? AND user_id=?").bind(c.req.param("id"),c.get("user").id).run();return c.json({ok:true});});
// Debts and receivables
app.get("/api/debts",async c=>{const r=await c.env.DB.prepare("SELECT * FROM debts WHERE user_id=? ORDER BY created_at DESC").bind(c.get("user").id).all();return c.json(r.results);});
app.post("/api/debts",zValidator("json",z.object({person:z.string().min(1).max(100),type:z.enum(["debt","receivable"]),amount:z.number().int().positive().max(100000000000),dueDate:z.string().optional(),note:z.string().max(500).optional()})),async c=>{
 const v=c.req.valid("json"),id=uid();await c.env.DB.prepare("INSERT INTO debts(id,user_id,person,type,amount,paid_amount,due_date,note) VALUES(?,?,?,?,?,0,?,?)").bind(id,c.get("user").id,v.person,v.type,v.amount,v.dueDate??null,v.note??null).run();return c.json({id,...v,paidAmount:0},201);
});
app.post("/api/debts/:id/payments",zValidator("json",z.object({amount:z.number().int().positive().max(100000000000),paidAt:z.string().min(10).max(30).optional(),note:z.string().max(300).optional()})),async c=>{
 const v=c.req.valid("json"),user=c.get("user"),id=c.req.param("id"),debt=await c.env.DB.prepare("SELECT amount,paid_amount FROM debts WHERE id=? AND user_id=?").bind(id,user.id).first<{amount:number;paid_amount:number}>();
 if(!debt)return jsonError(c,"Catatan utang/piutang tidak ditemukan.",404);if(debt.paid_amount+v.amount>debt.amount)return jsonError(c,"Pembayaran melebihi sisa tagihan.",400);
 const paymentId=uid();await c.env.DB.batch([c.env.DB.prepare("INSERT INTO debt_payments(id,debt_id,user_id,amount,paid_at,note) VALUES(?,?,?,?,?,?)").bind(paymentId,id,user.id,v.amount,v.paidAt??new Date().toISOString(),v.note??null),c.env.DB.prepare("UPDATE debts SET paid_amount=paid_amount+? WHERE id=? AND user_id=?").bind(v.amount,id,user.id)]);return c.json({id:paymentId,...v},201);
});
app.delete("/api/debts/:id",async c=>{await c.env.DB.prepare("DELETE FROM debts WHERE id=? AND user_id=?").bind(c.req.param("id"),c.get("user").id).run();return c.json({ok:true});});
// Savings goals
app.get("/api/savings",async c=>{const r=await c.env.DB.prepare("SELECT * FROM savings_goals WHERE user_id=? ORDER BY created_at DESC").bind(c.get("user").id).all();return c.json(r.results);});
app.post("/api/savings",zValidator("json",z.object({name:z.string().min(1).max(100),targetAmount:z.number().int().positive().max(100000000000),targetDate:z.string().optional()})),async c=>{const v=c.req.valid("json"),id=uid();await c.env.DB.prepare("INSERT INTO savings_goals(id,user_id,name,target_amount,saved_amount,target_date) VALUES(?,?,?, ?,0,?)").bind(id,c.get("user").id,v.name,v.targetAmount,v.targetDate??null).run();return c.json({id,...v,savedAmount:0},201);});
app.post("/api/savings/:id/contributions",zValidator("json",z.object({amount:z.number().int().positive().max(100000000000),note:z.string().max(300).optional()})),async c=>{const v=c.req.valid("json"),user=c.get("user"),id=c.req.param("id"),goal=await c.env.DB.prepare("SELECT id FROM savings_goals WHERE id=? AND user_id=?").bind(id,user.id).first();if(!goal)return jsonError(c,"Target tabungan tidak ditemukan.",404);const contributionId=uid();await c.env.DB.batch([c.env.DB.prepare("INSERT INTO savings_contributions(id,goal_id,user_id,amount,note) VALUES(?,?,?,?,?)").bind(contributionId,id,user.id,v.amount,v.note??null),c.env.DB.prepare("UPDATE savings_goals SET saved_amount=saved_amount+? WHERE id=? AND user_id=?").bind(v.amount,id,user.id)]);return c.json({id:contributionId,...v},201);});
app.delete("/api/savings/:id",async c=>{await c.env.DB.prepare("DELETE FROM savings_goals WHERE id=? AND user_id=?").bind(c.req.param("id"),c.get("user").id).run();return c.json({ok:true});});
// Private R2 attachments
app.post("/api/uploads",async c=>{
 const user=c.get("user"),form=await c.req.formData(),file=form.get("file");if(!(file instanceof File))return jsonError(c,"File tidak ditemukan.");
 if(file.size>5*1024*1024)return jsonError(c,"Ukuran maksimal 5 MB.");const allowed=["image/jpeg","image/png","image/webp","application/pdf"];if(!allowed.includes(file.type))return jsonError(c,"Format file tidak didukung.");
 const key=`${user.id}/${uid()}`;await c.env.FILES.put(key,file.stream(),{httpMetadata:{contentType:file.type}});return c.json({key,name:file.name,size:file.size,type:file.type},201);
});
app.get("/api/uploads/:owner/:fileId",async c=>{const user=c.get("user"),owner=c.req.param("owner"),fileId=c.req.param("fileId");if(owner!==user.id)return jsonError(c,"Akses ditolak.",403);const key=`${owner}/${fileId}`;const obj=await c.env.FILES.get(key);if(!obj)return jsonError(c,"File tidak ditemukan.",404);return new Response(obj.body,{headers:{"Content-Type":obj.httpMetadata?.contentType||"application/octet-stream","Cache-Control":"private, no-store"}});});
app.get("/api/reports/export.csv",async c=>{
 const user=c.get("user"),rows=await c.env.DB.prepare(`SELECT t.occurred_at,t.type,t.amount,t.note,w.name AS wallet,c.name AS category FROM transactions t JOIN wallets w ON w.id=t.wallet_id LEFT JOIN categories c ON c.id=t.category_id WHERE t.user_id=? ORDER BY t.occurred_at DESC`).bind(user.id).all<any>();
 const esc=(v:any)=>`"${String(v??"").replace(/"/g,'""')}"`;const csv=["Tanggal,Jenis,Nominal,Catatan,Dompet,Kategori",...rows.results.map((r:any)=>[r.occurred_at,r.type,r.amount,r.note,r.wallet,r.category].map(esc).join(","))].join("\n");
 return new Response(csv,{headers:{"Content-Type":"text/csv; charset=utf-8","Content-Disposition":"attachment; filename=catat-uang-transaksi.csv","Cache-Control":"no-store"}});
});
app.get("/api/reports/monthly", async c=>{
  const user=c.get("user");
  const rows=await dbFor(c.env).select().from(transactions).where(eq(transactions.userId,user.id)).orderBy(transactions.occurredAt);
  const map=new Map<string,{month:string,income:number,expense:number}>();
  for(const r of rows){const month=r.occurredAt.slice(0,7);const item=map.get(month)??{month,income:0,expense:0};item[r.type as "income"|"expense"]+=r.amount;map.set(month,item);}
  return c.json([...map.values()]);
});

// Editable resources and complete transfer history
app.patch("/api/wallets/:id", zValidator("json",z.object({name:z.string().min(1).max(60),type:z.enum(["cash","bank","ewallet"]),openingBalance:z.number().int().min(0).max(100000000000)})),async c=>{
 const v=c.req.valid("json"),u=c.get("user");const r=await c.env.DB.prepare("UPDATE wallets SET name=?,type=?,opening_balance=? WHERE id=? AND user_id=?").bind(v.name,v.type,v.openingBalance,c.req.param("id"),u.id).run();if(!r.meta.changes)return jsonError(c,"Dompet tidak ditemukan.",404);return c.json({ok:true});
});
app.delete("/api/wallets/:id",async c=>{
 const u=c.get("user"),id=c.req.param("id");const exists=await c.env.DB.prepare("SELECT id FROM wallets WHERE id=? AND user_id=?").bind(id,u.id).first();if(!exists)return jsonError(c,"Dompet tidak ditemukan.",404);
 await c.env.DB.batch([c.env.DB.prepare("DELETE FROM transactions WHERE wallet_id=? AND user_id=?").bind(id,u.id),c.env.DB.prepare("DELETE FROM transfers WHERE (from_wallet_id=? OR to_wallet_id=?) AND user_id=?").bind(id,id,u.id),c.env.DB.prepare("DELETE FROM wallets WHERE id=? AND user_id=?").bind(id,u.id)]);return c.json({ok:true});
});
app.patch("/api/categories/:id",zValidator("json",z.object({name:z.string().min(1).max(50),type:z.enum(["income","expense"])})),async c=>{const v=c.req.valid("json"),u=c.get("user"),r=await c.env.DB.prepare("UPDATE categories SET name=?,type=? WHERE id=? AND user_id=?").bind(v.name,v.type,c.req.param("id"),u.id).run();if(!r.meta.changes)return jsonError(c,"Kategori tidak ditemukan.",404);return c.json({ok:true});});
app.get("/api/transfers",async c=>{const r=await c.env.DB.prepare("SELECT x.*, a.name AS from_name, b.name AS to_name FROM transfers x JOIN wallets a ON a.id=x.from_wallet_id JOIN wallets b ON b.id=x.to_wallet_id WHERE x.user_id=? ORDER BY x.occurred_at DESC").bind(c.get("user").id).all();return c.json(r.results);});
app.delete("/api/transfers/:id",async c=>{const r=await c.env.DB.prepare("DELETE FROM transfers WHERE id=? AND user_id=?").bind(c.req.param("id"),c.get("user").id).run();if(!r.meta.changes)return jsonError(c,"Transfer tidak ditemukan.",404);return c.json({ok:true});});
app.patch("/api/budgets/:id",zValidator("json",z.object({categoryId:z.string().uuid().nullable().optional(),month:z.string().regex(/^\d{4}-\d{2}$/),amount:z.number().int().positive().max(100000000000)})),async c=>{const v=c.req.valid("json"),r=await c.env.DB.prepare("UPDATE budgets SET category_id=?,month=?,amount=? WHERE id=? AND user_id=?").bind(v.categoryId??null,v.month,v.amount,c.req.param("id"),c.get("user").id).run();if(!r.meta.changes)return jsonError(c,"Anggaran tidak ditemukan.",404);return c.json({ok:true});});
app.patch("/api/debts/:id",zValidator("json",z.object({person:z.string().min(1).max(100),type:z.enum(["debt","receivable"]),amount:z.number().int().positive().max(100000000000),dueDate:z.string().nullable().optional(),note:z.string().max(500).nullable().optional()})),async c=>{const v=c.req.valid("json"),u=c.get("user"),old=await c.env.DB.prepare("SELECT paid_amount FROM debts WHERE id=? AND user_id=?").bind(c.req.param("id"),u.id).first<{paid_amount:number}>();if(!old)return jsonError(c,"Catatan tidak ditemukan.",404);if(v.amount<old.paid_amount)return jsonError(c,"Nominal tidak boleh kurang dari jumlah yang sudah dibayar.");await c.env.DB.prepare("UPDATE debts SET person=?,type=?,amount=?,due_date=?,note=? WHERE id=? AND user_id=?").bind(v.person,v.type,v.amount,v.dueDate??null,v.note??null,c.req.param("id"),u.id).run();return c.json({ok:true});});
app.patch("/api/savings/:id",zValidator("json",z.object({name:z.string().min(1).max(100),targetAmount:z.number().int().positive().max(100000000000),targetDate:z.string().nullable().optional()})),async c=>{const v=c.req.valid("json"),u=c.get("user"),old=await c.env.DB.prepare("SELECT saved_amount FROM savings_goals WHERE id=? AND user_id=?").bind(c.req.param("id"),u.id).first<{saved_amount:number}>();if(!old)return jsonError(c,"Target tidak ditemukan.",404);if(v.targetAmount<old.saved_amount)return jsonError(c,"Target tidak boleh kurang dari dana terkumpul.");await c.env.DB.prepare("UPDATE savings_goals SET name=?,target_amount=?,target_date=? WHERE id=? AND user_id=?").bind(v.name,v.targetAmount,v.targetDate??null,c.req.param("id"),u.id).run();return c.json({ok:true});});
// Full account backup. Export contains only the authenticated account's records.
app.get("/api/backup",async c=>{const u=c.get("user");const tables=["wallets","categories","transactions","transfers","budgets","debts","debt_payments","savings_goals","savings_contributions"];const data:any={format:"CATAT-UANG-BACKUP",version:1,createdAt:new Date().toISOString(),data:{}};for(const table of tables){const r=await c.env.DB.prepare(`SELECT * FROM ${table} WHERE user_id=?`).bind(u.id).all();data.data[table]=r.results;}return new Response(JSON.stringify(data,null,2),{headers:{"Content-Type":"application/json; charset=utf-8","Content-Disposition":"attachment; filename=catat-uang-backup.json","Cache-Control":"no-store"}});});
app.post("/api/backup/restore",async c=>{const u=c.get("user");const length=Number(c.req.header("Content-Length")||0);if(length>12*1024*1024)return jsonError(c,"Ukuran backup maksimal 12 MB.",413);const body=await c.req.json<any>().catch(()=>null);if(!body||body.format!=="CATAT-UANG-BACKUP"||body.version!==1||!body.data||typeof body.data!=="object")return jsonError(c,"Format backup tidak valid.");const names=["wallets","categories","transactions","transfers","budgets","debts","debt_payments","savings_goals","savings_contributions"];const max=10000;let total=0;for(const n of names){const rows=body.data[n]??[];if(!Array.isArray(rows))return jsonError(c,`Data ${n} tidak valid.`);total+=rows.length;if(total>max)return jsonError(c,"Backup terlalu besar (maksimal 10.000 baris).");for(const row of rows)if(!row||typeof row.id!=="string"||row.user_id!==u.id)return jsonError(c,"Backup tidak cocok dengan akun yang sedang login.");}
 const stmts:any[]=[];for(const t of ["debt_payments","savings_contributions","transactions","transfers","budgets","debts","savings_goals","categories","wallets"])stmts.push(c.env.DB.prepare(`DELETE FROM ${t} WHERE user_id=?`).bind(u.id));
 const cols:any={wallets:["id","user_id","name","type","opening_balance","created_at"],categories:["id","user_id","name","type","created_at"],transactions:["id","user_id","wallet_id","category_id","type","amount","note","occurred_at","created_at"],transfers:["id","user_id","from_wallet_id","to_wallet_id","amount","note","occurred_at"],budgets:["id","user_id","category_id","month","amount"],debts:["id","user_id","person","type","amount","paid_amount","due_date","note"],debt_payments:["id","debt_id","user_id","amount","paid_at","note"],savings_goals:["id","user_id","name","target_amount","saved_amount","target_date"],savings_contributions:["id","goal_id","user_id","amount","note","created_at"]};
 for(const t of names)for(const row of body.data[t]??[]){const cset=cols[t].filter((k:string)=>row[k]!==undefined);if(!cset.length)continue;stmts.push(c.env.DB.prepare(`INSERT INTO ${t} (${cset.join(",")}) VALUES (${cset.map(()=>"?").join(",")})`).bind(...cset.map((k:string)=>row[k]??null)));}
 try{await c.env.DB.batch(stmts);}catch{return jsonError(c,"Pemulihan gagal. Data lama dipertahankan jika transaksi database dibatalkan.",400);}return c.json({ok:true,restored:total});});
app.get("/api/reports/summary",async c=>{const u=c.get("user");const r=await c.env.DB.prepare("SELECT substr(occurred_at,1,7) month, SUM(CASE WHEN type='income' THEN amount ELSE 0 END) income, SUM(CASE WHEN type='expense' THEN amount ELSE 0 END) expense FROM transactions WHERE user_id=? GROUP BY substr(occurred_at,1,7) ORDER BY month").bind(u.id).all();const cats=await c.env.DB.prepare("SELECT c.name category,SUM(t.amount) amount FROM transactions t LEFT JOIN categories c ON c.id=t.category_id WHERE t.user_id=? AND t.type='expense' GROUP BY t.category_id ORDER BY amount DESC LIMIT 8").bind(u.id).all();return c.json({monthly:r.results,byCategory:cats.results});});
app.get("/api/reports/export.xls",async c=>{const u=c.get("user"),r=await c.env.DB.prepare("SELECT t.occurred_at,t.type,t.amount,t.note,w.name wallet,c.name category FROM transactions t JOIN wallets w ON w.id=t.wallet_id LEFT JOIN categories c ON c.id=t.category_id WHERE t.user_id=? ORDER BY t.occurred_at DESC").bind(u.id).all<any>();const esc=(v:any)=>String(v??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/\"/g,"&quot;");const rows=["Tanggal","Jenis","Nominal","Catatan","Dompet","Kategori",...[]];const html=`<html><head><meta charset="utf-8"></head><body><table><tr>${rows.map(x=>`<th>${x}</th>`).join("")}</tr>${r.results.map((x:any)=>`<tr>${[x.occurred_at,x.type,x.amount,x.note,x.wallet,x.category].map(v=>`<td>${esc(v)}</td>`).join("")}</tr>`).join("")}</table></body></html>`;return new Response(html,{headers:{"Content-Type":"application/vnd.ms-excel; charset=utf-8","Content-Disposition":"attachment; filename=catat-uang-laporan.xls","Cache-Control":"no-store"}});});

app.get("/api/*", c=>jsonError(c,"Endpoint tidak ditemukan.",404));
app.all("*", c=>c.env.ASSETS.fetch(c.req.raw));
export default app;