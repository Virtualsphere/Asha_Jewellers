// Door security gate. The door reader sounds its own buzzer for every tag it reads (tags are taken off
// items when they are sold) and, in its HTTP auto mode, POSTs the tags to /api/gate/<door key>/upload.
// No PC or Reader Bridge is involved. Each tag is logged against the stock list:
//   ALERT   - the item is still IN STOCK: it is leaving without being sold (website banner + siren);
//   SOLD    - the item was sold but its tag was not removed (the buzzer was a false alarm);
//   UNKNOWN - not a tag of ours. Logged and shown only when the admin switches on "Show unknown tags".
const crypto=require('crypto');
const express=require('express');
const db=require('./db');
const {clean,has,num,httpError,route,normEpc,localDateTime}=require('./util');
const {sendWorkbook,styleHeader,ExcelJS}=require('./reports');

const recent=new Map();      // "<readerId>|<epc>" -> {at, result}: same tag is not reported again within the cooldown
const lastUpload=new Map();  // readerId -> {at, epcs, raw}: shown on the website to help set a reader up
setInterval(()=>{const cut=Date.now()-10*60000;for(const [k,v] of recent)if(v.at<cut)recent.delete(k)},60000).unref();

// The reader's JSON layout is configurable (Tag JSON Format), so EPCs are found by key name
// anywhere in the body: epc / EPC / epcId / epc_id / epcs / tagId ... Plain-text bodies are searched too.
// The UDM9R "new format" sends {"event_type":"tag_read","event_data":[{"ep":"<EPC>","at":1,"rc":11,...}]}.
const EPC_KEY=/^(ep|epc|epcs|epcid|epc_id|epcstr|epc_str|epchex|tagid|tag_id)$/i;
function extractEpcs(body){
 const out=new Set();
 const add=v=>{const e=normEpc(v);if(/^[0-9A-F]{4,124}$/.test(e))out.add(e)};
 const walk=(v,key)=>{
  if(Array.isArray(v))v.forEach(x=>walk(x,key));
  else if(v&&typeof v==='object')for(const [k,x] of Object.entries(v))walk(x,k);
  else if(key&&EPC_KEY.test(key)&&(typeof v==='string'||typeof v==='number'))add(String(v));
 };
 if(typeof body==='string'){
  const text=body.trim();
  try{walk(JSON.parse(text))}catch{
   for(const m of text.matchAll(/"?(?:epc|epcid|epc_id|tagid)"?\s*[:=]\s*"?([0-9A-Fa-f\s-]{4,160})/gi))add(m[1]);
  }
 }else walk(body);
 return [...out];
}

// Unknown tags are off by default: a door also sees tags that are not shop stock.
async function showUnknown(){
 const [r]=await db.query("SELECT setting_value FROM app_settings WHERE setting_key='gate_show_unknown'");
 return r.length>0&&r[0].setting_value==='1';
}

async function processEpcs(reader,epcs){
 const now=Date.now(),cooldown=Math.max(0,num(reader.cooldown_seconds,10))*1000;
 await db.query('UPDATE gate_readers SET last_seen_at=? WHERE id=?',[localDateTime(),reader.id]);
 const results=[];let alarm=false;
 const fresh=[];
 for(const epc of epcs){
  const prev=recent.get(`${reader.id}|${epc}`);
  if(prev&&now-prev.at<cooldown){results.push({epc,result:prev.result,repeat:true});continue}
  fresh.push(epc);
 }
 if(fresh.length){
  const [items]=await db.query("SELECT id,epc,item_code,category,purity,weight_g,status FROM items WHERE epc IN (?) ORDER BY status='IN_STOCK' DESC,id DESC",[fresh]);
  const byEpc=new Map();for(const x of items){const k=normEpc(x.epc);if(!byEpc.has(k))byEpc.set(k,x)}
  const at=localDateTime(),logUnknown=await showUnknown();
  for(const epc of fresh){
   const x=byEpc.get(epc);
   const result=!x?'UNKNOWN':x.status==='IN_STOCK'?'ALERT':'SOLD';
   recent.set(`${reader.id}|${epc}`,{at:now,result});
   if(!x&&!logUnknown){results.push({epc,result,logged:false});continue}
   const [ins]=await db.query('INSERT INTO gate_events(reader_id,epc,result,item_id,item_code,category,purity,weight_g,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
    [reader.id,epc,result,x?.id??null,x?.item_code??null,x?.category??null,x?.purity??null,x?.weight_g??null,at]);
   if(result==='ALERT'){alarm=true;console.warn(`[GATE ALERT] ${reader.name}: in-stock item ${x.item_code} (${epc}) passed the door`)}
   results.push({epc,result,event_id:ins.insertId,item_code:x?.item_code??null,category:x?.category??null,weight_g:x?.weight_g??null});
  }
 }
 return {alarm,results};
}

const newKey=()=>crypto.randomBytes(16).toString('hex');
async function readerByKey(key){
 const [r]=await db.query('SELECT * FROM gate_readers WHERE reader_key=?',[clean(key)]);
 if(!r.length)throw httpError(404,'Unknown gate reader key');
 if(!r[0].active)throw httpError(403,'This gate reader is switched off on the website');
 return r[0];
}

function mountGate(app){
 // ----- from the door reader / Reader Bridge -----
 // Non-JSON bodies (text/plain, form data) are kept as text and searched for EPCs.
 app.post('/api/gate/:key/upload',express.text({type:req=>!req.is('application/json'),limit:'2mb'}),route(async(q,s)=>{
  const reader=await readerByKey(q.params.key);
  const epcs=extractEpcs(q.body);
  const raw=typeof q.body==='string'?q.body:JSON.stringify(q.body);
  lastUpload.set(reader.id,{at:localDateTime(),epcs:epcs.length,raw:String(raw??'').slice(0,2000),content_type:q.get('content-type')||''});
  const out=epcs.length?await processEpcs(reader,epcs):{alarm:false,results:[]};
  if(!epcs.length)await db.query('UPDATE gate_readers SET last_seen_at=? WHERE id=?',[localDateTime(),reader.id]);
  s.json({code:0,msg:'ok',reader:reader.name,epcs:epcs.length,...out});
 }));

 // ----- website: readers -----
 const readerOut=r=>({...r,last_upload:lastUpload.get(r.id)||null,upload_path:`/api/gate/${r.reader_key}/upload`});
 app.get('/api/gate/readers',route(async(q,s)=>{const [r]=await db.query('SELECT * FROM gate_readers ORDER BY id');s.json(r.map(readerOut))}));
 app.post('/api/gate/readers',route(async(q,s)=>{
  const name=clean(q.body.name).slice(0,80);if(!name)throw httpError(400,'Reader name is required');
  const cd=Math.round(num(q.body.cooldown_seconds,10));if(cd<0||cd>3600)throw httpError(400,'Cooldown must be 0-3600 seconds');
  const [ins]=await db.query('INSERT INTO gate_readers(name,reader_key,cooldown_seconds) VALUES(?,?,?)',[name,newKey(),cd]);
  const [r]=await db.query('SELECT * FROM gate_readers WHERE id=?',[ins.insertId]);s.status(201).json(readerOut(r[0]));
 }));
 app.put('/api/gate/readers/:id',route(async(q,s)=>{
  const name=clean(q.body.name).slice(0,80);if(!name)throw httpError(400,'Reader name is required');
  const cd=Math.round(num(q.body.cooldown_seconds,10));if(cd<0||cd>3600)throw httpError(400,'Cooldown must be 0-3600 seconds');
  const active=q.body.active===false||q.body.active===0||q.body.active==='0'?0:1;
  const [u]=await db.query('UPDATE gate_readers SET name=?,cooldown_seconds=?,active=? WHERE id=?',[name,cd,active,q.params.id]);
  if(!u.affectedRows)throw httpError(404,'Reader not found');
  const [r]=await db.query('SELECT * FROM gate_readers WHERE id=?',[q.params.id]);s.json(readerOut(r[0]));
 }));
 app.post('/api/gate/readers/:id/new-key',route(async(q,s)=>{
  const [u]=await db.query('UPDATE gate_readers SET reader_key=? WHERE id=?',[newKey(),q.params.id]);
  if(!u.affectedRows)throw httpError(404,'Reader not found');
  const [r]=await db.query('SELECT * FROM gate_readers WHERE id=?',[q.params.id]);s.json(readerOut(r[0]));
 }));
 app.delete('/api/gate/readers/:id',route(async(q,s)=>{
  const [u]=await db.query('DELETE FROM gate_readers WHERE id=?',[q.params.id]);
  if(!u.affectedRows)throw httpError(404,'Reader not found');lastUpload.delete(Number(q.params.id));s.json({ok:true});
 }));

 // ----- website: gate settings -----
 app.get('/api/gate/settings',route(async(q,s)=>s.json({show_unknown:await showUnknown()})));
 app.put('/api/gate/settings',route(async(q,s)=>{
  const on=q.body.show_unknown===true||q.body.show_unknown===1||q.body.show_unknown==='1';
  await db.query("INSERT INTO app_settings VALUES('gate_show_unknown',?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)",[on?'1':'0']);
  s.json({show_unknown:on});
 }));

 // ----- website: events & alerts -----
 app.get('/api/gate/events',route(async(q,s)=>{
  const where=[],args=[];
  if(!await showUnknown())where.push("e.result<>'UNKNOWN'");
  if(has(q.query.after_id)){where.push('e.id>?');args.push(num(q.query.after_id))}
  if(has(q.query.result)){where.push('e.result=?');args.push(clean(q.query.result).toUpperCase())}
  if(q.query.open==='1'){where.push("e.result='ALERT' AND e.acknowledged_at IS NULL")}
  const limit=Math.min(1000,Math.max(1,parseInt(q.query.limit,10)||200));
  const [r]=await db.query(`SELECT e.*,g.name AS reader_name FROM gate_events e LEFT JOIN gate_readers g ON g.id=e.reader_id ${where.length?'WHERE '+where.join(' AND '):''} ORDER BY e.id DESC LIMIT ${limit}`,args);
  const [[open]]=await db.query("SELECT COUNT(*) AS n FROM gate_events WHERE result='ALERT' AND acknowledged_at IS NULL");
  s.json({open_alerts:open.n,events:r});
 }));
 app.post('/api/gate/events/:id/ack',route(async(q,s)=>{
  const [u]=await db.query("UPDATE gate_events SET acknowledged_at=?,acknowledged_by=? WHERE id=? AND result='ALERT' AND acknowledged_at IS NULL",[localDateTime(),clean(q.body.by).slice(0,120)||'Website',q.params.id]);
  s.json({ok:true,changed:u.affectedRows});
 }));
 app.post('/api/gate/events/ack-all',route(async(q,s)=>{
  const [u]=await db.query("UPDATE gate_events SET acknowledged_at=?,acknowledged_by=? WHERE result='ALERT' AND acknowledged_at IS NULL",[localDateTime(),clean(q.body.by).slice(0,120)||'Website']);
  s.json({ok:true,changed:u.affectedRows});
 }));
 app.get('/api/gate/events/excel',route(async(q,s)=>{
  const from=clean(q.query.from)||'2000-01-01',to=clean(q.query.to)||'2999-12-31';
  const hide=await showUnknown()?'':" AND e.result<>'UNKNOWN'";
  const [r]=await db.query(`SELECT e.*,g.name AS reader_name FROM gate_events e LEFT JOIN gate_readers g ON g.id=e.reader_id WHERE e.created_at BETWEEN ? AND ?${hide} ORDER BY e.id DESC LIMIT 100000`,[from+' 00:00:00',to+' 23:59:59']);
  const wb=new ExcelJS.Workbook(),ws=wb.addWorksheet('Door events',{views:[{state:'frozen',ySplit:1}]});
  ws.columns=[{header:'Time',key:'created_at',width:20},{header:'Reader',key:'reader_name',width:16},{header:'Result',key:'result',width:12},{header:'RFID EPC',key:'epc',width:30},
   {header:'Item Code',key:'item_code',width:16},{header:'Category',key:'category',width:14},{header:'Purity',key:'purity',width:9},{header:'Weight (g)',key:'weight_g',width:11},
   {header:'Acknowledged at',key:'acknowledged_at',width:20},{header:'Acknowledged by',key:'acknowledged_by',width:18}];
  styleHeader(ws.getRow(1));
  for(const e of r){const row=ws.addRow({...e,weight_g:e.weight_g==null?null:Number(e.weight_g)});if(e.result==='ALERT')row.getCell('result').fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFFDE2E1'}}}
  ws.autoFilter={from:'A1',to:'J1'};
  await sendWorkbook(s,wb,`asha-door-events-${from}-to-${to}.xlsx`);
 }));
}

module.exports={mountGate,extractEpcs};
