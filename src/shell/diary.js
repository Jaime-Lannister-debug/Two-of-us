// 仅防旁观，本机 PIN 不替代云端身份验证。
export async function unlockDiary(app){
  const s=app.state, epoch=s.cloudEpoch, key='diary-pin:'+s.cloudUser.id;
  let code;
  try{code=localStorage.getItem(key)}catch{return false}
  if(!code)return true;
  const pin=prompt('请输入本机日记 PIN');
  if(!pin)return false;
  const [salt,expected]=code.split(':');
  const ok=await digest(pin,salt)===expected;
  if(!ok)alert('PIN 不正确');
  return ok && epoch===s.cloudEpoch;
}
async function digest(pin,salt){
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',enc.encode(pin),'PBKDF2',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:enc.encode(salt),iterations:210000},key,256);
  return [...new Uint8Array(bits)].join('.');
}
export async function setPin(app){
  const uid=app.state.cloudUser.id;
  if(!await unlockDiary(app))return;
  const pin=prompt('设置本机日记 PIN（6–12 位数字，留空取消本机 PIN）');
  if(pin===null)return;
  if(pin&&!/^\d{6,12}$/.test(pin)){alert('请输入 6–12 位数字');return}
  const key='diary-pin:'+uid,salt=crypto.randomUUID();
  if(pin)localStorage.setItem(key,salt+':'+await digest(pin,salt));
  else localStorage.removeItem(key);
  alert(pin?'本机 PIN 已设置':'本机 PIN 已取消');
}
