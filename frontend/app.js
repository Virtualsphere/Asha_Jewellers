const $=id=>document.getElementById(id);
let items=[],sales=[],rates={};
let editingId=null,saleItem=null,lastSale=null,calcItem=null,calcQuote=null,calcSale=null;

// In-progress audit is kept in this browser so a page refresh does not lose scans.
let audit=JSON.parse(localStorage.getItem('asha_audit_v2')||'{"started":false,"finished":false,"scans":[]}');
let scans=new Set(audit.scans);
const activeReaderTags=new Map();
const TAG_REMOVAL_GAP_MS=2500; // a tag becomes eligible again only after reads stop for 2.5 seconds
function saveAudit(){localStorage.setItem('asha_audit_v2',JSON.stringify({started:audit.started,finished:audit.finished,scans:[...scans]}))}

// ---------- helpers ----------
const today=()=>new Date().toLocaleDateString('en-CA');
const money=v=>'₹'+(+v||0).toFixed(2);
const g3=v=>(+v||0).toFixed(3);
const newBill=()=>'AJ-'+String(Date.now()).slice(-8);
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function setStatus(id,html,isError=false){const el=$(id);el.innerHTML=html;el.classList.toggle('error',isError)}
async function api(url,method='GET',body){
 const r=await fetch('/api'+url,{method,headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),credentials:'same-origin'});
 let d={};try{d=await r.json()}catch{}
 if(r.status===401)showLogin();
 if(!r.ok)throw Error(d.error||`Request failed (${r.status})`);
 return d;
}
// ---------- sign-in ----------
function showLogin(msg){
 $('loginScreen').classList.remove('hidden');
 if(msg){$('loginMsg').textContent=msg;$('loginMsg').classList.remove('hidden')}
 if(document.activeElement!==$('loginPass'))$('loginUser').focus();
}
$('loginForm').onsubmit=async e=>{
 e.preventDefault();$('loginBtn').disabled=true;$('loginMsg').classList.add('hidden');
 try{
  const r=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:$('loginUser').value.trim(),password:$('loginPass').value})});
  const d=await r.json().catch(()=>({}));
  if(!r.ok)throw Error(d.error||`Sign-in failed (${r.status})`);
  location.reload();
 }catch(err){showLogin(err.message);$('loginPass').value='';$('loginPass').focus()}
 finally{$('loginBtn').disabled=false}
};
$('logoutBtn').onclick=async()=>{try{await fetch('/api/auth/logout',{method:'POST'})}catch{}location.reload()};
fetch('/api/auth/me').then(r=>r.ok?r.json():null).then(d=>{
 if(!d)return;$('whoAmI').textContent='Signed in: '+d.user.username;$('whoAmI').classList.remove('hidden');
}).catch(()=>{});
// Making charges text: "12", "12%" = percent; "₹850", "Rs 850", "850/-" = fixed rupees; "12% + ₹850" = both.
function parseMaking(text){
 const s=String(text??'').trim();let making_percent=0,making_fixed=0;
 if(!s)return {making_percent,making_fixed};
 for(const part of s.split('+')){
  const p=part.trim();if(!p)continue;
  const n=Number(p.replace(/₹|rs\.?|inr|\/-|%|,/gi,'').trim());
  if(!Number.isFinite(n)||n<0)return null;
  if(/₹|rs|inr|\/-/i.test(p))making_fixed+=n;else making_percent+=n;
 }
 return {making_percent,making_fixed};
}
function makingText(x){const p=+x.making_percent||0,f=+x.making_fixed||0;return [p?`${p}%`:'',f?`₹${f}`:''].filter(Boolean).join(' + ')||'0'}
const karatOf=p=>{const m=/^(\d+)K$/i.exec(String(p||''));return m?m[1]:null};
const findBy=(list,fn)=>list.find(x=>x.status==='IN_STOCK'&&fn(x))||list.find(fn);
function lookupItem(raw){
 const q=String(raw||'').trim().toLowerCase();if(!q)return null;
 return findBy(items,x=>String(x.epc).toLowerCase()===q||String(x.item_code).toLowerCase()===q)||null;
}
const latestSaleFor=id=>sales.find(s=>s.item_id===id);

// ---------- load & render ----------
async function load(){
 try{
  [items,sales,rates]=await Promise.all([api('/items'),api('/sales'),api('/rates')]);
  $('dbState').textContent='MySQL connected';$('dbState').className='pill ok';
  refreshRateDisplays();render();
  if(window.afterLoad)window.afterLoad(); // ext.js
 }catch(e){$('dbState').textContent='Database error: '+e.message;$('dbState').className='pill bad'}
}

