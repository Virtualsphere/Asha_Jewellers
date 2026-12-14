// REST API for the handheld (mobile) app. Every route except login needs "Authorization: Bearer <token>".
// Full reference: docs/MOBILE_API.md
const express=require('express');
const db=require('./db');
const {clean,httpError,route,normEpc}=require('./util');
const {login,requireUser,publicUser}=require('./auth');
const {createReport,getReport,listReports}=require('./reports');

// Item as the mobile app sees it. Customer details of sales are deliberately not exposed.
function mobileItem(x,sale){
 return {id:x.id,epc:x.epc,item_code:x.item_code,category:x.category,purity:x.purity,weight_g:Number(x.weight_g),pcs:x.pcs,
  making_percent:Number(x.making_percent),making_fixed:Number(x.making_fixed),remarks:x.remarks||'',
  status:x.status,in_stock:x.status==='IN_STOCK',
  sale:sale?{bill_number:sale.bill_number,sale_date:sale.sale_date,weight_g:Number(sale.weight_g)}:null};
}

// Looks up EPCs; an in-stock item wins over an older sold one with the same (reused) tag.
async function lookupEpcs(epcs){
 const wanted=[...new Set(epcs.map(normEpc).filter(Boolean))];
 if(!wanted.length)return [];
 const [items]=await db.query("SELECT * FROM items WHERE epc IN (?) ORDER BY status='IN_STOCK' DESC,id DESC",[wanted]);
 const byEpc=new Map();for(const x of items){const k=normEpc(x.epc);if(!byEpc.has(k))byEpc.set(k,x)}
 const soldIds=[...byEpc.values()].filter(x=>x.status==='SOLD').map(x=>x.id);
 const sales=new Map();
 if(soldIds.length){const [s]=await db.query('SELECT * FROM sales WHERE item_id IN (?) ORDER BY id DESC',[soldIds]);for(const x of s)if(!sales.has(x.item_id))sales.set(x.item_id,x)}
 return wanted.map(epc=>{const x=byEpc.get(epc);return x?{epc,found:true,item:mobileItem(x,sales.get(x.id))}:{epc,found:false,item:null}});
}

function mountMobile(app){
 const r=express.Router();

 r.post('/login',route(async(q,s)=>{
  if(!clean(q.body.username)||!q.body.password)throw httpError(400,'username and password are required');
  s.json(await login(q.body.username,String(q.body.password),q.body.device_id));
 }));

 r.use(requireUser);

 r.get('/me',(q,s)=>s.json(publicUser(q.user)));
 r.post('/logout',route(async(q,s)=>{await db.query('DELETE FROM api_tokens WHERE token_hash=?',[q.tokenHash]);s.json({ok:true})}));

 // One tag → product details.
 r.get('/items/:epc',route(async(q,s)=>{
  const [hit]=await lookupEpcs([q.params.epc]);
  if(!hit||!hit.found)throw httpError(404,'No product is registered with this EPC');
  s.json(hit.item);
 }));
 // Many tags at once (live scanning list). Body: { "epcs": ["E200...", ...] }
 r.post('/items/lookup',route(async(q,s)=>{
  if(!Array.isArray(q.body.epcs))throw httpError(400,'epcs must be a list');
  if(q.body.epcs.length>5000)throw httpError(413,'At most 5000 EPCs per lookup');
  s.json(await lookupEpcs(q.body.epcs));
 }));
 // Everything currently in stock (to compare on the device, e.g. offline).
 r.get('/stock',route(async(q,s)=>{
  const [items]=await db.query("SELECT * FROM items WHERE status='IN_STOCK' ORDER BY category,item_code");
  s.json({count:items.length,generated_at:new Date().toISOString(),items:items.map(x=>mobileItem(x,null))});
 }));

 // Submit a finished stock check. The server works out found / missing / sold. Unregistered tags are ignored.
 r.post('/reports',route(async(q,s)=>{
  const b=q.body;
  const rep=await createReport({source:'MOBILE',userId:q.user.id,performedBy:q.user.full_name||q.user.username,
   deviceId:b.device_id||q.user.token_device,scannedAt:b.scanned_at,durationSeconds:b.duration_seconds,notes:b.notes,epcs:b.scanned_epcs,ignoreUnknown:true});
  s.status(201).json(rep);
 }));
 r.get('/reports',route(async(q,s)=>s.json(await listReports({...q.query,user_id:q.user.id}))));
 r.get('/reports/:id',route(async(q,s)=>{
  const rep=await getReport(q.params.id);
  if(rep.user_id!==q.user.id&&q.user.role!=='ADMIN')throw httpError(404,'Report not found');
  s.json(rep);
 }));

 app.use('/api/mobile',r);
}

module.exports={mountMobile,lookupEpcs};
