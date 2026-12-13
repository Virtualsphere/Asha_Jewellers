require('dotenv').config();
// The shop is in India: dates and times the server records (sales, door alerts, reports) use India time,
// whatever time zone the host machine is set to. Override with APP_TIMEZONE in .env.
process.env.TZ=process.env.APP_TIMEZONE||'Asia/Kolkata';
const express=require('express'),path=require('path'),db=require('./db');
const app=express();
app.set('trust proxy','loopback');
app.use(express.json({limit:'10mb'}));
require('./auth').mountWebAuth(app);        // website sign-in; every /api route below needs an admin (except mobile & door uploads)
app.use(express.static(path.join(__dirname,'../../frontend')));

// ---------- helpers ----------
const {clean,has,num,r2,today,httpError,route}=require('./util');

const PURITIES=['24K','22K','18K','14K','9K','Silver','Other'];
const GOLD_KARATS=[24,22,18,14,9];
function normPurity(p){
 const s=clean(p).toUpperCase();
 if(!s)return '22K';
 return PURITIES.find(x=>x.toUpperCase()===s)||(PURITIES.includes(s+'K')?s+'K':'Other');
}
const karatOf=p=>{const m=/^(\d+)K$/i.exec(clean(p));return m?Number(m[1]):null};

function itemFields(b){
 const pcs=Number(has(b.pcs)?b.pcs:1),weight=num(b.weight_g),mp=num(b.making_percent),mf=num(b.making_fixed);
 if(!Number.isInteger(pcs)||pcs<1)throw httpError(400,'PC must be a whole number, 1 or more');
 if(weight<0||mp<0||mf<0)throw httpError(400,'Weight and making charges cannot be negative');
 return {item_code:clean(b.item_code),category:clean(b.category)||'Other',purity:normPurity(b.purity),weight_g:weight,pcs,making_percent:mp,making_fixed:mf,remarks:clean(b.remarks).slice(0,500)};
}

async function getSettings(conn=db){
 const [r]=await conn.query('SELECT setting_key,setting_value FROM app_settings');
 return Object.fromEntries(r.map(x=>[x.setting_key,x.setting_value]));
}
// Purity factor in %: 24K=100, 22K/18K from Gold Rates settings, other karats = K/24.
function purityFactor(k,st){
 if(k===24)return 100;
 if(k===22)return num(st.factor_22,92);
 if(k===18)return num(st.factor_18,76);
 return k/24*100;
}

// Price inputs: explicit values from the request, else the item's values, else the saved defaults.
function priceInputs(b,item,st){
 const pick=(key,fallback)=>has(b[key])?num(b[key],NaN):fallback;
 return {
  purity_k:pick('purity_k',item?karatOf(item.purity):22),
  weight_g:pick('weight_g',item?num(item.weight_g):0),
  making_percent:pick('making_percent',item?num(item.making_percent):0),
  making_fixed:pick('making_fixed',item?num(item.making_fixed):0),
  pcs:pick('pcs',item?item.pcs:1),
  huid_rate_per_pc:pick('huid_rate_per_pc',num(st.huid_rate_per_pc,88.5)),
  additional_charge:pick('additional_charge',0),
  gst_percent:pick('gst_percent',num(st.gst_percent,3))
 };
}

function calculatePrice(p,st){
 const rate24=num(st.gold_rate_24k_per_10g);
 if(!(rate24>0))throw httpError(400,'Set the 24K gold rate in the Gold Rates tab first');
 if(!GOLD_KARATS.includes(p.purity_k))throw httpError(400,'Choose a gold purity (24K, 22K, 18K, 14K or 9K) to calculate the price');
 if(!(p.weight_g>0))throw httpError(400,'Gold weight must be more than 0');
 if(!Number.isInteger(p.pcs)||p.pcs<1)throw httpError(400,'Quantity (pieces) must be a whole number, 1 or more');
 for(const k of ['making_percent','making_fixed','huid_rate_per_pc','additional_charge','gst_percent'])
  if(!(p[k]>=0))throw httpError(400,'Making, HUID, additional charge and GST must be 0 or more');
 const factor=purityFactor(p.purity_k,st);
 const gold_value=r2(rate24*factor/100/10*p.weight_g);
 const making_amount=r2(gold_value*p.making_percent/100+p.making_fixed);
 const huid_amount=r2(p.pcs*p.huid_rate_per_pc);
 const subtotal=r2(gold_value+making_amount+huid_amount+p.additional_charge);
 const gst_amount=r2(subtotal*p.gst_percent/100);
 return {...p,gold_rate_24k_per_10g:rate24,purity_factor:r2(factor*1000)/1000,purity_rate_per_10g:r2(rate24*factor/100),
  gold_value,making_amount,huid_amount,subtotal,gst_amount,total_amount:r2(subtotal+gst_amount)};
}