function render(){
 const inStock=items.filter(x=>x.status==='IN_STOCK');
 $('sItems').textContent=inStock.length;
 $('sWeight').textContent=g3(inStock.reduce((a,x)=>a+(+x.weight_g||0),0));
 $('sScanned').textContent=scans.size;
 $('sMissing').textContent=audit.finished?inStock.filter(x=>!scans.has(x.epc)).length:0;

 const counts={};inStock.forEach(x=>{const c=x.category||'Other';counts[c]=(counts[c]||0)+1});
 $('overview').innerHTML=Object.keys(counts).length?Object.entries(counts).map(([k,v])=>`<span class="pill">${esc(k)}: ${v}</span>`).join(' '):'No inventory in stock. Add items or import a CSV backup.';

 // Stock comes from items; sold figures come from sale records (a reused tag keeps its old sales).
 const cats={},cat=c=>cats[c]??={sold:0,soldPcs:0,soldWt:0,stock:0,stockPcs:0,stockWt:0};
 inStock.forEach(x=>{const z=cat(x.category||'Other');z.stock++;z.stockPcs+=+x.pcs||1;z.stockWt+=+x.weight_g||0});
 sales.forEach(s=>{const z=cat(s.category||'Other');z.sold++;z.soldPcs+=+s.pcs||1;z.soldWt+=+s.weight_g||0});
 $('categorySummary').innerHTML=Object.entries(cats).map(([c,z])=>`<tr><td>${esc(c)}</td><td>${z.sold+z.stock}</td><td>${z.soldPcs+z.stockPcs}</td><td>${z.sold}</td><td>${z.soldPcs}</td><td>${z.stock}</td><td>${z.stockPcs}</td><td>${g3(z.soldWt+z.stockWt)}</td><td>${g3(z.soldWt)}</td><td>${g3(z.stockWt)}</td></tr>`).join('')||'<tr><td colspan="10">No data yet</td></tr>';
 $('recent').innerHTML=items.slice(0,8).map(x=>`<tr><td>${esc(x.epc)}</td><td>${esc(x.item_code)}</td><td>${esc(x.category)}</td><td>${esc(x.purity)}</td><td>${g3(x.weight_g)}</td><td>${esc(makingText(x))}</td><td>${statusText(x)}</td></tr>`).join('')||'<tr><td colspan="7">No items yet</td></tr>';

 renderStock();renderAudit();renderSales();
 const soldTotal=sales.reduce((a,s)=>a+(+s.total_amount||0),0);
 $('reportSummary').textContent=`${items.length} item records • ${inStock.length} in stock • ${g3(inStock.reduce((a,x)=>a+(+x.weight_g||0),0))} g gold in stock • ${sales.length} sales (${money(soldTotal)}) • ${scans.size} unique tags scanned in current audit.`;
}
const statusText=x=>x.status==='SOLD'?'SOLD':'IN STOCK';

// ---------- tabs ----------
function showTab(name){
 document.querySelectorAll('.tab').forEach(b=>{const on=b.dataset.tab===name;b.classList.toggle('active',on);b.classList.toggle('secondary',!on)});
 document.querySelectorAll('.tab').forEach(b=>$(b.dataset.tab).classList.toggle('hidden',b.dataset.tab!==name));
 const focusField={audit:'scanInput',calculator:'calcLookup',sales:'saleCode',add:'epc'}[name];
 if(focusField)$(focusField).focus();
 if(window.onTabShown)window.onTabShown(name); // ext.js
}
document.querySelectorAll('.tab').forEach(b=>b.onclick=()=>showTab(b.dataset.tab));

