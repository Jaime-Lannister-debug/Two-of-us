import { decimal } from '../ledger/money.js';
import { $, esc, toast } from '../core/dom.js';
import { decodeRow, travelPhotos } from '../collections/model.js';
import { ledgerReceipts } from '../ledger/receipts.js';
import { R2_PUBLIC_BASE_URL } from '../core/config.js';

function download(data, name, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data], {type}));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

// 防止表格软件把用户填写的文本解释成公式。
export function ledgerCSV(doc) {
  const categories = new Map((doc.ledger_categories || []).map(c => [c.id,c.name]));
  const names = new Map((doc.shared_profiles || []).map(p => [p.user_id,p.nickname]));
  const rows = [['日期','收支','金额','性质','用途','分类','二级分类','支付或收款','说明','备注','支付方式','记录人','分摊']];
  for (const e of doc.ledger_entries || []) {
    rows.push([e.occurred_on,e.kind==='expense'?'支出':'收入',decimal(e.amount_minor),
      e.scope==='shared'?'一起':'各自',({self:'自己',romance:'恋爱'})[e.purpose]||'未分类',
      categories.get(e.category_id),categories.get(e.subcategory_id),names.get(e.payer_user_id)||e.payer_user_id,
      e.description,e.notes,e.payment_method,names.get(e.created_by)||e.created_by,
      (doc.ledger_allocations||[]).filter(a=>a.entry_id===e.id).map(a=>(names.get(a.user_id)||a.user_id)+' '+decimal(a.amount_minor)).join('；')]);
  }
  return '\ufeff'+rows.map(r=>r.map(x=>'"'+String(x??'').replace(/^(?=\s*[=+@-])/,"'").replaceAll('"','""')+'"').join(',')).join('\r\n');
}