// ---------- health ----------
app.get('/api/health',route(async(q,s)=>{await db.query('SELECT 1');s.json({ok:true,database:'connected'})}));

// ---------- items ----------
app.get('/api/items',route(async(q,s)=>{const [r]=await db.query('SELECT * FROM items ORDER BY id DESC');s.json(r)}));

app.post('/api/items',route(async(q,s)=>{
 const epc=clean(q.body.epc);if(!epc)return s.status(400).json({error:'RFID EPC / Tag ID is required'});
 const f=itemFields(q.body);f.item_code=f.item_code||`AJ-${String(Date.now()).slice(-8)}`;
 const [active]=await db.query("SELECT id FROM items WHERE epc=? AND status='IN_STOCK'",[epc]);
 if(active.length)return s.status(409).json({error:'This RFID tag is already attached to an item currently in stock'});
 const vals=[f.item_code,f.category,f.purity,f.weight_g,f.pcs,f.making_percent,f.making_fixed,f.remarks];
 // Tag reuse: a sold tag's row is reassigned to the new item (its sales history stays in `sales`).
 const [sold]=await db.query("SELECT id FROM items WHERE epc=? AND status='SOLD' ORDER BY id DESC LIMIT 1",[epc]);
 let id;
 if(sold.length){id=sold[0].id;await db.query("UPDATE items SET item_code=?,category=?,purity=?,weight_g=?,pcs=?,making_percent=?,making_fixed=?,remarks=?,status='IN_STOCK' WHERE id=?",[...vals,id])}
 else{const [ins]=await db.query('INSERT INTO items(epc,item_code,category,purity,weight_g,pcs,making_percent,making_fixed,remarks) VALUES(?,?,?,?,?,?,?,?,?)',[epc,...vals]);id=ins.insertId}
 const [r]=await db.query('SELECT * FROM items WHERE id=?',[id]);
 s.status(201).json({...r[0],reused:sold.length>0});
}));

app.put('/api/items/:id',route(async(q,s)=>{
 const epc=clean(q.body.epc);if(!epc)return s.status(400).json({error:'RFID EPC / Tag ID is required'});
 const [cur]=await db.query('SELECT * FROM items WHERE id=?',[q.params.id]);
 if(!cur.length)return s.status(404).json({error:'Item not found'});
 const f=itemFields(q.body);f.item_code=f.item_code||cur[0].item_code;
 if(cur[0].status==='IN_STOCK'){
  const [clash]=await db.query("SELECT id FROM items WHERE epc=? AND status='IN_STOCK' AND id<>?",[epc,q.params.id]);
  if(clash.length)return s.status(409).json({error:'This RFID tag is already attached to another item in stock'});
 }
 await db.query('UPDATE items SET epc=?,item_code=?,category=?,purity=?,weight_g=?,pcs=?,making_percent=?,making_fixed=?,remarks=? WHERE id=?',[epc,f.item_code,f.category,f.purity,f.weight_g,f.pcs,f.making_percent,f.making_fixed,f.remarks,q.params.id]);
 const [r]=await db.query('SELECT * FROM items WHERE id=?',[q.params.id]);s.json(r[0]);
}));

app.delete('/api/items/:id',route(async(q,s)=>{
 const [r]=await db.query('DELETE FROM items WHERE id=?',[q.params.id]);
 if(!r.affectedRows)return s.status(404).json({error:'Item not found'});
 s.json({ok:true}); // sales rows are kept as history
}));

// Undo sale: put the item back in stock and remove its most recent sale record.
app.post('/api/items/:id/undo-sale',route(async(q,s)=>{
 const conn=await db.getConnection();
 try{
  await conn.beginTransaction();
  const [r]=await conn.query('SELECT * FROM items WHERE id=? FOR UPDATE',[q.params.id]);
  if(!r.length)throw httpError(404,'Item not found');
  if(r[0].status!=='SOLD')throw httpError(400,'This item is not sold');
  const [clash]=await conn.query("SELECT id FROM items WHERE epc=? AND status='IN_STOCK' AND id<>?",[r[0].epc,r[0].id]);
  if(clash.length)throw httpError(409,'This RFID tag is now attached to another item in stock, so the sale cannot be undone');
  const [sale]=await conn.query('SELECT id,bill_number FROM sales WHERE item_id=? ORDER BY id DESC LIMIT 1',[r[0].id]);
  if(sale.length)await conn.query('DELETE FROM sales WHERE id=?',[sale[0].id]);
  await conn.query("UPDATE items SET status='IN_STOCK' WHERE id=?",[r[0].id]);
  await conn.commit();
  s.json({ok:true,removed_bill:sale[0]?.bill_number||null});
 }catch(e){await conn.rollback();throw e}finally{conn.release()}
}));