// ---------- add / edit stock ----------
function renderStock(){
 const q=($('searchStock').value||'').toLowerCase();
 $('stockRows').innerHTML=items.filter(x=>[x.epc,x.item_code,x.category,x.purity,x.remarks,statusText(x)].join(' ').toLowerCase().includes(q)).map(x=>`<tr><td>${esc(x.epc)}</td><td>${esc(x.item_code)}</td><td>${esc(x.category)}</td><td>${esc(x.purity)}</td><td>${g3(x.weight_g)}</td><td>${x.pcs}</td><td>${esc(makingText(x))}</td><td>${statusText(x)}</td><td class="nowrap">${x.status==='SOLD'
  ?`<button class="secondary small" onclick="undoSale(${x.id})">Undo sale</button>`
  :`<button class="gold small" onclick="sellItem(${x.id})">Sell</button>`} <button class="secondary small" onclick="editItem(${x.id})">Edit</button> <button class="danger small" onclick="deleteItem(${x.id})">Delete</button></td></tr>`).join('')||'<tr><td colspan="9">No items found</td></tr>';
}
$('searchStock').oninput=renderStock;
function clearForm(){editingId=null;['epc','code','weight','making','remarks'].forEach(id=>$(id).value='');$('pcs').value='1';$('category').value='Ring';$('purity').value='22K';$('saveItem').textContent='Save item';$('formTitle').textContent='Add / Edit jewellery item'}
$('clearForm').onclick=()=>{clearForm();$('formMsg').textContent=''};
$('epc').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();$('code').focus()}});
$('saveItem').onclick=async()=>{
 const making=parseMaking($('making').value);
 if(!$('epc').value.trim()){$('formMsg').textContent='RFID EPC / Tag ID is required.';return}
 if(!making){$('formMsg').textContent='Making charges must look like 12% or ₹850.';return}
 const pcs=Number($('pcs').value||1);
 if(!Number.isInteger(pcs)||pcs<1){$('formMsg').textContent='PC must be 1 or more.';return}
 const body={epc:$('epc').value.trim(),item_code:$('code').value.trim(),category:$('category').value,purity:$('purity').value,weight_g:$('weight').value||0,pcs,...making,remarks:$('remarks').value.trim()};
 try{
  const r=editingId?await api('/items/'+editingId,'PUT',body):await api('/items','POST',body);
  $('formMsg').textContent=r.reused?`Sold tag reused successfully for the new item ${r.item_code}.`:`Saved successfully (Item Code ${r.item_code}).`;
  clearForm();await load();$('epc').focus();
 }catch(e){$('formMsg').textContent=e.message}
};
window.editItem=id=>{
 const x=items.find(a=>a.id===id);if(!x)return;editingId=id;
 $('epc').value=x.epc;$('code').value=x.item_code;$('category').value=x.category;$('purity').value=x.purity;
 if(!$('category').value)$('category').value='Other';if(!$('purity').value)$('purity').value='Other';
 $('weight').value=x.weight_g;$('making').value=makingText(x)==='0'?'':makingText(x);$('pcs').value=x.pcs;$('remarks').value=x.remarks||'';
 $('saveItem').textContent='Update item';$('formTitle').textContent=`Editing ${x.item_code}`;$('formMsg').textContent='';showTab('add');
};
window.deleteItem=async id=>{
 const x=items.find(a=>a.id===id);if(!x)return;
 if(!confirm(`Delete item ${x.item_code} (EPC ${x.epc})? Its sale records, if any, are kept.`))return;
 try{await api('/items/'+id,'DELETE');if(editingId===id)clearForm();await load()}catch(e){alert(e.message)}
};
window.undoSale=async id=>{
 const x=items.find(a=>a.id===id),s=latestSaleFor(id);if(!x)return;
 if(!confirm(`Undo sale of ${x.item_code}? The item goes back in stock${s?` and sale bill ${s.bill_number} is deleted`:''}.`))return;
 try{await api(`/items/${id}/undo-sale`,'POST');await load()}catch(e){alert(e.message)}
};
window.sellItem=id=>{const x=items.find(a=>a.id===id);if(!x)return;showTab('calculator');$('calcLookup').value=x.item_code;fetchCalcItem()};

