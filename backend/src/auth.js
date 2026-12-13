// Worker accounts and bearer tokens for the mobile app.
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
  const [r0]=await db.query('SELECT id FROM users WHERE id=?',[q.params.id]);
  if(!r0.length)throw httpError(404,'User not found');
  await db.query('UPDATE users SET full_name=?,role=?,active=? WHERE id=?',[v.full_name,v.role,active,q.params.id]);
  if(has(q.body.password))await db.query('UPDATE users SET password_hash=? WHERE id=?',[hashPassword(String(q.body.password)),q.params.id]);
  // A new password or disabling the account signs the user out everywhere.
  if(has(q.body.password)||!active)await db.query('DELETE FROM api_tokens WHERE user_id=?',[q.params.id]);
  const [r]=await db.query('SELECT * FROM users WHERE id=?',[q.params.id]);s.json(publicUser(r[0]));
 }));
 app.delete('/api/users/:id',route(async(q,s)=>{
  await db.query('DELETE FROM api_tokens WHERE user_id=?',[q.params.id]);
  const [r]=await db.query('DELETE FROM users WHERE id=?',[q.params.id]);
  if(!r.affectedRows)throw httpError(404,'User not found');
  s.json({ok:true}); // their reports stay, with performed_by kept as text
 }));
}

module.exports={login,requireUser,mountUserAdmin,publicUser,hashPassword};