// ---------- gold rates / defaults ----------
app.get('/api/rates',route(async(q,s)=>s.json(await getSettings())));
app.put('/api/rates',route(async(q,s)=>{
 const b=q.body;
 if(has(b.gold_rate_24k_per_10g)&&!(num(b.gold_rate_24k_per_10g)>0))throw httpError(400,'24K rate must be more than 0');
 for(const k of ['factor_22','factor_18'])if(has(b[k])&&!(num(b[k])>0&&num(b[k])<=100))throw httpError(400,'Purity factors must be between 0 and 100');
 for(const k of ['huid_rate_per_pc','gst_percent'])if(has(b[k])&&!(num(b[k],-1)>=0))throw httpError(400,'HUID and GST must be 0 or more');
 for(const k of ['gold_rate_24k_per_10g','factor_22','factor_18','huid_rate_per_pc','gst_percent'])
  if(has(b[k]))await db.query('INSERT INTO app_settings VALUES(?,?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)',[k,String(num(b[k]))]);
 s.json(await getSettings());
}));

// ---------- price calculator ----------
app.post('/api/quote',route(async(q,s)=>{
 const st=await getSettings();let item=null;
 if(has(q.body.item_id)){const [r]=await db.query('SELECT * FROM items WHERE id=?',[q.body.item_id]);item=r[0]||null}
 s.json(calculatePrice(priceInputs(q.body,item,st),st));
}));

// ---------- sales ----------
app.get('/api/sales',route(async(q,s)=>{const [r]=await db.query('SELECT * FROM sales ORDER BY id DESC');s.json(r)}));

app.post('/api/sales',route(async(q,s)=>{
 const b=q.body,customer=clean(b.customer_name);
 if(!customer)throw httpError(400,'Customer name is required');
 const date=clean(b.sale_date)||today();
 if(!/^\d{4}-\d{2}-\d{2}$/.test(date))throw httpError(400,'Sale date must be a valid date');
 const conn=await db.getConnection();
 try{
  await conn.beginTransaction();
  const [r]=has(b.item_id)
   ?await conn.query('SELECT * FROM items WHERE id=? FOR UPDATE',[b.item_id])
   :await conn.query("SELECT * FROM items WHERE epc=? AND status='IN_STOCK' FOR UPDATE",[clean(b.epc)]);
  if(!r.length)throw httpError(404,'Item not found');
  const x=r[0];
  if(x.status!=='IN_STOCK')throw httpError(409,'This item is already sold');
  const st=await getSettings(conn);
  const p=calculatePrice(priceInputs(b,x,st),st);
  if(p.weight_g>num(x.weight_g)+1e-9)throw httpError(400,`Sale weight cannot be more than the item weight (${num(x.weight_g).toFixed(3)} g)`);
  const row={item_id:x.id,epc:x.epc,item_code:x.item_code,bill_number:clean(b.bill_number)||`AJ-${String(Date.now()).slice(-8)}`,sale_date:date,
   customer_name:customer,customer_mobile:clean(b.customer_mobile),category:x.category,purity:`${p.purity_k}K`,purity_factor:p.purity_factor,
   weight_g:p.weight_g,pcs:p.pcs,gold_rate_24k_per_10g:p.gold_rate_24k_per_10g,making_percent:p.making_percent,making_fixed:p.making_fixed,
   huid_rate_per_pc:p.huid_rate_per_pc,additional_charge:p.additional_charge,gst_percent:p.gst_percent,gold_value:p.gold_value,
   making_amount:p.making_amount,huid_amount:p.huid_amount,subtotal:p.subtotal,gst_amount:p.gst_amount,total_amount:p.total_amount};
  const cols=Object.keys(row);
  const [ins]=await conn.query(`INSERT INTO sales(${cols.join(',')}) VALUES(${cols.map(()=>'?').join(',')})`,Object.values(row));
  await conn.query("UPDATE items SET status='SOLD' WHERE id=?",[x.id]);
  await conn.commit();
  const [saved]=await db.query('SELECT * FROM sales WHERE id=?',[ins.insertId]);
  s.status(201).json(saved[0]);
 }catch(e){await conn.rollback();throw e}finally{conn.release()}
}));

// ---------- audit (kept for API use; the UI compares in the browser) ----------
app.get('/api/audit',route(async(q,s)=>{const epcs=[...new Set(String(q.query.epcs||'').split(',').map(clean).filter(Boolean))];const [items]=await db.query("SELECT * FROM items WHERE status='IN_STOCK'");const set=new Set(items.map(x=>x.epc));s.json({expected:items.length,scanned:epcs.length,matched:epcs.filter(x=>set.has(x)),extra:epcs.filter(x=>!set.has(x)),missing:items.filter(x=>!epcs.includes(x.epc))})}));