// ---------- RFID stock audit ----------
function renderAudit(){
 const active=items.filter(x=>x.status==='IN_STOCK'),known=new Map(active.map(x=>[x.epc,x]));
 const missing=audit.finished?active.filter(x=>!scans.has(x.epc)):[],extra=[...scans].filter(x=>!known.has(x));
 $('aExpected').textContent=active.length;$('aRead').textContent=scans.size;$('aMiss').textContent=missing.length;$('aExtra').textContent=extra.length;
 const rows=[...scans].map(epc=>{const x=known.get(epc);return `<tr><td>${esc(epc)}</td><td>${esc(x?.item_code||'—')}</td><td><span class="pill ${x?'ok-pill':'bad-pill'}">${x?'MATCHED':'EXTRA / UNKNOWN'}</span></td><td>${esc(x?.category||'—')}</td><td>${x?g3(x.weight_g):'—'}</td></tr>`});
 rows.push(...missing.map(x=>`<tr><td>${esc(x.epc)}</td><td>${esc(x.item_code)}</td><td><span class="pill bad-pill">MISSING</span></td><td>${esc(x.category)}</td><td>${g3(x.weight_g)}</td></tr>`));
 $('auditRows').innerHTML=rows.join('')||'<tr><td colspan="5">No tags scanned yet.</td></tr>';
 if(audit.started&&$('auditState').textContent==='No audit started.')$('auditState').textContent=audit.finished?'Audit completed. Missing and extra tags have been calculated.':`Audit in progress (${scans.size} tags read).`;
}
$('startAudit').onclick=async()=>{
 if(scans.size&&!confirm('Start a new audit? This clears the previous scanned-tag list.'))return;
 scans=new Set();activeReaderTags.clear();audit.started=true;audit.finished=false;saveAudit();
 await load();
 $('auditState').textContent='Audit in progress. Each tag is accepted once; remove it from the reader before scanning it again.';
 $('scannedItemDetail').textContent='Scan a registered tag to view its item details.';
 render();$('scanInput').focus();
};
function addScan(){
 const v=$('scanInput').value.trim();if(!v)return;
 if(!audit.started){$('auditState').textContent='Please click Start new audit first.';$('scanInput').value='';return}
 const now=Date.now(),last=activeReaderTags.get(v);
 if(last&&now-last<TAG_REMOVAL_GAP_MS){
  activeReaderTags.set(v,now); // reader still sees this tag: keep it latched
  $('auditState').textContent='Same tag is still on the reader — repeat reads ignored.';
  $('scanInput').value='';$('scanInput').focus();return;
 }
 activeReaderTags.set(v,now);scans.add(v);audit.finished=false;saveAudit();
 const found=findBy(items,x=>String(x.epc).trim().toLowerCase()===v.toLowerCase());
 $('scannedItemDetail').innerHTML=found
  ?`<b>Item found</b> · Code: ${esc(found.item_code)} · Category: ${esc(found.category)} · Purity: ${esc(found.purity)} · Gold Wt.: ${g3(found.weight_g)} g · Making: ${esc(makingText(found))} · Status: ${statusText(found)}`
  :`<b>Tag not found in inventory</b> · EPC: ${esc(v)}. Add this EPC in Add / Edit Stock before it can show item details.`;
 $('auditState').textContent=found?'Tag accepted and matched with inventory.':'Tag accepted, but no matching EPC exists in inventory.';
 $('scanInput').value='';render();$('scanInput').focus();
}
$('scanBtn').onclick=addScan;
$('scanInput').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();addScan()}});
$('finishAudit').onclick=async()=>{
 if(!audit.started){$('auditState').textContent='Start an audit first.';return}
 await load(); // compare against the latest stock in the database
 audit.finished=true;saveAudit();
 $('auditState').textContent='Audit completed. Missing and extra tags have been calculated.';render();
};
$('clearScans').onclick=()=>{if(confirm('Clear all scanned tags?')){scans=new Set();activeReaderTags.clear();audit.finished=false;saveAudit();render()}};

