import { esc, $ } from '../core/dom.js';
import { dayIndex, localDay, nextMilestoneDay } from '../core/dates.js';
export function homeBanner(app,records){
  const s=app.state,day=localDay(),now=dayIndex(day),hour=new Date().getHours();
  const ann=s.together.milestones, start=ann.find(m=>m.is_relationship);
  const next=ann.filter(m=>nextMilestoneDay(m)>=now).sort((a,b)=>nextMilestoneDay(a)-nextMilestoneDay(b))[0];
  const days=start?now-dayIndex(start.date)+1:0;
  const then=records.find(r=>r.date && r.date<day && r.date.slice(5)===day.slice(5)&&r.state==='done');
  const trips=records.filter(r=>r.cat==='travel'&&r.state==='done');
  const names=s.sharedPeople.map(p=>p.nickname).filter(Boolean).join(' & ');
  const greeting=hour<6?'夜深了':hour<11?'早安':hour<14?'午安':hour<18?'下午好':'晚上好';
  return `<section class="hero"><div><span class="eyebrow">${greeting}，${esc(names||'欢迎回来')}</span>
    <h1>${days>0?'在一起第 '+days+' 天':'把喜欢的事，<br>都和你一起。'}</h1>
    <p>${next?esc(next.title)+' · '+(nextMilestoneDay(next)===now?'就是今天':'还有 '+(nextMilestoneDay(next)-now)+' 天'):'下一次约会，从一个小小的心愿开始'}</p>
    <div class="small">一起走过 ${trips.length} 段旅程 · 收藏 ${records.filter(r=>r.cat==='film').length} 部影视</div>
    <button id="changeScene" class="scene">换一张背景</button>
    </div></section>${then?`<button class="btn secondary" data-id="${esc(then.id)}">那年今日 · ${esc(then.title)}</button>`:''}`;
}
export function bindScene(app,records){
  const hero=$('.hero');
  if(!hero)return;
  const images=records.filter(r=>r.cat==='travel').flatMap(r=>[r.image,...(r.photos||[])]).filter(x=>/^https:\/\//.test(x));
  const button=$('#changeScene');
  button.hidden=!images.length;
  const key='scene:'+app.state.cloudUser.id;
  let i=-1;
  try{i=images.indexOf(localStorage.getItem(key))}catch{}
  function show(){
    hero.querySelector('img')?.remove();
    if(i<0)return;
    const img=new Image();img.alt='';app.events.listen(img,"error",()=>img.remove(),{once:true});img.src=images[i];img.className='scene-img';hero.prepend(img);
  }
  button.onclick=()=>{i=i+1===images.length?-1:i+1;show();try{localStorage.setItem(key,images[i]||'')}catch{}};
  show();
}