// ---------- CSV import (V16 backups and our own inventory export) ----------
// Rows are parsed in the browser. An existing item with the same EPC is overwritten, as in V16.
// SOLD rows also create a sale record; V16 backups carry no sale amount, so amounts are 0 with a note.
app.post('/api/import',route(async(q,s)=>{
 const rows=Array.isArray(q.body.rows)?q.body.rows:[];
 const out={rows:rows.length,added:0,updated:0,sales:0,skipped:[]};
 const conn=await db.getConnection();
 try{
  await conn.beginTransaction();
  for(const [i,x] of rows.entries()){
   const line=`Row ${i+2}`,epc=clean(x.epc);
   if(!epc){out.skipped.push(`${line}: no EPC`);continue}
   let f;try{f=itemFields({...x,pcs:has(x.pcs)?parseInt(x.pcs,10):1})}catch(e){out.skipped.push(`${line} (${epc}): ${e.message}`);continue}
   f.item_code=f.item_code||`AJ-${String(Date.now()).slice(-8)}-${i}`;
   const status=clean(x.status).toUpperCase()==='SOLD'?'SOLD':'IN_STOCK';
   const vals=[f.item_code,f.category,f.purity,f.weight_g,f.pcs,f.making_percent,f.making_fixed,f.remarks,status];
   const [ex]=await conn.query("SELECT id FROM items WHERE epc=? ORDER BY status='IN_STOCK' DESC,id DESC LIMIT 1",[epc]);
   let id;
   if(ex.length){id=ex[0].id;await conn.query('UPDATE items SET item_code=?,category=?,purity=?,weight_g=?,pcs=?,making_percent=?,making_fixed=?,remarks=?,status=? WHERE id=?',[...vals,id]);out.updated++}
   else{const [ins]=await conn.query('INSERT INTO items(item_code,category,purity,weight_g,pcs,making_percent,making_fixed,remarks,status,epc) VALUES(?,?,?,?,?,?,?,?,?,?)',[...vals,epc]);id=ins.insertId;out.added++}
   if(status==='SOLD'){
    const bill=clean(x.bill_number)||'IMPORTED',date=/^\d{4}-\d{2}-\d{2}$/.test(clean(x.sale_date))?clean(x.sale_date):today();
    const [dup]=await conn.query('SELECT id FROM sales WHERE item_id=? AND bill_number=? AND sale_date=?',[id,bill,date]);
    if(!dup.length){
     const k=karatOf(f.purity),add=Math.max(0,num(x.additional_charge));
     await conn.query(`INSERT INTO sales(item_id,epc,item_code,bill_number,sale_date,customer_name,customer_mobile,category,purity,weight_g,pcs,gold_rate_24k_per_10g,making_percent,making_fixed,huid_rate_per_pc,additional_charge,gst_percent,gold_value,making_amount,huid_amount,subtotal,gst_amount,total_amount,notes)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,0,?,?,0,?,0,0,0,0,0,0,0,?)`,
      [id,epc,f.item_code,bill,date,clean(x.customer_name),clean(x.customer_mobile),f.category,k?`${k}K`:f.purity,has(x.sale_weight)?num(x.sale_weight):f.weight_g,f.pcs,f.making_percent,f.making_fixed,add,'Imported from CSV - sale amount not recorded']);
     out.sales++;
    }
   }
  }
  await conn.commit();
 }catch(e){await conn.rollback();throw e}finally{conn.release()}
 s.json(out);
}));

// LAN addresses of this PC, so the website can show the URL to put into the door reader / mobile app.
app.get('/api/system/info',(q,s)=>{
 const ips=Object.values(require('os').networkInterfaces()).flat().filter(n=>n&&n.family==='IPv4'&&!n.internal).map(n=>n.address);
 s.json({port:+(process.env.PORT||3000),lan_ips:ips});
});

// ---------- v3 modules ----------
require('./auth').mountUserAdmin(app);          // worker accounts (website)
require('./reports').mountReports(app);         // stock-check reports + Excel
require('./mobile').mountMobile(app);           // /api/mobile/* for the handheld app
require('./tags').mountTags(app);               // Free Tag
require('./gate').mountGate(app);               // door security gate

app.use('/api',(q,s)=>s.status(404).json({error:'API route not found'}));
app.use((e,q,s,nx)=>{
 const status=e.status||(e.type==='entity.too.large'?413:500);
 if(status>=500)console.error(e);
 s.status(status).json({error:status<500||process.env.NODE_ENV!=='production'?e.message:'Server error'});
});
app.listen(+(process.env.PORT||3000),()=>console.log('Asha RFID at http://localhost:'+(process.env.PORT||3000)));
require('./auth').ensureDefaultAdmin().catch(e=>console.error('Could not check the admin account:',e.message));