// ---------- bill ----------
function billHtml(s){
 const making=[+s.making_percent?`${+s.making_percent}%`:'',+s.making_fixed?`₹${(+s.making_fixed).toFixed(2)}`:''].filter(Boolean).join(' + ');
 return `<div style="font-family:Arial,sans-serif;color:#111;max-width:700px;margin:0 auto;padding:24px"><h2 style="text-align:center;margin-bottom:4px">ASHA JEWELLERS</h2><p style="text-align:center;margin-top:0">Sales Invoice</p><hr>
<p><b>Bill No:</b> ${esc(s.bill_number)} &nbsp; <b>Date:</b> ${esc(s.sale_date)}</p><p><b>Customer:</b> ${esc(s.customer_name)} &nbsp; <b>Mobile:</b> ${esc(s.customer_mobile||'—')}</p><hr>
<p><b>Item Code:</b> ${esc(s.item_code)}<br><b>Category:</b> ${esc(s.category)}<br><b>Purity:</b> ${esc(s.purity)}<br><b>Gold Weight:</b> ${g3(s.weight_g)} g<br><b>Pieces:</b> ${s.pcs}${+s.gold_rate_24k_per_10g?`<br><b>Gold Rate (24K):</b> ${money(s.gold_rate_24k_per_10g)} / 10g`:''}</p><hr>
${s.notes?`<p><i>${esc(s.notes)}</i></p>`:`<p>Gold Value: ${money(s.gold_value)}<br>Making Charges${making?` (${making})`:''}: ${money(s.making_amount)}<br>HUID (${s.pcs} × ${money(s.huid_rate_per_pc)}): ${money(s.huid_amount)}<br>Additional Charge: ${money(s.additional_charge)}<br>Subtotal: ${money(s.subtotal)}<br>GST (${+s.gst_percent}%): ${money(s.gst_amount)}</p><hr>
<h2 style="text-align:right">Total: ${money(s.total_amount)}</h2>`}<p style="text-align:center;margin-top:35px">Thank you for shopping with Asha Jewellers.</p></div>`;
}
function printBill(s){
 const w=window.open('','_blank','width=800,height=700');
 if(!w){alert('Please allow pop-ups to print the bill.');return}
 w.document.write('<!doctype html><html><head><meta charset="utf-8"><title>Asha Jewellers Bill '+esc(s.bill_number)+'</title><style>body{font-family:Arial,sans-serif}</style></head><body>'+billHtml(s)+'<script>window.onload=function(){window.print()}<\/script></body></html>');
 w.document.close();
}
window.printSale=id=>{const s=sales.find(x=>x.id===id);if(s)printBill(s)};
function breakdownHtml(p){
 return `Gold value (${p.purity_k}K @ ${money(p.purity_rate_per_10g)}/10g × ${g3(p.weight_g)} g): <b>${money(p.gold_value)}</b><br>Making charges (${esc(makingText(p))}): <b>${money(p.making_amount)}</b><br>HUID (${p.pcs} × ${money(p.huid_rate_per_pc)}): <b>${money(p.huid_amount)}</b><br>Additional charge: <b>${money(p.additional_charge)}</b><br>Subtotal: <b>${money(p.subtotal)}</b><br>GST (${p.gst_percent}%): <b>${money(p.gst_amount)}</b><hr><b>FINAL RATE: ${money(p.total_amount)}</b>`;
}

// ---------- sales tab ----------
function renderSales(){
 $('salesRows').innerHTML=sales.map(s=>`<tr><td>${esc(s.item_code)}</td><td>${esc(s.bill_number)}</td><td>${esc(s.sale_date)}</td><td>${esc(s.customer_name)}</td><td>${esc(s.customer_mobile||'')}</td><td>${g3(s.weight_g)}</td><td>${money(s.additional_charge)}</td><td>${s.notes?'<span class="hint">not recorded</span>':money(s.total_amount)}</td><td><button class="secondary small" onclick="printSale(${s.id})">Print</button></td></tr>`).join('')||'<tr><td colspan="9">No sales recorded yet.</td></tr>';
}
$('saleDate').value=today();
function resetSaleForm(){saleItem=null;lastSale=null;['saleCode','saleBill','saleCustomer','saleMobile','saleWeight'].forEach(id=>$(id).value='');$('saleAdditionCharge').value='0';$('saleDate').value=today();$('confirmSale').disabled=true;$('printSaleBill').classList.add('hidden')}
$('findSaleItem').onclick=()=>{
 saleItem=null;$('confirmSale').disabled=true;$('printSaleBill').classList.add('hidden');
 const code=$('saleCode').value.trim();
 if(!code){setStatus('saleItemResult','Please enter an item code.',true);return}
 const x=lookupItem(code);
 if(!x){setStatus('saleItemResult','No item found for this item code / EPC.',true);return}
 if(x.status==='SOLD'){setStatus('saleItemResult','This item is already marked SOLD.',true);return}
 if(!karatOf(x.purity)){setStatus('saleItemResult',`This item's purity is ${esc(x.purity)}, so its price cannot be calculated from the gold rate. Use the Price Calculator tab and choose a purity there.`,true);return}
 saleItem=x;
 $('saleWeight').value=x.weight_g||'';if(!$('saleBill').value.trim())$('saleBill').value=newBill();
 setStatus('saleItemResult',`Found: ${esc(x.item_code)} | ${esc(x.category)} | ${esc(x.purity)} | Gold weight: ${g3(x.weight_g)} g | Making: ${esc(makingText(x))} | PC: ${x.pcs} | RFID: ${esc(x.epc)}`);
 $('confirmSale').disabled=false;$('saleCustomer').focus();
};
$('saleCode').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();$('findSaleItem').click()}});
$('saleCode').addEventListener('input',()=>{saleItem=null;$('confirmSale').disabled=true});
$('confirmSale').onclick=async()=>{
 if(!saleItem)return;
 const customer=$('saleCustomer').value.trim(),date=$('saleDate').value,raw=$('saleWeight').value.trim();
 if(!customer||!date){alert('Please enter Customer Name and Sale Date.');return}
 const weight=raw===''?+saleItem.weight_g:Number(raw);
 if(!Number.isFinite(weight)||weight<=0||weight>+saleItem.weight_g){alert('Enter a valid sale weight not greater than item weight.');return}
 try{
  $('confirmSale').disabled=true;
  const s=await api('/sales','POST',{item_id:saleItem.id,bill_number:$('saleBill').value.trim(),sale_date:date,customer_name:customer,customer_mobile:$('saleMobile').value.trim(),weight_g:weight,additional_charge:$('saleAdditionCharge').value||0});
  saleItem=null;lastSale=s;
  setStatus('saleItemResult',`Sale saved successfully. Bill ${esc(s.bill_number)}.<br>${breakdownHtml({...s,purity_k:karatOf(s.purity),purity_rate_per_10g:s.gold_rate_24k_per_10g*s.purity_factor/100})}`);
  ['saleCode','saleBill','saleCustomer','saleMobile','saleWeight'].forEach(id=>$(id).value='');$('saleAdditionCharge').value='0';
  $('printSaleBill').classList.remove('hidden');await load();
 }catch(e){$('confirmSale').disabled=false;setStatus('saleItemResult',esc(e.message),true)}
};
$('printSaleBill').onclick=()=>lastSale&&printBill(lastSale);
$('clearSaleForm').onclick=()=>{resetSaleForm();setStatus('saleItemResult','Enter an item code and select Find Item.')};

