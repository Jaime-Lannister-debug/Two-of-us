import { $, esc } from '../core/dom.js';
import { localDay } from '../core/dates.js';
import { cats } from '../collections/model.js';

export function createJournal(app){
  const s=app.state,space=app.config.SHARED_ID;
  let seq=0;
  async function mail(args={}){
    const epoch=s.cloudEpoch;
    const {error,data}=await s.cloud.rpc('life_mail',{p_space:space,...args});
    if(epoch!==s.cloudEpoch)throw Error('登录状态已改变');
    if(error)throw Error(error.message);
    return data;
  }
  async function checkMail(){
    if(!s.together.member||!s.cloud?.rpc)return;
    try{
      const rows=await mail();
      if(!Array.isArray(rows))return;
      const count=rows.filter(x=>x.unread).length;
      $('#journalNav').textContent='时光轴与信箱'+(count?' · '+count+' 封新信':'');
      $('#dock [data-panel="memories"]').classList.toggle('new-mail',Boolean(count||app.actions.moodUnread('happy').length||app.actions.moodUnread('sad').length));
    }catch{ /* 信箱页提供具体错误，后台轮询不阻断收藏。 */ }
  }
  function initJournal(){
    $('#journalNav').onclick=()=>{
      if(!app.actions.memberFeature())return;
      $('#journal').showModal();void timeline();
    };
    $('#journal').onclose=()=>{seq++;$('#journalBody').replaceChildren();$('#journalStatus').textContent=''};
    $('#journalTabs').onclick=e=>{
      const tab=e.target.dataset.view;
      if(!tab)return;
      if($('#letterText')?.value&&!confirm('离开会清除未寄出的内容，继续吗？'))return;
      if(tab==='mail')void inbox();else void timeline(tab==='year');
    };
    app.timers.setInterval(()=>{if(!document.hidden)void checkMail()},60000);
  }
  async function timeline(annual=false){
    const run=++seq,host=$('#journalBody'),status=$('#journalStatus');
    host.onchange=null;
    status.textContent='正在整理回忆…';
    host.replaceChildren();
    const events=s.records.filter(r=>r.cat!=='intimacy'&&r.date&&r.state!=='wish').map(r=>({date:r.date,type:cats[r.cat][1],title:r.title,id:r.id}));
    for(const m of s.together.milestones)events.push({date:m.date,type:'纪念日',title:m.title,parent:m.id});
    for(const m of s.together.moods)events.push({date:localDay(new Date(m.created_at)),type:'心情',title:m.kind==='happy'?'一颗粉色星星':'一颗蓝色星星',star:m.id});
    try{
      for(let i=0;;i+=200){
        const {data,error}=await s.cloud.from('milestone_memories').select('id,milestone_id,activity,occurred_on').eq('shared_id',space).is('deleted_at',null).order('id').range(i,i+199);
        if(run!==seq)return;
        if(error)throw error;
        for(const m of data)events.push({date:m.occurred_on,title:m.activity,type:'纪念记录',parent:m.milestone_id});
        if(data.length<200)break;
      }
      status.textContent='';
    }catch{if(run!==seq)return;status.textContent='纪念记录暂时无法加载，以下仅显示其他回忆。'}
    events.sort((a,b)=>b.date.localeCompare(a.date));
    const years=[...new Set([localDay().slice(0,4),...events.map(e=>e.date.slice(0,4))])];
    const options=list=>list.map(x=>`<option>${esc(x)}</option>`).join('');
    host.innerHTML=`<div class="journal-filters"><select aria-label="年份">${annual?'':'<option value="">所有年份</option>'}${options(years)}</select>
      ${annual?'<button class="btn secondary">保存年报图片</button>':`<select aria-label="月份"><option value="">所有月份</option>${options(Array.from({length:12},(_,i)=>String(i+1).padStart(2,'0')))}</select><select aria-label="类型"><option value="">全部类型</option>${options([...new Set(events.map(x=>x.type))])}</select>`}
      </div><div id="storyRows"></div>`;
    const [year,month,type]=host.querySelectorAll('select');
    function draw(){
      const rows=events.filter(e=>e.date.startsWith(year.value)&&(!month?.value||e.date.slice(5,7)===month.value)&&(!type?.value||type.value===e.type));
      const box=$('#storyRows');
      if(annual){
        const totals=new Map();
        for(const r of rows)totals.set(r.type,(totals.get(r.type)||0)+1);
        const lines=['我们的 '+year.value,rows.length+' 份共同回忆',...[...totals].map(([name,n])=>name+'   '+n)];
        box.innerHTML='<div class="year-book">'+lines.map(x=>'<p>'+esc(x)+'</p>').join('')+'</div><small>按记录日期统计，不含心愿、账目和亲密日记。</small>';
        host.querySelector('button').onclick=()=>{
          const canvas=document.createElement('canvas');canvas.width=1080;canvas.height=1350;
          const ctx=canvas.getContext('2d');ctx.fillStyle='#1b1c22';ctx.fillRect(0,0,1080,1350);
          ctx.fillStyle='#efb994';ctx.font='italic 46px Georgia';ctx.fillText('two of us',100,130);
          lines.forEach((x,i)=>{ctx.font=i?'44px sans-serif':'bold 88px serif';ctx.fillText(x,100,300+i*104)});
          const a=document.createElement('a');a.download='two-us-'+year.value+'.png';a.href=canvas.toDataURL();a.click();
        };
        return;
      }
      box.innerHTML=rows.map(r=>`<button class="story"><small>${esc(r.date)} · ${esc(r.type)}</small>${esc(r.title)}</button>`).join('')||'<p>这段时间还没有回忆。</p>';
      box.querySelectorAll('button').forEach((b,i)=>b.onclick=()=>{
        const r=rows[i];$('#journal').close();
        if(r.parent)app.actions.openMilestoneMemories(r.parent);
        else if(r.star)app.actions.showMoodLetter(r.star);
        else app.actions.openDetails(r.id);
      });
    }
    host.onchange=draw;draw();
  }
  async function inbox(){
    const run=++seq,host=$('#journalBody'),status=$('#journalStatus');
    host.onchange=null;
    host.innerHTML=`<form id="futureForm"><label class="field">写给<select name="who"><option value="other">对方</option><option value="both">未来的我们</option></select></label>
    <label class="field">开启日期 · 北京时间<input type="date" name="day" required></label>
    <label class="field">想说的话<textarea required maxlength="5000" rows="5" id="letterText"></textarea></label>
    <label class="field">附一张照片（沿用公开图片链接）<input type="file" accept="image/jpeg,image/png,image/webp" id="letterPhoto"></label>
    <button class="btn">封存这封信</button></form><h3>收件箱</h3><div id="letters"></div>`;
    status.textContent='读取信箱…';
    const form=$('#futureForm');
    form.onsubmit=async e=>{
      e.preventDefault();
      const body=$('#letterText').value.trim(),file=$('#letterPhoto').files[0];
      if(!body||file?.size>20971520){status.textContent='请填写正文，照片不能超过 20 MB';return}
      const args={p_id:crypto.randomUUID(),p_action:'send',p_body:body,p_both:form.elements.who.value==='both',p_day:form.elements.day.value};
      form.querySelector('button').disabled=true;
      try{
        status.textContent='正在封存…';
        if(file)args.p_photo=await app.actions.uploadR2Photo(file,file.name);
        if(run!==seq)return;
        await mail(args);
        if(run!==seq)return;
        form.reset();await inbox();status.textContent='已封存，开启日当天可在收件箱查看。';
      }catch(e){if(run===seq)status.textContent=e.message}
      finally{form.querySelector('button').disabled=false}
    };
    try{
      const rows=await mail();if(run!==seq)return;
      status.textContent='';
      $('#letters').innerHTML=rows.map(r=>`<button class="story" ${r.ready?'':'disabled'}>${esc(r.opens)} · ${r.ready?r.unread?'新信，点击展开':'再读一次':'等待开启'}</button>`).join('')||'还没有收到信。';
      host.querySelectorAll('.story').forEach((b,i)=>b.onclick=async()=>{
        try{
          const letter=await mail({p_action:'read',p_id:rows[i].id});
          if(run!==seq)return;
          b.textContent=letter.body;
          if(letter.photo){const img=new Image();img.src=letter.photo;img.alt='随信照片';b.append(img)}
          void checkMail();
        }catch(e){if(run===seq)status.textContent=e.message}
      });
    }catch(e){if(run===seq)status.textContent='信箱读取失败：'+e.message}
  }
  return {initJournal,checkMail};
}
