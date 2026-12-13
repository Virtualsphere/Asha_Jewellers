// Free Tag: give a sold item's RFID tag a new EPC so it can be used on a new item.
// The writing itself is done by the Reader Bridge on the shop PC (USB UDR-105); the server
// checks the request first, then records what was written.
const crypto=require('crypto');
const db=require('./db');
const {clean,httpError,route,normEpc,isHexEpc}=require('./util');

// What is this EPC right now?  IN_STOCK | SOLD | FREE (written by Free Tag, not on an item yet) | UNKNOWN
async function inspect(epcRaw){
 const epc=normEpc(epcRaw);
 const [items]=await db.query("SELECT id,epc,item_code,category,purity,weight_g,status FROM items WHERE epc=? ORDER BY status='IN_STOCK' DESC,id DESC",[epc]);
 const [rw]=await db.query('SELECT * FROM tag_rewrites WHERE new_epc=?',[epc]);
 const item=items[0]||null;
 const state=item?item.status:rw.length?'FREE':'UNKNOWN';
 return {epc,state,item,rewrite:rw[0]||null};
}

async function validate(oldRaw,newRaw){
 const old_epc=normEpc(oldRaw),new_epc=normEpc(newRaw);
 if(!old_epc)throw httpError(400,'Read the tag first (old EPC is empty)');
 if(!isHexEpc(new_epc))throw httpError(400,'New EPC must be hex (0-9, A-F), a multiple of 4 characters, 4 to 124 long');
 if(old_epc===new_epc)throw httpError(400,'New EPC is the same as the old one');
 const old=await inspect(old_epc);
 if(old.state==='IN_STOCK')throw httpError(409,`This tag is on item ${old.item.item_code}, which is still in stock. Sell or delete the item before freeing its tag.`);
 const [used]=await db.query('SELECT item_code,status FROM items WHERE epc=? LIMIT 1',[new_epc]);
 if(used.length)throw httpError(409,`EPC ${new_epc} is already used by item ${used[0].item_code} (${used[0].status}). Choose another.`);
 const [rw]=await db.query('SELECT id FROM tag_rewrites WHERE new_epc=?',[new_epc]);
 if(rw.length)throw httpError(409,`EPC ${new_epc} was already written to another tag. Choose another.`);
 return {old_epc,new_epc,old};
}

// prefix (settings, default A5A1) + yymmddhhmmss + 8 random hex = 24 hex chars (96-bit EPC).
async function nextEpc(){
 const [r]=await db.query("SELECT setting_value FROM app_settings WHERE setting_key='epc_prefix'");
 const prefix=normEpc(r[0]?.setting_value||'A5A1').replace(/[^0-9A-F]/g,'').slice(0,8)||'A5A1';
 for(let i=0;i<10;i++){
  const d=new Date(),p=n=>String(n).padStart(2,'0');
  const stamp=`${p(d.getFullYear()%100)}${p(d.getMonth()+1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  let epc=(prefix+stamp+crypto.randomBytes(8).toString('hex').toUpperCase()).slice(0,24);
  while(epc.length%4)epc+='0';
  const [a]=await db.query('SELECT id FROM items WHERE epc=? LIMIT 1',[epc]);
  const [b]=await db.query('SELECT id FROM tag_rewrites WHERE new_epc=?',[epc]);
  if(!a.length&&!b.length)return epc;
 }
 throw httpError(500,'Could not generate a unique EPC, try again');
}

function mountTags(app){
 app.get('/api/tags/inspect/:epc',route(async(q,s)=>s.json(await inspect(q.params.epc))));
 app.get('/api/tags/next-epc',route(async(q,s)=>s.json({epc:await nextEpc()})));
 // Call before writing: nothing is saved.
 app.post('/api/tags/check',route(async(q,s)=>{const v=await validate(q.body.old_epc,q.body.new_epc);s.json({ok:true,old_epc:v.old_epc,new_epc:v.new_epc,old_state:v.old.state,old_item:v.old.item})}));
 // Call after the Reader Bridge reports a successful write.
 app.post('/api/tags/rewrites',route(async(q,s)=>{
  const v=await validate(q.body.old_epc,q.body.new_epc);
  const it=v.old.item,prev=v.old.state==='FREE'?v.old.rewrite:null;
  const conn=await db.getConnection();let id;
  try{
   await conn.beginTransaction();
   // Rewriting a freed-but-unused tag again: its earlier record no longer matches any tag, so it is replaced
   // (the link to the originally sold item is kept).
   if(prev)await conn.query('DELETE FROM tag_rewrites WHERE id=?',[prev.id]);
   const [ins]=await conn.query('INSERT INTO tag_rewrites(old_epc,new_epc,old_item_id,old_item_code,notes) VALUES(?,?,?,?,?)',
    [v.old_epc,v.new_epc,it?.id??prev?.old_item_id??null,it?.item_code??prev?.old_item_code??null,clean(q.body.notes).slice(0,255)||null]);
   id=ins.insertId;await conn.commit();
  }catch(e){await conn.rollback();throw e}finally{conn.release()}
  const [r]=await db.query('SELECT * FROM tag_rewrites WHERE id=?',[id]);s.status(201).json(r[0]);
 }));
 // History; "assigned_item_code" is set once a new item has been saved with the new EPC.
 app.get('/api/tags/rewrites',route(async(q,s)=>{
  const [r]=await db.query(`SELECT t.*,(SELECT i.item_code FROM items i WHERE i.epc=t.new_epc ORDER BY i.id DESC LIMIT 1) AS assigned_item_code
   FROM tag_rewrites t ORDER BY t.id DESC LIMIT 500`);
  s.json(r);
 }));
 // Freed tags not on any item yet (offered in Add / Edit Stock).
 app.get('/api/tags/free',route(async(q,s)=>{
  const [r]=await db.query('SELECT t.* FROM tag_rewrites t WHERE NOT EXISTS (SELECT 1 FROM items i WHERE i.epc=t.new_epc) ORDER BY t.id DESC');
  s.json(r);
 }));
}

module.exports={mountTags,inspect};