// ---------- price calculator ----------
function resetCalcSaleUi(){
 calcSale=null;$('calcCustomerForm').classList.add('hidden');$('calcPrintActions').classList.add('hidden');$('calcPrintArea').classList.add('hidden');
}
function invalidateQuote(){
 calcQuote=null;resetCalcSaleUi();$('openCalcSale').disabled=true;$('openCalcSale').textContent='Sale (calculate price first)';
 $('saleWorkflowHint').textContent='Step 1: Fetch item details → Step 2: Calculate Price → Step 3: Sale → Step 4: Customer details → Step 5: Print Bill.';
}
function fetchCalcItem(){
 invalidateQuote();calcItem=null;
 const x=lookupItem($('calcLookup').value);
 if(!x){$('calcItemInfo').textContent='No item found. Check RFID EPC / Item Code.';return}
 calcItem=x;
 $('calcWeight').value=x.weight_g||'';$('calcPieces').value=x.pcs||1;
 const k=karatOf(x.purity);if(k)$('calcPurity').value=k;
 $('calcMaking').value=makingText(x)==='0'?'':makingText(x);
 $('calcItemInfo').textContent=`Loaded ${x.item_code}: ${x.category}, ${x.purity}, ${g3(x.weight_g)} g, Making ${makingText(x)}, PC ${x.pcs}.`
  +(x.status==='SOLD'?' This item is already SOLD — you can calculate, but not sell it.':'')
  +(k?'':` Purity ${x.purity} has no gold rate — choose the purity to use.`);
}
$('calcFind').onclick=fetchCalcItem;
$('calcLookup').addEventListener('input',()=>{calcItem=null;invalidateQuote()});
$('calcLookup').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();fetchCalcItem()}});
document.querySelectorAll('.calcInput').forEach(el=>el.addEventListener('input',invalidateQuote));
function calcInputs(){
 const making=parseMaking($('calcMaking').value);
 if(!making)return null;
 return {purity_k:$('calcPurity').value,weight_g:$('calcWeight').value,...making,pcs:$('calcPieces').value||1,huid_rate_per_pc:$('calcHuid').value||0,additional_charge:$('calcAdditional').value||0,gst_percent:$('calcGst').value||0};
}
$('calculatePrice').onclick=async()=>{
 invalidateQuote();
 const body=calcInputs();
 if(!body){setStatus('calcResult','Making charges must look like 12 (percent) or ₹850 (fixed).',true);return}
 try{
  calcQuote=await api('/quote','POST',body);
  setStatus('calcResult',breakdownHtml(calcQuote)+'<br><span class="hint">Final amount includes gold value, making charges, HUID, additional charge and GST.</span>');
  if(calcItem&&calcItem.status==='IN_STOCK'){$('openCalcSale').disabled=false;$('openCalcSale').textContent='Sale';$('saleWorkflowHint').textContent='Price calculated. Now click Sale, enter customer details, complete sale, then print bill.'}
  else $('saleWorkflowHint').textContent=calcItem?'This item is already sold.':'Price calculated. To sell, first fetch an inventory item by RFID EPC / Item Code.';
 }catch(e){setStatus('calcResult',esc(e.message),true)}
};
$('calcClear').onclick=()=>{
 calcItem=null;invalidateQuote();
 ['calcLookup','calcWeight','calcMaking'].forEach(id=>$(id).value='');
 $('calcAdditional').value='0';$('calcGst').value=rates.gst_percent||3;$('calcPieces').value='1';$('calcHuid').value=rates.huid_rate_per_pc||88.5;$('calcPurity').value='22';
 $('calcItemInfo').textContent='No item selected.';setStatus('calcResult','Calculation will appear here.');
};
$('openCalcSale').onclick=()=>{
 if(!calcQuote||!calcItem){alert('Pehle RFID EPC ya Item Code se inventory item Fetch Details karein, phir Calculate Price.');return}
 if(calcItem.status==='SOLD'){alert('This item is already sold.');return}
 $('calcCustomerForm').classList.remove('hidden');$('calcPrintActions').classList.add('hidden');$('calcPrintArea').classList.add('hidden');
 $('calcSaleDate').value=today();$('calcBillNumber').value=newBill();$('calcCustomerName').focus();
};
$('cancelCalcSale').onclick=resetCalcSaleUi;
$('saveCalcSale').onclick=async()=>{
 const customer=$('calcCustomerName').value.trim(),bill=$('calcBillNumber').value.trim(),date=$('calcSaleDate').value;
 if(!customer||!bill||!date){alert('Customer Name, Bill Number and Sale Date are required.');return}
 const body=calcInputs();if(!body||!calcItem)return;
 try{
  $('saveCalcSale').disabled=true;
  calcSale=await api('/sales','POST',{...body,item_id:calcItem.id,customer_name:customer,customer_mobile:$('calcCustomerPhone').value.trim(),bill_number:bill,sale_date:date});
  $('calcPrintArea').innerHTML=billHtml(calcSale);$('calcPrintArea').classList.remove('hidden');
  $('calcCustomerForm').classList.add('hidden');$('calcPrintActions').classList.remove('hidden');
  $('openCalcSale').disabled=true;$('saleWorkflowHint').textContent=`Sale completed. Bill ${calcSale.bill_number} saved. Click Print Bill.`;
  ['calcCustomerName','calcCustomerPhone'].forEach(id=>$(id).value='');
  const s=calcSale;await load();calcItem=items.find(x=>x.id===s.item_id)||null;
 }catch(e){alert(e.message)}finally{$('saveCalcSale').disabled=false}
};
$('printCalcBill').onclick=()=>calcSale&&printBill(calcSale);

