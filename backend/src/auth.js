// Accounts and sign-in: bearer tokens for the mobile app, a session cookie for the website (admins only).
const crypto=require('crypto');
const db=require('./db');
const {clean,has,httpError,route,localDateTime}=require('./util');

const TOKEN_DAYS=30;
const sha256=s=>crypto.createHash('sha256').update(s).digest('hex');

function hashPassword(password){
 const salt=crypto.randomBytes(16);
 return salt.toString('hex')+'$'+crypto.scryptSync(password,salt,64).toString('hex');
}
function verifyPassword(password,stored){
 const [saltHex,hashHex]=String(stored||'').split('$');
 if(!saltHex||!hashHex)return false;
 const expected=Buffer.from(hashHex,'hex');
 const actual=crypto.scryptSync(String(password),Buffer.from(saltHex,'hex'),expected.length);
 return crypto.timingSafeEqual(actual,expected);
}
const publicUser=u=>({id:u.id,username:u.username,full_name:u.full_name,role:u.role,active:!!u.active});

async function login(username,password,deviceId){
 const [r]=await db.query('SELECT * FROM users WHERE username=?',[clean(username)]);
 const u=r[0];
 // Same message whether the user or the password is wrong.
 if(!u||!verifyPassword(password,u.password_hash))throw httpError(401,'Wrong username or password');
 if(!u.active)throw httpError(403,'This account is disabled');
 const token=crypto.randomBytes(32).toString('hex');
 const expires=new Date(Date.now()+TOKEN_DAYS*86400000);
 await db.query('INSERT INTO api_tokens(token_hash,user_id,device_id,expires_at) VALUES(?,?,?,?)',[sha256(token),u.id,clean(deviceId).slice(0,120)||null,localDateTime(expires)]);
 return {token,expires_at:expires.toISOString(),user:publicUser(u)};
}

// Middleware: requires "Authorization: Bearer <token>" from an active user.
const requireUser=route(async(req,res,next)=>{
 const m=/^Bearer\s+([0-9a-f]{64})$/i.exec(req.get('authorization')||'');
 if(!m)throw httpError(401,'Sign in first (missing or malformed Authorization header)');
 const [r]=await db.query('SELECT u.*,t.device_id AS token_device FROM api_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=? AND t.expires_at>NOW()',[sha256(m[1].toLowerCase())]);
 if(!r.length)throw httpError(401,'Session expired, sign in again');
 if(!r[0].active)throw httpError(403,'This account is disabled');
 req.user=r[0];req.tokenHash=sha256(m[1].toLowerCase());
 next();
});

// ---------- website: manage worker accounts ----------
async function lastAdminCheck(id){
 const [r]=await db.query("SELECT COUNT(*) n FROM users WHERE role='ADMIN' AND active=1 AND id<>?",[id]);
 if(!r[0].n)throw httpError(400,'At least one active admin account must remain.');
}
function mountUserAdmin(app){
 const validate=(b,isNew)=>{
  const username=clean(b.username).toLowerCase(),full_name=clean(b.full_name),role=clean(b.role).toUpperCase()||'WORKER';
  if(isNew&&!/^[a-z0-9._-]{3,60}$/.test(username))throw httpError(400,'Username: 3-60 characters, letters, digits, dot, dash or underscore');
  if(!full_name)throw httpError(400,'Full name is required');
  if(!['ADMIN','WORKER'].includes(role))throw httpError(400,'Role must be ADMIN or WORKER');
  if((isNew||has(b.password))&&String(b.password||'').length<6)throw httpError(400,'Password must be at least 6 characters');
  return {username,full_name,role};
 };
 app.get('/api/users',route(async(q,s)=>{const [r]=await db.query('SELECT * FROM users ORDER BY username');s.json(r.map(publicUser))}));
 app.post('/api/users',route(async(q,s)=>{
  const v=validate(q.body,true);
  const [dup]=await db.query('SELECT id FROM users WHERE username=?',[v.username]);
  if(dup.length)throw httpError(409,'That username is already taken');
  const [ins]=await db.query('INSERT INTO users(username,full_name,password_hash,role) VALUES(?,?,?,?)',[v.username,v.full_name,hashPassword(String(q.body.password)),v.role]);
  const [r]=await db.query('SELECT * FROM users WHERE id=?',[ins.insertId]);s.status(201).json(publicUser(r[0]));
 }));
 app.put('/api/users/:id',route(async(q,s)=>{
  const v=validate(q.body,false),active=q.body.active===false||q.body.active===0||q.body.active==='0'?0:1;
  const [r0]=await db.query('SELECT id,role FROM users WHERE id=?',[q.params.id]);
  if(!r0.length)throw httpError(404,'User not found');
  if(q.user&&Number(q.params.id)===q.user.id&&(!active||v.role!=='ADMIN'))throw httpError(400,'You cannot disable your own account or remove your own admin role.');
  if(r0[0].role==='ADMIN'&&(!active||v.role!=='ADMIN'))await lastAdminCheck(q.params.id);
  await db.query('UPDATE users SET full_name=?,role=?,active=? WHERE id=?',[v.full_name,v.role,active,q.params.id]);
  if(has(q.body.password))await db.query('UPDATE users SET password_hash=? WHERE id=?',[hashPassword(String(q.body.password)),q.params.id]);
  // A new password or disabling the account signs the user out everywhere.
  if(has(q.body.password)||!active)await db.query('DELETE FROM api_tokens WHERE user_id=?',[q.params.id]);
  const [r]=await db.query('SELECT * FROM users WHERE id=?',[q.params.id]);s.json(publicUser(r[0]));
 }));
 app.delete('/api/users/:id',route(async(q,s)=>{
  if(q.user&&Number(q.params.id)===q.user.id)throw httpError(400,'You cannot delete your own account.');
  const [r0]=await db.query('SELECT role FROM users WHERE id=?',[q.params.id]);
  if(r0.length&&r0[0].role==='ADMIN')await lastAdminCheck(q.params.id);
  await db.query('DELETE FROM api_tokens WHERE user_id=?',[q.params.id]);
  const [r]=await db.query('DELETE FROM users WHERE id=?',[q.params.id]);
  if(!r.affectedRows)throw httpError(404,'User not found');
  s.json({ok:true}); // their reports stay, with performed_by kept as text
 }));
}