export function createCenter(app) {
  const s=app.state, space=app.config.SHARED_ID, receipts=ledgerReceipts(app);
  const key=()=> 'backup:'+space+':'+s.cloudUser.id;
  const last=()=>{try{return Number(localStorage.getItem(key()))}catch{return 0}};
  function remindBackup(){
    if(!s.cloudUser || !s.together.member || s.reminded) return;
    s.reminded=true;
    if(Date.now()-last()>30*86400000) $('#exportBackup').textContent='数据管理 · 建议备份';
  }
  function clearCenter(){
    const dialog=$('#center');
    if(dialog.open) dialog.close();
    $('#binRows').replaceChildren();
    $('#backupFile').value='';
    $('#centerStatus').textContent='';
    $('#exportBackup').textContent='数据管理与回收站';
    s.reminded=false;
    receipts.dispose();
  }
  async function run(action, file){
    const epoch=s.cloudEpoch, host=$('#center'), status=$('#centerStatus');
    if(!s.cloudUser || host.dataset.busy) return;
    host.dataset.busy='1';
    const guard=()=>{if(epoch!==s.cloudEpoch || !host.open) throw Error('已取消')};
    const rpc=async(name,args={})=>{
      const {data,error}=await s.cloud.rpc(name,{p_space:space,...args});
      guard();
      if(error) throw Error(error.code==='PGRST202'?'数据中心尚未启用，请先执行版本升级脚本。':error.message);
      return data;
    };
    try{
      status.textContent='正在读取…';
      if(action==='bin' || action.startsWith('restore:')){
        const id=action.split(':')[1];
        if(id && !confirm('恢复这条记录及其关联内容？')){status.textContent='';return}
        const rows=await rpc('life_bin',id?{p_restore:id}:{});
        $('#binRows').innerHTML=rows.map(r=>'<p><strong>'+esc(r.kind==='milestones'?r.title+' · '+r.count+' 条纪念记录':decodeRow(r).title)+'</strong><br>'+
          esc(app.actions.personLabel(r.actor))+' · '+new Date(r.deleted).toLocaleDateString()+' 删除 <button class="btn secondary" data-center="restore:'+esc(r.id)+'">恢复</button></p>').join('');
        status.textContent=(id?'已恢复。':'')+(rows.length?'删除后可恢复 30 天。':'回收站是空的。');
        if(id) await Promise.all([app.actions.loadSharedItems(),app.actions.loadTogether()]);
        return;
      }
      if(action==='import'){
        const doc=JSON.parse(await file.text());guard();
        if(doc?.version===1 && doc.shared_id===space && Array.isArray(doc.items)){
          const missing=new Map();
          for(const item of doc.items){
            if(!/^[0-9a-f-]{36}$/i.test(item?.id)||s.rawRows.has(item.id))continue;
            const {id,...rest}=decodeRow({id:item.id,content:JSON.stringify(item)});
            missing.set(id,{id,shared_id:space,content:JSON.stringify(rest)});
          }
          if(!missing.size){status.textContent='没有缺失的收藏。';return}
          if(!confirm('以当前账号补回 '+missing.size+' 条旧版收藏？')){status.textContent='已取消';return}
          const {error}=await s.cloud.from('shared_items').insert([...missing.values()]);
          guard();if(error)throw error;
          await app.actions.loadSharedItems();status.textContent='旧版收藏已补回。';return;
        }
        if(doc?.version!==2 || doc.shared_id!==space)throw Error('请选择本空间的 V2 完整备份。');
        if(!confirm('从 '+doc.exported_at+' 补回缺失记录？已存在的记录不会被覆盖。')){status.textContent='已取消';return}
        const result=await rpc('life_backup',{p_restore:doc});
        status.textContent='已补回 '+result.restored+' 条记录。';
        await Promise.all([app.actions.loadSharedItems(),app.actions.loadTogether(),app.actions.loadPeople()]);
        return;
      }
      const dir=action==='photos'?await window.showDirectoryPicker({mode:'readwrite'}):null;
      guard();
      const doc=await rpc('life_backup'), prefix='two-us-'+doc.exported_at.slice(0,10);
      if(action==='photos'){
        const links=new Set((doc.shared_items||[]).flatMap(x=>{const r=decodeRow(x);return [...travelPhotos(r),r.coverImage,r.thumb]}).concat((doc.milestone_memories||[]).flatMap(x=>x.photos),(doc.opened_letters||[]).map(x=>x.photo)));
        const sources=[...links].filter(x=>x?.startsWith(R2_PUBLIC_BASE_URL+'/')||x?.startsWith('data:image/'));
        const jobs=[...sources.map(url=>({url})),...(doc.ledger_receipts||[]).map(x=>({receipt:x.entry_id}))];
        const folder=await dir.getDirectoryHandle(prefix+'-'+crypto.randomUUID().slice(0,8),{create:true});
        async function write(name,blob){
          guard();const handle=await folder.getFileHandle(name,{create:true});
          const out=await handle.createWritable();await out.write(blob);await out.close();
        }
        for(const [i,job] of jobs.entries()){
          guard();status.textContent='保存图片 '+(i+1)+' / '+jobs.length;
          try{
            const url=job.url||await receipts.read(job.receipt);
            const res=await fetch(url,{credentials:'omit',signal:AbortSignal.timeout(60000)});
            const blob=await res.blob();
            if(!res.ok||!blob.type.startsWith('image/'))throw Error('读取失败');
            job.file=(i+1)+'.'+({ 'image/jpeg':'jpg','image/webp':'webp','image/png':'png' }[blob.type]||'img');
            await write(job.file,blob);
          }catch(e){job.error=e.message}
        }
        await write('index.json',JSON.stringify(jobs,null,2));
        guard();status.textContent='共 '+jobs.length+' 张，失败 '+jobs.filter(j=>j.error).length+' 张。详情见 index.json。';
        return;
      }
      if(action==='csv') download(ledgerCSV(doc),prefix+'.csv','text/csv;charset=utf-8');
      else{
        download(JSON.stringify(doc,null,2),prefix+'.json','application/json');
        try{localStorage.setItem(key(),Date.now())}catch{}
        $('#exportBackup').textContent='数据管理与回收站';
      }
      status.textContent='已发起下载，请确认文件已保存。';
    }catch(e){if(epoch===s.cloudEpoch)status.textContent=e.name==='AbortError'?'已取消':'操作失败：'+e.message}
    finally{delete host.dataset.busy; receipts.dispose()}
  }
  function initCenter(){
    const dialog=$('#center');
    $('#exportBackup').onclick=()=>{
      if(!s.together.member)return toast('请先加入共享空间。');
      $('#centerStatus').textContent=last()?'本机上次导出：'+new Date(last()).toLocaleString():'本机暂无备份记录';
      dialog.showModal();
    };
    dialog.onclick=e=>{const a=e.target.dataset.center;if(a)void run(a)};
    $('#backupFile').onchange=e=>{const file=e.target.files[0];e.target.value='';if(file)void run('import',file)};
    if(!window.showDirectoryPicker) $('#photosExport').disabled=true;
  }
  return {initCenter,clearCenter,remindBackup};
}