// ---------- gold rates ----------
function refreshRateDisplays(){
 const r=+rates.gold_rate_24k_per_10g||0,f22=+rates.factor_22||92,f18=+rates.factor_18||76;
 $('globalRate24').value=rates.gold_rate_24k_per_10g||'';$('factor22').value=f22;$('factor18').value=f18;
 $('defaultHuid').value=rates.huid_rate_per_pc??88.5;$('defaultGst').value=rates.gst_percent??3;
 $('displayRate22').value=r?(r*f22/100).toFixed(2):'';$('displayRate18').value=r?(r*f18/100).toFixed(2):'';
 $('calcRate').value=r?r.toFixed(2)+' (24K base)':'';
 if(!calcQuote){$('calcHuid').value=rates.huid_rate_per_pc??88.5;$('calcGst').value=rates.gst_percent??3}
}
['globalRate24','factor22','factor18'].forEach(id=>$(id).addEventListener('input',()=>{const r=+$('globalRate24').value||0;$('displayRate22').value=r?(r*$('factor22').value/100).toFixed(2):'';$('displayRate18').value=r?(r*$('factor18').value/100).toFixed(2):''}));
$('saveGlobalRates').onclick=async()=>{
 const r=Number($('globalRate24').value),f22=Number($('factor22').value),f18=Number($('factor18').value),huid=Number($('defaultHuid').value),gst=Number($('defaultGst').value);
 if(!(r>0)||!(f22>0&&f22<=100)||!(f18>0&&f18<=100)||!(huid>=0)||!(gst>=0)){alert('Enter valid 24K rate, purity factors, HUID and GST.');return}
 try{
  rates=await api('/rates','PUT',{gold_rate_24k_per_10g:r,factor_22:f22,factor_18:f18,huid_rate_per_pc:huid,gst_percent:gst});
  invalidateQuote();refreshRateDisplays();
  setStatus('rateMsg',`Saved. 24K ₹${r.toFixed(2)} / 10g · 22K ₹${(r*f22/100).toFixed(2)} / 10g · 18K ₹${(r*f18/100).toFixed(2)} / 10g`);
 }catch(e){setStatus('rateMsg',esc(e.message),true)}
};