// ---------- website sign-in (session cookie) ----------
const COOKIE='asha_session';
function cookieToken(req){
 const m=new RegExp('(?:^|;\\s*)'+COOKIE+'=([0-9a-f]{64})(?:;|$)','i').exec(req.get('cookie')||'');
 return m?m[1].toLowerCase():null;
}
function setSessionCookie(req,res,token,maxAgeSec){
 const secure=req.secure||req.get('x-forwarded-proto')==='https'?'; Secure':'';
 res.setHeader('Set-Cookie',`${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`);
}
// Failed sign-ins per IP: 10 per 15 minutes, then refused until the window passes.
const failures=new Map();
function checkRate(ip){
 const now=Date.now(),f=failures.get(ip);
 if(f&&now-f.first>15*60000){failures.delete(ip);return}
 if(f&&f.count>=10)throw httpError(429,'Too many wrong sign-ins. Try again in 15 minutes.');
}
function noteFailure(ip){const now=Date.now(),f=failures.get(ip);if(!f||now-f.first>15*60000)failures.set(ip,{first:now,count:1});else f.count++}

// Middleware for the website's API: a signed-in ADMIN (cookie, or a bearer token for scripts).
const requireAdmin=route(async(req,res,next)=>{
 let token=cookieToken(req);
 if(!token){const m=/^Bearer\s+([0-9a-f]{64})$/i.exec(req.get('authorization')||'');token=m?m[1].toLowerCase():null}
 if(!token)throw httpError(401,'Please sign in');
 const [r]=await db.query('SELECT u.* FROM api_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=? AND t.expires_at>NOW()',[sha256(token)]);
 if(!r.length)throw httpError(401,'Session expired, please sign in again');
 if(!r[0].active)throw httpError(403,'This account is disabled');
 if(r[0].role!=='ADMIN')throw httpError(403,'The website is for admin accounts. Worker accounts sign in on the mobile app.');
 req.user=r[0];req.tokenHash=sha256(token);
 next();
});

function mountWebAuth(app){
 app.post('/api/auth/login',route(async(q,s)=>{
  const ip=q.ip||'';checkRate(ip);
  let out;
  try{out=await login(q.body.username,q.body.password,'website')}
  catch(e){if(e.status===401)noteFailure(ip);throw e}
  if(out.user.role!=='ADMIN'){
   await db.query('DELETE FROM api_tokens WHERE token_hash=?',[sha256(out.token)]);
   throw httpError(403,'The website is for admin accounts. Worker accounts sign in on the mobile app.');
  }
  failures.delete(ip);
  setSessionCookie(q,s,out.token,TOKEN_DAYS*86400);
  s.json({user:out.user,expires_at:out.expires_at});
 }));
 app.post('/api/auth/logout',route(async(q,s)=>{
  const t=cookieToken(q);
  if(t)await db.query('DELETE FROM api_tokens WHERE token_hash=?',[sha256(t)]);
  setSessionCookie(q,s,'',0);s.json({ok:true});
 }));
 // Everything else under /api needs a signed-in admin, except the mobile API (own tokens),
 // sign-in itself, and the door reader uploads from the Reader Bridge (secret door key in the URL).
 app.use('/api',(q,s,nx)=>{
  if(q.path.startsWith('/mobile/')||q.path==='/auth/login'||q.path==='/auth/logout'||/^\/gate\/[A-Za-z0-9]{16,64}\/upload$/.test(q.path))return nx();
  requireAdmin(q,s,nx);
 });
 app.get('/api/auth/me',(q,s)=>s.json({user:publicUser(q.user)}));
}

// First start: create the admin account if there is no admin yet (username admin, password admin123).
async function ensureDefaultAdmin(){
 const [r]=await db.query("SELECT id FROM users WHERE role='ADMIN' LIMIT 1");
 if(r.length)return;
 const [u]=await db.query("SELECT id FROM users WHERE username='admin'");
 if(u.length)await db.query("UPDATE users SET role='ADMIN',active=1,password_hash=? WHERE id=?",[hashPassword('admin123'),u[0].id]);
 else await db.query("INSERT INTO users(username,full_name,password_hash,role) VALUES('admin','Administrator',?,'ADMIN')",[hashPassword('admin123')]);
 console.log('Created the website admin account: admin / admin123');
}

module.exports={login,requireUser,requireAdmin,mountWebAuth,ensureDefaultAdmin,mountUserAdmin,publicUser,hashPassword};