// ---------- reports & backup ----------
function csvEscape(v){return '"'+String(v??'').replace(/"/g,'""')+'"'}
function download(name,rows){
 const blob=new Blob(['﻿'+rows.map(r=>r.map(csvEscape).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
 const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
const stamp=()=>today();
// Same columns as the V16 export, so either file can be imported here.
$('exportCsv').onclick=()=>{
 const cols=['epc','code','category','purity','weight','making','pcs','remarks','status','saleWeight','soldAt','billNumber','customerName','additionCharge'];
 download(`asha-jewellers-inventory-${stamp()}.csv`,[cols,...items.map(x=>{const s=x.status==='SOLD'?latestSaleFor(x.id):null;
  return [x.epc,x.item_code,x.category,x.purity,x.weight_g,makingText(x)==='0'?'':makingText(x),x.pcs,x.remarks,x.status,s?.weight_g,s?.sale_date,s?.bill_number,s?.customer_name,s?.additional_charge]})]);
};
$('exportSales').onclick=()=>{
 const cols=['bill_number','sale_date','customer_name','customer_mobile','item_code','epc','category','purity','weight_g','pcs','gold_rate_24k_per_10g','making_percent','making_fixed','huid_rate_per_pc','additional_charge','gst_percent','gold_value','making_amount','huid_amount','subtotal','gst_amount','total_amount','notes'];
 download(`asha-jewellers-sales-${stamp()}.csv`,[cols,...sales.map(s=>cols.map(k=>s[k]))]);
};
$('exportAudit').onclick=()=>{
 const known=new Map(items.filter(x=>x.status==='IN_STOCK').map(x=>[x.epc,x])),rows=[['epc','code','result','category','weight']];
 [...scans].forEach(epc=>{const x=known.get(epc);rows.push([epc,x?.item_code||'',x?'MATCHED':'EXTRA',x?.category||'',x?.weight_g??''])});
 if(audit.finished)items.filter(x=>x.status==='IN_STOCK'&&!scans.has(x.epc)).forEach(x=>rows.push([x.epc,x.item_code,'MISSING',x.category,x.weight_g]));
 download(`asha-jewellers-audit-${stamp()}.csv`,rows);
};
function parseCSV(text){
 const lines=text.replace(/^﻿/,'').split(/\r?\n/).filter(l=>l.trim());if(lines.length<2)return [];
 const parse=line=>{const a=[];let s='',q=false;for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'&&q&&line[i+1]==='"'){s+='"';i++}else if(c==='"')q=!q;else if(c===','&&!q){a.push(s);s=''}else s+=c}a.push(s);return a};
 const h=parse(lines[0]).map(x=>x.trim().toLowerCase());
 return lines.slice(1).map(l=>{const a=parse(l),o={};h.forEach((k,i)=>o[k]=(a[i]||'').trim());return o}).filter(x=>x.epc);
}
$('importFile').onchange=async e=>{
 const f=e.target.files[0];if(!f)return;e.target.value='';
 const data=parseCSV(await f.text());
 if(!data.length){alert('No rows with an epc column were found in this CSV.');return}
 const badMaking=[];
 const rows=data.map((x,i)=>{let m=parseMaking(x.making);if(!m){badMaking.push(`Row ${i+2}: making "${x.making}" not understood, set to 0`);m={making_percent:0,making_fixed:0}}
  return {epc:x.epc,item_code:x.code||x.item_code,category:x.category,purity:x.purity,weight_g:x.weight||x.weight_g,pcs:x.pcs,...m,remarks:x.remarks,status:x.status,
   sale_weight:x.saleweight,sale_date:x.soldat,bill_number:x.billnumber,customer_name:x.customername,customer_mobile:x.customerphone,additional_charge:x.additioncharge}});
 if(!confirm(`Import ${rows.length} rows from ${f.name}? Items whose EPC already exists will be overwritten.`))return;
 try{
  const r=await api('/import','POST',{rows});await load();
  const notes=[...badMaking,...r.skipped];
  $('importResult').className='status'+(notes.length?' error':'');
  $('importResult').innerHTML=`${r.rows} rows read • ${r.added} new items added • ${r.updated} existing items updated • ${r.sales} sale records created`+(notes.length?'<br>'+notes.map(esc).join('<br>'):'');
 }catch(err){$('importResult').className='status error';$('importResult').textContent='Import failed, nothing was changed: '+err.message}
};

load();
